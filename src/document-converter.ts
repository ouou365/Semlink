import { posix } from "path";
import { loadPdfJs, sanitizeHTMLToDom } from "obsidian";
import { find, read } from "cfb";

interface PdfViewport { width: number; height: number }

export type PdfLayoutRegion =
	| { category: "Picture"; bbox: [number, number, number, number] }
	| { category: "Text"; text: string };

interface DocumentConversionOptions {
	ocr?: (image: string) => Promise<PdfLayoutRegion[] | null>;
	image?: (data: ArrayBuffer, contentType: string) => Promise<string>;
	onProgress?: (completed: number, total: number) => void;
	onPdfExtractingImages?: () => void;
	onMarkdownChunk?: (chunk: string) => void;
	waitIfPaused?: () => Promise<void>;
}

interface PdfImage {
	width: number;
	height: number;
	kind?: number;
	data?: Uint8Array | Uint8ClampedArray;
	bitmap?: ImageBitmap;
}

interface PdfImageStore {
	get(id: string, callback: (image: PdfImage | null) => void): void;
}

interface PdfPage {
	getTextContent(): Promise<{ items: ({ str: string; hasEOL?: boolean } | { type: string })[] }>;
	getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
	objs: PdfImageStore;
	commonObjs: PdfImageStore;
	getViewport(options: { scale: number }): PdfViewport;
	render(options: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }): { promise: Promise<void> };
	cleanup(): void;
}

interface PdfLoadingTask {
	promise: Promise<{ numPages: number; getPage(page: number): Promise<PdfPage> }>;
	destroy(): Promise<void>;
}

interface PdfJs {
	OPS: Record<string, number>;
	getDocument(options: { data: Uint8Array }): PdfLoadingTask;
}

async function encodePdfImage(image: PdfImage): Promise<ArrayBuffer | undefined> {
	const { width, height, bitmap, data, kind } = image;
	if (!width || !height || (!bitmap && !data)) return;
	const canvas = createEl("canvas");
	canvas.width = width;
	canvas.height = height;
	try {
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Could not decode an embedded PDF image.");
		if (bitmap) {
			context.drawImage(bitmap, 0, 0);
		} else if (data && (kind === 1 || kind === 2 || kind === 3)) {
			const pixels = context.createImageData(width, height);
			if (kind === 3) {
				pixels.data.set(data);
			} else {
				const stride = Math.ceil(width / 8);
				for (let y = 0; y < height; y++) {
					for (let x = 0; x < width; x++) {
						const pixel = y * width + x;
						const gray = kind === 1 ? ((data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) * 255 : 0;
						for (let channel = 0; channel < 3; channel++) {
							pixels.data[pixel * 4 + channel] = kind === 1 ? gray : data[pixel * 3 + channel];
						}
						pixels.data[pixel * 4 + 3] = 255;
					}
				}
			}
			context.putImageData(pixels, 0, 0);
		} else return;
		const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
		if (!blob) throw new Error("Could not encode an embedded PDF image.");
		return await blob.arrayBuffer();
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}

async function convertPdfLayout(page: PdfPage, options: DocumentConversionOptions): Promise<string> {
	if (!options.ocr) return "";
	const base = page.getViewport({ scale: 1 });
	const viewport = page.getViewport({ scale: Math.min(3, 2400 / Math.max(base.width, base.height)) });
	const canvas = createEl("canvas");
	canvas.width = Math.ceil(viewport.width);
	canvas.height = Math.ceil(viewport.height);
	try {
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Could not render the PDF page.");
		await page.render({ canvas, canvasContext: context, viewport }).promise;
		await options.waitIfPaused?.();
		const regions = await options.ocr(canvas.toDataURL("image/jpeg", 0.92));
		await options.waitIfPaused?.();
		if (!regions) {
			if (!options.image) throw new Error("The OCR model returned invalid PDF layout JSON.");
			options.onPdfExtractingImages?.();
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
			if (!blob) throw new Error("Could not preserve the original PDF page.");
			const bytes = await blob.arrayBuffer();
			await options.waitIfPaused?.();
			return `![PDF page](${await options.image(bytes, "image/png")})`;
		}
		const blocks: string[] = [];
		const picture = createEl("canvas");
		try {
			if (options.image && regions.some(region => region.category === "Picture")) options.onPdfExtractingImages?.();
			for (const region of regions) {
				if (region.category === "Text") {
					blocks.push(region.text);
					continue;
				}
				if (!options.image) continue;
				await options.waitIfPaused?.();
				const [left, top, right, bottom] = region.bbox;
				const margin = 15;
				const x = Math.floor(Math.max(0, left - margin) * canvas.width / 1000);
				const paddedTop = Math.floor(Math.max(0, top - margin) * canvas.height / 1000);
				const paddedBottom = Math.ceil(Math.min(1000, bottom + margin) * canvas.height / 1000);
				const width = Math.ceil(Math.min(1000, right + margin) * canvas.width / 1000) - x;
				// Keep vertical padding only through the blank space next to the figure.
				// Nearby body text can otherwise leak into the crop as half a line.
				const clearPadding = (start: number, end: number, step: 1 | -1): number => {
					if (start === end) return start;
					const first = step < 0 ? end : start;
					const { data } = context.getImageData(x, first, width, Math.abs(end - start));
					for (let edge = start; edge !== end; edge += step) {
						const row = (step < 0 ? edge - 1 : edge) - first;
						for (let pixel = row * width * 4; pixel < (row + 1) * width * 4; pixel += 4) {
							if (data[pixel + 3] > 127 && Math.min(data[pixel], data[pixel + 1], data[pixel + 2]) < 200) return edge;
						}
					}
					return end;
				};
				const topEdge = clearPadding(Math.floor(top * canvas.height / 1000), paddedTop, -1);
				const bottomEdge = clearPadding(Math.ceil(bottom * canvas.height / 1000), paddedBottom, 1);
				const trimClippedLine = (edge: number, direction: 1 | -1): number => {
					const depth = Math.min(Math.floor(canvas.height * 0.025), Math.floor((bottomEdge - topEdge) / 8));
					if (depth < 6) return edge;
					const first = direction > 0 ? edge : edge - depth;
					const { data } = context.getImageData(x, first, width, depth);
					let blankRows = 0;
					for (let offset = 0; offset < depth; offset++) {
						const row = direction > 0 ? offset : depth - 1 - offset;
						let ink = 0;
						for (let pixel = row * width * 4; pixel < (row + 1) * width * 4; pixel += 4) {
							if (data[pixel + 3] > 127 && Math.min(data[pixel], data[pixel + 1], data[pixel + 2]) < 200) ink++;
						}
						if (offset === 0 && ink < width * 0.02) return edge;
						blankRows = ink ? 0 : blankRows + 1;
						if (blankRows >= 5) return edge + direction * (offset - 1);
					}
					return edge;
				};
				const y = trimClippedLine(topEdge, 1);
				const height = trimClippedLine(bottomEdge, -1) - y;
				picture.width = width;
				picture.height = height;
				const crop = picture.getContext("2d");
				if (!crop) throw new Error("Could not crop a PDF picture.");
				crop.drawImage(canvas, x, y, width, height, 0, 0, width, height);
				const blob = await new Promise<Blob | null>(resolve => picture.toBlob(resolve, "image/png"));
				if (!blob) throw new Error("Could not encode a PDF picture.");
				const bytes = await blob.arrayBuffer();
				await options.waitIfPaused?.();
				blocks.push(`![](${await options.image(bytes, "image/png")})`);
			}
			return blocks.filter(Boolean).join("\n\n");
		} finally {
			picture.width = 0;
			picture.height = 0;
		}
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}

async function extractPdfImages(page: PdfPage, ops: PdfJs["OPS"], options: DocumentConversionOptions): Promise<string[]> {
	if (!options.image) return [];
	const { fnArray, argsArray } = await page.getOperatorList();
	const seen = new Set<string>();
	const links: string[] = [];
	for (const [index, op] of fnArray.entries()) {
		const source = argsArray[index]?.[0];
		let image: PdfImage | null;
		if ((op === ops.paintImageXObject || op === ops.paintImageXObjectRepeat) && typeof source === "string") {
			if (seen.has(source)) continue;
			seen.add(source);
			const store = source.startsWith("g_") ? page.commonObjs : page.objs;
			image = await new Promise<PdfImage | null>(resolve => store.get(source, resolve));
		} else if (op === ops.paintInlineImageXObject && source && typeof source === "object") {
			image = source as PdfImage;
		} else continue;
		await options.waitIfPaused?.();
		const bytes = image && await encodePdfImage(image);
		if (bytes) links.push(`![](${await options.image(bytes, "image/png")})`);
	}
	return links;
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
		const sources = new Map<string, string>();
		service.addRule("tables", {
			filter: "table",
			replacement: (_content, node) => {
				const table = node as HTMLTableElement;
				const cells = Array.from(table.rows, row => Array.from(row.cells));
				if (cells.some(row => row.some(cell => cell.colSpan > 1 || cell.rowSpan !== 1))) {
					const sanitized = sanitizeHTMLToDom(table.outerHTML).querySelector("table");
					if (sanitized) {
						for (const image of Array.from(sanitized.querySelectorAll("img"))) {
							const source = sources.get(image.getAttribute("src") ?? "");
							if (source) image.setAttribute("src", source);
						}
						return `\n\n${sanitized.outerHTML.replace(/\r?\n/g, "&#10;")}\n\n`;
					}
				}
				const rows = cells.map(row => row.map(cell =>
					service.turndown(cell.innerHTML).replace(/\|/g, "\\|").replace(/\n/g, "<br>")));
				const width = Math.max(0, ...rows.map(row => row.length));
				if (!width) return "";
				const line = (row: string[]) => "| " + Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ") + " |";
				return "\n\n" + [line(rows[0]), line(Array.from({ length: width }, () => "---")), ...rows.slice(1).map(line)].join("\n") + "\n\n";
			},
		});
		if (options.image) {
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
		const slideIds = Array.from(presentation.getElementsByTagNameNS("*", "sldId"));
		await options.waitIfPaused?.();
		if (slideIds.length) options.onProgress?.(0, slideIds.length);
		for (const slide of slideIds) {
			await options.waitIfPaused?.();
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
			await options.waitIfPaused?.();
			options.onMarkdownChunk?.(slides[slides.length - 1]);
			options.onProgress?.(slides.length, slideIds.length);
		}
		result = slides.join("\n\n---\n\n");
	} else if (ext === "ppt") result = legacyPpt(data);
	else if (ext === "pdf") {
		const pdfjs = await loadPdfJs() as PdfJs;
		const task = pdfjs.getDocument({ data: new Uint8Array(data) });
		try {
			const pdf = await task.promise;
			const pages: string[] = [];
			await options.waitIfPaused?.();
			if (pdf.numPages) options.onProgress?.(0, pdf.numPages);
			for (let i = 1; i <= pdf.numPages; i++) {
				await options.waitIfPaused?.();
				const page = await pdf.getPage(i);
				let body = "";
				try {
					if (options.ocr) {
						body = await convertPdfLayout(page, options);
					} else {
						const { items } = await page.getTextContent();
						const text = items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("");
						if (options.image) options.onPdfExtractingImages?.();
						const images = await extractPdfImages(page, pdfjs.OPS, options);
						body = [text.trim(), ...images].filter(Boolean).join("\n\n");
					}
				} finally { page.cleanup(); }
				await options.waitIfPaused?.();
				if (body) {
					const markdown = `## ${i}\n\n${body}`;
					pages.push(markdown);
					options.onMarkdownChunk?.(markdown);
				}
				options.onProgress?.(i, pdf.numPages);
			}
			if (!pages.length) throw new Error("PDF 没有可提取的文本，扫描件需要先进行 OCR");
			result = pages.join("\n\n---\n\n");
		} finally { await task.destroy(); }
	} else throw new Error("不支持的文件格式");
	if (!result.trim()) throw new Error("文档中没有可提取的文本");
	return result.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim() + "\n";
}
