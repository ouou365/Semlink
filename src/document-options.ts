import { providerLabel } from "./provider-display";
import { FuzzySuggestModal, Menu, Notice, setIcon, Setting, TFolder, type App } from "obsidian";
import { getLang, t } from "./i18n";
import type { ModelProvider } from "./types";

export interface DocumentOptions {
	outputFolder: string;
	imageMode: "base64" | "attachments" | "oss";
	attachmentFolder: string;
	ossBucket: string;
	ossRegion: string;
	ossKeyId: string;
	ossKeySecret: string;
	ossReadBase: string;
	ocrProvider: string;
	ocrModel: string;
	ocrChoices?: { ocrProvider: string; ocrModel: string }[];
	parallelFiles: number;
	ocrRequestsPerMinute: number;
	filterPageHeader: boolean;
	filterPageFooter: boolean;
	hidePdfPageNumbers: boolean;
}

const MAX_PARALLEL_FILES = 10;
export function maxParallelFiles(pro: boolean): number {
	return pro ? MAX_PARALLEL_FILES : 3;
}

const FREE_OCR_RPM = 10;
export function maxDocumentOcrRate(pro: boolean): number {
	return pro ? 20 : FREE_OCR_RPM;
}
export const LOCAL_OCR_PROVIDER = "semlink-local-paddle";
export const LOCAL_OCR_MODEL = "PP-OCRv6 small";
export function localOcrLabel(lang: string): string {
	return lang === "zh-Hant" ? "本機 PaddleOCR" : lang === "zh" ? "本地 PaddleOCR" : "Local PaddleOCR";
}

export const DEFAULT_DOCUMENT_OPTIONS: DocumentOptions = {
	outputFolder: "Converted documents",
	imageMode: "attachments",
	attachmentFolder: "Converted documents/attachments",
	ossBucket: "",
	ossRegion: "",
	ossKeyId: "",
	ossKeySecret: "",
	ossReadBase: "",
	ocrProvider: LOCAL_OCR_PROVIDER,
	ocrModel: LOCAL_OCR_MODEL,
	parallelFiles: 2,
	ocrRequestsPerMinute: FREE_OCR_RPM,
	filterPageHeader: true,
	filterPageFooter: false,
	hidePdfPageNumbers: false,
};

export type PdfMarginOptions = Pick<DocumentOptions, "filterPageHeader" | "filterPageFooter">;

export function shouldFilterPdfMargin(options: Partial<PdfMarginOptions>, category: string): boolean {
	if (category === "Page-header") return options.filterPageHeader ?? DEFAULT_DOCUMENT_OPTIONS.filterPageHeader;
	if (category === "Page-footer") return options.filterPageFooter ?? DEFAULT_DOCUMENT_OPTIONS.filterPageFooter;
	return false;
}

export class OcrResponseFormatError extends Error {}

export function readDocumentOptions(saved?: Partial<DocumentOptions> & { ocrEnabled?: boolean }): DocumentOptions {
	const { ocrEnabled, ...stored } = saved ?? {};
	const { ocrProvider, ocrModel } = stored;
	if (ocrProvider && ocrProvider !== LOCAL_OCR_PROVIDER && ocrModel &&
		!stored.ocrChoices?.some(item => item.ocrProvider === ocrProvider && item.ocrModel === ocrModel)) {
		stored.ocrChoices = [...(stored.ocrChoices ?? []), { ocrProvider, ocrModel }];
	}
	return {
		...DEFAULT_DOCUMENT_OPTIONS,
		...stored,
		imageMode: stored.imageMode === "base64" ? "base64" : DEFAULT_DOCUMENT_OPTIONS.imageMode,
		parallelFiles: Number.isSafeInteger(stored.parallelFiles)
			? Math.min(MAX_PARALLEL_FILES, Math.max(1, stored.parallelFiles!)) : DEFAULT_DOCUMENT_OPTIONS.parallelFiles,
		ocrRequestsPerMinute: Number.isSafeInteger(stored.ocrRequestsPerMinute) && (stored.ocrRequestsPerMinute ?? 0) > 0
			? stored.ocrRequestsPerMinute! : DEFAULT_DOCUMENT_OPTIONS.ocrRequestsPerMinute,
		...(ocrEnabled === false ? { ocrProvider: "", ocrModel: "" } : {}),
	};
}

class DocumentFolderPicker extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private paths: string[],
		private rootLabel: string,
		private choose: (path: string) => void,
	) {
		super(app);
	}

	getItems(): string[] { return this.paths; }
	getItemText(path: string): string { return path || this.rootLabel; }
	onChooseItem(path: string): void { this.choose(path); }
}

export function renderDocumentOptions(
	app: App,
	host: HTMLElement,
	section: "conversion" | "ocr",
	current: DocumentOptions,
	providers: readonly ModelProvider[],
	isPro: () => boolean,
	save: (changes: Partial<DocumentOptions>) => Promise<void>,
	openOcrSetup: () => void,
	openUpgrade: () => void,
	openKey: (provider: ModelProvider, model: string) => void,
	zh: boolean,
): void {
	const body = host.createDiv({ cls: "semlink-document-options-body" });
	const draft = { ...current };
	const commit = async <K extends keyof DocumentOptions>(
		key: K, value: DocumentOptions[K], update: () => void,
	): Promise<void> => {
		const previous = draft[key];
		if (previous === value) return;
		draft[key] = value;
		update();
		try {
			await save({ [key]: value });
		} catch (error) {
			if (draft[key] === value) {
				draft[key] = previous;
				update();
			}
			new Notice(error instanceof Error ? error.message : String(error));
		}
	};
	const setupRow = (name: string, parent = body) => {
		const row = parent.createDiv({ cls: "semlink-row" });
		const label = row.createDiv({ cls: "semlink-row-label" });
		const title = label.createDiv({ cls: "semlink-row-title", text: name });
		title.id = "semlink-option-" + crypto.randomUUID();
		const value = label.createDiv({ cls: "semlink-row-desc" });
		const button = row.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			cls: "semlink-document-setup-button",
			text: t("ragSetup"),
			attr: { type: "button", "aria-describedby": title.id },
		});
		return { row, value, button };
	};

	const folderField = (key: "outputFolder" | "attachmentFolder", name: string): HTMLElement => {
		const rootLabel = zh ? "知识库根目录" : "Vault root";
		const { row, value, button } = setupRow(name);
		const update = () => {
			const path = draft[key] || rootLabel;
			value.setText(path);
		};
		update();
		button.addEventListener("click", () => {
			const paths = new Set([draft[key], DEFAULT_DOCUMENT_OPTIONS[key]]);
			for (const file of app.vault.getAllLoadedFiles()) {
				if (file instanceof TFolder && !file.isRoot()) paths.add(file.path);
			}
			paths.delete("");
			const picker = new DocumentFolderPicker(app, ["", ...[...paths].sort((a, b) => a.localeCompare(b))], rootLabel,
				path => { void commit(key, path, update); });
			picker.setPlaceholder(zh ? "搜索文件夹…" : "Search folders…");
			picker.open();
		});
		return row;
	};

	if (section === "conversion") {
		folderField("outputFolder", zh ? "Markdown 目录" : "Markdown folder");
		const storageLabels: Record<Exclude<DocumentOptions["imageMode"], "oss">, string> = {
			base64: zh ? "Base64 内嵌" : "Embed Base64",
			attachments: zh ? "附件文件夹" : "Attachment folder",
		};
		const storage = setupRow(zh ? "图片保存方式" : "Image storage");
		const attachments = folderField("attachmentFolder", zh ? "附件文件夹" : "Attachment folder");
		const updateImageFields = () => {
			storage.value.setText(storageLabels[draft.imageMode === "base64" ? "base64" : "attachments"]);
			attachments.hidden = draft.imageMode !== "attachments";
		};
		updateImageFields();
		storage.button.addEventListener("click", () => {
			const menu = new Menu().setUseNativeMenu(false);
			for (const mode of ["attachments", "base64"] as const) {
				menu.addItem(item => {
					item.setTitle(storageLabels[mode]).setChecked(draft.imageMode === mode)
						.onClick(() => { void commit("imageMode", mode, updateImageFields); });
				});
			}
			const rect = storage.button.getBoundingClientRect();
			menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, storage.button.ownerDocument);
		});
		const parallelLabel = zh ? "并行文件数量" : "Parallel files";
		new Setting(body).setClass("semlink-document-option-row").setName(parallelLabel).addDropdown(select => {
			select.selectEl.setAttribute("aria-label", parallelLabel);
			const limit = () => maxParallelFiles(isPro());
			for (let i = 1; i <= MAX_PARALLEL_FILES; i++) {
				select.addOption(String(i), String(i));
			}
			const refresh = () => { select.setValue(String(Math.min(draft.parallelFiles, limit()))); };
			refresh();
			select.onChange(value => {
				if (Number(value) > limit()) {
					refresh();
					openUpgrade();
					return;
				}
				void commit("parallelFiles", Number(value), refresh);
			});
		});
		const pdfLabel = zh ? "PDF 处理" : "PDF processing";
		const pdfGroup = body.createDiv({
			cls: "semlink-document-pdf-group",
			attr: { role: "group" },
		});
		const heading = pdfGroup.createEl("h3", { text: pdfLabel });
		heading.id = "semlink-pdf-" + crypto.randomUUID();
		pdfGroup.setAttribute("aria-labelledby", heading.id);
		const pdfOptions = [
			["filterPageHeader", zh ? "过滤页眉" : "Filter page headers"],
			["filterPageFooter", zh ? "过滤页脚" : "Filter page footers"],
			["hidePdfPageNumbers", zh ? "隐藏 PDF 页码" : "Hide PDF page numbers"],
		] as const;
		for (const [key, label] of pdfOptions) {
			new Setting(pdfGroup).setClass("semlink-document-option-row").setName(label).addToggle(toggle => {
				toggle.setValue(draft[key]).onChange(value => {
					void commit(key, value, () => { toggle.setValue(draft[key]); });
				});
			});
		}
		return;
	}

	const group = "ocr-" + crypto.randomUUID();
	const choices = [
		{ ocrProvider: LOCAL_OCR_PROVIDER, ocrModel: LOCAL_OCR_MODEL },
		...(draft.ocrChoices ?? []).filter(item => providers.some(p => p.id === item.ocrProvider && !p.disabled)),
	];
	const radios = choices.map(choice => {
		const local = choice.ocrProvider === LOCAL_OCR_PROVIDER;
		const provider = providers.find(p => p.id === choice.ocrProvider);
		const row = body.createDiv({ cls: "semlink-row semlink-ocr-pick" });
		const pick = row.createDiv({ cls: "semlink-ocr-pick-label" });
		setIcon(pick.createSpan({ cls: "semlink-ocr-mode-icon", attr: { "aria-hidden": "true" } }), local ? "monitor" : "cloud");
		const label = pick.createDiv({ cls: "semlink-row-label" });
		label.createDiv({ cls: "semlink-row-title", text: local ? "PaddleOCR" : choice.ocrModel });
		const desc = label.createDiv({ cls: "semlink-row-desc", text: local ? (zh ? "本地" : "Local") : providerLabel(provider?.name ?? choice.ocrProvider) });
		const radio = row.createEl("input", { attr: { type: "radio", name: group } });
		setIcon(row.createSpan({ cls: "semlink-ocr-check", attr: { "aria-hidden": "true" } }), "check");
		radio.id = group + "-" + choices.indexOf(choice);
		radio.setAttribute("aria-label", local ? "PaddleOCR" : choice.ocrModel + " · " + providerLabel(provider?.name ?? choice.ocrProvider));
		pick.onclick = event => { if (!(event.target as Element).closest("button")) radio.click(); };
		if (!local && provider && !provider.noAuth) {
			const key = desc.createEl("button", { cls: "semlink-ocr-key", text: zh ? "配置 Key" : "Configure key", attr: { type: "button" } });
			desc.prepend(key);
			key.onclick = () => openKey(provider, choice.ocrModel);
		}
		const remove = local ? null : row.createEl("button", { cls: "semlink-ocr-remove", attr: { type: "button" } });
		if (remove) {
			setIcon(remove, "trash-2");
			remove.createSpan({ cls: "semlink-ocr-remove-text", text: (zh ? "移除远程模型 " : "Remove remote model ") + choice.ocrModel });
			row.insertBefore(remove, radio);
			remove.onclick = () => {
				const ocrChoices = (draft.ocrChoices ?? []).filter(item =>
					item.ocrProvider !== choice.ocrProvider || item.ocrModel !== choice.ocrModel);
				void persistChoice({ ocrChoices, ...(radio.checked ? choices[0] : {}) }, row);
			};
		}
		row.onclick = event => {
			if (event.target === row || (event.target as Element).closest(".semlink-ocr-check")) radio.click();
		};
		radio.onchange = () => { if (radio.checked) void persistChoice(choice); };
		return { radio, choice, remove };
	});
	const persistChoice = async (changes: Partial<DocumentOptions>, removed?: HTMLElement) => {
		if (setup.disabled) return;
		setup.disabled = true;
		for (const item of radios) {
			item.radio.disabled = true;
			if (item.remove) item.remove.disabled = true;
		}
		try {
			await save(changes);
			Object.assign(draft, changes);
			removed?.remove();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		} finally {
			setup.disabled = false;
			updateOcr();
		}
	};
	const rateRow = body.createDiv({ cls: "semlink-document-remote" });
	const rateLabel = zh ? "每分钟请求数" : "Requests per minute";
	const rateSetting = new Setting(rateRow).setClass("semlink-document-option-row").setName(rateLabel);
	const maxRate = () => maxDocumentOcrRate(isPro());
	if (!isPro()) rateSetting.setDesc(zh ? "超过 10 次/分需购买 Pro，最高 20 次/分。" : "Pro unlocks 11–20 requests per minute.");
	let refreshRate = () => {};
	rateSetting.addText(input => {
		const field = input.inputEl;
		const stepper = rateSetting.controlEl.createDiv({ cls: "semlink-document-rate-stepper" });
		stepper.appendChild(field);
		const buttons = stepper.createDiv({ cls: "semlink-document-rate-arrows" });
		const arrow = (icon: string, text: string) => {
			const button = buttons.createEl("button", { attr: { type: "button" } });
			setIcon(button, icon);
			const label = buttons.createSpan({ text });
			label.hidden = true;
			label.id = "semlink-step-" + crypto.randomUUID();
			button.setAttribute("aria-labelledby", label.id);
			return button;
		};
		const increase = arrow("chevron-up", zh ? "增加请求数" : "Increase request limit");
		const decrease = arrow("chevron-down", zh ? "减少请求数" : "Decrease request limit");
		field.type = "number";
		field.min = "1";
		field.step = "1";
		rateSetting.nameEl.id = "semlink-rate-" + crypto.randomUUID();
		field.setAttribute("aria-labelledby", rateSetting.nameEl.id);
		refreshRate = () => {
			const max = maxRate();
			const value = Math.min(draft.ocrRequestsPerMinute, max);
			field.max = String(max);
			input.setValue(String(value));
			increase.disabled = isPro() && value >= max;
			decrease.disabled = value <= 1;
		};
		const step = (delta: number) => {
			const value = Math.min(draft.ocrRequestsPerMinute, maxRate());
			void commit("ocrRequestsPerMinute", Math.max(1, Math.min(value + delta, maxRate())), refreshRate);
		};
		increase.addEventListener("click", () => {
			if (!isPro() && draft.ocrRequestsPerMinute >= maxRate()) {
				openUpgrade();
				return;
			}
			step(1);
		});
		decrease.addEventListener("click", () => step(-1));
		field.addEventListener("change", () => {
			const rate = field.valueAsNumber;
			if (!Number.isSafeInteger(rate) || rate < 1) {
				refreshRate();
				return;
			}
			void commit("ocrRequestsPerMinute", Math.min(rate, maxRate()), refreshRate);
			refreshRate();
		});
		field.addEventListener("keydown", event => {
			if (event.key === "Enter" && !event.isComposing) field.blur();
		});
	});
	const setup = body.createEl("button", { cls: "semlink-ocr-add", text: zh ? "＋ 添加远程模型" : "+ Add remote model", attr: { type: "button" } });
	setup.addEventListener("click", openOcrSetup);
	const updateOcr = () => {
		for (const { radio, choice, remove } of radios) {
			if (remove) remove.disabled = false;
			radio.disabled = false;
			radio.checked = choice.ocrProvider === draft.ocrProvider &&
				(choice.ocrProvider === LOCAL_OCR_PROVIDER || choice.ocrModel === draft.ocrModel);
		}
		rateRow.hidden = !draft.ocrProvider || draft.ocrProvider === LOCAL_OCR_PROVIDER;
		refreshRate();
	};
	updateOcr();
}
