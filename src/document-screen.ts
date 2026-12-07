import { App, MarkdownView, Notice, setIcon, type TFile } from "obsidian";
import { getLang, t } from "./i18n";
import { DEFAULT_DOCUMENT_OPTIONS, renderDocumentOptions } from "./document-options";
import { renderDocumentOcrSetup } from "./document-ocr-setup";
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
	const lang = getLang();
	if (lang === "zh-Hant") return "文件轉換";
	return lang === "zh" ? "文档转换" : "Converter";
}

/** Embedded in the view, sharing the usage page's navigation and layout. */
export class DocumentScreen {
	private acceptDrop?: (event: DragEvent) => boolean;
	private ocrSetup?: HTMLElement;
	private releasePausedConversion?: () => void;

	attach(parent: HTMLElement, onOcrSetupChange: (open: boolean) => void): void {
		parent.appendChild(this.contentEl);
		this.onOcrSetupChange = onOcrSetupChange;
		onOcrSetupChange(!!this.ocrSetup);
	}

	dispose(): void {
		this.releasePausedConversion?.();
		this.acceptDrop = undefined;
	}

	closeOcrSetup(): boolean {
		if (!this.ocrSetup) return false;
		this.ocrSetup.remove();
		this.ocrSetup = undefined;
		this.contentEl.removeClass("is-ocr-setup");
		this.onOcrSetupChange?.(false);
		return true;
	}

	handleDrop(event: DragEvent): boolean {
		return this.acceptDrop?.(event) ?? false;
	}

	constructor(
		private app: App,
		private contentEl: HTMLElement,
		private plugin: { settings: SmartVaultSettings; saveSettings(): Promise<void> },
		private onOcrSetupChange?: (open: boolean) => void,
	) {
		this.render();
	}

	private render(): void {
		const lang = getLang();
		const zh = lang.startsWith("zh");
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
		const settingsPanel = renderDocumentOptions(this.app, contentEl, readOptions(), plugin.settings.providers, async changes => {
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
		}, apply => {
			if (this.ocrSetup) return;
			const setup = contentEl.createDiv({ cls: "semlink-ocr-setup" });
			this.ocrSetup = setup;
			contentEl.addClass("is-ocr-setup");
			this.onOcrSetupChange?.(true);
			renderDocumentOcrSetup(setup, readOptions(), plugin.settings.providers, async selection => {
				await apply(selection);
				if (this.ocrSetup === setup) this.closeOcrSetup();
			});
		}, zh);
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
		const pending: { file: File; row: HTMLElement; label: HTMLElement; actions: HTMLElement }[] = [];
		let busy = false;
		let controller: AbortController | undefined;
		let pausedAt: number | null = null;
		let pausedMs = 0;
		let pauseGate: Promise<void> | undefined;
		let release: (() => void) | undefined;
		let renderCurrentStatus: (() => void) | undefined;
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
				const actions = row.createDiv({ cls: "semlink-document-actions" });
				const entry = { file, row, label, actions };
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
					abort = () => reject(signal.reason);
					if (signal.aborted) abort();
					else signal.addEventListener("abort", abort, { once: true });
				});
				return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", abort));
			};
			pausedMs = 0;
			buttonLabel.setText(pauseLabel);
			settingsPanel.open = false;
			status.setAttribute("aria-busy", "true");
			const removeButtons = status.querySelectorAll<HTMLButtonElement>(".semlink-document-remove");
			removeButtons.forEach(button => { button.disabled = true; });
			const options = readOptions();
			try {
				validateDocumentOptions(options);
				const destination = documentFolder(options.outputFolder);
				await ensureDocumentFolder(this.app.vault, destination);
				const prefix = destination ? `${destination}/` : "";
				const ocr = createDocumentOcr(options, plugin.settings.providers, count => {
					usedTokens += count;
					if (usageBatch === signal) showTokenUsage(usedTokens);
				});

				while (pending.length) {
					await waitIfPaused();
					const { file, row, label, actions } = pending[0];
					const converting = zh ? "正在转换…" : "Converting…";
					const isPdf = /\.pdf$/i.test(file.name);
					let pdfStartedAt = 0;
					showFileName(label, file.name);
					const conversionStatus = label.createSpan({ cls: "semlink-document-converting", text: converting });
					const progress = label.createEl("progress", {
						cls: "semlink-document-progress",
						attr: { "aria-label": `${file.name} · ${converting}` },
					});
					const chunks: string[] = [];
					const separator = "\n\n---\n\n";
					const base = file.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_") || "document";
					let path = `${prefix}${base}.md`;
					for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${prefix}${base} (${n}).md`;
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
								await workspace.revealLeaf(existing);
								workspace.setActiveLeaf(existing, { focus: true });
							} else {
								await workspace.getLeaf("tab").openFile(note, { active: true, state: { mode: "preview" } });
							}
						};
						void openOutput().catch((error: unknown) => {
							new Notice(error instanceof Error ? error.message : String(error));
						});
					});
					let detail = "";
					let stageLabel = "";
					renderCurrentStatus = () => {
						const state = pausedAt === null ? converting : pausedLabel;
						conversionStatus.setText([detail ? `${state} ${detail}` : state, pausedAt === null ? stageLabel : ""].filter(Boolean).join(" · "));
					};
					try {
						const { convertDocument } = await import("./document-converter");
						await waitIfPaused();
						const data = await interruptible(file.arrayBuffer());
						await waitIfPaused();
						const markdown = await convertDocument(file.name, data, {
							ocr: ocr ? image => interruptible(ocr(image)) : undefined,
							waitIfPaused,
							onMarkdownChunk: appendMarkdown,
							onPdfExtractingImages: () => {
								stageLabel = lang === "zh-Hant" ? "正在擷取圖片" : zh ? "正在提取图片" : "Extracting images";
								renderCurrentStatus?.();
							},
							image: async (data, type) => {
								await waitIfPaused();
								return saveDocumentImage(this.app.vault, options, path, data, type);
							},
							onProgress: (completed, total) => {
								progress.max = total;
								progress.value = completed;
								if (isPdf) {
									stageLabel = "";
									const now = performance.now() - pausedMs;
									if (completed === 0) pdfStartedAt = now;
									const unit = lang === "zh-Hant" ? "頁" : zh ? "页" : total === 1 ? " page" : " pages";
									detail = `${completed}/${total}${unit}`;
									if (completed > 0 && completed < total) {
										const seconds = Math.max(1, Math.ceil((now - pdfStartedAt) * (total - completed) / (completed * 1000)));
										const hours = String(Math.floor(seconds / 3600));
										const minutes = String(Math.floor(seconds / 60) % 60);
										const secondPart = String(seconds % 60);
										const secondsLabel = t("guideDurSec").replace("{s}", secondPart);
										const duration = seconds >= 3600
											? `${t("guideDurHourMin").replace("{h}", hours).replace("{m}", minutes)} ${secondsLabel}`
											: seconds >= 60 ? t("guideDurMinSec").replace("{m}", minutes).replace("{s}", secondPart) : secondsLabel;
										const left = t("guideEta").replace("{dur}", duration);
										const estimate = lang === "zh-Hant" ? `預計${left}` : zh ? `预计${left}` : `~${left}`;
										detail += ` · ${estimate}`;
									}
									renderCurrentStatus?.();
									progress.setAttribute("aria-valuetext", detail);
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
						row.addClass("is-complete");
						view.setAttribute("aria-label", `${viewLabel}: ${saved.name}`);
					} catch (error) {
						while (pauseGate) await pauseGate;
						showFileName(label, file.name);
						if (!chunks.length && !output) view.remove();
						if (signal.aborted) break;
						label.createSpan({
							cls: "semlink-document-error",
							text: error instanceof Error ? error.message : String(error),
						});
					} finally { renderCurrentStatus = undefined; }
					pending.shift();
				}
			} catch (error) {
				if (!signal.aborted) status.createDiv({ cls: "semlink-document-result is-error", text: error instanceof Error ? error.message : String(error) });
			} finally {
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
			renderCurrentStatus?.();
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
