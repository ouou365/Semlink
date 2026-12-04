import { App, Notice, setIcon } from "obsidian";
import { getLang, t } from "./i18n";
import { DEFAULT_DOCUMENT_OPTIONS, renderDocumentOptions } from "./document-options";
import { createDocumentOcr, documentFolder, ensureDocumentFolder, saveDocumentImage, validateDocumentOptions } from "./document-output";
import type { SmartVaultSettings } from "./types";

import pdfIcon from "./document-icons/pdf.svg";
import pptIcon from "./document-icons/ppt.svg";
import txtIcon from "./document-icons/txt.svg";
import wordIcon from "./document-icons/word.svg";

const FILE_ICONS = new Map([
	["ppt", pptIcon],
	["pptx", pptIcon],
	["pdf", pdfIcon],
	["docx", wordIcon],
	["txt", txtIcon],
]);

function fileIconSource(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function documentLabel(): string {
	return getLang().startsWith("zh") ? "文档处理" : "Converter";
}

/** Embedded in the view, sharing the usage page's navigation and layout. */
export class DocumentScreen {
	private acceptDrop?: (event: DragEvent) => boolean;

	handleDrop(event: DragEvent): boolean {
		return this.acceptDrop?.(event) ?? false;
	}

	constructor(
		private app: App,
		private contentEl: HTMLElement,
		private plugin: { settings: SmartVaultSettings; saveSettings(): Promise<void> },
	) {
		this.render();
	}

	private render(): void {
		const zh = getLang().startsWith("zh");
		const { contentEl, plugin } = this;
		const readOptions = () => ({ ...DEFAULT_DOCUMENT_OPTIONS, ...plugin.settings.documentConverter });
		const input = contentEl.createEl("input", { attr: { type: "file", accept: ".txt,.docx,.ppt,.pptx,.pdf", multiple: "" } });
		input.hidden = true;
		const dropzone = contentEl.createEl("button", { cls: "semlink-document-dropzone", attr: { type: "button" } });
		setIcon(dropzone.createSpan({ cls: "semlink-document-upload-icon" }), "upload");
		dropzone.createSpan({ cls: "semlink-document-upload-title", text: zh ? "拖拽文件到这里，或点击选择" : "Drop files here, or click to choose" });
		const formats = dropzone.createSpan({ cls: "semlink-document-upload-hint" });
		for (const [name, icon] of [["PDF", pdfIcon], ["Word", wordIcon], ["PPT", pptIcon], ["TXT", txtIcon]]) {
			const format = formats.createSpan({ cls: "semlink-document-upload-format" });
			format.createEl("img", { attr: { alt: "", src: fileIconSource(icon) } });
			format.createSpan({ text: name });
		}
		const convertButton = contentEl.createEl("button", {
			cls: "semlink-document-convert",
			attr: { type: "button" },
		});
		convertButton.createSpan({ text: zh ? "转换" : "Convert" });
		convertButton.disabled = true;
		let pendingSettingsSave = Promise.resolve();
		const settingsPanel = renderDocumentOptions(contentEl, readOptions(), plugin.settings.providers, async (key, value) => {
			const previous = readOptions();
			const next = { ...previous, [key]: value };
			if (key === "outputFolder" || key === "attachmentFolder") documentFolder(next[key]);
			plugin.settings.documentConverter = next;
			const persist = pendingSettingsSave.then(async () => {
				await plugin.saveSettings();
			}).catch((error: unknown) => {
				const current = readOptions();
				if (current[key] === value) plugin.settings.documentConverter = { ...current, [key]: previous[key] };
				throw error instanceof Error ? error : new Error(String(error));
			});
			pendingSettingsSave = persist.catch(() => {});
			await persist;
		}, zh);
		const queue = contentEl.createDiv({ cls: "semlink-document-queue" });
		queue.hidden = true;
		queue.createEl("h3", { cls: "semlink-document-results-title", text: zh ? "待转换列表" : "Conversion queue" });
		const status = queue.createDiv({ cls: "semlink-document-results", attr: { role: "status", "aria-live": "polite" } });
		const pending: { file: File; row: HTMLElement; label: HTMLElement; actions: HTMLElement }[] = [];
		let busy = false;

		const enqueue = (files: File[]): void => {
			if (busy || !files.length) return;
			for (const file of files) {
				const icon = FILE_ICONS.get(file.name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "");
				if (!icon) {
					new Notice(`${file.name} · ${zh ? "不支持此文件类型" : "Unsupported file type"}`);
					continue;
				}
				queue.hidden = false;
				const row = status.createDiv({ cls: "semlink-document-result" });
				row.createEl("img", {
					cls: "semlink-document-file-icon",
					attr: { alt: "", src: fileIconSource(icon) },
				});
				const label = row.createSpan({ cls: "semlink-document-file-label", text: file.name });
				const actions = row.createDiv({ cls: "semlink-document-actions" });
				const entry = { file, row, label, actions };
				pending.push(entry);
				const remove = actions.createEl("button", {
					cls: "clickable-icon semlink-document-remove",
					attr: { type: "button", "aria-label": `${t("remove")}: ${file.name}`, title: t("remove") },
				});
				setIcon(remove, "trash-2");
				remove.addEventListener("click", () => {
					const index = pending.indexOf(entry);
					if (index !== -1) pending.splice(index, 1);
					row.remove();
					queue.hidden = !status.querySelector(".semlink-document-result");
					convertButton.disabled = pending.length === 0;
				});
			}
			convertButton.disabled = pending.length === 0;
		};

		const convertPending = async (): Promise<void> => {
			if (busy || !pending.length) return;
			busy = true;
			settingsPanel.open = false;
			dropzone.disabled = true;
			convertButton.disabled = true;
			status.setAttribute("aria-busy", "true");
			const removeButtons = status.querySelectorAll<HTMLButtonElement>(".semlink-document-remove");
			removeButtons.forEach(button => { button.disabled = true; });
			const options = readOptions();
			try {
				validateDocumentOptions(options);
				const destination = documentFolder(options.outputFolder);
				await ensureDocumentFolder(this.app.vault, destination);
				const prefix = destination ? `${destination}/` : "";
				const ocr = createDocumentOcr(options, plugin.settings.providers);

				for (const { file, row, label, actions } of pending.splice(0)) {
					label.setText(`${file.name} · ${zh ? "正在转换…" : "Converting…"}`);
					try {
						const { convertDocument } = await import("./document-converter");
						const base = file.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_") || "document";
						let path = `${prefix}${base}.md`;
						for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${prefix}${base} (${n}).md`;
						const markdown = await convertDocument(file.name, await file.arrayBuffer(), {
							ocr,
							image: (data, type) => saveDocumentImage(this.app.vault, options, path, data, type),
						});
						const saved = await this.app.vault.create(path, markdown);
						label.setText(saved.name);
						row.addClass("is-complete");
						const viewLabel = zh ? "查看" : "View";
						const view = actions.createEl("button", {
							cls: "clickable-icon",
							attr: { type: "button", title: viewLabel, "aria-label": `${viewLabel}: ${saved.name}` },
						});
						actions.prepend(view);
						setIcon(view, "eye");
						view.addEventListener("click", () => { void this.app.workspace.getLeaf(false).openFile(saved); });
					} catch (error) {
						label.setText(file.name);
						label.createSpan({
							cls: "semlink-document-error",
							text: error instanceof Error ? error.message : String(error),
						});
					}
				}
			} catch (error) {
				status.createDiv({ cls: "semlink-document-result is-error", text: error instanceof Error ? error.message : String(error) });
			} finally {
				busy = false;
				dropzone.disabled = false;
				convertButton.disabled = pending.length === 0;
				status.removeAttribute("aria-busy");
				removeButtons.forEach(button => { button.disabled = false; });
			}
		};

		convertButton.addEventListener("click", () => { void convertPending(); });
		dropzone.addEventListener("click", () => input.click());
		input.addEventListener("change", () => {
			enqueue(Array.from(input.files ?? []));
			input.value = "";
		});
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
		this.acceptDrop = event => {
			if (!event.target || !dropzone.contains(event.target as Node)) return false;
			event.preventDefault();
			event.stopPropagation();
			dragDepth = 0;
			dropzone.removeClass("is-dragover");
			enqueue(Array.from(event.dataTransfer?.files ?? []));
			return true;
		};
		dropzone.addEventListener("drop", event => this.handleDrop(event));
	}
}
