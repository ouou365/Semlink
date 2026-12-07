import { FuzzySuggestModal, Menu, Notice, setIcon, Setting, TFolder, type App } from "obsidian";
import { t } from "./i18n";
import type { OcrSelection } from "./document-ocr-setup";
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
	ocrProvider: "",
	ocrModel: "",
};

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
	current: DocumentOptions,
	providers: readonly ModelProvider[],
	save: (changes: Partial<DocumentOptions>) => Promise<void>,
	openOcrSetup: (apply: (selection: OcrSelection) => Promise<void>) => void,
	zh: boolean,
): HTMLDetailsElement {
	const panel = host.createEl("details", { cls: "semlink-document-options" });
	panel.open = true;
	const summary = panel.createEl("summary", { cls: "semlink-collapse-head" });
	const chevron = summary.createSpan({ cls: "semlink-collapse-chevron", attr: { "aria-hidden": "true" } });
	setIcon(chevron, "chevron-right");
	summary.createSpan({ cls: "semlink-collapse-label", text: zh ? "转换选项" : "Conversion options" });
	const body = panel.createDiv({ cls: "semlink-document-options-body" });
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
	const field = (parent: HTMLElement, key: keyof Omit<DocumentOptions, "imageMode">, name: string, password = false) => {
		new Setting(parent).setName(name).addText(input => {
			input.setValue(draft[key]);
			input.inputEl.addEventListener("change", () => {
				const value = input.getValue().trim();
				if (value === draft[key]) input.setValue(value);
				else void commit(key, value, () => { input.setValue(draft[key]); });
			});
			input.inputEl.addEventListener("keydown", event => {
				if (event.key === "Enter" && !event.isComposing) input.inputEl.blur();
			});
			input.inputEl.setAttribute("aria-label", name);
			if (password) input.inputEl.type = "password";
		});
	};

	const setupRow = (name: string) => {
		const row = body.createDiv({ cls: "semlink-row" });
		const label = row.createDiv({ cls: "semlink-row-label" });
		label.createDiv({ cls: "semlink-row-title", text: name });
		const value = label.createDiv({ cls: "semlink-row-desc" });
		const button = row.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			cls: "semlink-document-setup-button",
			text: t("ragSetup"),
			attr: { type: "button", "aria-label": name },
		});
		return { row, value, button };
	};

	const folderField = (key: "outputFolder" | "attachmentFolder", name: string): HTMLElement => {
		const rootLabel = zh ? "知识库根目录" : "Vault root";
		const { row, value, button } = setupRow(name);
		const update = () => {
			const path = draft[key] || rootLabel;
			value.setText(path);
			value.title = path;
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

	folderField("outputFolder", zh ? "Markdown 目录" : "Markdown folder");
	const storageLabels: Record<DocumentOptions["imageMode"], string> = {
		base64: zh ? "Base64 内嵌" : "Embed Base64",
		attachments: zh ? "附件文件夹" : "Attachment folder",
		oss: "Alibaba Cloud OSS",
	};
	const storage = setupRow(zh ? "图片保存方式" : "Image storage");
	const attachments = folderField("attachmentFolder", zh ? "附件文件夹" : "Attachment folder");
	const oss = body.createDiv({ cls: "semlink-document-oss-fields" });
	field(oss, "ossBucket", "OSS Bucket");
	field(oss, "ossRegion", "OSS Region");
	field(oss, "ossKeyId", "OSS AccessKey ID");
	field(oss, "ossKeySecret", "OSS AccessKey Secret", true);
	field(oss, "ossReadBase", zh ? "图片访问地址" : "Image URL base");
	const updateImageFields = () => {
		storage.value.setText(storageLabels[draft.imageMode]);
		attachments.hidden = draft.imageMode !== "attachments";
		oss.hidden = draft.imageMode !== "oss";
	};
	updateImageFields();
	storage.button.addEventListener("click", () => {
		const menu = new Menu().setUseNativeMenu(false);
		for (const mode of ["attachments", "base64", "oss"] as const) {
			menu.addItem(item => {
				item.setTitle(storageLabels[mode]).setChecked(draft.imageMode === mode)
					.onClick(() => { void commit("imageMode", mode, updateImageFields); });
			});
		}
		const rect = storage.button.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, storage.button.ownerDocument);
	});

	const ocr = setupRow(zh ? "OCR 模型服务" : "OCR provider");
	const updateOcr = () => {
		const provider = providers.find(item => item.id === draft.ocrProvider);
		const value = draft.ocrProvider
			? [draft.ocrModel, provider?.name ?? draft.ocrProvider].filter(Boolean).join(" · ")
			: (zh ? "关闭" : "Off");
		ocr.value.setText(value);
		ocr.value.title = value;
	};
	updateOcr();
	ocr.button.addEventListener("click", () => openOcrSetup(async selection => {
		await save(selection);
		Object.assign(draft, selection);
		updateOcr();
	}));
	return panel;
}
