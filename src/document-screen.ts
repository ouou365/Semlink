import { App, normalizePath, TFolder } from "obsidian";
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
		const actions = contentEl.createDiv();
		actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin:16px 0";
		const status = contentEl.createDiv({ attr: { role: "status", "aria-live": "polite" } });
		const buttons: HTMLButtonElement[] = [];
		for (const [label, accept] of [["TXT → MD", ".txt"], ["DOCX → MD", ".docx"], ["PPT → MD", ".ppt,.pptx"], ["PDF → MD", ".pdf"]]) {
			const input = contentEl.createEl("input", { attr: { type: "file", accept, multiple: "" } });
			input.hidden = true;
			const button = actions.createEl("button", { text: label });
			buttons.push(button);
			button.onclick = () => input.click();
			input.onchange = async () => {
				const files = Array.from(input.files ?? []);
				if (!files.length) return;
				buttons.forEach(b => b.disabled = true);
				folder.disabled = true;
				status.empty();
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
						const row = status.createEl("p", { text: `${file.name} …` });
						try {
							if (!accept.split(",").some(ext => file.name.toLowerCase().endsWith(ext))) throw new Error("Unsupported file type");
							const { convertDocument } = await import("./document-converter");
							const markdown = await convertDocument(file.name, await file.arrayBuffer());
							const base = file.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_") || "document";
							const prefix = destination ? destination + "/" : "";
							let path = `${prefix}${base}.md`;
							for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${prefix}${base} (${n}).md`;
							const saved = await this.app.vault.create(path, markdown);
							row.empty();
							const link = row.createEl("a", { text: `✓ ${saved.path}`, href: "#" });
							link.onclick = e => { e.preventDefault(); void this.app.workspace.getLeaf(false).openFile(saved); };
						} catch (error) { row.setText(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
					}
				} catch (error) { status.createEl("p", { text: error instanceof Error ? error.message : String(error) }); }
				finally {
					buttons.forEach(b => b.disabled = false);
					folder.disabled = false;
					input.value = "";
				}
			};
		}
	}
}
