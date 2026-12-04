import { Notice, setIcon, Setting } from "obsidian";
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

export function renderDocumentOptions(
	host: HTMLElement,
	current: DocumentOptions,
	providers: readonly ModelProvider[],
	save: <K extends keyof DocumentOptions>(key: K, value: DocumentOptions[K]) => Promise<void>,
	zh: boolean,
): HTMLDetailsElement {
	const panel = host.createEl("details", { cls: "semlink-document-options" });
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
			await save(key, value);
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

	field(body, "outputFolder", zh ? "Markdown 目录" : "Markdown folder");
	const attachments = body.createDiv();
	const oss = body.createDiv();
	const updateImageFields = () => {
		attachments.hidden = draft.imageMode !== "attachments";
		oss.hidden = draft.imageMode !== "oss";
	};
	new Setting(body).setName(zh ? "图片保存方式" : "Image storage")
		.addDropdown(dropdown => {
			dropdown.selectEl.setAttribute("aria-label", zh ? "图片保存方式" : "Image storage");
			dropdown.addOption("base64", zh ? "Base64 内嵌" : "Embed Base64");
			dropdown.addOption("attachments", zh ? "附件文件夹" : "Attachment folder");
			dropdown.addOption("oss", "Alibaba Cloud OSS");
			dropdown.setValue(draft.imageMode).onChange(value => {
				if (value === "base64" || value === "attachments" || value === "oss") {
					void commit("imageMode", value, () => {
						dropdown.setValue(draft.imageMode);
						updateImageFields();
					});
				}
			});
		});
	body.append(attachments, oss);
	field(attachments, "attachmentFolder", zh ? "附件文件夹" : "Attachment folder");
	field(oss, "ossBucket", "OSS Bucket");
	field(oss, "ossRegion", "OSS Region");
	field(oss, "ossKeyId", "OSS AccessKey ID");
	field(oss, "ossKeySecret", "OSS AccessKey Secret", true);
	field(oss, "ossReadBase", zh ? "图片访问地址" : "Image URL base");
	updateImageFields();

	const model = body.createDiv();
	new Setting(body).setName(zh ? "OCR 模型服务" : "OCR provider")
		.addDropdown(dropdown => {
			dropdown.selectEl.setAttribute("aria-label", zh ? "OCR 模型服务" : "OCR provider");
			dropdown.selectEl.title = zh ? "启用后，无文本的 PDF 页面会发送给此服务" : "When enabled, PDF pages without text are sent to this provider";
			dropdown.addOption("", zh ? "关闭" : "Off");
			for (const provider of providers) {
				if (provider.apiFormat === "openai" && !provider.disabled) dropdown.addOption(provider.id, provider.name);
			}
			if (draft.ocrProvider && !providers.some(provider => provider.id === draft.ocrProvider && !provider.disabled && provider.apiFormat === "openai")) {
				dropdown.addOption(draft.ocrProvider, zh ? "服务不可用" : "Provider unavailable");
			}
			dropdown.setValue(draft.ocrProvider).onChange(value => {
				void commit("ocrProvider", value, () => {
					dropdown.setValue(draft.ocrProvider);
					model.hidden = !draft.ocrProvider;
				});
			});
		});
	body.append(model);
	field(model, "ocrModel", zh ? "视觉模型 ID" : "Vision model ID");
	model.hidden = !draft.ocrProvider;
	return panel;
}
