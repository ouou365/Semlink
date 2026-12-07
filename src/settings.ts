// ========================================
// Semlink - Settings Tab
// ========================================

import { App, DropdownComponent, Modal, Notice, PluginSettingTab, Setting, ToggleComponent, setIcon } from "obsidian";
import * as QRCode from "qrcode";
import type SmartVaultPlugin from "../main";
import type { McpClientServer, SmartVaultSettings } from "./types";
import { activeEmbeddingProvider } from "./types";
import { AddFeishuBotModal } from "./feishu-bot-modal";
import { startFeishuRegister, type FeishuScanHandle } from "./feishu-auth";
import { EMPTY_MODELS_TAB_STATE, renderModelsTab, type ModelsTabState } from "./settings-models";
import { LicenseModal, LicenseInfoModal } from "./license-modal";
import { LANGUAGES, t } from "./i18n";
import { ConfirmModal } from "./confirm-modal";
import { rerenderSettingsTab, showSliderValue } from "./ui-compat";
import { DEFAULT_DOCUMENT_OPTIONS } from "./document-options";
import { ocrProviders, saveOcrSelection, type OcrSelection } from "./document-ocr-setup";
import { documentLabel } from "./document-screen";
import { debugLog } from "./log";

type SettingsTab = "general" | "model" | "embedding" | "link" | "bot";
export type { SettingsTab };
export type SettingsDetail = "documents" | "usage" | "ocr";
type EmbeddedSettingsOptions = { tab?: SettingsTab; openFeature?: (feature: SettingsDetail) => void };

/** 折叠体展开后把新增内容滚进可视区：头行刚被点击必然可见，用户看到
 *  「没反应」往往是因为内容全在折叠线以下——只补滚溢出滚动容器底缘的
 *  部分（内容不足一屏时贴合底缘，远超一屏时钉住头行露出首屏）。
 *  滚动层从头行向上找最近的 overflow auto/scroll（设置屏是
 *  .semlink-settings-panel，原生设置弹窗是 Obsidian 的内容列）。 */
function revealCollapsedBody(head: HTMLElement, body: HTMLElement): void {
	for (let p = head.parentElement; p; p = p.parentElement) {
		const oy = getComputedStyle(p).overflowY;
		if (oy !== "auto" && oy !== "scroll") continue;
		// 第一处滚动层即裁剪边界：它没溢出说明内容本来就全可见，直接收工
		const overflow = body.getBoundingClientRect().bottom - p.getBoundingClientRect().bottom;
		if (overflow <= 0) return;
		const headTop = head.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop;
		const target = Math.min(p.scrollTop + overflow, headTop);
		const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		p.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
		return;
	}
}

export class SmartVaultSettingTab extends PluginSettingTab {
	plugin: SmartVaultPlugin;
	// 默认落第一项 Basic（菜单顺序用户拍板：Basic 第一）。每次打开设置
	// 都回到 Basic——display() 的 resetTab 默认为真（Obsidian 打开设置
	// 即此路径），所有内部/外部重渲一律显式传 false 保留当前 tab。
	private activeTab: SettingsTab = "general";
	/** 嵌入式设置屏（displayInto 进入）标记：跳过标题/标语/语言下拉块。 */
	private embeddedHost = false;
	private embeddedOptions?: EmbeddedSettingsOptions;
	/** Provider-list state (models management, embedded in the General tab):
	 *  which provider's editor is expanded / which add card is open. */
	private modelsState: ModelsTabState = { ...EMPTY_MODELS_TAB_STATE };
	private feishuScanHandle: FeishuScanHandle | null = null;
	private indexCardUnsub: (() => void) | null = null;
	constructor(app: App, plugin: SmartVaultPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** 嵌入视图的设置屏（semlink-settings-screen）：把整套设置渲染进给定
	 *  容器（替代设置弹窗）。可指定起始 tab；返回的 destroy 断开进度
	 *  订阅等长生命周期资源并清空 DOM。 */
	displayInto(container: HTMLElement, opts?: EmbeddedSettingsOptions): void {
		this.containerEl = container;
		// 嵌入式设置屏（聊天视图内）省略标题/标语块：品牌在屏幕顶部
		// corners 已有，语言切换挪到右上角图标——这里只剩 tab 栏 + 面板。
		this.embeddedHost = true;
		this.embeddedOptions = opts;
		if (opts?.tab) this.activeTab = opts.tab;
		this.display(false);
	}

	/** 嵌入态退出：display() 只在“下一次 display”时清理订阅，嵌入屏退出
	 *  后不会再 display——这里显式断开进度订阅与进行中的飞书扫码。 */
	destroy(): void {
		this.feishuScanHandle?.abort();
		this.feishuScanHandle = null;
		this.indexCardUnsub?.();
		this.indexCardUnsub = null;
		this.containerEl.empty();
	}

	/** Deep-link from the chat view's "Manage models" popup entry: reveal the
	 *  settings with the Model tab active. */
	openModelTab(): void {
		this.activeTab = "model";
		this.display(false);
	}

	/** Re-render the current tab while keeping the scroll position — row
	 *  expand/collapse, provider create/delete and model add/remove/reorder
	 *  all re-render the whole page, which would otherwise jump back to the
	 *  top. Every scrollable ancestor's offset is recorded and restored
	 *  synchronously, on the next frame, and after a macrotask, so no layout
	 *  pass in between can reset it. */
	private refreshPreservingScroll(): void {
		const scrollers: HTMLElement[] = [];
		let el: HTMLElement | null = this.containerEl.parentElement;
		while (el) {
			const style = getComputedStyle(el);
			if (style.overflowY === "auto" || style.overflowY === "scroll"
				|| style.overflow === "auto" || style.overflow === "scroll") {
				scrollers.push(el);
			}
			el = el.parentElement;
		}
		const tops = scrollers.map((s) => s.scrollTop);
		// Fallback for layouts that scroll the window itself (short settings
		// panel inside a small window) rather than an inner container.
		const winTop = window.scrollY;
		rerenderSettingsTab(this);
		// rAF 绑宿主文档的窗口：嵌入屏在弹窗里时主窗 rAF 会被遮挡节流。
		const viewWin = this.containerEl.ownerDocument?.defaultView ?? window;
		const restore = () => {
			scrollers.forEach((s, i) => { s.scrollTop = tops[i]; });
			if (winTop > 0) viewWin.scrollTo(0, winTop);
		};
		restore();
		viewWin.requestAnimationFrame(restore);
		viewWin.setTimeout(restore, 0);
	}

	/** resetTab=true（默认）：Obsidian 打开设置的入口——回到 Basic 首页。
	 *  内部重渲（setTab 兜底 / displayInto / openModelTab）与外部重渲
	 *  （rerenderSettingsTab、导航深链）一律传 false，保留当前 tab。 */
	display(resetTab = true): void {
		if (resetTab) this.activeTab = "general";
		// 打开设置即触发一次总笔记数检查：reset 后（换嵌入模型/重索引/重嵌入）
		// 若尚未跑全量扫描，总数会停在 0，RAG 卡片整体显示 0。
		this.ensureTotalNotesSeeded();
		// Abort any in-flight Feishu scan before re-rendering (a fresh QR
		// session is started by the bot tab).
		this.feishuScanHandle?.abort();
		this.feishuScanHandle = null;
		this.indexCardUnsub?.();
		this.indexCardUnsub = null;

		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("smart-vault-settings");
		// 弹窗（编辑供应商等）也会挂 smart-vault-settings 来复用内部样式，
		// "撑满 Tab 容器"的 flex 布局只能作用于设置 Tab 根节点本身——
		// 用这个专属类做作用域，避免把弹窗撑出一大截空白。
		containerEl.addClass("semlink-settings-root");
		// 宿主形态：CSS 据此微调内嵌屏专属的留白/动画（弹窗宿主略不同）。
		containerEl.toggleClass("semlink-settings-embedded", this.embeddedHost);

		// Title heading row: brand text · version（顶条右上的语言下拉曾两度
		// 反复：先因"双入口冗余"移入偏好组，后收回原生设置顶条，最终用户
		// 拍板"去掉这个语言选择"——语言切换只留在 Base 页偏好组一处）。
		// Everything rides in the NAME element: heading-mode settings may hide
		// the control area depending on host CSS — the name always renders.
		// 嵌入式设置屏跳过：标题/标语与顶部品牌重复。
		if (!this.embeddedHost) {
			const title = new Setting(containerEl).setName(t("settingsTitle")).setHeading();
			title.nameEl.addClass("semlink-settings-heading-row");
			// setName already wrote the text into nameEl — clear it before adding
			// the structured children, or the title renders twice. Layout: title
			// with the version stacked under it (left).
			title.nameEl.empty();
			const titleLeft = title.nameEl.createDiv({ cls: "semlink-settings-heading-left" });
			titleLeft.createSpan({ cls: "semlink-settings-heading-text", text: t("settingsTitle") });
			titleLeft.createSpan({ cls: "semlink-settings-tagline", text: t("settingsTagline") });
		}

		// 横向 tab 栏（iOS 分段控件式）在上、内容面板在下：任何宽度都
		// 同构（不再有窄幅列表↔详情互斥的层级），tab 归属由分段高亮表达。
		const layout = containerEl.createDiv({ cls: "semlink-settings-layout" });
		const menuCol = layout.createDiv({ cls: "semlink-settings-menu-col" });
		this.renderSettingsMenu(menuCol.createDiv({ cls: "semlink-settings-menu" }));
		const detail = layout.createDiv({ cls: "semlink-settings-detail" });
		const panelEl = detail.createDiv({ cls: "semlink-settings-panel" });
		this.renderPanel(panelEl);
	}

	/** 渲染当前详情页内容（display 与 setTab 共用的分发）。 */
	private renderPanel(panelEl: HTMLElement): void {
		panelEl.empty();
		// 宽幅切 tab 的防生硬淡入（120ms 纯 opacity，见 .is-swapping）。
		// 窄幅不加：钻入态已有右滑入场动画，叠一层淡入反而糊。先摘 class
		// 再强制 reflow——连点换 tab 时动画每次都重触发。
		if ((this.containerEl.offsetWidth ?? 0) > 480) {
			panelEl.removeClass("is-swapping");
			void panelEl.offsetWidth;
			panelEl.addClass("is-swapping");
		}
		// 页头大标题已移除（用户拍板）：窄幅顶条品牌位已是页面名、宽幅由
		// 左侧菜单胶囊高亮表达归属——面板内再放同名大标题纯属重复。
		switch (this.activeTab) {
			case "general":
				this.renderGeneralTab(panelEl);
				break;
			case "model":
				renderModelsTab(this.plugin, panelEl, this.modelsState, () => this.refreshPreservingScroll());
				break;
			case "embedding":
				this.renderEmbeddingTab(panelEl);
				break;
			case "link":
				this.renderWebSearchTab(panelEl);
				this.renderMcpSettings(panelEl);
				break;
			case "bot":
				this.renderBotTab(panelEl);
				break;
		}
	}

	/** 总笔记数补数：换嵌入模型（saveSettings 指纹联动）、重新索引、重新嵌入
	 *  都会 progress.reset()，而换模型只清向量不触发扫库，reset 后
	 *  progress.totalNotes 停在 0 —— 设置页 RAG 卡片的 笔记总数/待索引 与
	 *  两个百分比就全显示 0。与 onload 的种子逻辑同源：只枚举文件清单
	 *  （不入队、不比对 mtime），代价极低；之后的真实扫描会用权威值覆盖。
	 *  totalNotes 非零时零开销，display() 的每次重渲染都可安全重复调用。 */
	private ensureTotalNotesSeeded(): void {
		if (this.plugin.progress.current.totalNotes !== 0) return;
		const seeded = this.plugin.scheduler.countIndexableNotes();
		if (seeded > 0) {
			this.plugin.progress.setTotalNotes(seeded);
			debugLog(`[Semlink] Settings opened: reseeded total notes to ${seeded}`);
		}
	}

	/** 横向 tab 栏（iOS 分段控件风格）：lucide 单色图标 + 名称。点击仅
	 *  切换下方面板——任何宽度同构，无钻入层级。 */
	private renderSettingsMenu(menuEl: HTMLElement): void {
		const tabs: Array<{ id: SettingsTab; icon: string; label: string }> = [
			// 用户拍板的菜单顺序：Base（偏好 + 快速开始 + 许可证）第一，
			// 其余任务 tab 依序跟随。图标 settings-2：tab 已从 Pro（gem
			// 宝石=付费身份）改名 Base，图标随之换基础设置语义（用户反馈
			// "base 的图标是不是换一个"）。
			{ id: "general", icon: "settings-2", label: t("tabGeneral") },
			{ id: "model", icon: "bot", label: t("tabModel") },
			{ id: "embedding", icon: "search", label: t("tabEmbedding") },
			{ id: "link", icon: "link", label: t("tabLink") },
			// Bot tab deliberately not listed: the Feishu bot is unpublished
			// (freemium-design v3.6). renderBotTab stays available for re-enable.
		];
		for (const tab of tabs) {
			const item = menuEl.createEl("button", { cls: "semlink-settings-menu-item" });
			// data-tab：setTab 的选中态原地翻转用（不再整表重建，防 hover 闪烁）
			item.setAttr("data-tab", tab.id);
			if (tab.id === this.activeTab) item.addClass("is-active");
			const iconEl = item.createSpan({ cls: "semlink-settings-menu-icon" });
			setIcon(iconEl, tab.icon);
			item.createSpan({ cls: "semlink-settings-menu-label", text: tab.label });
			item.addEventListener("click", () => {
				if (this.activeTab !== tab.id) this.setTab(tab.id);
			});
		}
	}

	/** 切换 tab：只重渲面板与分段选中态，不整屏重建——无闪烁，滚动位置
	 *  天然保留。模型页窄幅可能残留钻入态（供应商配置直开），切走再切回
	 *  时统一回到列表层，入口语义一致。 */
	setTab(tab: SettingsTab): void {
		if (this.activeTab === tab) return;
		this.activeTab = tab;
		this.modelsState.drilled = false;
		const panelEl = this.containerEl.querySelector<HTMLElement>(
			":scope > .semlink-settings-layout > .semlink-settings-detail > .semlink-settings-panel",
		);
		if (!panelEl) { this.display(false); return; }
		this.renderPanel(panelEl);
		const menuEl = this.containerEl.querySelector<HTMLElement>(".semlink-settings-menu");
		if (menuEl) {
			// 选中态原地翻转：整表重建会让悬停段的 hover 底瞬间消失（连点
			// 时的可见闪烁），这里一段都不动。
			menuEl.querySelectorAll<HTMLElement>(".semlink-settings-menu-item").forEach((el) => {
				el.toggleClass("is-active", el.dataset.tab === tab);
			});
		}
	}

	private renderWebSearchTab(panelEl: HTMLElement): void {
		const heading = panelEl.createDiv({ cls: "semlink-card-title semlink-link-group-heading" });
		heading.createSpan({ text: t("settingsWebSearch") });
		const button = heading.createEl("button", {
			cls: "semlink-btn-ghost semlink-btn-white semlink-link-group-action semlink-link-group-icon-action",
			attr: { type: "button", "aria-label": t("manageModels") },
		});
		setIcon(button, "plus");
		button.addEventListener("click", () => this.setTab("model"));
		const card = panelEl.createDiv({ cls: "semlink-card semlink-guide-row-card" });
		const row = card.createDiv({ cls: "semlink-row" });
		setIcon(row.createSpan({ cls: "semlink-row-glyph", attr: { "aria-hidden": "true" } }), "globe");
		const label = row.createDiv({ cls: "semlink-row-label" });
		label.createDiv({ cls: "semlink-row-title", text: "DeepSeek" });
		label.createDiv({
			cls: "semlink-row-desc",
			text: t(this.plugin.webSearch.available() ? "credentialConfigured" : "credentialMissing"),
		});
	}

	/** 通用页的上手清单：对话模型 / 嵌入模型 / 首次问答 / 解锁，四项状态
	 *  均由实时设置与历史推导（无需用户手动打勾）；每项带直达动作。 */
	private renderGeneralTab(panelEl: HTMLElement): void {
		// 组标题 Preferences / Quick start 已去掉（用户拍板"这两个可以
		// 去掉"）——卡自明，无需组头。
		this.renderPrefsSection(panelEl);
		const guideCard = panelEl.createDiv({ cls: "semlink-card semlink-guide-row-card" });
		const guideRow = guideCard.createDiv({ cls: "semlink-row is-clickable" });
		const gGlyph = guideRow.createSpan({ cls: "semlink-row-glyph" });
		setIcon(gGlyph, "rocket");
		const gLabel = guideRow.createDiv({ cls: "semlink-row-label" });
		gLabel.createDiv({ cls: "semlink-row-title", text: t("guideRowTitle") });
		const guideBtn = guideRow.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			cls: "semlink-btn-ghost semlink-btn-white",
			text: t("guideRowOpen"),
		});
		const openGuideHub = (): void => {
			(this.app as unknown as { setting: { close(): void } }).setting.close();
			void this.plugin.openGuideHub();
		};
		guideBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			openGuideHub();
		});
		guideRow.addEventListener("click", openGuideHub);
		this.renderModelPreferences(panelEl);
		this.renderAdvancedFeatures(panelEl);
	}

	private renderAdvancedFeatures(panelEl: HTMLElement): void {
		const advanced = panelEl.createEl("section");
		advanced.createEl("h3", { cls: "semlink-card-title", text: t("settingsAdvancedFeatures") });
		const card = advanced.createDiv({ cls: "semlink-card semlink-guide-row-card semlink-advanced-features" });
		this.renderLicenseRow(card);
		const entries = [
			{ feature: "documents", title: documentLabel(), icon: "file-output" },
			{ feature: "usage", title: t("usageStatsEntry"), icon: "gauge" },
		] as const;
		for (const { feature, title, icon } of entries) {
			const row = card.createDiv({ cls: "semlink-row" });
			setIcon(row.createSpan({ cls: "semlink-row-glyph", attr: { "aria-hidden": "true" } }), icon);
			row.createDiv({ cls: "semlink-row-label" }).createSpan({ cls: "semlink-row-title", text: title });
			const button = row.createDiv({ cls: "semlink-row-control" }).createEl("button", {
				cls: "semlink-btn-ghost semlink-btn-white",
				text: t("guideRowOpen"),
				attr: { type: "button", "aria-label": title },
			});
			button.addEventListener("click", () => this.openSettingsDetail(feature));
		}
	}

	private renderModelPreferences(panelEl: HTMLElement): void {
		const section = panelEl.createEl("section");
		section.createEl("h3", { cls: "semlink-card-title", text: t("settingsDefaultModels") });
		const card = section.createDiv({ cls: "semlink-card semlink-guide-row-card semlink-model-preferences" });
		const addDropdown = (title: string, icon: string) => {
			const row = card.createDiv({ cls: "semlink-row" });
			setIcon(row.createSpan({ cls: "semlink-row-glyph", attr: { "aria-hidden": "true" } }), icon);
			row.createDiv({ cls: "semlink-row-label" }).createDiv({ cls: "semlink-row-title", text: title });
			return this.createGeneralDropdown(row, title);
		};

		this.renderChatModelPicker(addDropdown(t("settingsChatModel"), "bot"));
		this.renderEmbeddingModelPicker(addDropdown(t("ragSemantic"), "database"));
		this.renderOcrModelPicker(addDropdown(t("settingsOcrModel"), "scan-text"));
	}

	private createGeneralDropdown(row: HTMLElement, label: string): DropdownComponent {
		const control = row.createDiv({ cls: "semlink-row-control semlink-general-dropdown" });
		const dropdown = new DropdownComponent(control);
		dropdown.selectEl.setAttribute("aria-label", label);
		const glyph = control.createSpan({ cls: "semlink-general-dropdown-icon", attr: { "aria-hidden": "true" } });
		setIcon(glyph, "chevrons-up-down");
		return dropdown;
	}

	private bindModelPicker(
		dropdown: DropdownComponent,
		current: string,
		select: (key: string) => boolean | Promise<boolean>,
	): void {
		dropdown.setValue(current);
		dropdown.onChange(async key => {
			dropdown.setDisabled(true);
			try {
				if (await select(key)) current = key;
			} catch (error) {
				debugLog("[Semlink] Could not save model selection", error);
				new Notice(t("saveFailed"));
			} finally {
				dropdown.setValue(current).setDisabled(false);
			}
		});
	}

	private addModelPickerPlaceholder(dropdown: DropdownComponent): void {
		dropdown.addOption("", "—");
		dropdown.selectEl.options[0].disabled = true;
	}

	private renderChatModelPicker(dropdown: DropdownComponent): void {
		const client = this.plugin.chatClient;
		const providers = client.getModelOptions();
		const active = client.getActiveModel();
		if (!active) this.addModelPickerPlaceholder(dropdown);
		for (const provider of providers) {
			for (const model of provider.models) {
				dropdown.addOption(`${provider.providerId}/${model.id}`, `${model.id} · ${provider.providerName}`);
			}
		}
		if (!providers.length) dropdown.addOption("manage", t("manageModels"));
		this.bindModelPicker(dropdown, active ? `${active.provider.id}/${active.model.id}` : "", key => {
			if (key === "manage") {
				this.setTab("model");
				return false;
			}
			const separator = key.indexOf("/");
			return client.setActiveModel(key.slice(0, separator), key.slice(separator + 1));
		});
	}

	private renderEmbeddingModelPicker(dropdown: DropdownComponent): void {
		const settings = this.plugin.settings;
		const provider = activeEmbeddingProvider(settings);
		const choices = new Map<string, string>();
		for (const item of settings.providers) {
			if (item.disabled || !item.apiBase.trim() || !item.apiKey.trim()) continue;
			for (const model of item.models) {
				if (model.kind !== "embedding" || model.enabled !== true) continue;
				choices.set(`${item.id}::${model.id}`, `${model.id} · ${item.name}`);
			}
		}
		const active = `${provider.id}::${provider.model}`;
		const current = choices.has(active) ? active : "";
		if (!current) this.addModelPickerPlaceholder(dropdown);
		for (const [key, label] of choices) dropdown.addOption(key, label);
		if (!choices.size) dropdown.addOption("manage", t("manageModels"));
		this.bindModelPicker(dropdown, current, async key => {
			if (key === "manage") {
				this.setTab("model");
				return false;
			}
			await this.plugin.applyEmbeddingModelKey(key);
			return true;
		});
	}

	private renderOcrModelPicker(dropdown: DropdownComponent): void {
		const settings = this.plugin.settings;
		const { ocrProvider, ocrModel } = { ...DEFAULT_DOCUMENT_OPTIONS, ...settings.documentConverter };
		const choices = new Map<string, OcrSelection>();
		const addModel = (providerId: string, modelId: string, label: string) => {
			const key = `${providerId}/${modelId}`;
			choices.set(key, { ocrProvider: providerId, ocrModel: modelId });
			dropdown.addOption(key, label);
		};
		dropdown.addOption("", t("settingsOcrOff"));
		for (const provider of ocrProviders(settings.providers)) {
			for (const model of provider.models) {
				if ((model.kind ?? "chat") === "chat" && model.enabled !== false) {
					addModel(provider.id, model.id, `${model.id} · ${provider.name}`);
				}
			}
		}
		const current = ocrProvider && ocrModel ? `${ocrProvider}/${ocrModel}` : "";
		if (current && !choices.has(current)) {
			const name = settings.providers.find(item => item.id === ocrProvider)?.name ?? ocrProvider;
			addModel(ocrProvider, ocrModel, `${ocrModel} · ${name}`);
		}
		dropdown.addOption("setup", `${t("ragSetup")}…`);
		this.bindModelPicker(dropdown, current, async key => {
			if (key === "setup") {
				this.openSettingsDetail("ocr");
				return false;
			}
			const selection = key ? choices.get(key) : { ocrProvider: "", ocrModel: "" };
			if (!selection) return false;
			await saveOcrSelection(this.plugin, selection);
			return true;
		});
	}

	private openSettingsDetail(detail: SettingsDetail): void {
		const open = this.embeddedOptions?.openFeature;
		if (open) open(detail);
		else {
			(this.app as unknown as { setting: { close(): void } }).setting.close();
			void this.plugin.openSettingsDetail(detail);
		}
	}

	/** General 偏好组：语言切换。saveSettings 重跑 setLang 刷新语言相关
	 *  视图；display() 整页重渲，设置界面自身即刻跟随新语言。 */
	private renderPrefsSection(panelEl: HTMLElement): void {
		// 组标题已去掉（用户拍板）——卡自明；与下方 Guide 卡留组间距
		// （原组标题撑开的空隙随之消失，由本类补回）
		const card = panelEl.createDiv({ cls: "semlink-card semlink-prefs-card" });
		const row = card.createDiv({ cls: "semlink-row" });
		const glyph = row.createSpan({ cls: "semlink-row-glyph" });
		setIcon(glyph, "languages");
		row.createDiv({ cls: "semlink-row-label" }).createSpan({
			cls: "semlink-row-title",
			text: t("settingsLanguage"),
		});
		this.createGeneralDropdown(row, t("settingsLanguage"))
			.addOptions({
				auto: t("langAuto"),
				...Object.fromEntries(LANGUAGES.map((l) => [l.value, l.label])),
			})
			.setValue(this.plugin.settings.language)
			.onChange(async (value) => {
				this.plugin.settings.language = value as SmartVaultSettings["language"];
				await this.plugin.saveSettings();
				rerenderSettingsTab(this);
			});
	}

	private renderChecklistSection(containerEl: HTMLElement): void {
		const providers = this.plugin.settings.providers;
		const chatReady = providers.some(
			(p) => !!p.apiKey.trim() && p.models.some((m) => (m.kind ?? "chat") === "chat" && m.enabled === true),
		);
		const embeddingProviders = providers.filter(
			(p) => !!p.apiKey.trim() && p.models.some((m) => (m.kind ?? "chat") === "embedding"),
		);
		const embedKey = this.plugin.settings.embeddingModelKey;
		const embedPid = embedKey.split("::")[0] ?? "";
		const embedReady = embeddingProviders.some(
			(p) => p.id === embedPid && p.models.some((m) => (m.kind ?? "chat") === "embedding" && `${p.id}::${m.id}` === embedKey),
		);
		let firstChatDone = false;

		// 标题 + 分段计量出卡（卡外组标题，契约 3.1）；3 步 = 3 段离散填充。
		const head = containerEl.createDiv({ cls: "semlink-checklist-head" });
		head.createSpan({ cls: "semlink-card-title", text: t("checklistTitle") });
		const meter = head.createDiv({ cls: "semlink-checklist-meter" });
		const meterSegs: HTMLElement[] = [];
		for (let i = 0; i < 3; i++) {
			const seg = meter.createDiv({ cls: "semlink-checklist-meter-seg" });
			meterSegs.push(seg.createDiv({ cls: "semlink-checklist-meter-fill" }));
		}
		const progressEl = meter.createSpan({ cls: "semlink-checklist-meter-count" });
		const card = containerEl.createDiv({ cls: "semlink-card semlink-checklist" });
		const rowsEl = card.createDiv({ cls: "semlink-checklist-rows" });

		const rows: Array<{
			label: string;
			action: string;
			onAction: () => void;
			check: () => boolean;
			rowEl: HTMLElement;
			actionEl: HTMLElement;
			iconEl: HTMLElement;
		}> = [];

		const addRow = (emoji: string, label: string, actionLabel: string, onAction: () => void, check: () => boolean): void => {
			const rowEl = rowsEl.createDiv({ cls: "semlink-checklist-row" });
			const iconEl = rowEl.createSpan({ cls: "semlink-checklist-icon" });
			rowEl.createSpan({ cls: "semlink-checklist-label", text: emoji ? `${emoji} ${label}` : label });
			const actionEl = rowEl.createEl("button", { cls: "semlink-btn-secondary semlink-checklist-action", text: actionLabel });
			actionEl.addEventListener("click", onAction);
			rows.push({ label: emoji ? `${emoji} ${label}` : label, action: actionLabel, onAction, check, rowEl, actionEl, iconEl });
		};

		// 前两行「开始配置」：打开右侧面板并触发对应引导（对话/嵌入目录）
		addRow("", t("checklistChat"), t("ragSetupBtn"), () => {
			(this.app as unknown as { setting: { close(): void } }).setting.close();
			void this.plugin.openSetupGuide("chat");
		}, () => chatReady);
		addRow("", t("checklistEmbedding"), t("ragSetupBtn"), () => {
			(this.app as unknown as { setting: { close(): void } }).setting.close();
			void this.plugin.openSetupGuide("embed");
		}, () => embedReady);
		addRow("", t("checklistFirstChat"), t("checklistStartChat"), () => {
			(this.app as unknown as { setting: { close(): void } }).setting.close();
			void this.plugin.activateSearchView();
		}, () => firstChatDone);

		// 完成庆祝仅在「面板存活期间的实时跃迁」触发：首渲后 2s 内（历史
		// 异步补齐窗口）一律静默——打开页面连弹两个"全部就绪"是噪音。
		let celebrateArmed = false;
		window.setTimeout(() => { celebrateArmed = true; }, 2000);
		const refresh = (): void => {
			const prevDone = rows.filter((r) => r.rowEl.hasClass("is-done")).length;
			let done = 0;
			for (const r of rows) {
				const d = r.check();
				if (d) done++;
				r.rowEl.toggleClass("is-done", d);
				// 已完成动作降权：secondary → ghost（视觉退出竞争）。
				r.actionEl.toggleClass("semlink-btn-secondary", !d);
				r.actionEl.toggleClass("semlink-btn-ghost", d);
				setIcon(r.iconEl, d ? "check" : "circle");
			}
			for (let i = 0; i < meterSegs.length; i++) {
				// scaleX 替代 width：只动合成层属性，0.2s 过渡不触发布局
				meterSegs[i].style.transform = i < done ? "scaleX(1)" : "scaleX(0)";
			}
			// 计数恒为 n/n：完成态由 meter 三段全满 + 分段变 accent 表达，
			// 不再叠"✓ 全部就绪"文字（meter/count/文字三重冗余）。
			progressEl.setText(`${done}/${rows.length}`);
			const complete = done === rows.length;
			const wasComplete = card.hasClass("is-complete");
			card.toggleClass("is-complete", complete);
			// 完成跃迁：一次 Notice + 收起为摘要行。
			if (celebrateArmed && complete && !wasComplete && prevDone === done - 1) {
				new Notice(t("checklistDone"));
			}
		};

		// 完成收起态：整卡折为单行摘要（点按可展开回看步骤）。
		const summary = card.createEl("button", {
			cls: "semlink-checklist-summary",
			attr: { "aria-expanded": "false", "aria-label": t("checklistExpandAria") },
		});
		const sumIcon = summary.createSpan({ cls: "semlink-checklist-summary-icon" });
		setIcon(sumIcon, "check-circle");
		summary.createSpan({ cls: "semlink-checklist-summary-text", text: t("checklistDone") });
		// 头部 meter 右侧已有 "3/3"（评审 P1 双写）：摘要行不再重复计数，只留 chevron。
		const sumChevron = summary.createSpan({ cls: "semlink-checklist-summary-chevron" });
		setIcon(sumChevron, "chevron-down");
		summary.addEventListener("click", () => {
			const expanded = !card.hasClass("is-expanded");
			card.toggleClass("is-expanded", expanded);
			summary.setAttr("aria-expanded", String(expanded));
		});
		refresh();

		// 首次问答：历史会话里出现真实消息即视为完成（异步补齐该行）
		void this.plugin.historyStore
			.load()
			.then((sessions) => {
				if (sessions.some((s) => s.messages.some((m) => m.role === "user" || m.role === "assistant"))) {
					firstChatDone = true;
					refresh();
				}
			})
			.catch(() => { /* 历史不可用时保持未完成态 */ });
	}

	private renderLicenseRow(card: HTMLElement): void {
		const pro = this.plugin.licenseManager.isPro();
		const row = card.createDiv({ cls: "semlink-row semlink-license-row is-clickable" });
		const glyph = row.createSpan({ cls: "semlink-row-glyph", attr: { "aria-hidden": "true" } });
		setIcon(glyph, "gem");
		row.createDiv({ cls: "semlink-row-label" }).createDiv({
			cls: "semlink-row-title",
			text: t("licenseRowTitle"),
		});
		const button = row.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			cls: "semlink-btn-ghost semlink-btn-white",
			text: t(pro ? "licenseAbout" : "licenseActivate"),
			attr: { type: "button" },
		});
		const openLicense = (): void => {
			const refresh = () => {
				if (this.containerEl.isConnected && this.activeTab === "general") this.refreshPreservingScroll();
			};
			const modal = pro
				? new LicenseInfoModal(this.app, this.plugin, refresh)
				: new LicenseModal(this.app, this.plugin, refresh);
			modal.open();
		};
		button.addEventListener("click", event => {
			event.stopPropagation();
			openLicense();
		});
		row.addEventListener("click", openLicense);
	}

	// ══════════════════════════════════════
	// Tab: Embedding (RAG) — 状态 / 配置 / 维护 三组
	// ══════════════════════════════════════
	/** RAG 页组「状态」：单张卡（hero 大数字 + 总数副行 + 进度条 +
	 *  横排统计条 Indexed/Embedded/Skipped + Auto Index 开关）。
	 *  数据由进度事件与数据库统计双路刷新。reindexRef 由调用方传入：
	 *  Rebuild 按钮在「维护」组创建后回填引用，渲染时补一次文案应用。 */
	private renderIndexCard(containerEl: HTMLElement, reindexRef?: { btn?: HTMLButtonElement; apply?: () => void }): void {
		const totalNotes = (): number => Math.max(0, this.plugin.progress.current.totalNotes);
		// 活总数：refreshStats 时同步一次 vault 实际可索引数（countIndexable
		// Notes 与调度器扫描同口径：md + 非空 + 排除规则）——拷文件期间
		// hero 副行与百分比即时跟上，不等下一轮扫描（用户反馈"共 980 篇
		// 也应该更新呀"）。同步失败保持旧值（快照兜底）。
		let liveTotal = totalNotes();

		// 状态 = 单张卡（用户拍板"两个卡片可以合并"：索引/嵌入同源同节奏，
		// 双卡双 hero 是冗余）：hero（含总数副行）+ 进度条 + 横排统计条
		// + 自动索引开关。组标题已去（用户拍板"去掉小标题"）。

		// ── 块骨架：hero（标题 + spinner + 总数副行 + 大数字）→ 进度条（统计条/开关由调用处按序追加） ──
		interface RagBlock {
			block: HTMLElement;
			valueEl: HTMLElement;
			fillEl: HTMLElement;
			spinEl: HTMLElement;
			heroSub: HTMLElement;
		}
		const makeBlock = (title: string): RagBlock => {
			const block = containerEl.createDiv({ cls: "semlink-card semlink-rag-status" }).createDiv({ cls: "semlink-rag-block" });
			const hero = block.createDiv({ cls: "semlink-rag-hero" });
			const heroLeft = hero.createDiv({ cls: "semlink-rag-hero-left" });
			const heroTop = heroLeft.createDiv({ cls: "semlink-rag-hero-top" });
			heroTop.createSpan({ cls: "semlink-rag-hero-title", text: title });
			const spinEl = heroTop.createSpan({ cls: "semlink-rag-hero-spin" });
			setIcon(spinEl, "loader-2");
			const heroSub = heroLeft.createDiv({ cls: "semlink-rag-hero-sub" });
			const valueEl = hero.createSpan({ cls: "semlink-rag-hero-value is-empty", text: "—" });
			const fillEl = block.createDiv({ cls: "semlink-rag-bar" }).createDiv({ cls: "semlink-rag-bar-fill" });
			return { block, valueEl, fillEl, spinEl, heroSub };
		};
		// 末行自动开关行（单行：仅标题 + 开关）
		const toggleRow = (host: HTMLElement, label: string, initial: boolean, onChange: (v: boolean) => Promise<void>): void => {
			const row = host.createDiv({ cls: "semlink-row semlink-rag-toggle-row" });
			row.createDiv({ cls: "semlink-row-label semlink-rag-toggle-label" }).createDiv({ cls: "semlink-row-title", text: label });
			new ToggleComponent(row.createDiv({ cls: "semlink-row-control" }))
				.setValue(initial)
				.onChange((v) => onChange(v));
		};

		const indexBlock = makeBlock(t("indexProgressTitle"));
		// 横排统计条（用户拍板"横排统计条（推荐）"）：笔记总数进 hero 副行
		// （分母/基准），三个结果量——已索引/已嵌入/已跳过——横排一行，
		// 数字在上、标签在下。扫读层次：进度 → 结果 → 开关。
		const statsGrid = indexBlock.block.createDiv({ cls: "semlink-rag-stats" });
		const statCell = (label: string): HTMLElement => {
			const cell = statsGrid.createDiv({ cls: "semlink-rag-stat" });
			const num = cell.createSpan({ cls: "semlink-rag-stat-num", text: "—" });
			cell.createSpan({ cls: "semlink-rag-stat-label", text: label });
			return num;
		};
		const chunkedEl = statCell(t("chunkedNotes"));
		// 已嵌入：至少一个 chunk 带向量的笔记数
		const vectorizedEl = statCell(t("vectorizedChunks"));
		// 已跳过（用户拍板"嵌入进度要包含已跳过"）：空文件/全稀疏笔记，
		// 永远不会产生向量
		const embedSkippedEl = statCell(t("embedSkipped"));
		// 更新时间（第 4 格，用户拍板"改成更新时间"）：Indexed/Embedded 数量
		// 变化的时刻（db-engine.syncActivityStamp 比对快照后前移 last_index_activity）
		// ——普通 save/压缩/清扫数量不变不移动；今天显示 HH:mm，更早显示 MM-dd
		const updatedEl = statCell(t("ragUpdated"));
		// 更新时间格绘制（今天 = 时分；非今天 = 只显月-日，用户拍板"MM-dd"）
		// ——首帧种子与 DB 回查共用同一格式化，缓存命中时四格全部直出
		// （用户拍板「Updated 的时间没有缓存」）。
		const paintUpdated = (ms: number | null): void => {
			if (!ms) return;
			const d = new Date(ms);
			updatedEl.setText(
				d.toDateString() === new Date().toDateString()
					? `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
					: `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
			);
		};
		// 索引总开关：关 = 停止文件监听并暂停当前索引；开 = 恢复监听并继续索引。
		toggleRow(indexBlock.block, t("autoIndex"), this.plugin.settings.autoIndex, async (v) => {
			this.plugin.settings.autoIndex = v;
			this.plugin.watcher.setAutoIndex(v);
			await this.plugin.saveSettings();
			if (v) this.plugin.scheduler.resume();
			else this.plugin.scheduler.pause();
			this.refreshPreservingScroll();
		});
		// Auto-embed 开关已撤（用户拍板"去掉"）：嵌入始终跟随索引进行，
		// settings.autoEmbed 保留默认 true 的底层语义（调度器仍读它）。

		// hero 大数字 = 百分比（封顶 100%）；总数未知（totalNotes=0）→「—」淡化。
		// hero 徽章三态（用户拍板"索引完成则旋转图标改成完成✅"）：
		// 运行中 = loader-2 旋转；完成（非运行且分子==总数严格相等）=
		// check-circle 圆形✅；数量不一致（分子≠分母，删除/排除/改名过渡）
		// = 转圈追平（用户拍板 2026-11-12「不一致时应该开始转圈」）；
		// 全新空库（从未索引）= 无图标。heroDone 由 setHero 按分子==总数更新。
		let heroDone = false;
		let runningNow = this.plugin.scheduler.isRunning;
		const updateBadge = (): void => {
			// 完成优先（用户拍板 2026-11-12「百分百之后应该把图标变成✅」）：
			// 分子==分母即 ✅，即使调度器还在跑（扫描/收尾阶段活已干完，转圈
			// 让人误以为还有活）；下一笔真实变更把分子拉回 != 总数 时自然回
			// 转圈。旧逻辑 runningNow 一票压死 is-done，100.0% 也转圈。
			if (heroDone) {
				indexBlock.block.toggleClass("is-running", false);
				indexBlock.block.toggleClass("is-done", true);
				indexBlock.block.toggleClass("is-paused", false);
				setIcon(indexBlock.spinEl, "check-circle");
				return;
			}
			// 暂停徽章（用户拍板"暂停的话这个图标也变成暂停"）：手动暂停
			// （状态栏/进度弹窗/Auto Index 开关）→ pause 图标静态灰。自动
			// 让路（用户操作中/网络退避，isAuto）不在此列——循环仍活着会
			// 自动续跑，若显示暂停会随用户每次点击闪烁。
			const manualPaused = !runningNow
				&& this.plugin.progress.current.isPaused === true
				&& this.plugin.progress.current.isAutoPaused !== true;
			// 数量不一致（用户拍板 2026-11-12「不一致时应该开始转圈」）：
			// 分子≠分母 = 与 vault 还没对齐（真机：索引 1,143 > 总数 1,142，
			// 索引里多一笔待收敛——删除/排除/改名过渡）→ 转圈表达「追平中」，
			// 直到 reconcile/prune 把两侧拉平。暂停优先（暂停下不会收敛，
			// 转圈是撒谎）；空库（total==0）无待办不空转。
			const mismatch = liveTotal > 0 && !manualPaused;
			indexBlock.block.toggleClass("is-running", runningNow || mismatch);
			indexBlock.block.toggleClass("is-done", false);
			indexBlock.block.toggleClass("is-paused", manualPaused);
			// spinEl 在 makeBlock 闭包里，本作用域不可见（拉取代码引用裸名
			// spinEl → ReferenceError，RAG 页整页崩）——用 indexBlock 徽章。
			setIcon(indexBlock.spinEl, manualPaused ? "pause" : "loader-2");
		};
		const setHero = (b: RagBlock, num: number): void => {
			const total = liveTotal;
			if (total === 0) {
				b.valueEl.setText("—");
				b.valueEl.addClass("is-empty");
				// 空态 scaleX(0) 即 .semlink-rag-bar-fill 基础规则——清掉残留
				// 内联 transform（上一轮 num>0 时写入）即回到初始形态。
				b.fillEl.style.removeProperty("transform");
				heroDone = false;
				updateBadge();
				return;
			}
			const pct = Math.min(100, (num / total) * 100);
			b.valueEl.setText(`${pct.toFixed(1)}%`);
			b.valueEl.removeClass("is-empty");
			b.fillEl.style.transform = `scaleX(${pct / 100})`;
			// 严格相等才算完成（用户拍板 2026-11-12「不一致时应该开始转圈」）：
			// num > total（索引比 vault 多一笔，删除/排除/改名未收敛）也算
			// 未完成 → 徽章转圈，直到 reconcile/prune 把两侧拉平。
			heroDone = num === total;
			updateBadge();
		};
		// Rebuild 按钮恒可用（用户拍板「不要 Indexing，保持 Rebuild 随时
		// 可用」）：任何状态都显示 Rebuild、都可点——确认后中止当前索引、
		// 清库从头开始（reindexAll 内部先 abort 并等循环退出）。
		const applyReindexBtn = (): void => {
			const btn = reindexRef?.btn;
			if (!btn) return;
			btn.removeAttribute("disabled");
			btn.setText(t("rebuildBtn"));
		};
		// 运行态判定口径 = scheduler.isRunning（真实循环标志），不读 phase：
		// 手动暂停后 phase 冻结在运行相位且事件流停止、complete() 又不发
		// 事件——按 phase 判定徽章会永久卡死（真机 2026-11-12：暂停后
		// 0% 也转圈）。此状态只供 hero 徽章（旋转/暂停⏸/✅）使用，Rebuild
		// 按钮恒可用与此无关。暂停后循环要等当前批次走完才退出（isRunning
		// 滞后翻转）且此后再无事件，轮询主动收敛。
		let runningPollTimer: number | null = null;
		const stopRunningPoll = (): void => {
			if (runningPollTimer != null) {
				window.clearInterval(runningPollTimer);
				runningPollTimer = null;
			}
		};
		const startRunningPoll = (): void => {
			if (runningPollTimer != null) return;
			runningPollTimer = window.setInterval(() => {
				// 总数副行 500ms 跟拍：扫描枚举阶段几乎不发进度事件（只在
				// 首尾各一次），期间新增文件只有弹窗（2s 轮询）能看见，设置页
				// 会冻在旧值（真机 2026-11-12：987 vs 988 再打架）。零 DB、
				// ~1ms 文件遍历，跟拍无感。
				updateHeroSub();
				if (!this.plugin.scheduler.isRunning) setRunning(false);
			}, 500);
		};
		const setRunning = (running: boolean): void => {
			runningNow = running;
			updateBadge();
			if (running) startRunningPoll();
			else stopRunningPoll();
			if (reindexRef) {
				reindexRef.apply = applyReindexBtn;
			}
			applyReindexBtn();
		};

		// 数值行取数据库真实状态（笔记数），hero 百分比 = 已索引（已嵌入） / 总笔记数。
		// 已嵌入口径 = 至少一个 chunk 带向量的笔记数（getEmbeddedNoteCount），
		// 不读 note_doc_vectors——该表会被算法迁移/换模型清空重建，迁移期恒
		// 为 0；chunk 向量与笔记嵌入同事务落库，进度只增不减。
		// 首查常见于插件刚加载、DB worker 尚在初始化——失败不能静默吞掉
		// （空闲时没有进度事件来重试），退避重试直到 worker 就绪补上数值。
		let statsRetryTimer: number | null = null;
		// 在途去重：轮询与进度事件都会调 refreshStats——上一轮没回来时不叠
		// 加新查询，防止 worker 忙时请求堆积（2026-11-11 饿死事故的教训）。
		let statsRefreshInFlight = false;
		// 嵌入未配置（用户拍板 2026-11-13「没配嵌入模型这边都是 0」）：
		// 四格全 0 + 更新时间「—」。纯分块索引（无向量）对语义检索不可用，
		// 显示 Indexed 1139 会误导「索引能用」。
		const embeddingConfigured = (): boolean =>
			!!this.plugin.settings.embeddingModelKey
			&& activeEmbeddingProvider(this.plugin.settings).apiKey.trim() !== "";
		const paintNotConfigured = (): void => {
			chunkedEl.setText("0");
			vectorizedEl.setText("0");
			embedSkippedEl.setText("0");
			updatedEl.setText("—");
			setHero(indexBlock, 0);
		};
		// 总数副行独立刷新：不依赖 DB 往返——重索引期间 worker 繁忙，
		// getStats 可能连续失败走退避重试，总数若挂在它后面会冻结在旧值
		// （真机复现：状态栏 1016 而副行恒 980）。vault 文件遍历轻量
		// （~千文件 <1ms），失败静默保持旧值。
		const updateHeroSub = (): void => {
			try {
				liveTotal = Math.max(0, this.plugin.scheduler.countIndexableNotes());
			} catch { /* vault 不可用时保持快照 */ }
			indexBlock.heroSub.setText(t("ragTotalSub").replace("{n}", liveTotal.toLocaleString()));
		};
		const refreshStats = async (attempt = 0): Promise<void> => {
			if (statsRefreshInFlight) return;
			statsRefreshInFlight = true;
			try {
				// 嵌入未配置 → 四格全 0 + 更新时间「—」（用户拍板 2026-11-13），
				// 连查询都省——纯分块索引显示 Indexed 有误导性。
				if (!embeddingConfigured()) {
					paintNotConfigured();
					return;
				}
				const [s, embeddedNotes, skippedNotes] = await Promise.all([
					this.plugin.store.getStats(),
					this.plugin.store.getEmbeddedNoteCount(),
					this.plugin.store.getEmbedSkippedNoteCount(),
				]);
				// Indexed 格 = Embedded + Skipped（用户拍板「三处值保持同步」
				// ：设置页 Indexed、进度弹窗分子、状态栏数量同口径同源——
				// 覆盖率分子）。DB 直读，零漂移。
				chunkedEl.setText((embeddedNotes + skippedNotes).toLocaleString());
				vectorizedEl.setText(embeddedNotes.toLocaleString());
				embedSkippedEl.setText(skippedNotes.toLocaleString());
				const idxTime = await this.plugin.store.lastIndexTime();
				paintUpdated(idxTime);
				// 总数副行：hero 的分母口径（用户拍板"横排统计条"——总数不再
				// 与三个结果量平铺），用活总数（拷文件期间即时增长）
				indexBlock.heroSub.setText(t("ragTotalSub").replace("{n}", liveTotal.toLocaleString()));
				// 单 hero 分子 = Embedded + Skipped（用户拍板）：跳过的笔记
				// （空文件/全稀疏）永远不会产生向量，但已被处理完——两者
				// 相加恰为处理完成数，索引收尾时 hero 精确到 100%
				setHero(indexBlock, embeddedNotes + skippedNotes);
				// 写透快照：这次查询的值就是下次打开设置页的首帧缓存
				// （persistRagStatsCache 同步落盘 → 重启后首帧直出）。
				// 5s 轮询下多数轮数值不变——变了才落盘，避免常态性磁盘写。
				const cache = this.plugin.ragStatsCache;
				const changed = !cache.ready
					|| cache.embeddedNotes !== embeddedNotes
					|| cache.skippedNotes !== skippedNotes
					|| cache.indexedNotes !== s.indexedNotes
					|| cache.updatedMs !== idxTime;
				if (changed) {
					Object.assign(cache, {
						indexedNotes: s.indexedNotes,
						embeddedNotes,
						skippedNotes,
						updatedMs: idxTime,
						ready: true,
					});
					this.plugin.persistRagStatsCache();
				}
			} catch (e) {
				if (attempt >= 8) {
					console.warn("[Semlink] index stats unavailable:", e);
					return;
				}
				statsRetryTimer = window.setTimeout(() => void refreshStats(attempt + 1), 1000 * (attempt + 1));
			} finally {
				statsRefreshInFlight = false;
			}
		};
		// 兜底轮询（用户报「没有同步更新」真机 2026-11-12：卡片定格 19:22 的
		// 1,138，DB 早已 1,139——收尾那一笔没落在 15s 节流门内 + 退避 8 次
		// 放弃后，事件驱动的刷新链就断了）。卡片可见期间每 5s 补一查：
		// 运行中跳过（进度事件 + 15s 门负责，防重演 worker 饿死）、后台
		// 标签页跳过、上一轮在途跳过——空闲 worker 上 3 个 RPC 毫秒级，无感。
		let statsPollTimer: number | null = null;
		statsPollTimer = window.setInterval(() => {
			if (document.hidden || runningNow || statsRefreshInFlight) return;
			void refreshStats();
		}, 5000);
		setRunning(this.plugin.scheduler.isRunning);
		updateHeroSub();
		// 首帧先用快照直出（plugin 启动播种/上次查询写透的 ragStatsCache）：
		// 打开 RAG tab 不再空「—」等 DB 往返；下方 refreshStats 照跑纠偏。
		const seed = this.plugin.ragStatsCache;
		if (!embeddingConfigured()) {
			paintNotConfigured();
		} else if (seed.ready) {
			// 首帧同口径（用户拍板「三处值保持同步」）：Indexed = Embedded + Skipped
			chunkedEl.setText((seed.embeddedNotes + seed.skippedNotes).toLocaleString());
			vectorizedEl.setText(seed.embeddedNotes.toLocaleString());
			embedSkippedEl.setText(seed.skippedNotes.toLocaleString());
			setHero(indexBlock, seed.embeddedNotes + seed.skippedNotes);
			// 更新时间格同帧直出（用户拍板「Updated 的时间没有缓存」）
			paintUpdated(seed.updatedMs);
		}
		void refreshStats();

		// 单一合并订阅：进度事件实时刷新运行态 + 总数（不依赖 DB）+ 数值行节流查库（≤1s 一次）
		let lastEmbedRefresh = 0;
		const unIndex = this.plugin.progress.onProgress((e) => {
			if (e.type === "progress") {
				setRunning(this.plugin.scheduler.isRunning);
				// 总数副行不节流（用户拍板「取值统一」，2026-11-12：985 vs 986
				// 当众打架）——vault 文件遍历是主线程轻活（~千文件 <1ms、零 DB
				// 依赖），每个进度事件都跟着刷新。曾与 DB 回查一起压在节流门
				// 内：运行中新增文件时弹窗（2s 轮询）先到 986、设置页滞后 ≤15s。
				updateHeroSub();
				const now = Date.now();
				// 15s 节流：DB 回查（getStats + 两个 COUNT）在 5 万 chunk 级的库上
				// 每次要数百 ms，1s 一次会把 worker 占满、饿死其它 RPC（真机
				// 2026-11-11：设置页开着 → 快照/审计等所有 op 排不上队）。数字
				// 显示由 5s 节流的 ragStatsCache 兜底，视觉无感。
				if (now - lastEmbedRefresh >= 15000) {
					lastEmbedRefresh = now;
					void refreshStats();
				}
				return;
			}
			// 暂停/恢复：按钮在这两个事件瞬间翻转（resume → run() 同步置位
			// isRunning；pause 后循环退出滞后，由上面的轮询收敛到 Rebuild）。
			if (e.type === "pause" || e.type === "resume") {
				setRunning(this.plugin.scheduler.isRunning);
			}
		});
		this.indexCardUnsub = () => {
			unIndex();
			stopRunningPoll();
			if (statsRetryTimer != null) window.clearTimeout(statsRetryTimer);
			if (statsPollTimer != null) window.clearInterval(statsPollTimer);
		};
	}

	private embeddingModelSummary(): string | undefined {
		// 配置了 Key 且带有嵌入模型的供应商 → 当前生效的模型/供应商
		const embeddingProviders = this.plugin.settings.providers.filter(
			(p) => !!p.apiKey.trim() && p.models.some((m) => (m.kind ?? "chat") === "embedding"),
		);
		const currentKey = this.plugin.settings.embeddingModelKey;
		const keyPid = currentKey.split("::")[0] ?? "";
		const keyMid = currentKey.split("::").slice(1).join("::");
		const configuredProvider = embeddingProviders.find((p) => p.id === keyPid);
		const configuredModel = configuredProvider?.models.find(
			(m) => (m.kind ?? "chat") === "embedding" && m.id === keyMid,
		);

		if (configuredProvider && configuredModel) return `${configuredModel.id} · ${configuredProvider.name}`;
		return undefined;
	}

	private openEmbeddingSetup(): void {
		(this.app as unknown as { setting: { close(): void } }).setting.close();
		void this.plugin.openSetupGuide("embed");
	}

	private renderEmbeddingTab(containerEl: HTMLElement): void {
		// reindex 按钮引用前传给状态组的进度订阅（状态组先渲染，维护组后创建）
		const reindexRef: { btn?: HTMLButtonElement; apply?: () => void } = {};
		this.renderIndexCard(containerEl, reindexRef);

		// ── 组「配置」：嵌入模型 + 排除路径（组标题已去，用户拍板） ──
		const configCard = containerEl.createDiv({ cls: "semlink-card semlink-rag-card" });

		const modelRow = configCard.createDiv({ cls: "semlink-row" });
		const modelLabel = modelRow.createDiv({ cls: "semlink-row-label" });
		modelLabel.createDiv({ cls: "semlink-row-title", text: t("ragSemantic") });
		modelLabel.createDiv({
			cls: "semlink-row-desc",
			text: this.embeddingModelSummary() ?? t("ragSemanticHint"),
		});
		const modelBtn = modelRow.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			// 白色普通钮（用户拍板）：不再按配置态切换 primary/secondary
			cls: "semlink-btn-ghost semlink-btn-white",
			// 文案统一用「Setup」（用户拍板"Configure 改成 Setup"）——与
			// 相邻排除路径行的按钮同键（ragSetup）。
			text: t("ragSetup"),
		});
		modelBtn.addEventListener("click", () => this.openEmbeddingSetup());

		const excludeRow = configCard.createDiv({ cls: "semlink-row" });
		const excludeLabel = excludeRow.createDiv({ cls: "semlink-row-label" });
		excludeLabel.createDiv({ cls: "semlink-row-title", text: t("excludePaths") });
		excludeLabel.createDiv({ cls: "semlink-row-desc", text: t("excludePathsShort") });
		const excludeBtn = excludeRow.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			cls: "semlink-btn-ghost semlink-btn-white",
			text: t("ragSetup"),
		});
		excludeBtn.addEventListener("click", () => new ExcludePathsModal(this.app, this.plugin).open());

		// ── 组「维护」：重新索引（破坏性带确认；组标题已去）。暂停/继续
		//    行已整行撤掉（用户拍板）——运行控制只保留进度弹窗与状态栏。 ──
		const maintainCard = containerEl.createDiv({ cls: "semlink-card semlink-rag-card" });

		const reindexRow = maintainCard.createDiv({ cls: "semlink-row" });
		const reindexLabel = reindexRow.createDiv({ cls: "semlink-row-label" });
		reindexLabel.createDiv({ cls: "semlink-row-title", text: t("reindexAll") });
		reindexLabel.createDiv({ cls: "semlink-row-desc", text: t("reindexAllDesc") });
		const reindexBtn = reindexRow.createDiv({ cls: "semlink-row-control" }).createEl("button", {
			cls: "semlink-btn-ghost mod-danger",
			text: t("rebuildBtn"),
		});
		// 数据文件夹行已撤（用户拍板"去掉 Data folder"）：OPFS 位置对普通
		// 用户不可达，文件名+体积无操作价值。
		reindexBtn.addEventListener("click", () => {
			// 随时可点（用户拍板）：确认后中止当前索引、清库从头开始。
			new ConfirmModal(this.app, t("rebuildBtn"), t("reindexConfirm"), () => {
				void this.plugin.reindexAll();
			}).open();
		});
		reindexRef.btn = reindexBtn;
		// 打开页面时索引已在进行 → 按钮直接进入禁用运行态
		// （进度订阅只在事件到来时更新，空闲时没有事件可依赖）。
		reindexRef.apply?.();

		// ── 高级选项（默认收起）：分块 / 批量 / 延迟 / 并发 ──
		// chevron 只 setIcon 一次，开合用 CSS rotate(90deg)；body 展开瞬间
		// 播 reveal 动画（animationend 自移除，面板重渲不动画）。
		const advHead = containerEl.createEl("button", { cls: "semlink-collapse-head", attr: { type: "button", "aria-expanded": "false" } });
		const chev = advHead.createSpan({ cls: "semlink-collapse-chevron" });
		setIcon(chev, "chevron-right");
		advHead.createSpan({ cls: "semlink-collapse-label", text: t("editorAdvancedShow") });
		// -card 修饰：白卡化（背景/圆角/内衬/边距）只归 RAG 高级选项滑块
		// 体——通用 .semlink-collapse-body 不带（MCP Debug 折叠体卡里套卡，
		// 白卡内衬会多出四周空隙）
		const advBody = containerEl.createDiv({ cls: "semlink-collapse-body semlink-collapse-body-card semlink-hidden" });
		advHead.addEventListener("click", () => {
			const open = !advBody.hasClass("semlink-hidden");
			advBody.toggleClass("semlink-hidden", open);
			advHead.toggleClass("is-open", !open);
			advHead.setAttr("aria-expanded", String(!open));
			if (!open) {
				advBody.addClass("semlink-anim");
				advBody.addEventListener("animationend", () => advBody.removeClass("semlink-anim"), { once: true });
				revealCollapsedBody(advHead, advBody);
			}
		});

		// 切块参数（改动后需重建索引）
		new Setting(advBody)
			.setName(t("chunkSize"))
			.addSlider((slider) => {
				showSliderValue(slider.setLimits(200, 2000, 100).setValue(this.plugin.settings.chunkSize));
				return slider.onChange(async (value) => {
					this.plugin.settings.chunkSize = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(advBody)
			.setName(t("chunkOverlap"))
			.addSlider((slider) => {
				showSliderValue(slider.setLimits(0, 500, 50).setValue(this.plugin.settings.chunkOverlap));
				return slider.onChange(async (value) => {
					this.plugin.settings.chunkOverlap = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(advBody)
			.setName(t("batchSize"))
			.addSlider((slider) => {
				showSliderValue(slider.setLimits(1, 128, 1).setValue(this.plugin.settings.batchSize));
				return slider.onChange(async (value) => {
					this.plugin.settings.batchSize = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(advBody)
			.setName(t("requestDelay"))
			.addSlider((slider) => {
				showSliderValue(slider.setLimits(0, 1000, 50).setValue(this.plugin.settings.requestDelayMs));
				return slider.onChange(async (value) => {
					this.plugin.settings.requestDelayMs = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(advBody)
			.setName(t("embedConcurrency"))
			.addSlider((slider) => {
				showSliderValue(slider.setLimits(1, 5, 1).setValue(this.plugin.settings.embedConcurrency ?? 2));
				return slider.onChange(async (value) => {
					this.plugin.settings.embedConcurrency = value;
					await this.plugin.saveSettings();
				});
			});
	}

	// ══════════════════════════════════════
	// MCP settings in the Link tab
	// ══════════════════════════════════════
	private renderMcpSettings(containerEl: HTMLElement): void {
		const running = !!this.plugin.mcpServer;
		const lastError = this.plugin.mcpLastError;
		// 三态：运行中（绿呼吸）/ 已停止（灰）/ 连接失败（红）。失败 =
		// 设置里仍启用、服务未在跑、且留有最近一次启动错误。
		const errored = !running && this.plugin.settings.mcpEnabled === true && !!lastError;
		const mcpUrl = `http://127.0.0.1:${this.plugin.settings.mcpPort}/mcp`;
		const debugUrl = `http://127.0.0.1:${this.plugin.debugMcpServer?.port ?? this.plugin.settings.debugMcpPort ?? 3002}/mcp`;
		const clientServers = this.plugin.settings.mcpClientServers ?? [];

		// 键盘可达：role=button 的行支持 Enter/Space 触发。
		const press = (el: HTMLElement, action: () => void): void => {
			el.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					action();
				}
			});
		};


		// ── 组「内置服务」：semlink 与 semlink-debug 共用一张卡 ──
		const heading = containerEl.createDiv({ cls: "semlink-card-title semlink-link-group-heading" });
		heading.createSpan({ text: t("mcpGroupBuiltIn") });
		const addButton = heading.createEl("button", {
			cls: "semlink-btn-ghost semlink-btn-white semlink-link-group-action semlink-link-group-icon-action",
			attr: { type: "button", "aria-label": t("mcpAddServer") },
		});
		setIcon(addButton, "plus");
		addButton.addEventListener("click", () => new McpServerConfigModal(
			this.app, this.plugin, null, () => rerenderSettingsTab(this),
		).open());
		const card = containerEl.createDiv({ cls: "semlink-card semlink-mcp-card semlink-mcp-built-in-card" });
		const addServerControls = (row: HTMLElement, name: "semlink" | "semlink-debug", url: string, apiKey?: string): HTMLElement => {
			const controls = row.createDiv({ cls: "semlink-row-control semlink-mcp-control" });
			const share = controls.createEl("button", {
				cls: "semlink-mcp-share-btn clickable-icon",
				attr: { type: "button", "aria-label": `${t("mcpRowShare")} ${name}` },
			});
			setIcon(share, "share-2");
			share.addEventListener("click", () => new McpShareModal(this.app, name, url, apiKey).open());
			const configure = controls.createEl("button", {
				cls: "semlink-mcp-share-btn semlink-mcp-settings-btn clickable-icon",
				attr: { type: "button", "aria-label": `${t("configure")} ${name}` },
			});
			setIcon(configure, "settings");
			configure.addEventListener("click", () => new BuiltInMcpConfigModal(
				this.app, this.plugin, name, () => {
					if (this.containerEl.isConnected && this.activeTab === "link") rerenderSettingsTab(this);
				},
			).open());
			return controls;
		};

		// 1) 主行：图标槽（accent 淡染底）+ 右下角状态点 + 名称 + 状态 pill
		//    + desc（失败时展示 mcpLastError 原因）+ 启停开关。
		const mainRow = card.createDiv({ cls: "semlink-row semlink-mcp-row-main" });
		const iconSlot = mainRow.createDiv({
			cls: `semlink-mcp-icon ${running ? "is-running" : errored ? "is-error" : "is-stopped"}`,
		});
		setIcon(iconSlot.createSpan({ cls: "semlink-mcp-icon-img" }), "semlink-logo");
		iconSlot.createSpan({ cls: "semlink-mcp-dot" });
		const mainLabel = mainRow.createDiv({ cls: "semlink-row-label" });
		const nameLine = mainLabel.createDiv({ cls: "semlink-mcp-name-line" });
		nameLine.createSpan({ cls: "semlink-row-title semlink-mcp-name", text: "semlink" });
		nameLine.createSpan({
			cls: `semlink-mcp-pill ${running ? "is-running" : errored ? "is-error" : "is-stopped"}`,
			text: running ? t("mcpRunning") : errored ? t("mcpStatusError") : t("mcpStopped"),
		});
		// desc 即地址（用户拍板"参照 semlink-debug 只留名称、地址、开关"；
		// 失败时仍优先展示原因）
		mainLabel.createDiv({
			cls: "semlink-row-desc semlink-mcp-url",
			text: errored && lastError ? lastError : mcpUrl,
		});
		new ToggleComponent(addServerControls(mainRow, "semlink", mcpUrl, this.plugin.settings.mcpApiKey))
			.setValue(running)
			.onChange(async (v) => {
				// 开关状态持久化：重启 Obsidian 后保持用户选择
				this.plugin.settings.mcpEnabled = v;
				await this.plugin.saveSettings();
				if (v) await this.plugin.startMcpServer();
				else await this.plugin.stopMcpServer();
				rerenderSettingsTab(this);
			});

		const debugRunning = !!this.plugin.debugMcpServer;
		const dRow = card.createDiv({ cls: "semlink-row semlink-mcp-row-main" });
		// 图标/结构完全对齐内置 semlink 卡（用户拍板"semlink-debug 的样式
		// 也修复回来"）：accent 淡染底（去 is-neutral）+ 名称/pill + desc
		// 即地址（去掉 ask·reload 尾巴，窄栏不再折行）
		const dIcon = dRow.createDiv({ cls: `semlink-mcp-icon ${debugRunning ? "is-running" : "is-stopped"}` });
		setIcon(dIcon.createSpan({ cls: "semlink-mcp-icon-img" }), "bug");
		dIcon.createSpan({ cls: "semlink-mcp-dot" });
		const dLabel = dRow.createDiv({ cls: "semlink-row-label" });
		const dNameLine = dLabel.createDiv({ cls: "semlink-mcp-name-line" });
		dNameLine.createSpan({ cls: "semlink-row-title semlink-mcp-name", text: "semlink-debug" });
		dNameLine.createSpan({
			cls: `semlink-mcp-pill ${debugRunning ? "is-running" : "is-stopped"}`,
			text: debugRunning ? t("mcpRunning") : t("mcpStopped"),
		});
		dLabel.createDiv({
			cls: "semlink-row-desc semlink-mcp-url",
			text: debugUrl,
		});
		new ToggleComponent(addServerControls(dRow, "semlink-debug", debugUrl))
			.setValue(this.plugin.settings.debugMcpEnabled === true)
			.onChange(async (v) => {
				this.plugin.settings.debugMcpEnabled = v;
				await this.plugin.saveSettings();
				if (v) await this.plugin.startDebugMcpServer();
				else await this.plugin.stopDebugMcpServer();
				rerenderSettingsTab(this);
			});

		// 外部服务与内置服务共用 MCP Server 标题。
		if (clientServers.length) {
			const extCard = containerEl.createDiv({ cls: "semlink-card semlink-mcp-card" });
			for (const s of clientServers) {
				const row = extCard.createDiv({
					cls: "semlink-row is-clickable semlink-mcp-ext-row",
					attr: { role: "button", tabindex: "0" },
				});
				const extIcon = row.createDiv({ cls: "semlink-mcp-icon is-neutral" });
				setIcon(extIcon.createSpan({ cls: "semlink-mcp-icon-img" }), "plug-zap");
				const extLabel = row.createDiv({ cls: "semlink-row-label" });
				const extNameLine = extLabel.createDiv({ cls: "semlink-mcp-name-line" });
				extNameLine.createSpan({ cls: "semlink-row-title semlink-mcp-name", text: s.name });
				const extPill = extNameLine.createSpan({
					cls: `semlink-mcp-pill ${s.enabled ? "is-on" : "is-off"}`,
					text: t(s.enabled ? "mcpStatusEnabled" : "mcpStatusDisabled"),
				});
				extLabel.createDiv({
					cls: "semlink-row-desc",
					text: s.type === "stdio" ? `${t("mcpTypeLocal")} · ${s.command}` : (s.url ?? ""),
				});
				new ToggleComponent(row.createDiv({ cls: "semlink-row-control" }))
					.setValue(s.enabled)
					.onChange((v) => {
						s.enabled = v;
						// pill 就地更新：开关翻转不整页重渲，状态词/配色即时跟随。
						extPill.setText(t(v ? "mcpStatusEnabled" : "mcpStatusDisabled"));
						extPill.toggleClass("is-on", v);
						extPill.toggleClass("is-off", !v);
						void this.plugin.saveSettings();
					});
				const openExt = (): void => new McpServerConfigModal(this.app, this.plugin, s, () => rerenderSettingsTab(this)).open();
				row.addEventListener("click", (e) => {
					// 避开开关：点 toggle 只翻转，不进配置弹窗。
					if ((e.target as HTMLElement).closest(".checkbox-container")) return;
					openExt();
				});
				press(row, openExt);
			}
		}
	}

	private renderBotTab(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t("botSection")).setHeading();

		// Pro gate (docs/freemium-design.md §3D): the bot surface stays
		// visible-but-locked on the free tier — one badge row + upgrade entry,
		// no bots are started at runtime (syncFeishuBots checks isPro).
		if (!this.plugin.licenseManager.isPro()) {
			const gate = containerEl.createDiv({ cls: "semlink-pro-gate" });
			gate.createSpan({ cls: "semlink-pro-badge", text: "Pro" });
			gate.createSpan({ cls: "semlink-pro-gate-text", text: t("botProDesc") });
			const btn = gate.createEl("button", { cls: "mod-cta", text: t("unlockPro") });
			btn.addEventListener("click", () => {
				new LicenseModal(this.app, this.plugin).open();
			});
			return;
		}

		containerEl.createDiv({ cls: "feishu-prereq", text: t("botPrereq") });

		const bots = this.plugin.settings.feishuBots;
		if (bots.length === 0) {
			containerEl.createDiv({ cls: "feishu-empty", text: t("botEmpty") });
		}

		for (let i = 0; i < bots.length; i++) {
			const bot = bots[i];
			const status = bot.connected ? t("botStatusConnected") : t("botStatusDisconnected");
			let desc = `${t("botAppId")}: ${bot.appId} · ${t("botStatus")}: ${status}`;
			if (bot.bound) {
				desc += ` · ${t("botBound")}`;
			} else if (bot.bindCode) {
				desc += ` · ${t("botBindPending")}（${t("botBindHint").replace("{code}", bot.bindCode)}）`;
			}
			if (bot.lastError) desc += ` · ${bot.lastError}`;

			new Setting(containerEl)
				.setName(bot.name || bot.appId)
				.setDesc(desc)
				.addToggle((toggle) =>
					toggle
						.setValue(bot.enabled)
						.onChange(async (value) => {
							bot.enabled = value;
							await this.plugin.saveSettings();
							rerenderSettingsTab(this);
						})
				)
				.addExtraButton((btn) => {
					btn.extraSettingsEl.setAttr("aria-label", t("botDelete"));
					btn.setIcon("trash").onClick(async () => {
						bots.splice(i, 1);
						await this.plugin.saveSettings();
						rerenderSettingsTab(this);
					});
				});
		}

		// Inline scan-to-add section: the QR appears directly in the settings
		// page and the user scans it with the Feishu app.
		new Setting(containerEl).setName(t("botAddScan")).setHeading();
		this.renderFeishuScan(containerEl);

		// Manual entry as an alternative.
		new Setting(containerEl).addButton((btn) => {
			btn.setButtonText(t("botAddManual")).onClick(() => {
				new AddFeishuBotModal(this.app, this.plugin, () => rerenderSettingsTab(this)).open();
			});
		});
	}

	/** Show the scan QR inline and bind the created app when scanned. */
	private renderFeishuScan(container: HTMLElement): void {
		const box = container.createDiv({ cls: "feishu-scan-box" });
		const statusEl = box.createDiv({ cls: "feishu-scan-status", text: t("botScanWaiting") });

		this.feishuScanHandle?.abort();
		this.feishuScanHandle = startFeishuRegister(
			"Semlink",
			(url) => {
				void QRCode.toDataURL(url, { width: 200, margin: 1 }).then((dataUrl) => {
					if (!box.isConnected) return;
					box.createEl("img", { cls: "feishu-qr", attr: { src: dataUrl, alt: "QR" } });
					statusEl.setText(t("botScanHint"));
				}).catch(() => {
					statusEl.setText(t("botScanError"));
				});
			},
			(status) => {
				statusEl.setText(`${t("botScanWaiting")} (${status})`);
			},
		);

		this.feishuScanHandle.promise
			.then(async (res) => {
				// One-time bind code: the user confirms the binding in Feishu by
				// sending `/bind <code>` to the bot (ZCode-style flow).
				const bindCode = Math.random().toString(36).slice(2, 8).toUpperCase();
				this.plugin.settings.feishuBots.push({
					id: `bot-${Date.now()}`,
					name: res.userName || "Feishu Bot",
					appId: res.appId,
					appSecret: res.appSecret,
					userOpenId: res.userOpenId,
					bindCode,
					bound: false,
					enabled: true,
					connected: false,
				});
				await this.plugin.saveSettings();
				new Notice(`${t("botSaved")} · ${t("botBindHint").replace("{code}", bindCode)}`);
				rerenderSettingsTab(this);
			})
			.catch((e) => {
				if (!box.isConnected) return;
				const msg = e instanceof Error ? e.message : String(e);
				statusEl.setText(`${t("botScanError")}: ${msg}`);
			});
	}
}

/** 外部 MCP 服务器的增/改弹窗：Name + Type（http/sse/stdio）+ URL/Command。
 *  编辑态带 Delete（删除走确认）。内置 semlink 不走这个弹窗。 */
class McpServerConfigModal extends Modal {
	constructor(
		app: App,
		private plugin: SmartVaultPlugin,
		/** null = 新增；否则为被编辑的条目。 */
		private server: McpClientServer | null,
		private onDone: () => void,
	) {
		super(app);
		this.modalEl.addClass("semlink-mcp-edit-modal");
		this.modalEl.addClass("semlink-mcp-client-modal");
		// editor-input/select/footer 的样式都挂在 .smart-vault-settings 下
		this.modalEl.addClass("smart-vault-settings");
	}

	onOpen(): void {
		const editing = this.server !== null;
		this.titleEl.setText(editing ? t("editMcpServer") : t("mcpNew"));
		const { contentEl } = this;

		// ── 行内校验基建：字段包（label + input + 错误行）；blur 展示校验、
		//    input 即时宽恕/复查；保存时聚焦第一个错误字段，不提交。 ──
		const makeField = (host: HTMLElement, label: string, fullWidth = false): { field: HTMLElement } => {
			const field = host.createDiv({ cls: "semlink-mcp-field" });
			field.toggleClass("semlink-mcp-field-full", fullWidth);
			field.createDiv({ cls: "semlink-editor-field-label", text: label });
			return { field };
		};
		const attachError = (field: HTMLElement): ((msg: string) => void) => {
			const errorEl = field.createDiv({ cls: "semlink-mcp-field-error" });
			return (msg: string): void => {
				field.toggleClass("has-error", !!msg);
				errorEl.setText(msg);
			};
		};
		const bindLive = (input: HTMLElement, set: (msg: string) => void, validate: () => string): void => {
			input.addEventListener("input", () => set(validate()));
			input.addEventListener("blur", () => set(validate()));
		};
		const focusField = (input: HTMLElement): void => {
			input.scrollIntoView({ block: "center", behavior: "smooth" });
			input.focus();
		};

		// ── Form / JSON 切换（分段控件居左，同内置服务配置弹窗） ──
		const segRow = contentEl.createDiv({ cls: "semlink-mcp-edit-segrow" });
		const seg = segRow.createDiv({ cls: "semlink-mcp-edit-seg" });
		const formBtn = seg.createEl("button", { cls: "is-active", text: "Form", attr: { type: "button", "aria-pressed": "true" } });
		const jsonBtn = seg.createEl("button", { text: "JSON", attr: { type: "button", "aria-pressed": "false" } });
		const panels = contentEl.createDiv({ cls: "semlink-mcp-edit-panels" });
		const formView = panels.createDiv({ cls: "semlink-mcp-edit-form" });
		const connectionFields = formView.createDiv({ cls: "semlink-mcp-connection-fields" });
		const jsonView = panels.createDiv({ cls: "semlink-mcp-edit-json", attr: { inert: "" } });

		// ── Form: connection fields first, then advanced options ──
		const nameFieldInfo = makeField(connectionFields, t("mcpServerName"));
		const nameInput = nameFieldInfo.field.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "my-mcp-server", spellcheck: "false" },
		});
		nameInput.value = this.server?.name ?? "";
		const setNameError = attachError(nameFieldInfo.field);
		const nameMsg = (): string => (nameInput.value.trim() ? "" : t("mcpNameRequired"));
		bindLive(nameInput, setNameError, nameMsg);

		const typeFieldInfo = makeField(connectionFields, t("mcpServerType"));
		const typeSel = typeFieldInfo.field.createEl("select", { cls: "semlink-editor-select" });
		for (const [value, label] of [["http", "HTTP"], ["sse", "SSE"], ["stdio", "stdio"]] as const) {
			typeSel.createEl("option", { value, text: label });
		}
		typeSel.value = this.server?.type ?? "http";

		const advanced = formView.createEl("details", { cls: "semlink-mcp-advanced" });
		const summary = advanced.createEl("summary", { cls: "semlink-collapse-head" });
		setIcon(summary.createSpan({ cls: "semlink-collapse-chevron", attr: { "aria-hidden": "true" } }), "chevron-right");
		const advancedLabel = summary.createSpan({ cls: "semlink-collapse-label", text: t("editorAdvancedShow") });
		advanced.addEventListener("toggle", () => {
			advancedLabel.setText(t(advanced.open ? "editorAdvancedHide" : "editorAdvancedShow"));
		});
		const advancedFields = advanced.createDiv({ cls: "semlink-mcp-advanced-fields" });
		const timeoutFieldInfo = makeField(advancedFields, t("mcpTimeoutMs"));
		const timeoutInput = timeoutFieldInfo.field.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "30000", spellcheck: "false", inputmode: "numeric" },
		});
		timeoutInput.value = this.server?.timeoutMs ? String(this.server.timeoutMs) : "";
		const setTimeoutError = attachError(timeoutFieldInfo.field);
		const timeoutMsg = (): string => {
			const raw = timeoutInput.value.trim();
			if (!raw) return "";
			const n = Number(raw);
			return Number.isInteger(n) && n > 0 ? "" : t("mcpErrTimeout");
		};
		bindLive(timeoutInput, setTimeoutError, timeoutMsg);

		const protoFieldInfo = makeField(advancedFields, t("mcpProtocolVersion"));
		const protoSel = protoFieldInfo.field.createEl("select", { cls: "semlink-editor-select" });
		for (const [value, label] of [
			["", t("mcpProtocolAuto")],
			["2025-06-18", "2025-06-18"],
			["2025-03-26", "2025-03-26"],
			["2024-11-05", "2024-11-05"],
		] as const) {
			protoSel.createEl("option", { value, text: label });
		}
		protoSel.value = this.server?.protocolVersion ?? "";

		const urlFieldInfo = makeField(connectionFields, t("mcpServerUrl"), true);
		const urlInput = urlFieldInfo.field.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "https://mcp.example.com/mcp", spellcheck: "false" },
		});
		urlInput.value = this.server?.url ?? "";
		const setUrlError = attachError(urlFieldInfo.field);
		const urlMsg = (): string => {
			if (typeSel.value === "stdio") return "";
			return /^https?:\/\//.test(urlInput.value.trim()) ? "" : t("mcpErrUrl");
		};
		bindLive(urlInput, setUrlError, urlMsg);

		const headersField = connectionFields.createDiv({ cls: "semlink-mcp-field semlink-mcp-field-full" });
		const headersHeading = headersField.createDiv({ cls: "semlink-mcp-headers-heading" });
		headersHeading.createSpan({ cls: "semlink-editor-field-label", text: t("mcpServerHeaders") });
		const addHeader = headersHeading.createEl("button", {
			cls: "semlink-mcp-header-button clickable-icon",
			attr: { type: "button", "aria-label": t("mcpHeaderAdd") },
		});
		setIcon(addHeader, "plus");
		const headerList = headersField.createDiv({ cls: "semlink-mcp-header-list" });
		const setHeadersError = attachError(headersField);
		const headerInputs = new Map<HTMLElement, { name: HTMLInputElement; value: HTMLInputElement }>();
		const addHeaderRow = (nameText = "", valueText = ""): HTMLInputElement => {
			const row = headerList.createDiv({ cls: "semlink-mcp-header-row" });
			const input = (label: string, value: string): HTMLInputElement => {
				const field = row.createEl("input", {
					cls: "semlink-editor-input semlink-monospace",
					attr: { type: "text", placeholder: label, "aria-label": label, spellcheck: "false", autocomplete: "off" },
				});
				field.value = value;
				return field;
			};
			const name = input(t("mcpHeaderName"), nameText);
			const value = input(t("mcpHeaderValue"), valueText);
			headerInputs.set(row, { name, value });
			const remove = row.createEl("button", {
				cls: "semlink-mcp-header-button clickable-icon",
				attr: { type: "button", "aria-label": t("remove") },
			});
			setIcon(remove, "x");
			remove.addEventListener("click", () => {
				headerInputs.delete(row);
				row.remove();
				setHeadersError("");
				addHeader.focus({ preventScroll: true });
			});
			return name;
		};
		const setHeaderRows = (entries: Array<[string, string]>): void => {
			headerList.empty();
			headerInputs.clear();
			if (entries.length) entries.forEach(([name, value]) => addHeaderRow(name, value));
			else addHeaderRow();
		};
		setHeaderRows(Object.entries(this.server?.headers ?? {}));
		addHeader.addEventListener("click", () => {
			const name = addHeaderRow();
			headerList.scrollTop = headerList.scrollHeight;
			name.focus({ preventScroll: true });
		});
		headerList.addEventListener("input", () => setHeadersError(""));

		const readHeaders = (): Record<string, string> => Object.fromEntries(
			Array.from(headerInputs.values(), ({ name, value }) => [name.value.trim(), value.value] as const)
				.filter(([name]) => name !== ""),
		);
		const invalidHeader = (): HTMLInputElement | null => {
			setHeadersError("");
			if (typeSel.value === "stdio") return null;
			const seen = new Set<string>();
			for (const { name, value } of headerInputs.values()) {
				const key = name.value.trim();
				if (!key && !value.value) continue;
				const normalized = key.toLowerCase();
				if (!/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/.test(key)) {
					setHeadersError(t("mcpHeaderInvalidName"));
					return name;
				}
				if (seen.has(normalized)) {
					setHeadersError(t("mcpHeaderDuplicate"));
					return name;
				}
				seen.add(normalized);
			}
			return null;
		};

		const cmdFieldInfo = makeField(connectionFields, t("mcpServerCommand"), true);
		const cmdInput = cmdFieldInfo.field.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "npx -y @some/mcp", spellcheck: "false" },
		});
		cmdInput.value = this.server?.command ?? "";
		const setCmdError = attachError(cmdFieldInfo.field);
		const cmdMsg = (): string => {
			if (typeSel.value !== "stdio") return "";
			return cmdInput.value.trim() ? "" : t("mcpErrCommand");
		};
		bindLive(cmdInput, setCmdError, cmdMsg);

		const argsFieldInfo = makeField(connectionFields, t("mcpServerArgs"), true);
		const argsInput = argsFieldInfo.field.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", placeholder: "--port 8080 --verbose", spellcheck: "false" },
		});
		argsInput.value = this.server?.args ?? "";

		// http/sse ↔ stdio 互斥显隐（整字段包切换）
		const syncType = (): void => {
			const isStdio = typeSel.value === "stdio";
			urlFieldInfo.field.toggleClass("semlink-hidden", isStdio);
			headersField.toggleClass("semlink-hidden", isStdio);
			cmdFieldInfo.field.toggleClass("semlink-hidden", !isStdio);
			argsFieldInfo.field.toggleClass("semlink-hidden", !isStdio);
		};
		typeSel.addEventListener("change", () => {
			syncType();
			// 切类型即时复查两端的校验态（隐藏端清错）。
			setUrlError(urlMsg());
			setCmdError(cmdMsg());
		});
		syncType();

		// ── JSON 视图：完整配置（可粘贴 {"name":{…}} / {"mcpServers":{…}} 回填） ──
		jsonView.createDiv({ cls: "semlink-editor-field-label", text: t("mcpFullConfig") });
		const jsonArea = jsonView.createEl("textarea", {
			cls: "semlink-editor-input semlink-monospace",
			attr: { "aria-label": t("mcpFullConfig"), spellcheck: "false" },
		});

		const buildJson = (): string => {
			const isStdio = typeSel.value === "stdio";
			const name = nameInput.value.trim() || "my-mcp-server";
			const timeout = parseInt(timeoutInput.value, 10);
			const server: Record<string, unknown> = { type: typeSel.value };
			if (isStdio) {
				server.command = cmdInput.value.trim();
				server.args = argsInput.value.trim() ? argsInput.value.trim().split(/\s+/) : [];
			} else {
				server.url = urlInput.value.trim();
				const headers = readHeaders();
				if (Object.keys(headers).length > 0) server.headers = headers;
			}
			if (!isNaN(timeout) && timeout > 0) server.timeoutMs = timeout;
			if (protoSel.value) server.protocolVersion = protoSel.value;
			return JSON.stringify({ [name]: server }, null, 2);
		};

		const isJsonView = (): boolean => !jsonView.hasAttribute("inert");
		const setView = (json: boolean): void => {
			if (isJsonView() === json) return;
			formView.toggleAttribute("inert", json);
			jsonView.toggleAttribute("inert", !json);
			formBtn.toggleClass("is-active", !json);
			jsonBtn.toggleClass("is-active", json);
			formBtn.setAttr("aria-pressed", String(!json));
			jsonBtn.setAttr("aria-pressed", String(json));
			if (json) jsonArea.value = buildJson();
		};
		formBtn.addEventListener("click", () => setView(false));
		jsonBtn.addEventListener("click", () => {
			if (isJsonView()) return;
			const invalid = invalidHeader();
			if (invalid) focusField(invalid);
			else setView(true);
		});

		const error = contentEl.createDiv({ cls: "semlink-guide-error semlink-hidden" });

		// ── Footer：编辑态带 Delete（确认框说后果），右侧 Save / Cancel ──
		const footer = contentEl.createDiv({ cls: "semlink-editor-footer is-simple" });
		if (editing) {
			const delBtn = footer.createEl("button", { cls: "semlink-editor-delete-link", text: t("mcpDeleteAction") });
			delBtn.addEventListener("click", () => {
				const targetName = this.server?.name ?? "";
				new ConfirmModal(
					this.app,
					t("mcpDeleteTitle").replace("{name}", targetName),
					t("mcpDeleteBody"),
					() => {
						this.plugin.settings.mcpClientServers = (this.plugin.settings.mcpClientServers ?? []).filter((x) => x.id !== this.server!.id);
						void this.plugin.saveSettings();
						this.close();
						this.onDone();
					},
					t("mcpDeleteAction"),
				).open();
			});
		}
		const cancelBtn = footer.createEl("button", { cls: "semlink-editor-cancel-btn", text: t("cancel") });
		cancelBtn.addEventListener("click", () => this.close());
		const saveBtn = footer.createEl("button", { cls: "semlink-editor-save-btn", text: t("editorSave") });

		saveBtn.addEventListener("click", () => {
			// JSON 视图激活时：解析粘贴的完整配置（{"name":{…}} / {"mcpServers":{…}}）
			// 回填表单，然后走同一条行内校验路径。
			if (isJsonView()) {
				try {
					const parsed = JSON.parse(jsonArea.value) as Record<string, unknown>;
					const servers = (parsed.mcpServers ?? parsed) as Record<string, Record<string, unknown>>;
					const firstKey = Object.keys(servers)[0];
					if (!firstKey || typeof servers[firstKey] !== "object" || servers[firstKey] === null) {
						throw new Error("empty");
					}
					const s = servers[firstKey];
					nameInput.value = firstKey;
					typeSel.value = typeof s.type === "string" ? s.type : (s.command ? "stdio" : "http");
					timeoutInput.value = typeof s.timeoutMs === "number" || typeof s.timeoutMs === "string" ? String(s.timeoutMs) : "";
					protoSel.value = typeof s.protocolVersion === "string" ? s.protocolVersion : "";
					urlInput.value = typeof s.url === "string" ? s.url : "";
					cmdInput.value = typeof s.command === "string" ? s.command : "";
					argsInput.value = Array.isArray(s.args) ? (s.args as unknown[]).map(String).join(" ")
						: typeof s.args === "string" ? s.args : "";
					if (s.headers != null && (typeof s.headers !== "object" || Array.isArray(s.headers))) throw new Error("headers");
					setHeaderRows(Object.entries(s.headers ?? {}).map(([name, value]) => [name, String(value)]));
				} catch {
					error.setText(t("mcpJsonInvalid"));
					error.removeClass("semlink-hidden");
					return;
				}
				syncType();
				setView(false);
			}
			// 行内校验：名称必填 / Timeout 正整数 / URL http 开头 / stdio 命令必填。
			setNameError(nameMsg());
			setTimeoutError(timeoutMsg());
			setUrlError(urlMsg());
			setCmdError(cmdMsg());
			for (const [input, msg] of [
				[nameInput, nameMsg()],
				[urlInput, urlMsg()],
				[cmdInput, cmdMsg()],
				[timeoutInput, timeoutMsg()],
			] as Array<[HTMLInputElement, string]>) {
				if (msg) {
					if (input === timeoutInput) advanced.open = true;
					focusField(input);
					return;
				}
			}
			const name = nameInput.value.trim();
			const isStdio = typeSel.value === "stdio";
			const url = urlInput.value.trim();
			const command = cmdInput.value.trim();
			const args = argsInput.value.trim();
			const protocol = protoSel.value;
			const invalid = invalidHeader();
			if (invalid) {
				focusField(invalid);
				return;
			}
			const headers = readHeaders();
			const timeout = parseInt(timeoutInput.value.trim(), 10);
			const shared = {
				name,
				type: typeSel.value as McpClientServer["type"],
				...(isStdio
					? { command, args: args || undefined }
					: { url, ...(Object.keys(headers).length > 0 ? { headers } : {}) }),
				...(isNaN(timeout) || timeout <= 0 ? {} : { timeoutMs: timeout }),
				...(protocol ? { protocolVersion: protocol } : {}),
			};
			const list = this.plugin.settings.mcpClientServers ??= [];
			if (editing && this.server) {
				Object.assign(this.server, shared);
				if (isStdio) { delete this.server.url; delete this.server.headers; }
				else {
					delete this.server.command;
					delete this.server.args;
					if (!Object.keys(headers).length) delete this.server.headers;
				}
			} else {
				list.push({ id: `mcp-${Date.now()}`, ...shared, enabled: true });
			}
			void this.plugin.saveSettings();
			this.close();
			this.onDone();
		});
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

class BuiltInMcpConfigModal extends Modal {
	constructor(
		app: App,
		private plugin: SmartVaultPlugin,
		private server: "semlink" | "semlink-debug",
		private onSaved: () => void,
	) {
		super(app);
		this.modalEl.addClass("semlink-mcp-edit-modal", "smart-vault-settings");
	}

	onOpen(): void {
		const debug = this.server === "semlink-debug";
		const settings = this.plugin.settings;
		this.titleEl.setText(this.server);
		const form = this.contentEl.createEl("form");
		const portField = form.createEl("label", { cls: "semlink-mcp-field" });
		portField.createSpan({ cls: "semlink-editor-field-label", text: t("mcpPort") });
		const portInput = portField.createEl("input", {
			cls: "semlink-editor-input",
			attr: { type: "text", inputmode: "numeric", value: String(debug ? settings.debugMcpPort ?? 3002 : settings.mcpPort) },
		});
		let keyInput: HTMLInputElement | undefined;
		if (!debug) {
			const keyField = form.createEl("label", { cls: "semlink-mcp-field" });
			keyField.createSpan({ cls: "semlink-editor-field-label", text: t("mcpAccessKey") });
			keyInput = keyField.createEl("input", {
				cls: "semlink-editor-input",
				attr: { type: "password", autocomplete: "off", placeholder: t("mcpAccessKeyPlaceholder") },
			});
			keyInput.value = settings.mcpApiKey;
		}
		const error = form.createDiv({ cls: "semlink-mcp-edit-desc", attr: { role: "alert" } });
		const footer = form.createDiv({ cls: "semlink-editor-footer is-simple" });
		footer.createEl("button", { cls: "semlink-btn-ghost", text: t("cancel"), attr: { type: "button" } })
			.addEventListener("click", () => this.close());
		const save = footer.createEl("button", { cls: "semlink-btn-primary", text: t("editorSave"), attr: { type: "submit" } });
		form.addEventListener("submit", async (event) => {
			event.preventDefault();
			if (save.disabled) return;
			const raw = portInput.value.trim();
			const port = Number(raw);
			if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
				error.setText(t("mcpPortInvalid"));
				portInput.focus();
				return;
			}
			save.disabled = true;
			error.empty();
			try {
				await this.saveConfig(port, keyInput?.value.trim());
				this.close();
				this.onSaved();
			} catch (cause) {
				error.setText(cause instanceof Error ? cause.message : t("noticeMcpFailed"));
			} finally {
				save.disabled = false;
			}
		});
	}

	private async saveConfig(port: number, apiKey?: string): Promise<void> {
		const plugin = this.plugin;
		const settings = plugin.settings;
		const debug = this.server === "semlink-debug";
		const portKey = debug ? "debugMcpPort" : "mcpPort";
		const previousPort = settings[portKey];
		const previousKey = settings.mcpApiKey;
		const portChanged = (previousPort ?? 3002) !== port;
		if (!portChanged && (apiKey === undefined || apiKey === previousKey)) return;
		const running = () => debug ? plugin.debugMcpServer : plugin.mcpServer;
		const restart = portChanged && !!(running() || (debug ? settings.debugMcpEnabled : settings.mcpEnabled));
		const stop = () => debug ? plugin.stopDebugMcpServer() : plugin.stopMcpServer();
		const start = () => debug ? plugin.startDebugMcpServer(false) : plugin.startMcpServer(false);
		if (restart) await stop();
		settings[portKey] = port;
		if (apiKey !== undefined) settings.mcpApiKey = apiKey;
		try {
			if (restart) {
				await start();
				if (!running()) throw new Error(debug ? t("noticeMcpFailed") : plugin.mcpLastError ?? t("noticeMcpFailed"));
			}
			await plugin.saveSettings();
		} catch (cause) {
			if (restart) await stop();
			if (previousPort === undefined) delete settings.debugMcpPort;
			else settings[portKey] = previousPort;
			settings.mcpApiKey = previousKey;
			if (restart) {
				if (debug) await plugin.startDebugMcpServer();
				else await plugin.startMcpServer();
			}
			throw cause;
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** 分享弹窗：把 MCP 服务集成到第三方客户端（Claude Code 接入提示 +
 *  通用 mcpServers JSON），每段带一键复制。 */
class McpShareModal extends Modal {
	constructor(app: App, private name: string, private url: string, private apiKey?: string) {
		super(app);
		this.modalEl.addClass("semlink-mcp-edit-modal");
		this.modalEl.addClass("smart-vault-settings");
	}

	onOpen(): void {
		this.titleEl.setText(t("mcpShareTitle"));
		const { contentEl } = this;

		const copy = (text: string): void => {
			void navigator.clipboard.writeText(text).then(() => new Notice(t("mcpCopied")));
		};

		const section = (label: string, desc: string, code: string): HTMLElement => {
			const wrap = contentEl.createDiv({ cls: "semlink-mcp-share-section" });
			const head = wrap.createDiv({ cls: "semlink-mcp-share-head" });
			const textCol = head.createDiv({ cls: "semlink-mcp-share-text" });
			textCol.createDiv({ cls: "semlink-mcp-share-label", text: label });
			textCol.createDiv({ cls: "semlink-mcp-share-desc", text: desc });
			const copyBtn = head.createEl("button", {
				cls: "semlink-mcp-icon-btn",
				attr: { "aria-label": t("mcpShareCopy") },
			});
			setIcon(copyBtn, "copy");
			copyBtn.addEventListener("click", () => copy(code));
			wrap.createEl("pre", { cls: "semlink-mcp-share-code", text: code });
			return wrap;
		};

		section(
			t("claudeCodeCmd"),
			t("claudeCodeDesc"),
			t("mcpConnectInstruction").replace("{url}", this.url),
		);

		section(
			t("claudeDesktopConfig"),
			t("claudeDesktopDesc"),
			JSON.stringify(
				{
					[this.name]: {
						type: "http",
						url: this.url,
						...(this.apiKey ? { headers: { Authorization: `Bearer ${this.apiKey}` } } : {}),
					},
				},
				null,
				2,
			),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** 排除路径编辑弹窗：Index 面板的「编辑」按钮打开，每行一个前缀。 */
class ExcludePathsModal extends Modal {
	constructor(app: App, private plugin: SmartVaultPlugin) {
		super(app);
		this.modalEl.addClass("semlink-mcp-edit-modal");
		this.modalEl.addClass("smart-vault-settings");
	}

	onOpen(): void {
		this.titleEl.setText(t("excludePaths"));
		const { contentEl } = this;
		contentEl.createDiv({ cls: "semlink-mcp-edit-desc", text: t("excludePathsDesc") });
		const textarea = contentEl.createEl("textarea", { cls: "semlink-editor-input" });
		textarea.rows = 8;
		textarea.placeholder = t("excludePathsPlaceholder");
		textarea.value = this.plugin.settings.excludePaths;
		// 右对齐实时计数：trim 后非空的行数（空行不计入排除规则）。
		const countEl = contentEl.createDiv({ cls: "semlink-exclude-count" });
		const syncCount = (): void => {
			const n = textarea.value.split("\n").map((l) => l.trim()).filter(Boolean).length;
			countEl.setText(t("excludePathCount").replace("{n}", String(n)));
		};
		textarea.addEventListener("input", syncCount);
		syncCount();
		const footer = contentEl.createDiv({ cls: "semlink-editor-footer is-simple" });
		const cancelBtn = footer.createEl("button", { cls: "semlink-btn-ghost", text: t("cancel") });
		cancelBtn.addEventListener("click", () => this.close());
		const saveBtn = footer.createEl("button", { cls: "semlink-btn-primary", text: t("editorSave") });
		saveBtn.addEventListener("click", () => {
			this.plugin.settings.excludePaths = textarea.value;
			void this.plugin.saveSettings().then(() => this.close());
		});
		textarea.focus();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** 视图内嵌设置屏入口（search-view 的设置按钮/管理模型入口共用）：
 *  实例化设置 Tab 并渲染进给定容器，返回 destroy 句柄供退出时清理。 */
export function renderSettingsTabInto(
	container: HTMLElement,
	plugin: SmartVaultPlugin,
	options?: EmbeddedSettingsOptions,
): { destroy(): void; tab: SmartVaultSettingTab } {
	const view = new SmartVaultSettingTab(plugin.app, plugin);
	view.displayInto(container, options);
	return {
		destroy: () => view.destroy(),
		tab: view,
	};
}
