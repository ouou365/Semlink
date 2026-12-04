import { posix } from "path";
import { loadPdfJs } from "obsidian";
import { find, read } from "cfb";

interface PdfViewport { width: number; height: number }

interface DocumentConversionOptions {
	ocr?: (image: string) => Promise<string>;
	image?: (data: ArrayBuffer, contentType: string) => Promise<string>;
}

interface PdfLoadingTask {
	promise: Promise<{
		numPages: number;
		getPage(page: number): Promise<{
			getTextContent(): Promise<{ items: ({ str: string; hasEOL?: boolean } | { type: string })[] }>;
			getViewport(options: { scale: number }): PdfViewport;
			render(options: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }): { promise: Promise<void> };
			cleanup(): void;
		}>;
	}>;
	destroy(): Promise<void>;
}

function xml(source: string): Document {
	const doc = new DOMParser().parseFromString(source, "application/xml");
	if (doc.getElementsByTagName("parsererror").length) throw new Error("文档 XML 已损坏");
	return doc;
}

/** Legacy PowerPoint stores text in bounded, nested binary records. */
function legacyPpt(data: ArrayBuffer): string {
	const compound = read(new Uint8Array(data), { type: "array" });
	const stream = find(compound, "/PowerPoint Document");
	if (!stream?.content) throw new Error("无法读取 PPT，文件可能已加密或损坏");
	const bytes = Uint8Array.from(stream.content as Uint8Array);
	const view = new DataView(bytes.buffer);
	const parts: string[] = [];
	const walk = (start: number, end: number, depth: number): void => {
		if (depth > 64) throw new Error("PPT 记录层级过深");
		for (let p = start; p + 8 <= end;) {
			const options = view.getUint16(p, true);
			const type = view.getUint16(p + 2, true);
			const length = view.getUint32(p + 4, true);
			const next = p + 8 + length;
			if (next > end) throw new Error("PPT 记录已损坏");
			if ((options & 15) === 15) walk(p + 8, next, depth + 1);
			else if (type === 4000 || type === 4008) {
				const text = new TextDecoder(type === 4000 ? "utf-16le" : "windows-1252")
					.decode(bytes.subarray(p + 8, next)).replace(/\r/g, "\n").replace(/\0/g, "").trim();
				if (text) parts.push(text);
			}
			p = next;
		}
	};
	walk(0, bytes.length, 0);
	return parts.join("\n\n");
}

export async function convertDocument(name: string, data: ArrayBuffer, options: DocumentConversionOptions = {}): Promise<string> {
	const ext = name.split(".").pop()?.toLowerCase();
	let result = "";
	if (ext === "txt") {
		const bytes = new Uint8Array(data);
		if (bytes[0] === 0xff && bytes[1] === 0xfe) result = new TextDecoder("utf-16le").decode(bytes);
		else if (bytes[0] === 0xfe && bytes[1] === 0xff) result = new TextDecoder("utf-16be").decode(bytes);
		else {
			try { result = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
			catch { result = new TextDecoder("gb18030").decode(bytes); }
		}
	} else if (ext === "docx") {
		const { convertToHtml, images } = await import("mammoth");
		const turndown = await import("turndown");
		const { default: TurndownService } = turndown as typeof turndown & { default: typeof turndown };
		// A Node Buffer also works when the file came from a different Obsidian window.
		const embedded: { data: ArrayBuffer; type: string }[] = [];
		let imageError: Error | undefined;
		const converted = await convertToHtml({ buffer: Buffer.from(new Uint8Array(data)) }, {
			externalFileAccess: false,
			convertImage: options.image && images.imgElement(async image => {
				try {
					const bytes = await image.readAsArrayBuffer();
					const id = embedded.push({ data: bytes, type: image.contentType }) - 1;
					return { src: `https://semlink.invalid/converter-image/${id}` };
				} catch (error) {
					imageError = error instanceof Error ? error : new Error(String(error));
					throw imageError;
				}
			}),
		});
		if (imageError) throw imageError;
		const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
		service.addRule("tables", {
			filter: "table",
			replacement: (_content, node) => {
				const rows = Array.from((node as HTMLTableElement).rows).map(row =>
					Array.from(row.cells).map(cell => service.turndown(cell.innerHTML).replace(/\|/g, "\\|").replace(/\n/g, "<br>")));
				const width = Math.max(0, ...rows.map(row => row.length));
				if (!width) return "";
				const line = (row: string[]) => "| " + Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ") + " |";
				return "\n\n" + [line(rows[0]), line(Array.from({ length: width }, () => "---")), ...rows.slice(1).map(line)].join("\n") + "\n\n";
			},
		});
		if (options.image) {
			const sources = new Map<string, string>();
			for (const [index, entry] of embedded.entries()) {
				sources.set(`https://semlink.invalid/converter-image/${index}`, await options.image(entry.data, entry.type));
			}
			service.addRule("converterImages", {
				filter: "img",
				replacement: (_content, node) => {
					const source = sources.get(node.getAttribute("src") ?? "");
					const alt = (node.getAttribute("alt") ?? "").replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ");
					return source ? `![${alt}](${source})` : "";
				},
			});
		}
		result = service.turndown(converted.value);
	} else if (ext === "pptx") {
		const { unzipSync, strFromU8 } = await import("fflate");
		const files = unzipSync(new Uint8Array(data));
		const presentation = xml(strFromU8(files["ppt/presentation.xml"]));
		const rels = xml(strFromU8(files["ppt/_rels/presentation.xml.rels"]));
		const targets = new Map(Array.from(rels.getElementsByTagName("Relationship")).map(rel => [rel.getAttribute("Id"), rel.getAttribute("Target")!]));
		const slides: string[] = [];
		for (const slide of Array.from(presentation.getElementsByTagNameNS("*", "sldId"))) {
			const target = targets.get(slide.getAttribute("r:id"));
			const path = target?.startsWith("/") ? target.slice(1) : posix.join("ppt", target ?? "");
			if (!files[path]) throw new Error("PPTX 幻灯片缺失");
			const doc = xml(strFromU8(files[path]));
			const blocks = Array.from(doc.getElementsByTagNameNS("*", "p")).map(p =>
				Array.from(p.getElementsByTagNameNS("*", "t")).map(t => t.textContent ?? "").join("")).filter(Boolean);
			const slideDir = posix.dirname(path);
			const relations = files[posix.join(slideDir, "_rels", posix.basename(path) + ".rels")];
			if (options.image && relations) {
				const imageTargets = new Map(Array.from(xml(strFromU8(relations)).getElementsByTagNameNS("*", "Relationship"))
					.filter(rel => rel.getAttribute("Type")?.endsWith("/image") && rel.getAttribute("TargetMode") !== "External")
					.map(rel => [rel.getAttribute("Id"), rel.getAttribute("Target")]));
				for (const blip of Array.from(doc.getElementsByTagNameNS("*", "blip"))) {
					const reference = imageTargets.get(blip.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed"));
					if (!reference) continue;
					const imageBytes = files[reference.startsWith("/") ? reference.slice(1) : posix.join(slideDir, reference)];
					const ext = reference.split(".").pop()?.toLowerCase() ?? "";
					const type = ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", svg: "image/svg+xml", bmp: "image/bmp", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf" } as Record<string, string>)[ext];
					if (imageBytes && type) blocks.push(`![](${await options.image(Uint8Array.from(imageBytes).buffer, type)})`);
				}
			}
			slides.push(`## ${slides.length + 1}\n\n${blocks.join("\n\n")}`);
		}
		result = slides.join("\n\n---\n\n");
	} else if (ext === "ppt") result = legacyPpt(data);
	else if (ext === "pdf") {
		const pdfjs = await loadPdfJs() as { getDocument(options: { data: Uint8Array }): PdfLoadingTask };
		const task = pdfjs.getDocument({ data: new Uint8Array(data) });
		try {
			const pdf = await task.promise;
			const pages: string[] = [];
			for (let i = 1; i <= pdf.numPages; i++) {
				const page = await pdf.getPage(i);
				const content = await page.getTextContent();
				let text = "";
				for (const item of content.items) {
					if ("str" in item) text += item.str + (item.hasEOL ? "\n" : " ");
				}
				try {
					if (!text.trim() && options.ocr) {
						const base = page.getViewport({ scale: 1 });
						const viewport = page.getViewport({ scale: Math.min(2, 1600 / Math.max(base.width, base.height)) });
						const canvas = createEl("canvas");
						canvas.width = Math.ceil(viewport.width);
						canvas.height = Math.ceil(viewport.height);
						const context = canvas.getContext("2d");
						if (!context) throw new Error("Could not render the PDF page.");
						try {
							await page.render({ canvas, canvasContext: context, viewport }).promise;
							text = await options.ocr(canvas.toDataURL("image/jpeg", 0.88));
						} finally {
							canvas.width = 0;
							canvas.height = 0;
						}
					}
					if (text.trim()) pages.push(`## ${i}\n\n${text.trim()}`);
				} finally { page.cleanup(); }
			}
			if (!pages.length) throw new Error("PDF 没有可提取的文本，扫描件需要先进行 OCR");
			result = pages.join("\n\n---\n\n");
		} finally { await task.destroy(); }
	} else throw new Error("不支持的文件格式");
	if (!result.trim()) throw new Error("文档中没有可提取的文本");
	return result.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim() + "\n";
}
