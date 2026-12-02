import { App, normalizePath, setIcon, TFolder } from "obsidian";
import { getLang } from "./i18n";

export function documentLabel(): string {
	return getLang().startsWith("zh") ? "文档处理" : "Document processing";
}

/** Embedded in the view, sharing the usage page's navigation and layout. */
export class DocumentScreen {
	constructor(private app: App, private contentEl: HTMLElement) {
		this.render();
	}

	private render(): void {
		const zh = getLang().startsWith("zh");
		const { contentEl } = this;
		contentEl.createEl("p", { text: zh
			? "本地转换为 Markdown，支持批量导入。PDF 仅提取文本，不支持扫描件 OCR；PPT 提取幻灯片文字。"
			: "Convert locally to Markdown, including multiple files. PDF extracts text without OCR; PPT extracts slide text." });
		contentEl.createEl("label", { text: zh ? "保存到知识库文件夹" : "Vault output folder" });
		const folder = contentEl.createEl("input", { attr: { type: "text", placeholder: zh ? "留空保存到根目录" : "Leave empty for vault root" } });
		folder.value = "Converted documents";
		folder.style.width = "100%";
		const input = contentEl.createEl("input", { attr: { type: "file", accept: ".txt,.docx,.ppt,.pptx,.pdf", multiple: "" } });
		input.hidden = true;
		const dropzone = contentEl.createEl("button", { cls: "semlink-document-dropzone", attr: { type: "button" } });
		setIcon(dropzone.createSpan({ cls: "semlink-document-upload-icon" }), "upload");
		dropzone.createSpan({ cls: "semlink-document-upload-title", text: zh ? "拖拽文件到这里，或点击选择" : "Drop files here, or click to choose" });
		dropzone.createSpan({ cls: "semlink-document-upload-hint", text: zh ? "支持 TXT、DOCX、PPT、PPTX、PDF，自动识别类型，可批量转换" : "TXT, DOCX, PPT, PPTX, PDF · Automatic format detection · Multiple files" });
		contentEl.createEl("h3", { cls: "semlink-document-results-title", text: zh ? "转换列表" : "Conversions" });
		const empty = contentEl.createDiv({ cls: "semlink-document-empty", text: zh ? "转换后的文件将显示在这里" : "Converted files will appear here" });
		const status = contentEl.createDiv({ cls: "semlink-document-results", attr: { role: "status", "aria-live": "polite" } });
		let busy = false;
		const upload = async (files: File[]): Promise<void> => {
			if (!files.length || busy) return;
			busy = true;
			dropzone.disabled = true;
			dropzone.setAttribute("aria-busy", "true");
			folder.disabled = true;
			empty.hidden = true;
				try {
					const raw = folder.value.trim().replace(/\\/g, "/");
					if (raw.startsWith("/") || raw.split("/").some(p => p === ".." || p.startsWith(".")) || /[:*?"<>|]/.test(raw)) {
						throw new Error(zh ? "请输入知识库内的有效文件夹路径" : "Enter a valid folder path within the vault");
					}
					const destination = raw ? normalizePath(raw) : "";
					if (destination) {
						let path = "";
						for (const part of destination.split("/")) {
							path = path ? `${path}/${part}` : part;
							const existing = this.app.vault.getAbstractFileByPath(path);
							if (existing && !(existing instanceof TFolder)) throw new Error(`Folder path is a file: ${path}`);
							if (!existing) await this.app.vault.createFolder(path);
						}
					}
					for (const file of files) {
						const row = status.createDiv({ cls: "semlink-document-result", text: `${file.name} · ${zh ? "正在转换…" : "Converting…"}` });
						try {
							if (!/\.(txt|docx|pptx?|pdf)$/i.test(file.name)) throw new Error(zh ? "不支持此文件类型，请上传 TXT、DOCX、PPT、PPTX 或 PDF" : "Unsupported file type. Choose TXT, DOCX, PPT, PPTX or PDF");
							const { convertDocument } = await import("./document-converter");
							const markdown = await convertDocument(file.name, await file.arrayBuffer());
							const base = file.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_") || "document";
							const prefix = destination ? destination + "/" : "";
							let path = `${prefix}${base}.md`;
							for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${prefix}${base} (${n}).md`;
							const saved = await this.app.vault.create(path, markdown);
							row.empty();
							row.addClass("is-complete");
							const link = row.createEl("a", { text: `✓ ${saved.path}`, href: "#" });
							link.onclick = e => { e.preventDefault(); void this.app.workspace.getLeaf(false).openFile(saved); };
						} catch (error) { row.addClass("is-error"); row.setText(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
					}
				} catch (error) { status.createEl("p", { text: error instanceof Error ? error.message : String(error) }); }
				finally {
					busy = false;
					dropzone.disabled = false;
					dropzone.setAttribute("aria-busy", "false");
					folder.disabled = false;
					input.value = "";
				}
		};
		dropzone.addEventListener("click", () => input.click());
		input.addEventListener("change", () => { void upload(Array.from(input.files ?? [])); });
		let dragDepth = 0;
		dropzone.addEventListener("dragenter", e => {
			e.preventDefault(); e.stopPropagation();
			if (!busy) { dragDepth++; dropzone.addClass("is-dragover"); }
		});
		dropzone.addEventListener("dragover", e => {
			e.preventDefault(); e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = busy ? "none" : "copy";
		});
		dropzone.addEventListener("dragleave", e => {
			e.preventDefault(); e.stopPropagation();
			if (--dragDepth <= 0) { dragDepth = 0; dropzone.removeClass("is-dragover"); }
		});
		dropzone.addEventListener("drop", e => {
			e.preventDefault(); e.stopPropagation();
			dragDepth = 0;
			dropzone.removeClass("is-dragover");
			void upload(Array.from(e.dataTransfer?.files ?? []));
		});
	}
}
