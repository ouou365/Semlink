import { providerLabel, compareProviders } from "./provider-display";
import { setIcon } from "obsidian";
import { getLang, t } from "./i18n";
import { renderIntro, renderStepper } from "./onboarding";
import { brandLogoOf, CHAT_CATALOG, fetchModelIds, setSvgIcon, type CatalogEntry } from "./settings-models";
import { LOCAL_OCR_MODEL, LOCAL_OCR_PROVIDER, localOcrLabel, readDocumentOptions, type DocumentOptions } from "./document-options";
import type { ModelProvider, SmartVaultSettings } from "./types";

export type OcrSelection = Pick<DocumentOptions, "ocrProvider" | "ocrModel">;
type OcrStep = 1 | 2 | 3;

export async function saveOcrSelection(
	plugin: { settings: SmartVaultSettings; saveSettings(): Promise<void> },
	selection: OcrSelection,
): Promise<void> {
	const { settings } = plugin;
	const previous = settings.documentConverter;
	const next = { ...readDocumentOptions(previous), ...selection };
	settings.documentConverter = next;
	try {
		await plugin.saveSettings();
	} catch (error) {
		if (settings.documentConverter === next) settings.documentConverter = previous;
		throw error;
	}
}

export function ocrProviders(providers: readonly ModelProvider[]): ModelProvider[] {
	return providers.filter(provider => provider.apiFormat === "openai" && !provider.disabled
		&& provider.apiBase.trim() && (provider.noAuth || provider.apiKey.trim()));
}

export function renderDocumentOcrSetup(
	root: HTMLElement,
	current: OcrSelection,
	providers: ModelProvider[],
	save: (selection: OcrSelection) => Promise<void>,
	remoteOnly = false,
): void {
	renderIntro(root, "ocr");
	const flow = root.createDiv({ cls: "semlink-ocr-flow" });
	const fallbacks = CHAT_CATALOG.filter(entry => entry.apiFormat === "openai");
	let draft: ModelProvider | undefined;
	let catalog: CatalogEntry | undefined;
	let fetchedIds: string[] = [];
	let modelId = "";
	let saving = false;

	const show = (step: OcrStep): void => {
		flow.empty();
		renderStepper(flow, step, false, target => { if (!saving) show(target); }, target => target < step);
		const body = flow.createDiv({ cls: "semlink-guide-body" });

		if (step === 1) {
			const choose = (entry?: CatalogEntry, provider?: ModelProvider): void => {
				catalog = entry;
				draft = provider ? { ...provider } : {
					id: `provider-${crypto.randomUUID()}`,
					name: entry?.name ?? "",
					apiBase: entry?.baseUrl ?? "",
					apiFormat: "openai",
					apiKey: "",
					noAuth: entry?.keyOptional,
					wirePath: entry?.wirePath,
					embedPath: entry?.embedPath,
					models: [],
				};
				modelId = provider?.id === current.ocrProvider ? current.ocrModel : "";
				fetchedIds = [];
				show(2);
			};
			const grid = body.createDiv({ cls: "semlink-guide-provider-grid" });
			const addCard = (name: string, onClick: () => void, selected = false, custom = false): void => {
				const button = (custom ? body : grid).createEl("button", { cls: "semlink-guide-provider-card", attr: { type: "button" } });
				button.toggleClass("is-current", selected);
				button.toggleClass("semlink-guide-provider-card-custom", custom);
				const logo = custom ? undefined : brandLogoOf(name).svg;
				if (logo) setSvgIcon(button.createSpan({ cls: "semlink-guide-card-logo" }), logo);
				else button.createSpan({ cls: "semlink-guide-provider-fallback", text: custom ? "＋" : name.slice(0, 1) });
				button.createSpan({ cls: "semlink-guide-provider-name", text: providerLabel(name) });
				button.addEventListener("click", onClick);
			};
			const error = body.createDiv({ cls: "semlink-guide-error", attr: { role: "alert" } });
			if (!remoteOnly) {
				const local = grid.createEl("button", {
					cls: "semlink-guide-provider-card",
					attr: { type: "button", "aria-pressed": String(current.ocrProvider === LOCAL_OCR_PROVIDER) },
				});
				local.toggleClass("is-current", current.ocrProvider === LOCAL_OCR_PROVIDER);
				setIcon(local.createSpan({ cls: "semlink-guide-card-logo", attr: { "aria-hidden": "true" } }), "scan-text");
				local.createSpan({ cls: "semlink-guide-provider-name", text: localOcrLabel(getLang()) });
				local.addEventListener("click", () => void submit(local, error, { ocrProvider: LOCAL_OCR_PROVIDER, ocrModel: LOCAL_OCR_MODEL }));
			}
			const existing = providers.filter(p => p.apiFormat === "openai" && !p.disabled);
			const choices = existing.map(provider => ({
				name: provider.name,
				select: () => choose(fallbacks.find(entry => entry.name === provider.name), provider),
				selected: provider.id === current.ocrProvider,
			}));
			for (const entry of fallbacks) {
				if (!providers.some(provider => provider.name === entry.name && provider.apiFormat === "openai")) {
					choices.push({ name: entry.name, select: () => choose(entry), selected: false });
				}
			}
			for (const choice of choices.sort(compareProviders)) addCard(choice.name, choice.select, choice.selected);
			addCard(t("customProvider"), () => choose(), false, true);
			if (current.ocrProvider) {
				const off = body.createEl("button", { cls: "semlink-guide-save semlink-guide-secondary", text: t("settingsOcrOff"), attr: { type: "button" } });
				off.addEventListener("click", () => void submit(off, error, { ocrProvider: "", ocrModel: "" }));
			}
			return;
		}

		const provider = draft;
		if (!provider) return;
		const form = body.createEl("form", { cls: "semlink-guide-form semlink-ocr-form" });
		const error = body.createDiv({ cls: "semlink-guide-error", attr: { role: "alert" } });
		const footer = body.createDiv({ cls: "semlink-guide-footer" });
		const back = footer.createEl("button", {
			cls: "semlink-guide-save semlink-guide-secondary",
			text: t("guidePrev"),
			attr: { type: "button" },
		});
		back.addEventListener("click", () => { if (!saving) show(step === 2 ? 1 : 2); });
		const next = footer.createEl("button", {
			cls: "semlink-guide-save semlink-guide-primary",
			text: t(step === 2 ? "guideNext" : "editorSave"),
			attr: { type: "button" },
		});
		next.addEventListener("click", () => form.requestSubmit());

		if (step === 2) {
			const field = (parent: HTMLElement, label: string, value: string): HTMLInputElement => {
				const wrapper = parent.createEl("label", { cls: "semlink-guide-fieldlabel" });
				wrapper.createSpan({ text: label });
				return wrapper.createEl("input", { cls: "semlink-guide-keyinput", attr: { type: "text", value } });
			};
			const keyLabel = form.createDiv({ cls: "semlink-guide-fieldlabel" });
			keyLabel.createSpan({ text: t("apiKey") });
			const keyGroup = keyLabel.createDiv({ cls: "semlink-guide-keygroup" });
			const logo = brandLogoOf(provider.name).svg;
			if (logo) setSvgIcon(keyGroup.createSpan({ cls: "semlink-guide-keylogo" }), logo);
			const key = keyGroup.createEl("input", {
				cls: "semlink-guide-keyinput",
				attr: { type: "password", value: provider.apiKey, placeholder: t("guideKeyPlaceholder"), autocomplete: "off", "aria-label": t("apiKey") },
			});
			if (catalog?.keysUrl) {
				keyGroup.createEl("a", {
					cls: "semlink-guide-keybtn",
					text: t("guideGetKey"),
					attr: { href: catalog.keysUrl, target: "_blank", rel: "noopener noreferrer" },
				});
			}
			const options = form.createEl("details", { cls: "semlink-ocr-provider-options" });
			options.open = !provider.apiBase;
			options.createEl("summary", { cls: "semlink-guide-adv-head", text: t("editorAdvancedShow") });
			const fields = options.createDiv({ cls: "semlink-guide-adv-body" });
			const name = field(fields, t("chatProviderName"), provider.name);
			const base = field(fields, t("editorEndpoint"), provider.apiBase);
			const auth = fields.createEl("label", { cls: "semlink-ocr-choice" });
			const noAuth = auth.createEl("input", { attr: { type: "checkbox" } });
			noAuth.checked = provider.noAuth === true;
			auth.createSpan({ text: t("mtAuthNone") });
			const updateAuth = (): void => { key.disabled = noAuth.checked; };
			noAuth.addEventListener("change", updateAuth);
			updateAuth();
			form.addEventListener("input", () => error.empty());
			const submit = async (event: Event): Promise<void> => {
				event.preventDefault();
				if (next.disabled) return;
				const endpoint = base.value.trim().replace(/\/+$/, "");
				if (!name.value.trim() || !/^https?:\/\/[^\s/]+/i.test(endpoint)) {
					options.open = true;
					error.setText(!name.value.trim() ? t("mcpNameRequired") : t("mcpErrUrl"));
					(!name.value.trim() ? name : base).focus();
					return;
				}
				if (!key.value.trim() && !noAuth.checked) {
					error.setText(t("guideKeyRequired"));
					key.focus();
					return;
				}
				const suffix = provider.wirePath && provider.wirePath !== "/" ? provider.wirePath : "/chat/completions";
				const apiBase = endpoint.toLowerCase().endsWith(suffix.toLowerCase())
					? endpoint.slice(0, -suffix.length) : endpoint;
				let wirePath = provider.wirePath;
				if (!wirePath && /\/v\d+$/i.test(apiBase)) {
					wirePath = "/chat/completions";
				}
				draft = { ...provider, name: name.value.trim(), apiBase, wirePath, apiKey: key.value.trim(), noAuth: noAuth.checked };
				fetchedIds = [];
				next.disabled = true;
				next.setText(t("guideValidating"));
				error.empty();
				try {
					const models = await fetchModelIds(apiBase, draft.noAuth ? "" : draft.apiKey, "openai");
					if (!form.isConnected) return;
					fetchedIds = models.map(model => model.id);
					show(3);
				} catch (cause) {
					if (!form.isConnected) return;
					const message = cause instanceof Error ? cause.message : String(cause);
					if (/\bHTTP (401|403)\b/.test(message)) {
						error.setText(message);
					} else {
						show(3);
						root.querySelector<HTMLElement>(".semlink-ocr-form")?.createDiv({
							cls: "semlink-ocr-setup-hint",
							text: t("guideFetchFailed").replace("{err}", message) + " · " + t("guideFetchManualHint"),
						});
					}
				} finally {
					next.disabled = false;
					next.setText(t("guideNext"));
				}
			};
			form.addEventListener("submit", event => void submit(event));
			return;
		}

		const known = [...provider.models, ...(catalog?.models ?? [])];
		const excluded = new Set(known.filter(m => m.kind && m.kind !== "chat").map(m => m.id));
		const ids = [...new Set([...known.map(m => m.id), ...fetchedIds].filter(id => !excluded.has(id)))];
		const search = form.createEl("input", {
			cls: "semlink-guide-keyinput",
			attr: { type: "search", placeholder: t("guideSearchModel"), "aria-label": t("guideSearchModel") },
		});
		const list = form.createDiv({ cls: "semlink-guide-fetch-list semlink-ocr-model-list" });
		const modelLabel = form.createEl("label", { cls: "semlink-guide-fieldlabel" });
		modelLabel.createSpan({ text: t("chatModelId") });
		const input = modelLabel.createEl("input", {
			cls: "semlink-guide-keyinput",
			attr: { type: "text", value: modelId, placeholder: t("addModelPlaceholder") },
		});
		const syncInput = (): void => {
			modelId = input.value.trim();
			next.disabled = !modelId;
			list.querySelectorAll<HTMLInputElement>("input").forEach(radio => { radio.checked = radio.value === modelId; });
		};
		const renderModels = (): void => {
			list.empty();
			const query = search.value.trim().toLowerCase();
			const matching = ids.filter(id => id.toLowerCase().includes(query));
			for (const id of matching) {
				const row = list.createEl("label", { cls: "semlink-guide-model-row" });
				const radio = row.createEl("input", { attr: { type: "radio", name: "semlink-ocr-model", value: id } });
				radio.checked = id === modelId;
				row.createSpan({ cls: "semlink-guide-model-main", text: id });
				radio.addEventListener("change", () => { input.value = id; syncInput(); });
			}
			if (!matching.length) list.createDiv({ cls: "semlink-ocr-setup-hint", text: t("guideSearchNoMatch") });
		};
		search.addEventListener("input", renderModels);
		search.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
		input.addEventListener("input", syncInput);
		renderModels();
		syncInput();
		form.addEventListener("submit", event => {
			event.preventDefault();
			if (modelId) void submit(next, error, { ocrProvider: provider.id, ocrModel: modelId }, provider);
		});
	};

	const submit = async (
		button: HTMLButtonElement,
		error: HTMLElement,
		selection: OcrSelection,
		provider?: ModelProvider,
	): Promise<void> => {
		if (saving) return;
		saving = true;
		button.disabled = true;
		error.empty();
		const index = provider ? providers.findIndex(p => p.id === provider.id) : -1;
		const previous = index >= 0 ? providers[index] : undefined;
		const next = provider && { ...previous, ...provider, models: previous?.models ?? provider.models };
		if (next) {
			if (index >= 0) providers[index] = next;
			else providers.push(next);
		}
		try {
			await save(selection);
		} catch (cause) {
			const position = next ? providers.indexOf(next) : -1;
			if (position >= 0) {
				if (previous) providers[position] = previous;
				else providers.splice(position, 1);
			}
			error.setText(cause instanceof Error ? cause.message : String(cause));
			button.disabled = false;
		} finally {
			saving = false;
		}
	};

	show(1);
}
