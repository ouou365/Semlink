import { runDocumentQueue } from "./document-queue";
import { openOcrKeyModal } from "./settings-models";
import type { createLocalDocumentOcr } from "./document-ocr-local";
import { App, MarkdownView, Modal, Notice, setIcon, type TFile } from "obsidian";
import { getLang, t } from "./i18n";
import { LOCAL_OCR_PROVIDER, localOcrLabel, maxParallelFiles, readDocumentOptions, renderDocumentOptions } from "./document-options";
import { createDocumentOcr, documentFolder, ensureDocumentFolder, documentOcrWaiter, saveDocumentImage, validateDocumentOptions } from "./document-output";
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
	const lang = getLang();
	if (lang === "zh-Hant") return "文件轉換";
	return lang === "zh" ? "文档转换" : "Converter";
}

/** Embedded in the view, sharing the usage page's navigation and layout. */
export class DocumentScreen {
	private acceptDrop?: (event: DragEvent) => boolean;
	private closeOptions?: () => void;
	private refreshOcrTrigger?: () => void;
	private releasePausedConversion?: () => void;

	attach(parent: HTMLElement): void {
		parent.appendChild(this.contentEl);
		this.refreshOcrTrigger?.();
	}

	dispose(): void {
		this.closeOptions?.();
		this.releasePausedConversion?.();
		this.acceptDrop = undefined;
	}

	handleDrop(event: DragEvent): boolean {
		return this.acceptDrop?.(event) ?? false;
	}

	constructor(
		private app: App,
		private contentEl: HTMLElement,
		private plugin: { settings: SmartVaultSettings; licenseManager: { isPro(): boolean }; saveSettings(): Promise<void> },
		private openOcrSetup: () => void,
		private openUpgrade: () => void,
	) {
		this.render();
	}

	private render(): void {
		const lang = getLang();
		const zh = lang.startsWith("zh");
		const { contentEl, plugin } = this;
		const readOptions = () => readDocumentOptions(plugin.settings.documentConverter);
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
		dropzone.createSpan({ cls: "semlink-document-upload-hint", text: t("documentMarkdownOutput") });
		const convertButton = contentEl.createEl("button", {
			cls: "semlink-document-convert",
			attr: { type: "button" },
		});
		const convertLabel = zh ? "转换" : "Convert";
		const pauseLabel = lang === "zh-Hant" ? "暫停轉換" : zh ? "暂停转换" : "Pause conversion";
		const resumeLabel = lang === "zh-Hant" ? "繼續轉換" : zh ? "继续转换" : "Resume conversion";
		const pausedLabel = lang === "zh-Hant" ? "已暫停" : zh ? "已暂停" : "Paused";
		const buttonLabel = convertButton.createSpan({ text: convertLabel });
		convertButton.disabled = true;
		let pendingSettingsSave = Promise.resolve();
		const optionsRow = contentEl.createDiv({ cls: "semlink-document-option-triggers" });
		convertButton.before(optionsRow);
		let openOptions: AbortController | undefined;
		let optionsPanel: HTMLElement | undefined;
		let activeTrigger: HTMLButtonElement | undefined;
		const collapseOptions = () => {
			openOptions?.abort();
			openOptions = undefined;
			activeTrigger?.setAttribute("aria-expanded", "false");
			activeTrigger = undefined;
			optionsPanel?.remove();
			optionsPanel = undefined;
		};
		this.closeOptions = collapseOptions;
		const openOptionsPanel = (optionsButton: HTMLButtonElement, section: "conversion" | "ocr") => {
			const sameTrigger = activeTrigger === optionsButton;
			collapseOptions();
			if (sameTrigger) return;
			const doc = contentEl.ownerDocument;
			const win = doc.defaultView;
			if (!win) return;
			activeTrigger = optionsButton;
			const lifecycle = openOptions = new AbortController();
			const panel = optionsPanel = doc.body.createDiv({
				cls: "semlink-document-options-panel",
				attr: { role: "region", "aria-labelledby": optionsButton.id, tabindex: "-1" },
			});
			const tip = doc.body.createDiv({ cls: "semlink-document-options-tip", attr: { "aria-hidden": "true" } });
			lifecycle.signal.addEventListener("abort", () => tip.remove(), { once: true });
			const reposition = () => {
				if (!optionsButton.isConnected) {
					collapseOptions();
					return;
				}
				const anchor = optionsButton.getBoundingClientRect();
				const width = Math.min(contentEl.getBoundingClientRect().width, 440, win.innerWidth - 16);
				const above = Math.max(0, anchor.top - 14);
				const below = Math.max(0, win.innerHeight - anchor.bottom - 14);
				const opensUp = panel.scrollHeight > below && above > below;
				const left = Math.max(8, Math.min(conversionTrigger.button.getBoundingClientRect().left, win.innerWidth - width - 8));
				const tipCenter = Math.max(left + 16, Math.min(anchor.left + anchor.width / 2, left + width - 16));
				panel.setCssProps({
					left: `${left}px`,
					width: `${width}px`,
					top: opensUp ? "auto" : `${anchor.bottom + 6}px`,
					bottom: opensUp ? `${win.innerHeight - anchor.top + 6}px` : "auto",
					maxHeight: `${opensUp ? above : below}px`,
				});
				tip.toggleClass("is-below", opensUp);
				tip.setCssProps({
					left: `${tipCenter}px`,
					top: opensUp ? "auto" : `${anchor.bottom + 6}px`,
					bottom: opensUp ? `${win.innerHeight - anchor.top + 6}px` : "auto",
				});
			};
			const observer = new MutationObserver(() => {
				if (!optionsButton.isConnected) collapseOptions();
			});
			observer.observe(doc.body, { childList: true, subtree: true });
			lifecycle.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
			win.addEventListener("resize", reposition, { signal: lifecycle.signal });
			doc.addEventListener("scroll", event => {
				if (event.target !== panel && event.target instanceof Node && !panel.contains(event.target)) reposition();
			}, { capture: true, signal: lifecycle.signal });
			doc.addEventListener("pointerdown", event => {
				const target = event.target as HTMLElement;
				if (!panel.contains(target) && !optionsButton.contains(target) && !target.closest?.(".menu, .modal-container")) collapseOptions();
			}, { capture: true, signal: lifecycle.signal });
			doc.addEventListener("keydown", event => {
				if (event.key !== "Escape" || (event.target as HTMLElement).closest?.(".menu, .modal-container")) return;
				event.preventDefault();
				event.stopPropagation();
				collapseOptions();
				optionsButton.focus();
			}, { signal: lifecycle.signal });
			optionsButton.setAttribute("aria-expanded", "true");
			const settingsHost = panel.createDiv();
			renderDocumentOptions(this.app, settingsHost, section, readOptions(), plugin.settings.providers, () => plugin.licenseManager.isPro(), async changes => {
				const previous = readOptions();
				const next = { ...previous, ...changes };
				if (changes.outputFolder !== undefined) documentFolder(next.outputFolder);
				if (changes.attachmentFolder !== undefined) documentFolder(next.attachmentFolder);
				plugin.settings.documentConverter = next;
				const persist = pendingSettingsSave.then(async () => {
					await plugin.saveSettings();
				}).catch((error: unknown) => {
					if (plugin.settings.documentConverter === next) plugin.settings.documentConverter = previous;
					throw error instanceof Error ? error : new Error(String(error));
				});
				pendingSettingsSave = persist.catch(() => {});
				await persist;
				if (changes.ocrProvider !== undefined) {
					this.refreshOcrTrigger?.();
					reposition();
				}
			}, () => {
				collapseOptions();
				this.openOcrSetup();
			}, () => {
				collapseOptions();
				this.openUpgrade();
			}, (provider, model) => {
				collapseOptions();
				openOcrKeyModal(this.app, provider, model, () => plugin.saveSettings());
			}, zh);
			reposition();
			panel.focus({ preventScroll: true });
		};
		const addOptionsTrigger = (section: "conversion" | "ocr", label: string, icon: string) => {
			const button = optionsRow.createEl("button", {
				cls: "semlink-document-options-trigger",
				attr: { id: "semlink-options-" + crypto.randomUUID(), type: "button", "aria-expanded": "false" },
			});
			setIcon(button.createSpan({ attr: { "aria-hidden": "true" } }), icon);
			const text = button.createSpan({ cls: "semlink-document-options-label", text: label });
			button.addEventListener("click", () => openOptionsPanel(button, section));
			return { button, text };
		};
		const conversionTrigger = addOptionsTrigger("conversion", lang === "zh-Hant" ? "轉換選項" : zh ? "转换选项" : "Conversion options", "settings-2");
		const ocrLabel = t("settingsOcrModel");
		const ocrTrigger = addOptionsTrigger("ocr", ocrLabel, "scan-text");
		ocrTrigger.button.addClass("semlink-document-ocr-trigger");
		this.refreshOcrTrigger = () => {
			const options = readOptions();
			const label = options.ocrProvider === LOCAL_OCR_PROVIDER ? localOcrLabel(getLang()) : options.ocrModel;
			ocrTrigger.text.setText(label || ocrLabel);

		};
		this.refreshOcrTrigger();
		const queue = contentEl.createDiv({ cls: "semlink-document-queue" });
		queue.hidden = true;
		const queueHeading = queue.createDiv({ cls: "semlink-document-results-heading" });
		queueHeading.createEl("h3", { cls: "semlink-document-results-title", text: lang === "zh-Hant" ? "文件列表" : zh ? "文档列表" : "Document list" });
		const stopLabel = zh ? "立即停止" : "Stop now";
		const queueActions = queueHeading.createDiv({ cls: "semlink-document-queue-actions" });
		const stop = queueActions.createEl("button", {
			cls: "semlink-document-stop semlink-hidden",
			text: stopLabel,
			attr: { type: "button" },
		});
		const tokenUsage = queueActions.createSpan({ cls: "semlink-document-token-usage semlink-hidden" });
		const tokenFormat = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
		const showTokenUsage = (count: number): void => tokenUsage.setText(`${tokenFormat.format(count)} Token${count === 1 ? "" : "s"}`);
		let usageBatch: AbortSignal | undefined;
		const status = queue.createDiv({ cls: "semlink-document-results", attr: { role: "status", "aria-live": "polite" } });
		const showFileName = (label: HTMLElement, name: string): void => {
			label.empty();
			const viewport = label.createSpan({ cls: "semlink-document-file-name" });
			const track = viewport.createSpan({ cls: "semlink-document-file-name-track" });
			const text = track.createSpan({ cls: "semlink-document-file-name-text", text: name });
			const repeat = track.createSpan({
				cls: "semlink-document-file-name-repeat",
				text: name,
				attr: { "aria-hidden": "true" },
			});
			let animation: Animation | undefined;
			viewport.addEventListener("mouseenter", () => {
				const win = viewport.ownerDocument.defaultView;
				if (win?.matchMedia("(prefers-reduced-motion: reduce)").matches || text.scrollWidth <= text.clientWidth) return;
				viewport.addClass("is-scrolling");
				const distance = repeat.getBoundingClientRect().left - text.getBoundingClientRect().left;
				animation = track.animate(
					[{ transform: "translateX(0)" }, { transform: `translateX(-${distance}px)` }],
					{ duration: distance / 0.045, delay: 350, iterations: Infinity },
				);
			});
			viewport.addEventListener("mouseleave", () => {
				animation?.cancel();
				animation = undefined;
				viewport.removeClass("is-scrolling");
			});
		};
		const newStats = () => ({ start: -1, elapsed: -1, requests: [] as number[], tokens: 0, completed: 0, total: 0, estimate: 0, finished: false });
		const activeTime = () => (pausedAt ?? performance.now()) - pausedMs;
		const pending: { stats: ReturnType<typeof newStats>; file: File; row: HTMLElement; label: HTMLElement; actions: HTMLElement; log: (message: string) => void }[] = [];
		let busy = false;
		let controller: AbortController | undefined;
		let pausedAt: number | null = null;
		let pausedMs = 0;
		let pauseGate: Promise<void> | undefined;
		let release: (() => void) | undefined;
		const statusRenderers = new Set<() => void>();
		let fillQueue: (() => void) | undefined;
		const clearPause = (): void => {
			if (pausedAt !== null) pausedMs += performance.now() - pausedAt;
			pausedAt = null;
			pauseGate = undefined;
			release?.();
			release = undefined;
		};
		const waitIfPaused = async (): Promise<void> => {
			while (pauseGate) await pauseGate;
			controller?.signal.throwIfAborted();
		};
		this.releasePausedConversion = () => {
			if (!pauseGate) return;
			controller?.abort();
			clearPause();
		};
		stop.addEventListener("click", () => {
			controller?.abort();
			clearPause();
			stop.disabled = true;
			convertButton.disabled = true;
		});

		const enqueue = (files: File[]): void => {
			if (!files.length) return;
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
				const label = row.createDiv({ cls: "semlink-document-file-label" });
				showFileName(label, file.name);
				label.createSpan({
					cls: "semlink-document-complete-summary",
					text: lang === "zh-Hant" ? "未轉換" : zh ? "未转换" : "Not converted",
				});
				const actions = row.createDiv({ cls: "semlink-document-actions" });
				const stats = newStats();
				const lines: string[] = [];
				let activeLog: Modal | undefined;
				let logContent: HTMLPreElement | undefined;
				const refreshLog = () => {
					if (!logContent?.isConnected) return;
					const selection = logContent.ownerDocument.getSelection();
					if (selection && !selection.isCollapsed &&
						(selection.containsNode(logContent, true) || logContent.contains(selection.anchorNode) ||
							logContent.contains(selection.focusNode))) return;
					const content = lines.filter(Boolean).join("\n");
					if (logContent.textContent === content) return;
					const follow = logContent.scrollHeight - logContent.clientHeight - logContent.scrollTop < 12;
					logContent.setText(content);
					if (follow) logContent.scrollTop = logContent.scrollHeight;
				};
				const fallbacks = new Map<number, string>();
				const log = (message: string) => {
					const match = /^\[(\d+)\/(\d+)\] (.*)/.exec(message);
					if (!match) {
						if (message === (zh ? "开始转换" : "Conversion started")) {
							lines.length = 0;
							fallbacks.clear();
						}
						lines.push(message);
					} else {
						const page = Number(match[1]);
						const event = match[3];
						const text = (cn: string, en: string) => zh ? cn : en;
						let status: string;
						if (event.startsWith("OCR fallback") || event.startsWith("Table fallback")) {
							status = event.startsWith("OCR") ? text("已保留原页图片", "Original page image saved")
								: text("表格已保留为图片", "Table saved as image");
							fallbacks.set(page, status);
						} else if (event === "Page complete") status = fallbacks.get(page) ?? text("已完成", "Done");
						else if (event === "Page empty") status = text("无内容", "Empty");
						else if (event === "Page failed") status = text("转换失败", "Failed");
						else if (event === "Page stopped") status = text("已停止", "Stopped");
						else if (event === "Page started") status = text("处理中", "Processing");
						else if (event.startsWith("Local PDF preparation")) status = text("等待识别", "Ready");
						else if (event.startsWith("OCR [pictures]")) status = text("识别版面中", "Reading layout");
						else if (event.startsWith("OCR [cells]") || event.startsWith("Matched ")) status = text("识别表格中", "Reading table");
						else if (event.startsWith("OCR [text]") || event.startsWith("Recognizing ")) status = text("识别文字中", "Reading text");
						else return;
						const line = `[${page}/${match[2]}] ${status}`;
						if (lines[0] && !lines[0].startsWith("[")) lines.length = 0;
						if (lines[page - 1] === line) return;
						lines[page - 1] = line;
					}
					refreshLog();
				};
				log(zh ? "已加入文档列表" : "Added to document list");
				const logLabel = zh ? "转换日志" : "Conversion log";
				label.setAttribute("role", "button");
				label.tabIndex = 0;
				label.setAttribute("aria-label", `${logLabel} · ${file.name}`);
				label.addEventListener("keydown", event => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						label.click();
					}
				});
				label.addEventListener("click", () => {
					if (activeLog) return;
					const modal = new Modal(this.app);
					activeLog = modal;
					modal.setTitle(logLabel);
					const fileHeader = modal.contentEl.createDiv({ cls: "semlink-log-file-header" });
					fileHeader.createSpan({ text: file.name });
					const percentage = fileHeader.createSpan({ cls: "semlink-log-percent" });
					logContent = modal.contentEl.createEl("pre", {
						cls: "semlink-document-log",
						text: lines.filter(Boolean).join("\n"),
						attr: { tabindex: "0" },
					});
					const footer = modal.contentEl.createDiv({ cls: "semlink-log-stats" });
					const values = (zh ? ["Token 速度", "总 Token 量", "转换耗时", "剩余时间", "请求速度"] :
						["Avg. tokens/s", "Total tokens", "Elapsed", "Remaining", "Request rate"]).map(name => {
						const item = footer.createDiv();
						item.createDiv({ text: name });
						return item.createDiv({ cls: "semlink-log-value" });
					});
					const renderStats = () => {
						const done = stats.elapsed >= 0;
						const recent = stats.requests.filter(time => time > performance.now() - 60_000).length;
						values[4].setText(zh ? `${recent} 次/分` : `${recent} req/min`);
						const seconds = (done ? stats.elapsed : Math.max(0, activeTime() - stats.start)) / 1000;
						const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
						values[0].setText(stats.tokens && seconds ? (stats.tokens / seconds).toFixed(1) + (zh ? " t/s" : "") : "—");
						values[1].setText(stats.tokens ? tokenFormat.format(stats.tokens) : "—");
						const duration = (s: number) => [s / 3600, s / 60 % 60, s % 60].map(pad).join(":");
						values[2].setText(stats.start < 0 ? "—" : duration(seconds));
						const remaining = Math.max(1, Math.ceil(stats.estimate - seconds));
						values[3].setText(stats.finished ? "00:00:00" : !done && stats.completed && stats.completed < stats.total
							? duration(remaining) : "—");
						const progress = stats.total > 0 ? Math.floor(100 * stats.completed / stats.total) : 0;
						const percentText = `${stats.finished ? 100 : progress}%`;
						percentage.setText(stats.total > 0
							? `${stats.completed}/${stats.total}${zh ? "（" : " ("}${percentText}${zh ? "）" : ")"}`
							: percentText);
					};
					renderStats();
					const timer = window.setInterval(renderStats, 1000);
					const logDocument = logContent.ownerDocument;
					logDocument.addEventListener("selectionchange", refreshLog);
					modal.onClose = () => {
						window.clearInterval(timer);
						logDocument.removeEventListener("selectionchange", refreshLog);
						activeLog = undefined;
						logContent = undefined;
					};
					modal.open();
					logContent.scrollTop = logContent.scrollHeight;
				});
				const entry = { file, row, label, actions, log, stats };
				pending.push(entry);
				const remove = actions.createEl("button", {
					cls: "clickable-icon semlink-document-remove",
					attr: { type: "button", "aria-label": `${t("remove")}: ${file.name}` },
				});
				remove.disabled = busy;
				setIcon(remove, "trash-2");
				remove.addEventListener("click", () => {
					const index = pending.indexOf(entry);
					if (index !== -1) pending.splice(index, 1);
					row.remove();
					queue.hidden = !status.querySelector(".semlink-document-result");
					convertButton.disabled = pending.length === 0;
				});
			}
			if (!busy) convertButton.disabled = pending.length === 0;
			else fillQueue?.();
		};

		const convertPending = async (): Promise<void> => {
			if (busy || !pending.length) return;
			busy = true;
			controller = new AbortController();
			const { signal } = controller;
			usageBatch = signal;
			let usedTokens = 0;
			showTokenUsage(usedTokens);
			tokenUsage.removeClass("semlink-hidden");
			stop.disabled = false;
			stop.removeClass("semlink-hidden");
			const interruptible = <T>(work: Promise<T>): Promise<T> => {
				let abort: () => void;
				const stopped = new Promise<never>((_, reject) => {
					abort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("Cancelled", "AbortError"));
					if (signal.aborted) abort();
					else signal.addEventListener("abort", abort, { once: true });
				});
				return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", abort));
			};
			pausedMs = 0;
			buttonLabel.setText(pauseLabel);
			collapseOptions();
			status.setAttribute("aria-busy", "true");
			const removeButtons = status.querySelectorAll<HTMLButtonElement>(".semlink-document-remove");
			removeButtons.forEach(button => { button.disabled = true; });
			const options = readOptions();
			const useLocalOcr = options.ocrProvider === LOCAL_OCR_PROVIDER;
			let localOcr: ReturnType<typeof createLocalDocumentOcr> | undefined;
			try {
				validateDocumentOptions(options);
				const destination = documentFolder(options.outputFolder);
				await ensureDocumentFolder(this.app.vault, destination);
				const prefix = destination ? `${destination}/` : "";
				const waitForOcrSlot = useLocalOcr ? undefined : documentOcrWaiter(options, () => plugin.licenseManager.isPro());

				const reservedPaths = new Set<string>();
				const parallelFiles = Math.min(options.parallelFiles, maxParallelFiles(plugin.licenseManager.isPro()));
				const batch = runDocumentQueue(pending, parallelFiles, signal, async entry => {
					await waitIfPaused();
					const { file, row, label, actions, log, stats } = entry;
					Object.assign(stats, newStats(), { start: activeTime() });
					const ocr = useLocalOcr ? undefined : createDocumentOcr(options, plugin.settings.providers, count => {
						if (stats.elapsed >= 0) return;
						stats.tokens += count;
						usedTokens += count;
						if (usageBatch === signal) showTokenUsage(usedTokens);
					}, () => {
						const now = performance.now();
						stats.requests = stats.requests.filter(time => time > now - 60_000);
						stats.requests.push(now);
					});

					log(zh ? "开始转换" : "Conversion started");
					const converting = zh ? "正在转换…" : "Converting…";
					const isPdf = /\.pdf$/i.test(file.name);
					let totalPages = 0;
					let characters: number | undefined;
					let pdfStartedAt = 0;
					let imageOnlyPdf = false;
					showFileName(label, file.name);
					const conversionStatus = label.createSpan({ cls: "semlink-document-converting", text: converting });
					const progress = label.createEl("progress", {
						cls: "semlink-document-progress",
						attr: { "aria-label": `${file.name} · ${converting}` },
					});
					const chunks: string[] = [];
					const separator = isPdf && options.hidePdfPageNumbers ? "\n\n" : "\n\n---\n\n";
					const base = file.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_") || "document";
					let path = `${prefix}${base}.md`;
					for (let n = 1; reservedPaths.has(path.toLowerCase()) || this.app.vault.getAbstractFileByPath(path); n++) {
						path = `${prefix}${base} (${n}).md`;
					}
					reservedPaths.add(path.toLowerCase());
					const { vault, workspace } = this.app;
					let output: Promise<TFile> | undefined;
					let writtenChunks = 0;
					let previewWrites = Promise.resolve();
					const flushPreview = async (): Promise<void> => {
						const note = await output;
						if (!note || writtenChunks === chunks.length) return;
						const end = chunks.length;
						const next = chunks.slice(writtenChunks, end).join(separator);
						await vault.append(note, (writtenChunks ? separator.slice(1) : "") + next + "\n");
						writtenChunks = end;
					};
					const createOutput = (markdown: string): Promise<TFile> => {
						const creation = vault.create(path, markdown).catch((error: unknown) => {
							output = undefined;
							throw error;
						});
						output = creation;
						return creation;
					};
					const appendMarkdown = (chunk: string): void => {
						chunks.push(chunk.replace(/\r\n/g, "\n").trim());
						if (!output) return;
						// Preview writes may fail independently of PDF/OCR processing.
						previewWrites = previewWrites.then(flushPreview).catch(() => {});
					};
					actions.querySelector(".semlink-document-view")?.remove();
					const viewLabel = zh ? "查看" : "View";
					const view = actions.createEl("button", {
						cls: "clickable-icon semlink-document-view",
						attr: { type: "button", "aria-label": `${viewLabel}: ${file.name}` },
					});
					actions.prepend(view);
					setIcon(view, "eye");
					view.addEventListener("click", () => {
						const openOutput = async (): Promise<void> => {
							if (!output) {
								writtenChunks = chunks.length;
								const initial = writtenChunks ? chunks.join(separator) + "\n" : "";
								await createOutput(initial);
							}
							const note = await output;
							if (!note) return;
							const existing = workspace.getLeavesOfType("markdown").find(({ view }) =>
								view instanceof MarkdownView && view.file === note);
							if (existing) {
								workspace.setActiveLeaf(existing, { focus: true });
							} else {
								await workspace.getLeaf("tab").openFile(note, { active: true, state: { mode: "preview" } });
							}
						};
						void openOutput().catch((error: unknown) => {
							new Notice(error instanceof Error ? error.message : String(error));
						});
					});
					let pageCount = "";
					let countTemplate = "";
					let estimate = "";
					let stageLabel = "";
					const renderCurrentStatus = () => {
						const state = pausedAt === null ? converting : pausedLabel;
						conversionStatus.setText(state);
						if (pageCount) {
							conversionStatus.append(" ");
							const counter = conversionStatus.createSpan({ cls: "semlink-queue-page-count" });
							counter.createSpan({ text: countTemplate, attr: { "aria-hidden": "true" } });
							counter.createSpan({ text: pageCount });
						}
						if (estimate) conversionStatus.append(` · ${estimate}`);
						if (pausedAt === null && stageLabel) conversionStatus.append(` · ${stageLabel}`);
					};
					statusRenderers.add(renderCurrentStatus);
					try {
						const { convertDocument } = await import("./document-converter");
						await waitIfPaused();
						const data = await interruptible(file.arrayBuffer());
						await waitIfPaused();
						if (isPdf && useLocalOcr) {
							const ownerWindow = contentEl.ownerDocument.defaultView;
							if (!ownerWindow) throw new Error("Local OCR needs an active Obsidian window.");
							const { createLocalDocumentOcr } = await import("./document-ocr-local");
							localOcr ??= createLocalDocumentOcr(vault, signal, ownerWindow);
							stageLabel = zh ? "正在准备本地 OCR" : "Preparing local OCR";
							renderCurrentStatus();
							log(stageLabel);
							await interruptible(localOcr.prepare());
						}
						const recognize = isPdf && useLocalOcr ? localOcr?.recognize : ocr;
						const markdown = await convertDocument(file.name, data, {
							ocr: recognize ? (image, pass, count) => interruptible(recognize(image, pass, count)) : undefined,
							ocrConcurrency: useLocalOcr ? Math.min(2, localOcr?.concurrency ?? 1) : undefined,
							localBlockConcurrency: useLocalOcr ? localOcr?.concurrency : undefined,
							rebuildPdfTextTables: useLocalOcr,
							filterPageHeader: options.filterPageHeader,
							filterPageFooter: options.filterPageFooter,
							hidePdfPageNumbers: options.hidePdfPageNumbers,
							signal,
							waitIfPaused,
							waitForOcrSlot: waitForOcrSlot ? () => interruptible(waitForOcrSlot(waitIfPaused, signal)) : undefined,
							onMarkdownChunk: appendMarkdown,
							onCharacterCount: count => { characters = count; },
							onOcrLog: log,
							onPdfImageOnly: () => { imageOnlyPdf = true; },
							image: async (data, type) => {
								await waitIfPaused();
								return saveDocumentImage(this.app.vault, options, path, data, type);
							},
							onProgress: (completed, total) => {
								stats.completed = completed;
								stats.estimate = completed ? (activeTime() - stats.start) * total / completed / 1000 : 0;
								stats.total = total;
								totalPages = total;
								if (!isPdf && completed) log(`[${completed}/${total}] Page complete`);
								progress.max = total;
								progress.value = completed;
								if (isPdf) {
									stageLabel = "";
									const now = performance.now() - pausedMs;
									if (completed === 0) pdfStartedAt = now;
									const unit = lang === "zh-Hant" ? "頁" : zh ? "页" : total === 1 ? " page" : " pages";
									pageCount = `${completed}/${total}${unit}`;
									countTemplate = `${total}/${total}${unit}`;
									estimate = "";
									if (completed > 0 && completed < total) {
										const seconds = Math.max(1, Math.ceil((now - pdfStartedAt) * (total - completed) / (completed * 1000)));
										const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
											.map(value => String(value).padStart(2, "0")).join(":");
										const left = t("guideEta").replace("{dur}", duration);
										estimate = lang === "zh-Hant" ? `預計${left}` : zh ? `预计${left}` : `~${left}`;
									}
									renderCurrentStatus();
									progress.setAttribute("aria-valuetext", [pageCount, estimate].filter(Boolean).join(" · "));
								}
							},
						});
						await waitIfPaused();
						await previewWrites;
						let saved = await output?.catch(() => undefined);
						if (saved && vault.getAbstractFileByPath(saved.path) === saved) {
							if (chunks.length) await flushPreview();
							else await vault.append(saved, markdown);
						} else {
							saved = await createOutput(markdown);
						}
						chunks.length = 0;
						writtenChunks = 0;
						progress.remove();
						if (characters !== undefined || totalPages > 0) {
							const count = characters ?? totalPages;
							const unit = characters !== undefined ? "字" : lang === "zh-Hant" ? "頁" : "页";
							const english = characters !== undefined ? "character" : isPdf ? "page" : "slide";
							const summary = zh ? `共 ${count} ${unit}`
								: `${count} ${english}${count === 1 ? "" : "s"}`;
							conversionStatus.classList.replace("semlink-document-converting", "semlink-document-complete-summary");
							conversionStatus.setText(summary);
						} else conversionStatus.remove();
						log(zh ? "已保存 Markdown" : "Markdown saved");
						if (imageOnlyPdf) {
							const warning = lang === "zh-Hant" ? "僅匯出圖片。此 PDF 無文字層，請在上方 OCR 設定模型後重新轉換。"
								: zh ? "仅导出图片。此 PDF 无文字层，请在上方 OCR 配置模型后重新转换。"
								: "Images only. This PDF has no text layer. Configure OCR and convert it again.";
							label.createSpan({ cls: "semlink-document-complete-summary", text: warning });
							log(warning);
						}
						stats.finished = true;
						row.addClass("is-complete");
						view.setAttribute("aria-label", `${viewLabel}: ${saved.name}`);
					} catch (error) {
						while (pauseGate) await pauseGate;
						showFileName(label, file.name);
						if (!chunks.length && !output) view.remove();
						log(signal.aborted ? (zh ? "已停止" : "Stopped") : String(error));
						if (signal.aborted) {
							label.createSpan({ cls: "semlink-document-complete-summary", text: zh ? "已停止" : "Stopped" });
							throw error;
						}
						label.createSpan({
							cls: "semlink-document-error",
							text: error instanceof Error ? error.message : String(error),
						});
					} finally {
						stats.elapsed = activeTime() - stats.start;
						statusRenderers.delete(renderCurrentStatus);
					}
				});
				fillQueue = batch.fill;
				await batch.done;
			} catch (error) {
				if (!signal.aborted) status.createDiv({ cls: "semlink-document-result is-error", text: error instanceof Error ? error.message : String(error) });
			} finally {
				fillQueue = undefined;
				localOcr?.close();
				busy = false;
				controller = undefined;
				stop.addClass("semlink-hidden");
				clearPause();
				queue.removeClass("is-paused");
				buttonLabel.setText(convertLabel);
				convertButton.disabled = pending.length === 0;
				status.removeAttribute("aria-busy");
				status.querySelectorAll<HTMLButtonElement>(".semlink-document-remove")
					.forEach(button => { button.disabled = false; });
			}
		};

		convertButton.addEventListener("click", () => {
			if (!busy) {
				void convertPending();
				return;
			}
			const pausing = !pauseGate;
			if (pausing) {
				pausedAt = performance.now();
				pauseGate = new Promise(resolve => { release = resolve; });
			} else clearPause();
			queue.toggleClass("is-paused", pausing);
			buttonLabel.setText(pausing ? resumeLabel : pauseLabel);
			for (const render of statusRenderers) render();
		});
		dropzone.addEventListener("click", () => input.click());
		input.addEventListener("change", () => {
			enqueue(Array.from(input.files ?? []));
			input.value = "";
		});
		let dragDepth = 0;
		dropzone.addEventListener("dragenter", e => {
			e.preventDefault(); e.stopPropagation();
			dragDepth++;
			dropzone.addClass("is-dragover");
		});
		dropzone.addEventListener("dragover", e => {
			e.preventDefault(); e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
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
