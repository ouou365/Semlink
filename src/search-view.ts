import { encodeChatImage } from "./chat-image";
import { providerLabel } from "./provider-display";
// ========================================
// Semlink - Semantic Search View (Right Sidebar)
// ========================================
// A sidebar panel that lets the user type a natural-language query, runs it
// through the same embed → search pipeline the MCP server uses. Each turn = a
// user query bubble followed by the chat model's answer (grounded in the
// retrieved notes), with a collapsible list of source note cards. If no chat
// provider is configured, it falls back to showing the raw result list.

import { ItemView, MarkdownRenderer, MarkdownView, WorkspaceLeaf, TFile, Vault, Notice, Menu, setIcon, setTooltip } from "obsidian";
import { DocumentScreen, documentLabel } from "./document-screen";
import { readDocumentOptions } from "./document-options";
import { renderDocumentOcrSetup, saveOcrSelection } from "./document-ocr-setup";
import type { VectorStore } from "./vector-store";
import type { EmbeddingClient } from "./embedding-client";
import type { ChatClient, ThinkingStep, ContextBreakdown } from "./chat-client";
	import { capabilities } from "./model-capabilities";
import { effortMode, inferAgentDepth } from "./chat-client";
import { buildCitedCards, normalizeCiteMarkers } from "./cite-cards";
import { ProjectModal } from "./project-modal";
import type { ProjectDef } from "./types";
import type { SearchResult, ChatSession, HistoryMessage, HistorySegment } from "./types";
import { ChatHistoryStore } from "./chat-history";
import { brandLogoOf, formatContextWindow } from "./settings-models";
import { LicenseModal, LicenseInfoModal } from "./license-modal";
import { UsageModal } from "./usage-modal";
import { renderUsageDashboard } from "./usage-screen";
import { renderShareScreen } from "./share-screen";
import { closeAllGuideModals, guideInProgress, onboardingActive, renderGuideHub, renderOnboarding } from "./onboarding";
import { renderSettingsTabInto, type SettingsDetail, type SettingsTab, type SmartVaultSettingTab } from "./settings";
import type SmartVaultPlugin from "../main";
import { SaveNoteModal } from "./save-note-modal";

/** 思考段状态（renderThinkingSteps 分段折叠）：当前未折叠的 <details> 段。
 *  由调用方持有——live 路径逐 step 调用须跨调用持续；完成态一次性渲染后
 *  由 renderThinking 收尾关段。 */
interface ThinkSegState {
	seg: HTMLDetailsElement | null;
	summary: HTMLElement | null;
}
import { ShareQrModal } from "./share-modal";
import { renderSharePage } from "./share-page";
import { ConfirmModal } from "./confirm-modal";
import { getLang, t, LANGUAGES, type Lang } from "./i18n";
import llmIconSvg from "./network-icon.svg";
import { fluentEmojiSvg } from "./fluent-emoji";

export const SEARCH_VIEW_TYPE = "semlink-semantic-search";

const DEFAULT_LIMIT = 10;
const DEFAULT_THRESHOLD = 0.3;

/** Replace an element's contents with the given SVG markup. Uses the DOM
 *  parser instead of innerHTML (keeps the Obsidian lint rules clean) and
 *  yields the exact same element tree for the imported .svg assets. */
function setSvgIcon(el: HTMLElement, svg: string): void {
	el.empty();
	const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
	if (root && root.tagName !== "parsererror") el.appendChild(root);
}

/** Static prompt pool shown on the welcome screen — three are picked at
 *  random each render (icon + i18n key). */
const HOME_SUGGESTION_POOL: Array<{ key: string; icon: string }> = [
	// ── Topic examples / current-note ──
	{ key: "searchSugReading", icon: "📖" },
	{ key: "searchSugCurrentSummary", icon: "📝" },
	// ── Knowledge-base retrieval / aggregation ──
	{ key: "searchSugRecent", icon: "📆" },
	{ key: "searchSugReview", icon: "🧭" },
	{ key: "searchSugDuplicates", icon: "🔍" },
	// ── Knowledge-base organization / management ──
	{ key: "searchSugMonthlyTpl", icon: "📅" },
];

/** Replace hyphens between word chars with non-breaking hyphens (U+2011)
 *  so paths like "S-104_...md" never break right after the dash — they
 *  wrap at "/" instead. Visually identical; safe for markdown syntax
 *  (list dashes and "---" rules don't match the surrounding-word rule). */
function protectHyphens(text: string): string {
	return text.replace(/(?<=[\w\u4e00-\u9fff])-(?=[\w\u4e00-\u9fff])/g, "\u2011");
}

/** Streamed-translation block splitter（用户拍板 2026-11-18「翻译一段就
 *  显示一段」）：从流式累积的译文里解析出已完成的顶层 markdown 单元——
 *  标题/水平线单行成块，段落读到空行成块，列表逐个顶层 li 成块（嵌套
 *  子列表/缩进续行并入当前 li），引用块/表格/围栏代码各自连续成块。末尾
 *  仍在流式中的半截块留在 rest（行有界：不以 \n 结尾的最后一行一律算
 *  未完成，防止标题打到一半就被换入）。行级 best-effort——流结束后的
 *  全量解析才权威（块数对不上时 UI 侧退回整卡渲染兜底）。 */
function parseTranslationUnits(text: string): { units: string[]; rest: string } {
	const units: string[] = [];
	const fenceOf = (line: string): { char: string; len: number } | null => {
		const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
		return m ? { char: m[1][0], len: m[1].length } : null;
	};
	const isHeading = (l: string): boolean => /^#{1,6}\s/.test(l);
	const isHr = (l: string): boolean => /^ {0,3}(?:(-\s*){3,}|(\*\s*){3,}|(_\s*){3,})$/.test(l);
	const isQuote = (l: string): boolean => /^ {0,3}>/.test(l);
	const isTable = (l: string): boolean => /^\s*\|/.test(l);
	const itemOf = (l: string): { indent: number } | null => {
		const m = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+/.exec(l);
		return m ? { indent: m[1].length } : null;
	};
	let cur: string[] = [];
	let curType: "p" | "list" | "quote" | "table" | "code" | null = null;
	let listBase = 0;
	let fence: { char: string; len: number } | null = null;
	const flush = (): void => {
		if (cur.length > 0) units.push(cur.join("\n"));
		cur = [];
		curType = null;
	};
	const lines = text.split("\n");
	// 行有界：最后一行不带换行 = 流式半截 → 摘出并进 rest（下一轮 delta
	// 全量重解析自行归位）。**结尾换行产生的空串尾行必须直接丢弃**——
	// 它不是空行内容：若留在 lines 里会被当作空行 flush，表格块就在
	// 「表头行 + 结尾换行」的瞬间被提前 flush 成残缺 unit（只有表头），
	// drain 渲染消费掉名额后，后续完整表格 unit 因 nextUnit 已越过而
	// 永不渲染（真机 2026-11-19 翻译表格 bug 复盘，DEV 待记）。
	let pending = "";
	if (lines[lines.length - 1] === "") {
		lines.pop();
	} else {
		pending = lines.pop()!;
	}
	for (const line of lines) {
		if (fence) {
			// 闭合围栏（同字符且长度不小于开头、无 info 串）→ 整块代码成单元。
			const close = fenceOf(line);
			if (close && close.char === fence.char && close.len >= fence.len) {
				cur.push(line);
				flush();
				fence = null;
			} else {
				cur.push(line);
			}
			continue;
		}
		const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (open) {
			flush();
			curType = "code";
			fence = { char: open[1][0], len: open[1].length };
			cur.push(line);
			continue;
		}
		if (line.trim().length === 0) {
			flush();
			continue;
		}
		if (isHeading(line) || isHr(line)) {
			// 单行块：出现即完成（该行已带换行边界）。
			flush();
			units.push(line);
			continue;
		}
		const item = itemOf(line);
		if (item) {
			if (curType === "list" && item.indent > listBase) {
				cur.push(line); // 嵌套子列表/缩进续行——并入当前 li 单元
				continue;
			}
			const startingList = curType !== "list";
			flush();
			curType = "list";
			if (startingList) listBase = item.indent;
			cur.push(line);
			continue;
		}
		// 普通行：quote/table 按类型分块；列表的懒续行并入当前 li。
		if (curType === "list") {
			cur.push(line);
			continue;
		}
		const lineType: "p" | "quote" | "table" = isQuote(line) ? "quote" : isTable(line) ? "table" : "p";
		if (lineType !== curType) flush();
		curType = lineType;
		cur.push(line);
	}
	// 半截行继续当前块（下一轮 delta 全量重解析会自行归位）。
	if (pending) {
		cur.push(pending);
	}
	return { units, rest: cur.join("\n") };
}

/** ZCode 式相对天数（条目行右缘）：今天 → 刚刚；≤30 天 → N 天；
 *  再往上按 30 天取整折算 N 个月。 */
function historyDaysAgo(ts: number, now: number): string {
	const DAY = 86400000;
	const a = new Date(ts); a.setHours(0, 0, 0, 0);
	const b = new Date(now); b.setHours(0, 0, 0, 0);
	const days = Math.round((b.getTime() - a.getTime()) / DAY);
	if (days <= 0) return t("historyJustNow");
	if (days <= 30) return t("historyDaysAgoFmt").replace("{n}", String(days));
	return t("historyMonthsAgoFmt").replace("{n}", String(Math.max(1, Math.floor(days / 30))));
}

export class SemanticSearchView extends ItemView {
	private store: VectorStore;
	private client: EmbeddingClient;
	private chatClient: ChatClient;
	private vault: Vault;
	private history: ChatHistoryStore;
	/** Owning plugin — settings + guide state live here. */
	private plugin: SmartVaultPlugin;
	// DOM references
	private inputEl!: HTMLDivElement;
	private messagesEl!: HTMLElement; // scrollable conversation area
	private statusEl!: HTMLElement;   // transient status (no-api-key hint)
	private headerEl!: HTMLElement;   // top header (brand + icon sides)
	private menuBtnEl: HTMLElement | null = null; // history drawer toggle
	private guideHomeBtnEl: HTMLElement | null = null; // 菜单右侧：无对话=对话引导，有对话=回到主页
	// ── 主区域（新标签页）实例的常显历史菜单 ──
	/** persistentMenuOn：菜单显隐偏好。宽度驱动（2026-11-18 用户拍板）：
	 *  视图宽度跨 720px 边界时自动置位（宽=开/窄=关），同侧内 ☰ 手动
	 *  开关不被覆盖；buildingPersistentMenu：layout-change 高频触发下
	 *  防止重复构建；persistentMenuRefresh：抽屉 render 闭包的句柄，
	 *  会话落盘后刷新列表。 */
	private persistentMenuOn = true;
	/** 上一次宽度判定侧（true=宽 >720）：跨界检测用，null=首轮。 */
	private lastWidthSide: boolean | null = null;
	/** 视图宽度直观察：跨 720 边界判定不依赖 layout-change 事件时机。 */
	private widthRO: ResizeObserver | null = null;
	private buildingPersistentMenu = false;
	private persistentMenuRefresh: (() => void) | null = null;
	/** 浮层抽屉（非 docked）的 render 句柄（2026-11-25）：此前只有 docked
	 *  常显抽屉有句柄——浮层开着时编辑项目名保存后 refreshPersistentMenu
	 *  空转，行名停在旧值。关闭抽屉时清 null。 */
	private drawerFloatRefresh: (() => void) | null = null;
	/** 抽屉构建时的语言（2026-11-23）：行标签（更多/项目/对话/用量与统计
	 *  等）在 showHistoryDrawer 构建时经 t() 定格——语言切换后必须整栏
	 *  重建，refreshLanguage 依此判定。 */
	private drawerLang: string | null = null;
	/** 弹窗宽度联动：当前监听 resize 的弹窗 window（换窗/回侧栏时换绑）。 */
	private popoutResizeWin: Window | null = null;
	private restorePopoutTitle: (() => void) | null = null;
	private readonly onPopoutResize = (): void => this.refreshMainTabUI();
	/** Upgrade ✨ entry in the header — visible only on the free tier. */
	private upgradeBtnEl: HTMLElement | null = null;
	/** 对话浮窗按钮（设置左侧）：双形态——侧栏/主区域实例弹出独立窗口
	 *  （picture-in-picture-2），弹窗实例收回侧栏（minimize-2）。图标与
	 *  提示由 refreshMainTabUI 随所在位置切换。 */
	private popoutBtnEl: HTMLElement | null = null;
	/** 上一次 refreshMainTabUI 时按钮所处的形态（false=弹出态，true=收回态），
	 *  用于仅在翻转时重设图标/提示。 */
	private lastPopoutBtnDocked: boolean | null = null;
	private headerRightIconsEl!: HTMLElement; // right icon group (ring + settings)
	private firstQuestionEl!: HTMLElement; // second row: first question in small text
	private firstQuestionTextEl: HTMLElement | null = null;
	private firstQuestion = "";       // first user question (header subtitle)
	/** 主页头部品牌文字元素：会话中固定显示对话标题（2026-11-23 用户拍板
	 *  「标题固定显示为当前对话的第一个提问」），主页显示品牌名。 */
	private brandTextEl: HTMLElement | null = null;
	private headerCompact = false;    // whether the subtitle row is visible
	private contextRingEl!: HTMLElement | null; // context-usage donut
	private contextUsageEl!: HTMLElement | null; // wrapper (hidden until first msg)
	private contextPctEl!: HTMLElement | null;
	private tooltipEl!: HTMLElement | null; // context-usage tooltip
	private tooltipHideTimer: number | null = null; // delayed-hide timer
	// Send-button state machine: idle(send) → loading(spin) → stop(abort).
	private searchBtnEl!: HTMLButtonElement;
	private isGenerating = false;
	/** isGenerating 语义（2026-11-18 多开改造）：= 当前视图会话是否有
	 *  运行在跑。后台化的其他会话运行不置此标志——主页可继续发新消息
	 *  多开；isGenerating 置位点：本会话 runSearch 开始 / loadSession
	 *  打开会跑着的会话 / doNewChat 回主页。 */
	/** Debug runId（runSearch 入口自增）：chatview 的 done/runId 字段来源。
	 *  static 序列号跨实例单调，popout/侧栏双实例也不会撞号。 */
	static runSeq = 0;
	currentRunId = "";
	/** 排队跟进指令：生成中发送的消息先进队列，本轮结束后自动依次执行。
	 *  content 是发送时输入区的克隆（文字+附件 chips 混排），dequeue 时
	 *  原样回填输入区走正常 runSearch 路径。 */
	private queuedFollowUps: Array<{ text: string; content: HTMLElement; images: string[]; segments: ReturnType<typeof this.snapshotSegments> }> = [];
	private queueEl: HTMLElement | null = null;
	/** Citation-marker visibility, toggled per view from the actions row.
	 *  Default OFF — answers read clean; the toggle reveals [n] markers. */
	private showCitations = false;
	/** Project（检索范围限定，2026-11-16）：当前视图选中的项目。null =
	 *  全库；不持久化（每个窗口/会话可各自聚焦）。会话创建时绑定进
	 *  ChatSession.projectId；loadSession 时切回该会话的项目。 */
	private activeProject: ProjectDef | null = null;
	private projectChipEl: HTMLElement | null = null;
	private projectPopupEl: HTMLElement | null = null;
	private activeAskController: AbortController | null = null;
	/** 多开（2026-11-18）：按会话的运行注册表——会话 id → 助手气泡。
	 *  回主页后台化的运行继续写自己的气泡；同会话可随时重挂载查看。 */
	private activeRuns: Map<string, { bubble: HTMLElement }> = new Map();
	/** 会话 id → 该会话在跑的控制器（stop 按钮 / 重发替换时按会话中止）。 */
	private activeControllers: Map<string, AbortController> = new Map();
	/** 后台完成未读：运行结束时用户不在现场的会话 id——抽屉行左槽亮点，
	 *  loadSession 打开即消（视图级瞬态，不持久化）。 */
	private unreadDone: Set<string> = new Set();
	private lastBreakdown: ContextBreakdown | null = null;
	private lastCacheHitRate: number | null = null;
	private modelNameEl: HTMLElement | null = null;
	private modelLabelEl: HTMLElement | null = null;
	private modelTriggerEl: HTMLElement | null = null;
	private modelPopupEl: HTMLElement | null = null;
	/** Time-slot key of the currently shown welcome greeting. */
	private currentWelcomeKey: string | null = null;
	/** Language the current welcome was rendered in (refreshLanguage gates
	 *  its rebuild on this). */
	private welcomeLang: string | null = null;
	/** True while the user re-opened the guide via the header help icon —
	 *  keeps the guide on screen even when first-run state says otherwise
	 *  (cleared when the guide hands the screen back). */
	private guideRequested = false;
	/** Which screen the guide area shows: "hub" (generic entry — site,
	 *  Discord, and the two setup guides as sub-entries), or the catalog
	 *  a sub-entry walks ("chat" default / "embed" from the RAG tab). */
	private guideMode: "hub" | "chat" | "embed" = "hub";
	/** 引导内的「回到开始」（Get Started 图标触发）：临时强制渲染流程第一
	 *  步（供应商/品牌目录），不清除任何已保存进度；用户再次选择供应商
	 *  （onLeaveStart 回调）或离开引导时复位。 */
	private guideStartOverride = false;
	/** 引导的来源界面（返回按钮的去向）：设置页「配置/开始配置」进来是
	 *  settings；主页帮助图标/首次运行没有明确来源，返回即回主页。 */
	private guideReturn: "home" | "settings" = "home";
	/** 显式配置意图进入（openGuide 带 chat/embed mode）：返回直达来源屏
	 *  （用户拍板"从哪里跳进去，就从返回到哪里"，不再落回 hub）；泛入口
	 *  （帮助图标/hub 卡片选择）保持 setup → hub → 来源的层级。 */
	private guideDirect = false;
	// ── 视图内嵌设置屏（替代设置弹窗，形态同 Get Started hub）──
	/** 设置屏打开中：占据欢迎区， chrome 同引导（隐藏输入区/真实头部）。 */
	private settingsMode = false;
	/** 屏幕切换 breadcrumbs（调试探针）：设置屏曾被幽灵路径自动关回主页，
	 *  measure 经 winState 回读这条轨迹定位元凶。仅内存，不影响行为。 */
	screenTrace: string[] = [];
	private pushTrace(tag: string): void {
		const t = new Date();
		const ts = `${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}.${String(t.getMilliseconds()).padStart(3, "0")}`;
		this.screenTrace.push(`${ts} ${tag}`);
		if (this.screenTrace.length > 60) this.screenTrace.splice(0, this.screenTrace.length - 60);
	}
	/** 设置屏深链的初始详情页（undefined = 一级列表）。 */
	private settingsInitialTab: SettingsTab | undefined = undefined;
	/** 嵌入的设置 Tab 实例句柄（退出时 destroy 断开进度订阅）。 */
	private settingsEmbed: { destroy(): void; tab: SmartVaultSettingTab } | null = null;
	/** 会话进行中打开设置屏的快照：退出后原样恢复对话。与用量统计屏
	 *  共用（两屏互斥，同一时刻只有一方持有快照）。 */
	private settingsConvSnapshot: {
		sessionId: string | null;
		firstQuestion: string;
		messages: HistoryMessage[];
	} | null = null;
	/** 抽屉「用量与统计」详情屏开关（2026-11-19 拍板）：与设置屏同占
	 *  欢迎区、互斥；点击抽屉菜单行进入，返回条退出恢复对话/主页。 */
	private detailScreenOpen = false;
	private detailSettingsScrollTop: number | null = null;
	private detailHeaderEl?: HTMLElement;
	private documentScreen?: DocumentScreen;
	private detailScreenKind: "share" | "document-ocr" | SettingsDetail = "documents";
	/** 主页任务清单状态（ZCode 式，2026-11-22）：× 收起（视图生命周期
	 *  内不再出现）+ 换一批的排除集（当前展示的三个键）。 */
	private sugDismissed = false;
	private lastSugKeys = new Set<string>();
	/** Set when the user skips the guide. With no API key configured the
	 *  guide is the default landing page on every fresh view open; skipping
	 *  only dismisses it for the current view session, not forever. */
	private guideDismissed = false;
	/** Home ("new session") button — hidden while the welcome screen is up. */
	private newChatPillEl: HTMLElement | null = null;

	// Current conversation state
	private currentSessionId: string | null = null;
	private currentMessages: HistoryMessage[] = [];
	/** In-flight answer translation (translate action). A new translation or
	 *  a dismiss aborts the previous one — one at a time per view. */
	private activeTranslateController: AbortController | null = null;
	/** 用户消息编辑态（豆包式：气泡原地变身）。暂存原子节点，关闭时精确恢复。 */
	private editingState: {
		turn: HTMLElement;
		bubble: HTMLElement;
		saved: Node[];
		ts: number;
	} | null = null;
	/** Floating scroll-to-bottom button (footer wrapper top edge). */
	private scrollBottomBtn: HTMLElement | null = null;
	/** 输入卡（主页网格借居：updateCompactHeader 随主页态在 contentEl 与
	 *  welcome-home 间搬移，见 2026-11-26 display:contents 清除改造）。 */
	/** 回答操作双模式（2026-11-22 用户拍板）：内联行跟随各自气泡（完全
	 *  展示时），长回答未完全展示 → dock 在消息区与输入卡之间兜底，镜像
	 *  当前正在读的那个回答的操作。由 syncActionDock 随滚动切换。 */
	private standaloneTabs: HTMLElement | null = null;
	private actionDockEl: HTMLElement | null = null;
	private actionDockActionsEl: HTMLElement | null = null;
	private readonly turnActions = new WeakMap<Element, HTMLElement>();
	private dockMirrorTurn: Element | null = null;

	// Dropped note attachments (vault-relative paths) rendered as inline chips
	// mixed with the input text.
	private attachments: string[] = [];
	private noteTray!: HTMLElement;
	private imageTray!: HTMLElement;
	private loadingImages = 0;
	private imageEpoch = 0;
	/** Full-panel drag guidance overlay (shown while dragging over the view). */
	private dragOverlayEl!: HTMLElement;
	/** basename → vault path cache for drop resolution (vault.getFiles() is
	 * expensive on large vaults; build it once and reuse). */
	private basenameCache: Map<string, string> | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		store: VectorStore,
		client: EmbeddingClient,
		vault: Vault,
		chatClient: ChatClient,
		history: ChatHistoryStore,
		plugin: SmartVaultPlugin,
	) {
		super(leaf);
		this.store = store;
		this.client = client;
		this.vault = vault;
		this.chatClient = chatClient;
		// Shared store (created by the plugin) — the LAN share server renders
		// pages from it too, so every surface sees the same sessions.
		this.history = history;
		this.plugin = plugin;
		// 引用标记显隐初始值 = Base 设置行的全局默认（单条回答的 [n] 按钮
		// 仍是会话内临时翻转，见 setCitationsVisible）。
		this.showCitations = plugin.settings.showCiteMarkers;
	}

	getViewType(): string {
		return SEARCH_VIEW_TYPE;
	}

	getDisplayText(): string {
		// 侧栏标签页/标签标题统一品牌名（主区域新标签页同款）
		return "Semlink";
	}

	getIcon(): string {
		return "semlink-logo";
	}

	protected async onOpen(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("semlink-search-view");
		// 引用标记显隐初始值（Base 设置行的全局默认，2026-11-13）
		contentEl.toggleClass("semlink-show-citations", this.showCitations);

		// ── Header (top, fixed) — left icons | centered brand | right icons ──
		const header = contentEl.createDiv({ cls: "semlink-search-header" });
		this.headerEl = header;
		// Left icon group: history menu + new-session (pencil).
		const leftIcons = header.createDiv({ cls: "semlink-search-header-side" });
		const menuBtn = leftIcons.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
			attr: { "aria-label": t("historyTitle") },
		});
		this.menuBtnEl = menuBtn;
		setIcon(menuBtn, "menu");
		menuBtn.addEventListener("click", () => {
			// 构建中（history.load 的 await 间隙）先忽略点击。
			if (this.buildingPersistentMenu) return;
			// 宽态（>720）：☰ = 常显菜单开关（2026-11-18 用户拍板）——收起
			// 后 DOM 已拆除，再点要重建 docked 抽屉并让对话区宽度重算
			// （refreshMainTabUI 统一走 padding/拆建），而非弹浮层盖住内容。
			if (!this.isNarrowWidth()) {
				this.persistentMenuOn = !this.persistentMenuOn;
				this.refreshMainTabUI();
				return;
			}
			// 窄态：浮层抽屉（已在 → togglePersistentMenu 收/展；否则新开）
			if (this.hasPersistentMenu()) this.togglePersistentMenu();
			else void this.showHistoryDrawer();
		});
		// 菜单右侧的动态按钮：主页（无对话）= 对话引导入口；有对话 = 回到主页。
		// 具体形态由 updateHomeIconVisibility() 随会话状态切换。
		const guideHomeBtn = leftIcons.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
		});
		this.guideHomeBtnEl = guideHomeBtn;
		setIcon(guideHomeBtn, "help-circle");
		// 点击行为由 updateHomeIconVisibility() 按状态以 onclick 重绑
		guideHomeBtn.onclick = () => this.openGuide();
		// Usage & cost dashboard (Pro view; recording itself runs for all).
		// Usage & Cost dashboard — entry hidden for now (feature stays wired:
		// flip this flag to bring the header button back).
		const usageDashboardEnabled = false;
		if (usageDashboardEnabled) {
			const usageBtn = leftIcons.createEl("button", {
				cls: "semlink-search-icon-btn clickable-icon",
				attr: { "aria-label": t("usageTitle") },
			});
			setIcon(usageBtn, "gauge");
			usageBtn.addEventListener("click", () => new UsageModal(this.app, this.plugin).open());
		}

		// Centered brand (2026-11-19 拍板：头部不显示 ✨ 图标，只留文字——
		// 与设置屏「中央只留页面名文字」同一口径；品牌 ✦ 仍活在 tab/ribbon)。
		const brand = header.createDiv({ cls: "semlink-search-brand-group" });
		this.brandTextEl = brand.createDiv({ cls: "semlink-search-brand", text: "Semlink" });
		// Right icon group: settings.
		const rightIcons = header.createDiv({ cls: "semlink-search-header-side semlink-search-header-right" });
		this.headerRightIconsEl = rightIcons;
		// Upgrade entry (✨): one of the three standing Pro entry points
		// (header, settings, locked items). Hidden the moment a license
		// activates — refreshLicenseUI() runs on every settings save.
		const upgradeBtn = rightIcons.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon semlink-upgrade-btn",
			attr: { "aria-label": t("upgradeProBtn") },
		});
		this.upgradeBtnEl = upgradeBtn;
		// 可见性按许可态收敛——必须在 upgradeBtnEl 赋值之后调（此前放在
		// 按钮创建之前，?. 短路成 no-op：Pro 用户重启/重载后 ✨ 恒显示，
		// 直到会话内再次 saveSettings 才藏——2026-11-18 用户实测截图）。
		this.refreshLicenseUI();
		// 许可证图标（2026-11-19 拍板）：原 ✨ sparkle 星形让位给品牌 logo，
		// 入口改用 gem（宝石=Pro 高级感；曾用 id-card，用户改拍板 gem）。
		setIcon(upgradeBtn, "gem");
		upgradeBtn.addEventListener("click", () => {
			// ✨ 入口按许可状态分流：免费态 = 升级营销窗；Pro 态 = Eagle 式
			// About 窗（LicenseModal 的 Pro 分支只有状态行 + 停用，观感近空，
			// 用户反馈"弹窗是空的"；且状态切换瞬间按钮可见性可能与点击时
			// 实际状态错位，这里以点击时的 isPro 为准）。
			if (this.plugin.licenseManager.isPro()) {
				new LicenseInfoModal(this.app, this.plugin).open();
			} else {
				new LicenseModal(this.app, this.plugin).open();
			}
		});
		const settingsBtn = rightIcons.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon semlink-header-settings",
			attr: { "aria-label": t("openSettings") },
		});
		setIcon(settingsBtn, "settings");
		settingsBtn.addEventListener("click", () => this.openSettingsScreen());
		// 对话浮窗（设置右侧）：同一颗按钮双形态——侧栏/主区域实例弹出
		// （picture-in-picture-2），独立弹窗实例收回侧栏（minimize-2）。
		// 两个方向都保留视图实例，当前会话/引导状态不丢；图标与提示由
		// refreshMainTabUI 随所在位置切换。
		const popoutBtn = rightIcons.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
			attr: { "aria-label": t("popOutWindow") },
		});
		this.popoutBtnEl = popoutBtn;
		setIcon(popoutBtn, "picture-in-picture-2");
		popoutBtn.addEventListener("click", () => this.togglePopout());
		// Second header row: the first question in small text. It appears
		// only while the first question is scrolled under the header (see
		// updateCompactHeader) so the conversation topic stays visible.
		const firstQ = header.createDiv({ cls: "semlink-search-first-question" });
		this.firstQuestionTextEl = firstQ.createSpan({ cls: "semlink-search-first-question-text" });

		// ── Conversation area (middle, scrollable) ──
		this.statusEl = contentEl.createDiv({ cls: "semlink-search-status" });
		this.messagesEl = contentEl.createDiv({ cls: "semlink-search-messages" });
		this.renderWelcome();

		// Show the subtitle row once the first question hides under the header.
		this.registerDomEvent(this.messagesEl, "scroll", () => this.updateCompactHeader());

		// The greeting is time-based — refresh it automatically when the time
		// slot changes (e.g. 11:59 → 12:00), no reload needed. Only re-renders
		// while the welcome is still visible (before the first message), and
		// never while the setup guide owns the screen (it would wipe the
		// user's in-progress form input).
		this.registerInterval(
			window.setInterval(() => {
				const key = this.welcomeKeyForHour();
				if (key === this.currentWelcomeKey) return;
				this.pushTrace(`60s-timer slot ${this.currentWelcomeKey}->${key} settings=${this.settingsMode}`);
				// Same predicate renderWelcome uses: never wipe the guide (and
				// its in-progress form input) while it owns the screen.
				if (this.guideModeActive()) return;
				const existing = this.messagesEl.querySelector(".semlink-search-welcome");
				if (!existing) return;
				this.messagesEl.empty();
				this.renderWelcome();
			}, 60_000),
		);

		// ── 回答操作 dock（2026-11-22 双模式方案） ──
		// 长回答未完全展示（其内联操作行滚出视口）时在消息区与输入卡之间
		// 兜底出现，镜像当前正在读的回答的操作；内联行回到视口即隐藏
		// （跟随模式接管）。内容由 syncActionDock 随滚动切换重建。
		const actionDock = contentEl.createDiv({ cls: "semlink-search-action-dock semlink-hidden" });
		this.actionDockEl = actionDock;
		this.actionDockActionsEl = actionDock.createDiv({ cls: "semlink-search-action-dock-actions" });

		// ── Input footer (bottom, fixed) ──
		const footer = contentEl.createDiv({ cls: "semlink-search-footer" });
		const quickTools = footer.createDiv({ cls: "semlink-home-quick-tools" });
		const converter = quickTools.createEl("button", {
			cls: "semlink-home-quick-tool",
			attr: { type: "button" },
		});
		setIcon(converter.createSpan({ cls: "semlink-home-quick-tool-icon", attr: { "aria-hidden": "true" } }), "file-output");
		converter.createSpan({ cls: "semlink-home-quick-tool-label", text: documentLabel() });
		converter.addEventListener("click", () => this.openDetailScreen("documents"));


		// 模型选择器（原独立工具栏行）：现在直接挂到输入卡底部行左端——
		// 工具栏整行删除，把一行高度还给内容。创建于卡片之后移动过去。
		const modelTrigger = footer.createSpan({ cls: "semlink-search-model-trigger" });
		this.modelNameEl = modelTrigger.createSpan({ cls: "semlink-search-model-name" });
		setSvgIcon(this.modelNameEl, llmIconSvg);
		this.modelLabelEl = modelTrigger.createSpan({ cls: "semlink-search-model-label" });
		this.updateModelLabel();
		// Visible dropdown affordance on the right — the whole trigger opens
		// the model-switcher popup.
		const modelCaret = modelTrigger.createSpan({ cls: "semlink-search-model-caret" });
		setIcon(modelCaret, "chevron-down");
		this.modelTriggerEl = modelTrigger;
		modelTrigger.addEventListener("click", (e) => {
			e.stopPropagation();
			this.toggleModelPopup();
		});
		// 点外部关闭挂在 contentEl（随视图跨窗迁移）；弹层本身挂在 body
		// 上、不经过 contentEl 冒泡，弹层内部的点击由各自行处理器关闭。
		this.registerDomEvent(this.contentEl, "click", () => this.hideModelPopup());
		const wrapper = footer.createDiv({ cls: "semlink-search-input-wrapper" });
		// Drag & drop is handled on the WHOLE input wrapper. preventDefault +
		// stopPropagation keeps Obsidian from treating the drop as a link
		// insert / file open. Dropped notes become inline chips inside the
		// contenteditable input, mixed with the typed text.
		let dragDepth = 0;
		wrapper.addEventListener("dragover", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
			wrapper.addClass("semlink-attach-bar-drag");
		});
		wrapper.addEventListener("dragenter", (e) => {
			e.preventDefault();
			e.stopPropagation();
			dragDepth++;
			wrapper.addClass("semlink-attach-bar-drag");
		});
		wrapper.addEventListener("dragleave", () => {
			dragDepth = Math.max(0, dragDepth - 1);
			if (dragDepth === 0) wrapper.removeClass("semlink-attach-bar-drag");
		});
		// Obsidian installs document-level drop handlers (open file / insert
		// link) that can swallow the drop before it ever bubbles up to our
		// wrapper. Grab the drop in the CAPTURE phase, scoped to the input
		// wrapper, so vault-file drops always reach us first.
		this.registerDomEvent(
			document,
			"drop",
			(e) => {
				const target = e.target;
				if (!(target instanceof Element) || !target.closest(".semlink-search-input-wrapper")) return;
				e.preventDefault();
				e.stopPropagation();
				dragDepth = 0;
				wrapper.removeClass("semlink-attach-bar-drag");
				void this.handleFileDrop(e);
			},
			true,
		);
		// WHOLE-PANEL drag & drop: dropping notes anywhere in the view (not
		// just the input) attaches them, with a guidance overlay shown while
		// dragging. The overlay guides the user; the drop reuses the same
		// handleFileDrop path (dedup makes double-handling safe).
		this.dragOverlayEl = contentEl.createDiv({ cls: "semlink-drag-overlay semlink-hidden" });
		this.dragOverlayEl.createSpan({ cls: "semlink-drag-overlay-text", text: t("dragOverlayHint") });

		let panelDragDepth = 0;
		const isSessionDrag = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes("text/semlink-session");
		// 设置屏/引导屏不支持拖放附加（用户指出：overlay 压暗整个设置界面
		// 且无输入框可落）——直接放行给 Obsidian 默认行为（拖文件=打开），
		// 不显示 overlay、不抢 drop。
		const dragSuppressed = (): boolean => this.settingsMode || this.guideModeActive();
		contentEl.addEventListener("dragover", (e) => {
			if (isSessionDrag(e) || dragSuppressed()) return;
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
		});
		contentEl.addEventListener("dragenter", (e) => {
			if (isSessionDrag(e) || dragSuppressed()) return;
			e.preventDefault();
			e.stopPropagation();
			panelDragDepth++;
			this.dragOverlayEl.removeClass("semlink-hidden");
		});
		contentEl.addEventListener("dragleave", (e) => {
			if (isSessionDrag(e) || dragSuppressed()) return;
			e.preventDefault();
			e.stopPropagation();
			panelDragDepth = Math.max(0, panelDragDepth - 1);
			if (panelDragDepth === 0) this.dragOverlayEl.addClass("semlink-hidden");
		});
		// Capture-phase drop on document (Obsidian's own handlers would
		// otherwise swallow it), scoped to this panel. The input-wrapper
		// handler above still runs first for its own zone; handleFileDrop is
		// idempotent, so double delivery is harmless.
		this.registerDomEvent(
			document,
			"drop",
			(e) => {
				const target = e.target;
				if (!target || !this.contentEl.contains(target as Node)) return;
				if (this.documentScreen?.handleDrop(e)) return;
				// Internal history-session drags (folder filing in the drawer)
				// are handled by their own row-level drop targets — let them
				// pass through instead of treating them as file drops.
				if (e.dataTransfer?.types.includes("text/semlink-session")) return;
				e.preventDefault();
				e.stopPropagation();
				panelDragDepth = 0;
				this.dragOverlayEl.addClass("semlink-hidden");
				void this.handleFileDrop(e);
				this.inputEl.focus();
			},
			true,
		);
		// 排队跟进指令卡片容器（生成中发送的消息在此排队，卡片贴在输入行上方）
		this.queueEl = wrapper.createDiv({ cls: "semlink-queue semlink-hidden" });
		// 回到底部浮动钮（Flova 式 ↓）：长对话上滚离开底部时出现，骑跨
		// wrapper 上缘居中；点击平滑回底。显隐由 updateCompactHeader 驱动。
		const scrollBottomBtn = wrapper.createDiv({
			cls: "semlink-scroll-bottom-btn",
			attr: { "aria-label": t("scrollBottom") },
		});
		setIcon(scrollBottomBtn.createSpan({ cls: "semlink-scroll-bottom-icon" }), "arrow-down");
		scrollBottomBtn.addEventListener("click", () => {
			this.messagesEl.scrollTo({ top: this.messagesEl.scrollHeight, behavior: "smooth" });
		});
		this.scrollBottomBtn = scrollBottomBtn;
		this.imageTray = wrapper.createDiv({ cls: "semlink-note-tray" });
		this.noteTray = wrapper.createDiv({ cls: "semlink-note-tray" });
		const inputRow = wrapper.createDiv({ cls: "semlink-search-input-row" });
		// Contenteditable input so dropped-note chips can mix INLINE with the
		// typed text (a plain textarea can only hold text).
		this.inputEl = inputRow.createDiv({
			cls: "semlink-search-input",
			attr: {
				contenteditable: "true",
				role: "textbox",
				"aria-multiline": "true",
				"data-placeholder": t("searchPlaceholder"),
				"aria-label": t("searchPlaceholder"),
			},
		});
		this.inputEl.addEventListener("keydown", (e) => {
			if (e.key !== "Enter" || e.isComposing) return;
			if (e.ctrlKey || e.metaKey) {
				// Ctrl+Enter: insert a newline via the Range API — browsers'
				// execCommand("insertLineBreak") is unreliable in some hosts,
				// and the default action may be swallowed elsewhere.
				e.preventDefault();
				this.insertLineBreakAtCaret();
				return;
			}
			if (e.shiftKey) return; // Shift+Enter: default contenteditable newline.
			// Plain Enter sends.
			e.preventDefault();
			// While generating, Enter must not spawn a second run.
			if (this.isGenerating) return;
			void this.runSearch();
			// Scroll to the bottom right away so the new message and the
			// loading state are immediately visible.
			this.scrollToBottom();
		});
		// Paste: keep rich HTML out of the chip DOM. [[...]] tokens are
		// resolved back into styled wiki links (highlight + click-to-open +
		// attachment tracking); everything else inserts as plain text.
		this.inputEl.addEventListener("paste", (e) => {
			e.preventDefault();
			const files = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith("image/"));
			if (files.length) { void this.addImages(files); return; }
			const text = e.clipboardData?.getData("text/plain") || "";
			this.insertTextWithWikilinks(text);
		});
		// Browsers insert a <br> when text next to an atomic chip is deleted
		// (to keep the caret on a visible line) — that forced line break would
		// push the chip onto a second line. Clean those artifacts up, and keep
		// the attachment list in sync with the wiki links actually in the input
		// (a link may be removed via backspace or cut).
		this.inputEl.addEventListener("input", () => {
			this.syncAttachmentsFromInput();
			this.sanitizeInputLayout();
			// 生成中打字实时切换按钮形态：有内容=发送(入队)，空=停止。
			if (this.isGenerating) {
				this.setSendButtonState("stop");
			}
		});
		// Cut: the browser will not delete contenteditable=false wiki links on
		// its own — copy the selection and remove it via the Range API.
		this.inputEl.addEventListener("cut", (e) => {
			e.preventDefault();
			const sel = this.viewWin.getSelection();
			if (!sel || sel.rangeCount === 0 || !this.inputEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
				return;
			}
			const text = sel.toString();
			if (!text) return;
			void navigator.clipboard.writeText(text);
			sel.getRangeAt(0).deleteContents();
			this.syncAttachmentsFromInput();
			this.sanitizeInputLayout();
		});

		// Expand/send row inside the input box：模型选择器在本行左端，
		// 展开/发送按钮靠右（原独立工具栏行已删除）。
		const modelEl = wrapper.createDiv({ cls: "semlink-search-model" });
		modelEl.prepend(modelTrigger);
		// ── Project chip（用户拍板 2026-11-18 二次：会话归属/检索范围合一，
		// 居输入卡底部行、模型选择器右侧；头部徽章条带与输入框上方选择带
		// 均撤除——单一标识、不占额外行）。无项目 = 全部笔记，点击弹层
		// 切换/新建/编辑；弹层仿 modelPopup（body 懒创建 + repatriate 迁窗）。
		// loadSession 会把 activeProject 同步回会话绑定项目，chip 即会话
		// 归属标识。
		const projectChip = modelEl.createDiv({ cls: "semlink-project-chip", attr: { tabindex: "0" } });
		this.projectChipEl = projectChip;
		projectChip.addEventListener("click", (e) => {
			e.stopPropagation();
			this.toggleProjectPopup();
		});
		this.renderProjectChip();
		// 点外部关闭挂在 contentEl（随视图跨窗迁移）；弹层本身挂在 body
		// 上、不经过 contentEl 冒泡，弹层内部的点击由各自行处理器关闭。
		this.registerDomEvent(this.contentEl, "click", () => this.hideProjectPopup());

		// 展开按钮已摘（2026-11-25 用户拍板「算了去掉这个按钮吧」）——
		// 输入框恒单行，无展开/收起态；发送按钮接管 margin-left:auto 右推。

		// Context-usage ring lives in the model row, immediately LEFT of the
		// expand/collapse toggle. Hidden until the first message is sent (no
		// context usage to show on an empty conversation).
		const modelLabel = this.chatClient.getActiveModelLabel();
		// Context-usage ring entry hidden for now (rendering stays wired —
		// delete this flag condition to bring it back).
		const contextUsageEnabled = false;
		if (contextUsageEnabled && modelLabel && this.chatClient.getActiveContextWindow()) {
			const usageEl = modelEl.createDiv({ cls: "semlink-context-usage" });
			const ringEl = usageEl.createDiv({ cls: "semlink-context-ring" });
			const ringSvg = ringEl.createSvg("svg", { attr: { viewBox: "0 0 36 36" } });
			ringSvg.createSvg("circle", { cls: "ring-bg", attr: { cx: 18, cy: 18, r: 15.9 } });
			ringSvg.createSvg("circle", { cls: "ring-fg", attr: { cx: 18, cy: 18, r: 15.9 } });
			this.contextRingEl = ringEl;
			this.contextPctEl = null;
			this.contextUsageEl = usageEl;
			usageEl.addClass("semlink-hidden");
			// 位置：usage 创建于发送按钮之前（createDiv 默认 append），自然
			// 落在按钮左侧——原 insertBefore(expandBtn) 随展开按钮摘除。

			// Tooltip with the context breakdown, shown on hover. Created
			// lazily on document.body so `position: fixed` is never thrown off
			// by transformed/clipping ancestors inside the Obsidian leaf.
			this.tooltipEl = null;
			usageEl.addEventListener("mouseenter", () => this.showContextTooltip());
			usageEl.addEventListener("mouseleave", () => {
				// Delayed hide: the tooltip floats a few px away, so moving the
				// mouse across the gap must not dismiss it instantly. The tooltip's
				// own mouseenter cancels the timer.
				if (this.tooltipHideTimer) window.clearTimeout(this.tooltipHideTimer);
				this.tooltipHideTimer = window.setTimeout(() => this.hideContextTooltip(), 200);
			});
		} else {
			this.contextRingEl = null;
			this.contextPctEl = null;
			this.contextUsageEl = null;
			this.tooltipEl = null;
		}

		// Send button lives on the model row (right side), not beside the input.
		// State machine: send → loading(spin) → stop(click aborts the run) → send.
		const searchBtn = modelEl.createEl("button", {
			cls: "semlink-search-btn",
			attr: { "aria-label": t("searchSend") },
		});
		this.searchBtnEl = searchBtn;
		setIcon(searchBtn, "arrow-up");
		searchBtn.addEventListener("click", () => {
			if (this.isGenerating) {
				// 生成中：输入框有内容 = 发送（入队跟进指令）；空 = 中止。
				if (this.imageTray.childElementCount || this.extractInputText().trim()) {
					void this.runSearch();
					this.scrollToBottom();
					return;
				}
				// 中止当前视图会话的运行（多开：其他会话的后台运行不受影响）。
				const curCtl = this.currentSessionId
					? this.activeControllers.get(this.currentSessionId)
					: null;
				curCtl?.abort();
				this.setSendButtonState("idle");
				return;
			}
			void this.runSearch();
			this.scrollToBottom();
		});

		// 未配置提示已由引导/上手清单承载，不再显示纯文字提示。

		// 主区域（新标签页）实例：常显历史菜单 + 专属底色。布局变化（拖动
		// 换区）后由 layout-change 重新校正；侧栏实例两类样式都不挂。
		this.refreshMainTabUI();
		// 宽度直观察（2026-11-18 拍板 >720 自动展开菜单）：layout-change
		// 不覆盖全部宽度变化源（如程序化 setStyle），ResizeObserver 兜底
		// 使跨 720 边界判定不漏拍。
		this.widthRO = new ResizeObserver(() => this.refreshMainTabUI());
		this.widthRO.observe(this.contentEl);
		this.registerEvent(this.app.workspace.on("layout-change", () => {
			this.refreshMainTabUI();
			this.adoptLeafWindow();
		}));
		this.updateCompactHeader();
	}

	/** 视图记录的所在文档（adoptLeafWindow 用它判断整叶迁移）。 */
	private lastViewDoc: Document | null = null;

	/** 视图整叶在主窗 ↔ 弹窗之间迁移后，把引导区重渲染到当前窗口。
	 *  引导里的咖啡杯 canvas 动画循环绑在挂载时的窗口上（coffee-canvas
	 *  另有 1s 探测器兜底，但旧窗口被遮挡后定时器同样被节流，感知要
	 *  ~3s）；迁移后当场重渲染——canvas 直接挂载在当前窗口，弹窗里秒出。
	 *  会话视图不受影响（无 canvas）。force：lastViewDoc 已与当前文档
	 *  一致时也重渲染（moveLeafToPopout 同步完成，调用时序上可能"看似
	 *  未迁移"，但 DOM 已在别的窗口）。 */
	private adoptLeafWindow(force = false): void {
		const doc = this.contentEl.ownerDocument;
		if (!force) {
			if (this.lastViewDoc === null) {
				this.lastViewDoc = doc;
				return;
			}
			if (doc === this.lastViewDoc) return;
		}
		this.lastViewDoc = doc;
		if (this.guideModeActive() && !this.settingsMode) {
			this.messagesEl.empty();
			this.renderWelcome();
		}
	}

	/** 对话顶栏与设置屏共用：弹出 ↔ 收回（双形态按钮的动作）。 */
	private togglePopout(): void {
		// 已在弹窗中：收回侧栏（保留实例，方向与弹出相反）
		if (this.inPopoutWindow()) {
			this.dockPopoutBack();
			return;
		}
		try {
			// 宽度需容纳常显菜单(300px)+对话区
			const startDoc = this.contentEl.ownerDocument;
			this.app.workspace.moveLeafToPopout(this.leaf, {
				size: { width: 780, height: 720 },
			});
			// moveLeafToPopout 返回时 DOM 可能还没搬进弹窗窗口（窗口创建
			// 异步）——立刻重渲染只会把 canvas 挂回旧窗口（循环绑着被
			// 遮挡的主窗 rAF，咖啡杯空白数秒）。轮询等真正迁移完成再
			// 强制重渲染一次，canvas 一出生就挂在弹窗窗口。
			const waitAdopt = (): void => {
				let tries = 0;
				const tick = (): void => {
					tries++;
					if (this.contentEl.ownerDocument !== startDoc || tries > 80) {
						this.adoptLeafWindow(true);
						return;
					}
					window.setTimeout(tick, 50);
				};
				tick();
			};
			waitAdopt();
			// 置位后，插件的 window-close 处理器会在弹窗关闭、且已无
			// 任何 Semlink 视图时自动把主页放回右侧栏
			this.plugin.semlinkPopoutActive = true;
		} catch {
			// 移动端或 Electron 过旧不支持 popout（API 文档明确会抛错）
			new Notice(`Semlink: ${t("popOutFailed")}`);
		}
	}

	/** 独立弹窗 → 侧栏：叶级搬运——moveLeafToPopout 的精确镜像，弹窗里是
	 *  什么内容，收回后就是什么内容。
	 *  moveLeafToPopout 源码（app.js 已核实）：parent.removeChild(leaf) +
	 *  setDimension(null) + 目标 tabs.insertChild(-1, leaf)——在工作区树上
	 *  搬同一个叶对象，视图不经过任何生命周期（不跑 onClose/onOpen/load），
	 *  会话、滚动位置、内嵌设置屏、引导状态全部原样保留。
	 *  弃用的 open(view) 方案（两个坑都已实证）：View.open() 会重跑
	 *  load()+onOpen() 全量重建 UI（收回即重置）；且旧叶残留 view 引用，
	 *  detach() 内部无条件 view.close() 会把活视图当场关掉。
	 *  本版本运行时没有 moveLeafToTab（已核实），此叶级搬运即其等价物：
	 *  getRightLeaf(false) 确保侧栏 tabs 容器存在（源码核实：总是追加新
	 *  叶），借锚点叶的 parent 拿到容器，搬入本叶后弃置锚点。 */
	private dockPopoutBack(): void {
		try {
			const ws = this.app.workspace;
			const anchor = ws.getRightLeaf(false);
			if (!anchor || anchor === this.leaf) return;
			const tabs = (anchor as unknown as { parent: unknown }).parent as
				{ insertChild: (index: number, leaf: WorkspaceLeaf) => void } | null;
			if (!tabs) return;
			const oldLeaf = this.leaf;
			const startDoc = this.contentEl.ownerDocument;
			// ① 从弹窗树摘下本叶（视图不动）——弹窗腾空后自动关窗
			(oldLeaf.parent as unknown as { removeChild: (l: WorkspaceLeaf) => void } | null)
				?.removeChild(oldLeaf);
			const dim = oldLeaf as unknown as { setDimension?: (v: string | null) => void };
			if (typeof dim.setDimension === "function") dim.setDimension(null);
			// ② 同一叶插入侧栏 tabs——内容零重置
			tabs.insertChild(-1, oldLeaf);
			// ③ 立即选中本 tab（源码核实：tabs 容器只把 currentTab 的 DOM
			//     setChildrenInPlace 挂进页面）——不立刻选中，本叶 DOM 仍留在
			//     弹窗文档里，弹窗一关就被销毁，侧栏标签沦为空壳且
			//     setActiveLeaf 的迟到选中救不回来。
			(tabs as unknown as { selectTab?: (l: WorkspaceLeaf) => void }).selectTab?.(oldLeaf);
			// ④ 弃置锚点叶（tabs 容器保留，本叶已选中其中）
			anchor.detach();
			this.plugin.semlinkPopoutActive = false;
			// ⑤ 侧栏可能折叠：展开并聚焦；setActiveLeaf 此时 isAttached 已就绪，
			//    会补上 mod-active 状态与焦点
			if (ws.rightSplit.collapsed) ws.rightSplit.expand();
			ws.setActiveLeaf(oldLeaf, { focus: true });
			// ⑥ DOM 已随选中迁入主文档，强制重渲染一次（canvas 等 rAF 循环换绑窗口）
			const waitAdopt = (): void => {
				let tries = 0;
				const tick = (): void => {
					tries++;
					if (this.contentEl.ownerDocument !== startDoc || tries > 80) {
						this.adoptLeafWindow(true);
						return;
					}
					window.setTimeout(tick, 50);
				};
				tick();
			};
			waitAdopt();
		} catch (e) {
			console.warn("[Semlink] dock back failed:", e);
			new Notice(`Semlink: ${t("dockBackFailed")}`);
		}
	}

	protected async onClose(): Promise<void> {
		this.standaloneTabs?.removeClass("semlink-standalone-tabs");
		this.standaloneTabs = null;
		this.clearDocumentScreen();
		// 引导弹窗是 app 级 DOM（挂 body）——宿主视图关闭时它们不会跟着走，
		// 留在 body 上就是「重渲染后 modal 复活」的残留源，强杀。
		closeAllGuideModals();
		if (this.tooltipEl) {
			this.tooltipEl.remove();
			this.tooltipEl = null;
		}
		if (this.modelPopupEl) {
			this.modelPopupEl.remove();
			this.modelPopupEl = null;
		}
		this.persistentMenuRefresh = null;
		this.widthRO?.disconnect();
		this.widthRO = null;
		this.popoutResizeWin?.removeEventListener("resize", this.onPopoutResize);
		this.popoutResizeWin = null;
		this.restorePopoutTitle?.();
		this.restorePopoutTitle = null;
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.contentEl.empty();
	}

	/** Chat-key check — the AGENT is the core surface and must work without
	 *  the embedding extension (retrieval degrades gracefully; grep/get-note
	 *  tools need no vectors). */
	private hasApiKey(): boolean {
		return this.chatClient.isConfigured();
	}

	/** Send-button state machine: "idle"(arrow-up) | "stop"(solid square, aborts the run). */
	private setSendButtonState(state: "idle" | "stop"): void {
		// 生成中占位符提示「继续输入将排队」；空闲恢复常规占位符。
		const ph = t(state === "stop" ? "searchQueueHint" : "searchPlaceholder");
		this.inputEl.setAttr("data-placeholder", ph);
		this.inputEl.setAttr("aria-label", ph);
		const btn = this.searchBtnEl;
		if (!btn) return;
		// 生成中且输入框有内容 → 按钮切回发送形态（点击=入队跟进指令）；
		// 生成中且输入为空 → 保持停止形态（点击=中止）。
		if (state === "stop" && (this.imageTray.childElementCount || this.extractInputText().trim())) {
			this.setSendButtonIcon("send");
			return;
		}
		this.setSendButtonIcon(state);
	}

	/** 发送按钮形态：idle=发送、stop=停止、send=生成中的入队发送。 */
	private setSendButtonIcon(state: "idle" | "stop" | "send"): void {
		const btn = this.searchBtnEl;
		if (!btn) return;
		btn.empty();
		if (state !== "stop") {
			setIcon(btn, "arrow-up");
			btn.setAttr("aria-label", t("searchSend"));
		} else {
			// Custom solid stop icon (ring + filled square): Obsidian's icon
			// set has no filled stop variant, so inline the SVG directly.
			// Both paths use fill="currentColor" to follow the button color.
			const svg = btn.createSvg("svg", {
				attr: { viewBox: "0 0 1040 1024", "aria-hidden": "true" },
			});
			svg.createSvg("path", { attr: { fill: "currentColor", d: "M512 64c60.5 0 119.2 11.8 174.4 35.2 53.3 22.6 101.3 54.9 142.4 96 41.2 41.2 73.5 89.1 96 142.4C948.2 392.8 960 451.5 960 512s-11.8 119.2-35.2 174.4c-22.6 53.3-54.9 101.3-96 142.4-41.2 41.2-89.1 73.5-142.4 96C631.2 948.2 572.5 960 512 960s-119.2-11.8-174.4-35.2c-53.3-22.6-101.3-54.9-142.4-96-41.2-41.2-73.5-89.1-96-142.4C75.8 631.2 64 572.5 64 512s11.8-119.2 35.2-174.4c22.6-53.3 54.9-101.3 96-142.4 41.2-41.2 89.1-73.5 142.4-96C392.8 75.8 451.5 64 512 64m0-64C229.2 0 0 229.2 0 512s229.2 512 512 512 512-229.2 512-512S794.8 0 512 0z" } });
			svg.createSvg("path", { attr: { fill: "currentColor", d: "M716 304H308c-2.2 0-4 1.8-4 4v408c0 2.2 1.8 4 4 4h408c2.2 0 4-1.8 4-4V308c0-2.2-1.8-4-4-4z" } });
			btn.setAttr("aria-label", t("searchStop"));
		}
	}

	private acceptsImages(): boolean {
		const active = this.chatClient.getActiveModel();
		if (!active) return true;
		const known = capabilities[active.provider.name + "/" + active.model.id];
		if (!known || known.includes("image")) return true;
		new Notice(t("ocrGuideVisionHint"));
		return false;
	}

	private async runSearch(queryOverride?: string, editedPaths: string[] = [], editedImages: string[] = []): Promise<void> {
		// queryOverride: edit-and-regenerate path — the edited question becomes
		// the new conversation tail (caller has already truncated history/DOM).
		const override = queryOverride !== undefined;
		if (!override && this.loadingImages) { new Notice(t("imageLoading")); return; }
		const images = override ? editedImages : this.imageUrls();
		if (images.length && !this.acceptsImages()) return;
		const query = override ? queryOverride : this.extractInputText().trim() || (images.length ? t("describeImage") : "");
		if (!query) return;
		// Debug runId: semlink-debug 的 chatview 轮询用「runId 变了」来区分
		// 本轮与上一轮的答案——只看 lastFinalLen 会把旧结果误判成新完成。
		this.currentRunId = `run-${Date.now()}-${++SemanticSearchView.runSeq}`;
		// 生成中发送 = 排队跟进指令：快照输入区（文字+chips），渲染成
		// 待执行卡片，本轮结束后自动依次执行。
		if (this.isGenerating) {
			if (override) return; // edit/delete actions are idle-only
			const userContent = this.snapshotComposer();
			const segments = this.snapshotSegments(userContent);
			this.queuedFollowUps.push({ text: query, content: userContent, images, segments });
			this.clearInputText();
			this.renderFollowUpQueue();
			// 清空是程序化操作（不触发 input 事件）——显式把按钮切回停止形态。
			this.setSendButtonState("stop");
			return;
		}
		if (!this.hasApiKey()) {
			// No key → skip the hint entirely and bring the guide up right
			// away (covers the skipped-guide state too).
			this.openGuide();
			return;
		}

		const project = this.plugin.settings.projects.find(item => item.id === this.activeProject?.id);
		// Enter generating mode: abort controller for /stop-style cancellation;
		// the send button immediately becomes the clickable stop button.
		this.isGenerating = true;
		const controller = new AbortController();
		this.setSendButtonState("stop");

		// Clear the transient status once the first query is submitted.
		this.statusEl.textContent = "";

		// Append the user's message bubble — preserving the text+chip mix the
		// user composed — then clear the input. The snapshot is taken BEFORE
		// clearing so the interleaved chips survive into the rendered bubble
		// and into the persisted chat history (as ordered segments).
		const userContent = override || (!this.inputEl.textContent?.trim() && !this.attachments.length) ? null : this.snapshotComposer();
		const turnAttachments = override ? editedPaths : [...this.attachments];
		const segments: HistorySegment[] | undefined = userContent ? this.snapshotSegments(userContent)
			: editedPaths.length ? [
				...editedPaths.map(value => ({ type: "file" as const, value })),
				{ type: "text", value: " " + query },
			] : undefined;
		const userMsg = await this.recordUserMessage(query, segments, images);
		if (!userMsg) {
			this.isGenerating = false;
			this.setSendButtonState("idle");
			return;
		}
		const userTurn = segments && (override || segments.some(seg => seg.type === "file" && /\.(md|markdown)$/i.test(seg.value)))
			? this.appendUserMessageFromSegments(segments)
			: this.appendUserMessage(query, userContent ?? undefined);
		if (userTurn) {
			this.showSentImages(userTurn, images);
			// Stamp the turn with the message timestamp + attach the hover
			// edit/delete actions (they locate history via data-msg-ts).
			userTurn.dataset.msgTs = String(userMsg.timestamp);
			this.attachUserTurnActions(userTurn, userMsg.timestamp);
		}
		// 新消息成为最后一条提问：上一条的编辑钮随之隐藏。
		this.refreshUserEditAvailability();
		// First message sent → the context-usage ring becomes relevant.
		if (this.contextUsageEl) this.contextUsageEl.removeClass("semlink-hidden");
		if (!override) {
			this.clearInputText();
		}

		// Append a loading placeholder for the assistant's reply.
		const loadingEl = this.appendAssistantMessage(t("searchSearching"));
		// 本轮运行的会话绑定（多开）：回主页/切会话后闭包继续写这个气泡
		// （detach 不丢状态），完成答案经 runSessionId 落盘——doNewChat 会
		// 清 currentSessionId，结束时不能再读它。
		const runSessionId = this.currentSessionId;
		if (runSessionId) {
			this.activeRuns.set(runSessionId, { bubble: loadingEl });
			this.activeControllers.set(runSessionId, controller);
		}
		// Pin the view to the new exchange NOW that the placeholder is in the
		// DOM. The keydown/send-button handlers scroll right after
		// `void runSearch()` — which only covers the user bubble, because the
		// placeholder (and later the auto-expanded thinking preview) land in
		// async continuations and push content below the fold. Sending always
		// jumps to bottom, like every chat surface.
		this.scrollToBottom();

		// "思考了 X 秒（搜索中）" ticking during the search phase (embed +
		// vector search). The timer self-cleans once the placeholder line is
		// emptied/removed by whichever branch takes over. thinkStart covers
		// the WHOLE turn (search + chat), so the counter never resets.
		const thinkStart = Date.now();
		// 思考终点（2026-11-18）：正文流首块到达的时刻。秒数到这就冻结——
		// 生成正文的时间不算进「思考了 N 秒」（用户拍板）。thinkElapsedSec
		// 统一各处取值：终点前实时跳动，终点后冻结。
		let thinkEndAt: number | null = null;
		const thinkElapsedSec = (): number => {
			const end = thinkEndAt ?? Date.now();
			return Math.max(1, Math.round((end - thinkStart) / 1000));
		};
		const initialLoading = loadingEl.querySelector(".semlink-msg-loading");
		const searchTick = (): void => {
			if (!initialLoading?.isConnected) {
				window.clearInterval(searchAnim);
				return;
			}
			const secs = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
			initialLoading.textContent = t("searchSearchingElapsed").replace("{seconds}", String(secs));
		};
		const searchAnim = window.setInterval(searchTick, 350);
		searchTick();

		try {
			// If the user dropped notes into the input, read THEM as the source
			// of truth instead of running a vector search — the LLM should read
			// the attached documents first, not trigger retrieval.
			const hasAttachments = turnAttachments.length > 0;
			const attachCtx = hasAttachments ? await this.buildAttachmentContext(turnAttachments) : "";
			// Agentic answering: NO upfront retrieval — the agent decides
			// itself whether/what to search via its tools. Retrieval here is
			// ONLY for the provider-less mode where the result list IS the
			// output (no chat model to drive tools).
			let results: SearchResult[] = [];
			if (!hasAttachments && !this.chatClient.isConfigured()) {
				// Retrieval is OPTIONAL — the embedding extension may be
				// unconfigured or its endpoint unreachable.
				try {
					const embedResult = await this.client.embed([query]);
					results = await this.store.search(
						embedResult.embeddings[0],
						DEFAULT_LIMIT,
						DEFAULT_THRESHOLD,
					);
				} catch (e) {
					console.debug("[Semlink] retrieval skipped (embedding unavailable):", e);
					results = [];
				}
			}

			loadingEl.empty();

			// 没有对话服务：只能展示检索结果本身（或空提示）
			if (!this.chatClient.isConfigured()) {
				this.statusEl.textContent = t("searchNoChatProvider");
				if (results.length === 0) {
					loadingEl.createDiv({ cls: "semlink-msg-empty", text: t("searchNoResults") });
				} else {
					this.renderResultsIn(loadingEl, results);
				}
			} else {
				// Answer mode: feed the retrieved notes to the chat model and
				// show its answer. The model may call Semlink's search/read
				// tools to dig deeper.
				// 检索无结果 ≠ 结束：空上下文继续对话，Agent 会用
				// grep/read 等不需要向量的工具自行取证——不显示误导性的
				// 「没有找到相关笔记」提示。
				// Loading line: animated status text + a "▸" marker on the LEFT
				// (via ::before, same as the thinking summary). Clicking the
				// whole line toggles the live thinking preview below. The
				// animated dots live in a FIXED-WIDTH slot so nothing jitters.
				const loadingTextEl = loadingEl.createDiv({ cls: "semlink-msg-loading" });
				const loadingTextSpan = loadingTextEl.createSpan({ cls: "semlink-msg-loading-text", text: t("searchThinking") });
				const loadingDotsSpan = loadingTextEl.createSpan({ cls: "semlink-msg-loading-dots" });
				const streamEl = loadingEl.createDiv({ cls: "semlink-msg-stream semlink-hidden" });
				// Live markdown preview container. Uses the SAME renderer as
				// the final answer so the stream shows styled markdown instead
				// of raw syntax. Character reveal is decoupled from rendering:
				// a ~30ms typewriter loop reveals the source text smoothly
				// (adaptive rate — the further behind, the faster it catches
				// up), while markdown re-renders stay paced at ~120ms so the
				// styled output keeps up without janking.
				const streamInner = streamEl.createDiv({ cls: "semlink-msg-answer markdown-rendered" });
				let streamText = "";
				let shownText = "";
				let typeRafId: number | null = null;
				// The window the typewriter rAF loop lives on. The view may sit in
				// a POPOUT window while `window` stays the main window — timers on
				// an occluded main window are throttled to ~1 Hz by Chromium,
				// which freezes the typewriter (the popout bug: body text not
				// streaming). Always create/clear on the captured window, and
				// re-anchor to the current viewWin on every start so a mid-stream
				// popout→sidebar migration self-heals on the next delta.
				let typeRafWin: Window | null = null;
				let typeLastFrameAt = 0;
				// rAF 帧锁定的上一帧时刻（reveal 速率按真实帧间隔缩放，高刷
				// 屏不加速、掉帧按 miss 补量）。
				// 两层打字机（用户拍板 2026-11-12「一顿一顿出一大段」「不够
				// 丝滑」）：全量 MarkdownRenderer 每 120ms 重渲一遍、耗时随
				// 正文变长（几百 ms），画一次蹦一大段；重渲期间逐字更新被
				// typeRendering 守卫冻结 = 卡顿。改为三层节点：稳定区
				// markdown（块边界推进时才重渲，单飞+pending 合并）与打字尾
				// （纯文本节点每 tick 更新）互为兄弟——重渲绝不冻结逐字。
				let renderedUpTo = 0;
				let streamStableEl: HTMLElement | null = null;
				let streamTailEl: HTMLElement | null = null;
				let stableRendering = false;
				let stablePending = false;
				// Set when any streamed text reached the UI. A round's interim
				// flash (live-forwarded pre-tool text) collapses the thinking
				// preview — startDots restores it when the flag is still set
				// from a PREVIOUS round; the real answer leaves it collapsed.
				let streamShown = false;
				// Live reasoning-model thinking stream element (OpenAI
				// reasoning_content / Anthropic thinking_delta). Declared here —
				// BEFORE startDots/refreshLiveBody are first CALLED — both
				// manipulate it. EPHEMERAL: never recorded into thinking steps
				// or history; startDots detaches it each round.
				let liveReasonEl: HTMLElement | null = null;
				let liveReasonPending = "";
				let liveReasonScheduled = false;
				// 正在运行的工具的待完成行（🔧 search — query（运行中…））：
				// onToolCall 即插入思考体（结果未回也不滞后），步骤完成时
				// 由 refreshLiveBody 移除并以完整行接管。同 startDots 一样是
				// EPHEMERAL：不入 thinking steps / 历史，新阶段即丢弃。
				let pendingToolEl: HTMLElement | null = null;
				const clearPendingToolEl = (): void => {
					pendingToolEl?.detach();
					pendingToolEl = null;
				};
					const stopTypewriter = (): void => {
						if (typeRafId !== null) {
							// Cancel on the window that CREATED the frame request —
							// ids are per-window; a stale id after a popout close
							// is a harmless no-op there. A DESTROYED popout window
							// may refuse property access — swallow that too.
							try {
								typeRafWin?.cancelAnimationFrame(typeRafId);
							} catch {
								/* destroyed window — rAF died with it */
							}
							typeRafId = null;
							typeRafWin = null;
						}
					};
				// 两层节点：稳定区（markdown，块边界推进时才重渲）与打字尾
				// （纯文本节点，每 tick 更新）互为兄弟——重渲绝不触碰尾段，
				// 逐字更新不再被渲染冻结（「一顿一顿」的根因）。
				const ensureStreamNodes = (): void => {
					if (!streamStableEl || !streamStableEl.isConnected) {
						streamInner.empty();
						streamStableEl = streamInner.createDiv({ cls: "semlink-msg-answer-stable" });
						streamTailEl = streamInner.createDiv({ cls: "semlink-msg-answer-tail" });
						renderedUpTo = 0;
					}
					if (!streamTailEl || !streamTailEl.isConnected) {
						streamTailEl = streamInner.createDiv({ cls: "semlink-msg-answer-tail" });
					}
				};
				/** 每 tick 调用：纯 textNode 更新，近零成本，永不阻塞。 */
				const updateTail = (): void => {
					ensureStreamNodes();
					streamTailEl!.setText(shownText.slice(renderedUpTo));
				};
				/** 单飞稳定区渲染：块边界推进时把已完成段落渲成 markdown。
				 *  MarkdownRenderer 内部虽是异步步进，仍会占用主线程——但尾段
				 *  是兄弟节点，期间逐字更新照常（这是与旧实现的本质区别）。 */
				const renderStable = (): void => {
					if (stableRendering) { stablePending = true; return; }
					const boundary = Math.max(renderedUpTo, shownText.lastIndexOf("\n\n") + 2);
					if (boundary <= renderedUpTo) return;
					stableRendering = true;
					const stableMd = protectHyphens(shownText.slice(0, boundary));
					void (async () => {
						try {
							streamStableEl!.empty();
							await MarkdownRenderer.render(this.app, stableMd, streamStableEl!, "", this);
							renderedUpTo = boundary;
							updateTail();
						} catch { /* 渲染失败保持纯文本尾，不中断流式 */ }
						finally {
							stableRendering = false;
							// 正文更新不跟随滚动（用户拍板「为了方便人类阅读」
							// 2026-11-13）：原 nearBottom<120 即拉底，用户停在
							// 底部附近阅读时会被持续拽走——滚动自主权还给用户。
							if (stablePending) { stablePending = false; renderStable(); }
						}
					})();
				};
				const typeFrame = (): void => {
					if (!streamEl.isConnected) {
						stopTypewriter();
						return;
					}
					const remaining = streamText.length - shownText.length;
					if (remaining <= 0) {
						// Caught up — idle until the next delta restarts us.
						stopTypewriter();
						return;
					}
					// 参考 thinking 预览的丝滑感（用户拍板 2026-11-13「参考思考
					// 过程实现」）：rAF 帧锁定 + 每帧 2-3 字小步进 = 光标扫过感；
					// 积压 >240 字（模型整块下发/快速流）提速到 6-12 字/帧追赶。
					// 帧间隔缩放：高刷屏不加速、掉帧按 miss 补量。
					const now = performance.now();
					const dt = typeLastFrameAt > 0 ? Math.min(150, now - typeLastFrameAt) : 16.7;
					typeLastFrameAt = now;
					const scale = dt / 16.7;
					const step = remaining > 240
						? Math.ceil(Math.min(12, Math.max(6, remaining / 16)) * scale)
						: Math.ceil(Math.max(2, 3 * scale));
					shownText = streamText.slice(0, shownText.length + step);
					// 每帧：纯文本逐字（近零成本）+ 稳定区按需渲染（单飞，
					// 不阻塞逐字）。正文更新不跟随滚动（用户拍板「为了方便
					// 人类阅读」2026-11-13）——每帧贴底拉拽已删。
					updateTail();
					renderStable();
					typeRafId = this.viewWin.requestAnimationFrame(typeFrame);
				};
				/** 等 reveal 追平 streamText（完成路径在最终替换前调用——
				 *  DeepSeek 整块下发答案时，最终替换若不等这里，221 字会
				 *  一闪而过、打字机形同虚设。6s 封顶防病态挂死。 */
				const typewriterDrain = (timeoutMs = 6000): Promise<void> => new Promise<void>((resolve) => {
					if (streamText.length === 0 || shownText.length >= streamText.length || !streamEl.isConnected) {
						resolve();
						return;
					}
					const started = Date.now();
					const iv = window.setInterval(() => {
						if (shownText.length >= streamText.length || Date.now() - started > timeoutMs || !streamEl.isConnected) {
							window.clearInterval(iv);
							resolve();
						}
					}, 40);
				});
					const startTypewriter = (): void => {
						// Always stop + recreate on the CURRENT view window (never
						// reuse a frame request anchored to a previous window): while
						// the view lives in a popout, a main-window rAF loop is
						// throttled to ~1 Hz once the main window is occluded — the
						// reveal would crawl at a few chars/second and the answer
						// would effectively pop in only when the final render swaps in.
						stopTypewriter();
						typeRafWin = this.viewWin;
						typeLastFrameAt = 0;
						typeRafId = typeRafWin.requestAnimationFrame(typeFrame);
					};

				// Status indicator: the elapsed-seconds counter ticks along once
				// per second (the phase label itself stays static — no dots).
				let answerAnim: number | null = null;
				let answerAnimWin: Window | null = null;
				const stopAnswerAnim = (): void => {
					if (answerAnim !== null) {
						// Same per-window rule as the typewriter timer above
						// (destroyed popout windows are swallowed the same way).
						try {
							answerAnimWin?.clearInterval(answerAnim);
						} catch {
							/* destroyed window — timer died with it */
						}
						answerAnim = null;
						answerAnimWin = null;
					}
				};
				// 状态行的可变 label（startDots 每秒 render 读取）：正文流首块
				// 到达时原位切换「生成回答中」，不必重启 startDots（重启会清掉
				// 刚到的流式文本）。
				let liveStatusLabel = "";
				const startDots = (label: string): void => {
					liveStatusLabel = label;
					loadingTextEl.removeClass("semlink-hidden");
					// Back to the live status line (shimmer resumes) — drop the
					// collapsed-thinking summary look if a flash set it.
					loadingTextEl.removeClass("is-thinking");
					streamEl.addClass("semlink-hidden");
					streamText = "";
					shownText = "";
					renderedUpTo = 0;
					streamTailEl = null;
					stopTypewriter();
					streamInner.empty();
					// New round — drop the previous round's live reasoning text
					// (the round's own reasoning will repopulate it).
					if (liveReasonEl) {
						liveReasonEl.detach();
						liveReasonEl = null;
					}
					// 新阶段（轮次切换/状态标签更换）——上一阶段的待完成工具行
					// 已无意义，丢弃（步骤完成时 refreshLiveBody 也会清）。
					clearPendingToolEl();
					// The previous round's interim flash collapsed the thinking
					// preview — restore it; the real answer re-collapses when
					// its own text starts arriving.
					if (streamShown) {
						streamShown = false;
						liveBody.removeClass("semlink-hidden");
						refreshLiveBody();
						loadingTextEl.addClass("is-open");
					}
					stopAnswerAnim();
					// Static status text — NO animated dots ("思考了 14 秒（生成
					// 回答中）"). Only the elapsed seconds tick along once per
					// second.
					const render = (): void => {
						const secs = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
						// Plain number ("1 秒", "10 秒") — no zero padding.
						loadingTextSpan.textContent =
							t("searchThinkingElapsed")
								.replace("{seconds}", String(secs))
								.replace("{status}", liveStatusLabel) + "）";
						loadingDotsSpan.textContent = "";
					};
						answerAnimWin = this.viewWin;
						answerAnim = answerAnimWin.setInterval(render, 1000);
						render();
				};
				// Agentic mode: no retrieval phase — the wait before the first
				// model round is model thinking. Round-start / tool / stream
				// callbacks swap in their own status labels from here.
				startDots(t("searchModelThinking"));

				// The only up-front evidence step is dropped attachments (read
				// in full before the model sees them). Agentic turns start
				// with an empty step list — the model's own tool calls appear
				// as they happen.
				const firstStep: ThinkingStep | null = hasAttachments
					? {
						type: "tool",
						name: "read",
						args: { files: [...turnAttachments] },
						result: `已读取 ${turnAttachments.length} 个拖入的笔记内容，作为本次回答的主要依据。`,
					}
					: null;

				// Live thinking preview while generating: auto-expanded so the
				// user watches progress instead of staring at a static status
				// line while the agent works. Clicking the loading line still
				// toggles it manually; it folds back up the moment answer text
				// starts streaming. Renders the same steps the finished
				// answer's thinking section will show.
				const liveSteps: ThinkingStep[] = firstStep ? [firstStep] : [];
				const liveBody = loadingEl.createDiv({ cls: "semlink-thinking-live-body" });
				// Pause immediately on manual navigation, even before the next scroll event.
				let followThinking = true;
				liveBody.addEventListener("wheel", (event) => {
					if (event.deltaY < 0) followThinking = false;
				}, { passive: true });
				liveBody.addEventListener("scroll", () => {
					followThinking = liveBody.scrollHeight - liveBody.scrollTop - liveBody.clientHeight <= 2;
				});
				liveBody.addEventListener("toggle", () => {
					followThinking = liveBody.scrollHeight - liveBody.scrollTop - liveBody.clientHeight <= 2;
				}, true);
				// Steps rendered so far. New steps are APPENDED (never a full
				// re-render) so an expanded tool call stays expanded while the
				// model keeps producing steps.
				let renderedSteps = 0;
				// 思考段状态（跨 step 持续）：当前未折叠的段。轮次切换
				// （onRoundStart）关段；工具落位在 renderThinkingSteps 内关。
				const liveSegState: ThinkSegState = { seg: null, summary: null };
				const refreshLiveBody = (): void => {
					if (liveBody.hasClass("semlink-hidden")) return;
					// 外层会话滚动条 sticky 跟随：采样必须在追加步骤之前
					// （增长后贴底状态已被破坏）。200px 阈值吸收步骤间的
					// 常规增长；内滚（liveBody）走 followThinking 布尔开关，
					// 对帧间爆发增长免疫——见 liveBody 创建处的注释。
					const m = this.messagesEl;
					const outerNearBottom = m.scrollHeight - m.scrollTop - m.clientHeight < 200;
					// 注意：这里不摘待完成行（pendingToolEl）——refreshLiveBody
					// 也会被收起/展开切换与 startDots 调用，无脑摘会把仍在运行
					// 的工具的行丢掉（收起再展开即丢最新进度）。摘除时机在
					// onThinking（完成步骤真正落位处）。
					while (renderedSteps < liveSteps.length) {
						this.renderThinkingSteps(liveBody, [liveSteps[renderedSteps]], liveSegState);
						renderedSteps++;
					}
					// Keep the live reasoning stream last — steps rendered after
					// it must not push it into the middle of the list.
					// 流式思考文本归当前段尾（正在写的思考随段展开可见）；
					// 无段时平铺。
					if (liveReasonEl) (liveSegState.seg ?? liveBody).appendChild(liveReasonEl);
					if (followThinking) liveBody.scrollTop = liveBody.scrollHeight;
					if (outerNearBottom) this.scrollToBottom();
				};
				// Live reasoning-model thinking stream (OpenAI reasoning_content
				// / Anthropic thinking_delta): a dim plain-text block appended
				// after the steps, text replaced wholesale per delta. DOM work is
				// coalesced to one write per animation frame (deltas arrive every
				// ~15ms) on the VIEW window so a popout instance keeps updating
				// while the main window is occluded.
				const showLiveReasoning = (text: string): void => {
					// The answer body already took over — never resurrect the
					// thinking preview behind it.
					if (streamShown) return;
					liveReasonPending = text;
					if (liveReasonScheduled) return;
					liveReasonScheduled = true;
					this.viewWin.requestAnimationFrame(() => {
						liveReasonScheduled = false;
						// 外层 sticky 采样必须在 setText 之前：增长发生后贴底
						// 状态已被破坏，再采样就永远判为"不在底部"。
						const outerNearBottom =
							this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 200;
						if (!liveReasonEl) {
							// 行首思考图标与完成态 thought 行同款（brain）——
							// 纯文本块裸行让人分不清这是思考还是掉版。
							liveReasonEl = liveBody.createDiv({ cls: "semlink-live-reasoning" });
							this.prefixRowIcon(liveReasonEl, "brain", "");
						} else {
							liveBody.appendChild(liveReasonEl);
						}
						// 只更新文本 span（整块 setText 会连图标一起抹掉）。
						// 剥前导空白：reasoning 常以空行开头，pre-wrap 会把
						// 内容推下去，标题和正文之间空出一大截（真机 11-18）。
						const textSpan = liveReasonEl.querySelector<HTMLElement>(".semlink-row-text");
						const shown = liveReasonPending.replace(/^[\s\r\n]+/, "");
						if (textSpan) textSpan.setText(shown);
						else liveReasonEl.setText(shown);
						// Manually collapsed preview: keep the text current, don't
						// fight the user. The full text repaints on re-expand since
						// every callback carries the ACCUMULATED text.
						if (liveBody.hasClass("semlink-hidden")) return;
						// 内滚跟随走布尔开关（followThinking，见 liveBody 的
						// scroll 监听），对帧间爆发增长免疫。
						if (followThinking) liveBody.scrollTop = liveBody.scrollHeight;
						if (outerNearBottom) this.scrollToBottom();
					});
				};
				refreshLiveBody();
				loadingTextEl.addClass("is-open");
				loadingTextEl.addEventListener("click", () => {
					if (liveBody.hasClass("semlink-hidden")) {
						liveBody.removeClass("semlink-hidden");
						refreshLiveBody();
						loadingTextEl.addClass("is-open");
					} else {
						liveBody.addClass("semlink-hidden");
						loadingTextEl.removeClass("is-open");
					}
				});

				// Agentic mode: no preset snippets — the context only carries
				// what the USER explicitly pinned (dropped attachments) plus
				// current-note awareness; everything else is the agent's job.
				const context = attachCtx;
				// Current-note awareness: tell the model which note the user is
				// viewing AND how to use it — phrased as an explicit instruction,
				// because a bare name line reads like more retrieved content and
				// the model ends up feeding the question verbatim to search.
		const activeFile = this.app.workspace.getActiveFile();
		const currentNoteLine = activeFile && !images.length
				? `\n\n用户当前正在浏览的笔记：《${activeFile.basename}》（路径：${activeFile.path}）。当问题涉及"当前笔记""这篇笔记""正在看的笔记"等指代时，直接调用 read 读取上述路径来回答，需要语义检索时用 search，精确检索用 grep。`
				: "";
			const fullContext = context + currentNoteLine;
					try {
					// Prior turns go as a native message array (ZCode-style —
					// chat-client expands them into the messages list and
					// truncates with a sliding window when needed). The latest
					// user message is THIS turn, so it's excluded here.
					const result = await this.chatClient.chat(
						fullContext,
						query,
						this.currentMessages.slice(0, -1),
						(toolName, args) => {
							// A tool is running — animate its label so a slow
							// tool (e.g. a full-vault grep) doesn't look frozen.
							// 参数不再随状态行（2026-11-18 用户拍板省略）：思考体
							// 的待完成/完成工具行已带参数，状态行不重复。
							startDots(t("searchToolCalling").replace("{tool}", toolName).replace(/…$/, ""));
							// 思考体同步插一条待完成行（不滞后）：结果回来时
							// refreshLiveBody 摘掉它、由完整行（含请求/响应
							// details）接管——同一位置、同一视觉语言。
							clearPendingToolEl();
							// 运行态只靠颜色区分（is-pending accent 色），不加
							// 「运行中…」文字后缀——斜体和文字都是噪音。
							pendingToolEl = liveBody.createDiv({
								cls: "semlink-tool-call is-pending",
							});
							this.renderThinkingToolLabel(pendingToolEl, toolName, args);
							if (followThinking) liveBody.scrollTop = liveBody.scrollHeight;
						},
					// Analysis/overview-heavy prompts get deeper reading.
					inferAgentDepth(query),
					(text) => {
							// Streamed text arrived — COLLAPSE the thinking process
							// (the header row stays visible as a "▸ 思考了 N 秒"
							// toggle the user can re-open mid-stream) and let the
							// answer body stream below it. Text renders as live
							// markdown (typewriter above); scroll following happens
							// after each render. NOTE: this also fires for an
							// interim flash (pre-tool text past the live threshold)
							// — startDots restores the expanded preview when the
							// next round proves it was thinking.
							streamShown = true;
							if (thinkEndAt === null) thinkEndAt = Date.now();
							stopAnswerAnim();
							loadingTextSpan.textContent =
								t("searchThinkingDuration").replace("{seconds}", this.formatDuration(thinkElapsedSec()));
							loadingDotsSpan.textContent = "";
							liveBody.addClass("semlink-hidden");
							loadingTextEl.removeClass("is-open");
							// Mirror the finished thinking panel's look so the
							// header is identical during and after streaming.
							loadingTextEl.addClass("is-thinking");
							streamEl.removeClass("semlink-hidden");
							streamText = text;
							startTypewriter();
						},						() => {
							// Round start: the model has NOT produced body text yet
							// (答案轮也会先流一大段 reasoning——hasCalledTool 猜轮次
							// 会把「生成回答中」提前到思考期，2026-11-18 用户实测打脸）
							// → 统一「模型思考中」；正文流到达由 onStream 收头部。
							// 新轮次 = 前一段思考完成 → 折叠成标题行（补时长）。
							this.closeThinkSegment(liveSegState);
							startDots(t("searchModelThinking"));
						},
						(step) => {
							// A new thinking step arrived — refresh the live
							// thinking preview (which auto-follows to the
							// bottom during generation, see refreshLiveBody).
							// 到达即打时间戳：段标题的「持续了 N 秒」由它算出；
							// 随 thinking 一并存档，完成态重渲也有时长。
							(step as { at?: number }).at = Date.now();
							// 完成步骤落位 = 待完成行（运行中标记）被完整行接管：
							// 在这里摘除（refreshLiveBody 会被收起/展开切换调用，
							// 在那里摘会把仍在运行的工具行丢掉）。
							clearPendingToolEl();
							liveSteps.push(step);
							refreshLiveBody();
						},
						(attempt, total) => {
							// Transient failure — show ZCode-style retry
							// progress instead of a frozen status.
							stopAnswerAnim();
							loadingTextEl.removeClass("semlink-hidden");
							streamEl.addClass("semlink-hidden");
							loadingTextSpan.textContent = t("searchReconnecting")
								.replace("{n}", String(attempt))
								.replace("{total}", String(total));
							loadingDotsSpan.textContent = "";
						},
							controller.signal,
							"proactive",
							// Seed the per-turn citation registry with the initial
							// context order — context block [n] = registry [n];
							// tool results and opened notes continue from there,
							// so thinking, answer, and source cards all share ONE
							// numbering space.
							results.map((r) => r.notePath),
							// Reasoning-model thinking text (reasoning_content /
							// thinking_delta) — live into the thinking preview,
							// ephemeral (cleared each round by startDots).
							(text) => showLiveReasoning(text),
							// Project 检索范围（2026-11-16）：会话绑定项目时透传
							// 到工具层 + 系统提示词。
							project?.folders.length ? project : undefined,
							runSessionId ?? undefined,
							images,
						);
						const elapsedSec = thinkElapsedSec();
						stopAnswerAnim();
						// Sticky scroll across the final swap: sample while the
						// streaming bubble is still the view (BEFORE thinking +
						// answer + sources + actions replace it) — the swapped block
						// is taller, so sampling after the swap would misread the
						// jump as a user scroll-up and leave the sources card and
						// the copy/save buttons below the fold.
						const wasNearBottom =
							this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 120;
						loadingEl.empty();
					// The model sometimes writes the FULL answer inside a
					// thinking step (the pre-analysis, or a mid-turn thought)
					// and leaves the real answer as a shell — an intro line
					// like "基于笔记内容，以下是……完整介绍。", which the chat
					// client strips to "" when a substantial thought exists.
					// Promoting the LONGEST thought keeps the content in the
					// answer body instead of trapping it under 💭.
					// [引用标记归一化] 模型变体（范围第二段丢 L / 非断行连字符）
				// 统一成规范形，正文卡片/来源卡/历史持久化（分享页）一致解析。
				let answer = normalizeCiteMarkers(result.answer);
					let thinking: ThinkingStep[] = result.thinking;
					if (answer.trim().length < 30 && thinking.length > 0) {
						let best = -1;
						let bestLen = 0;
						for (let i = 0; i < thinking.length; i++) {
							const s = thinking[i];
							const len = s.type === "thought" ? s.text.trim().length : 0;
							if (len >= 80 && len > bestLen) {
								best = i;
								bestLen = len;
							}
						}
						if (best >= 0) {
						answer = (thinking[best] as Extract<ThinkingStep, { type: "thought" }>).text;
							thinking = thinking.filter((_, j) => j !== best);
						}
					}
					// Sources are computed BEFORE the answer renders. ONE
					// numbering system: the model cites the per-turn registry
					// numbers it saw (context blocks, tool-result `n` fields,
					// opened-note headers). Cards carry those TRUE numbers —
					// sorted ascending, gaps allowed (uncited notes simply
					// don't get a card) — so card [4] IS the note the model
					// cited as [4]. Renumbering here would break the contract.
					const knownPaths = new Set<string>([
						...turnAttachments,
						...result.usedNotes,
					]);
					const readNotes = result.readNotes || [];
					const citeRegistry = result.citeRegistry || [];
					const citeEntries = buildCitedCards(answer, citeRegistry, readNotes, this.chatClient.latestCiteLines);
					// Fallback (no registry — e.g. surfaces that don't seed it):
					// the legacy declared-sources pipeline.
					const declared = this.matchDeclaredSources(result.declaredSources || [], knownPaths);
					const usedNotes = [...result.usedNotes];
					for (const p of declared) {
						if (!usedNotes.includes(p)) usedNotes.push(p);
					}
					// No preset retrieval: every source the model touched came
					// through its own tool calls, so sourceContext stays empty
					// and cards render as plain path rows.
					const sourceContext: SearchResult[] = [];
					let sourcePaths: string[];
					let citeNumbers: number[] | undefined;
					if (citeEntries.length > 0) {
						sourcePaths = citeEntries.map((e) => e.path);
						citeNumbers = citeEntries.map((e) => e.n);
					} else if (!hasAttachments && (declared.length > 0 || readNotes.length > 0)) {
						const keep = new Set<string>(declared);
						for (const p of readNotes) keep.add(p);
						sourcePaths = [...keep];
					} else {
						sourcePaths = usedNotes;
					}
					const usedSources = hasAttachments && !citeEntries.length
						? this.buildUsedSources(
							turnAttachments.map((p) => ({ chunkId: "", notePath: p, heading: "", contentPreview: "", score: -1 })),
							usedNotes,
						)
						: this.buildOrderedSources(sourceContext, sourcePaths);
					// 打字机收尾（用户拍板 2026-11-12）：等流式正文 reveal 播完
					// 再做最终替换——整块下发的答案也能逐字播出，而不是一闪而过。
					await typewriterDrain();
					this.renderThinking(loadingEl, firstStep ? [firstStep, ...thinking] : thinking, elapsedSec, this.chatClient.getActiveModelLabel() ?? undefined);
					this.updateContextInfo(result.contextTokens, result.contextBreakdown, result.cacheHitRate);
					// Render the answer as markdown (Obsidian's renderer handles
					// headings, lists, code, links, etc.).
					const answerEl = loadingEl.createDiv({ cls: "semlink-msg-answer markdown-rendered" });
					await MarkdownRenderer.render(this.app, protectHyphens(answer), answerEl, "", this);
					// 正文里的 [n]/[n:L行号] 引用变成可点击链接（打开对应笔记并跳行）
					this.makeCitationsClickable(answerEl, citeNumbers ?? [], usedSources, answer, thinking);
					this.makeVaultPathsClickable(answerEl);

					// Persist this turn into chat history (incl. context usage so
					// the ring + tooltip can be restored when re-opening).
					const recordedMsg = await this.recordAssistantMessage(
						answer,
						firstStep ? [firstStep, ...thinking] : thinking,
						sourcePaths,
						elapsedSec,
						citeNumbers,
						result.contextTokens,
						result.contextBreakdown,
						result.cacheHitRate,
						runSessionId ?? undefined,
					);

						// Action buttons (icons) below this answer's own bubble:
						// copy / save / translate (translate persists onto the
						// recorded message).
						this.appendActions(loadingEl, answer, query, recordedMsg ?? undefined);
						if (wasNearBottom) this.scrollToBottom();
				} catch (e) {
					// User aborted — keep whatever streamed so far and show a
					// "stopped" notice instead of an error.
					if (controller.signal.aborted || (e as { name?: string } | undefined)?.name === "AbortError") {
						stopAnswerAnim();
						// 中断保留已生成内容（2026-11-19 用户拍板）：部分思考
						// 与已流式输出的部分正文都留在气泡里 + 持久化进历史——
						// 重开/切会话后仍可查看（此前 loadingEl.empty() 全清且
						// 不落盘，部分思考丢失）。
						const partialAnswer = streamText.trim();
						loadingEl.empty();
						if (liveSteps.length > 0) {
							const elapsedSec = thinkElapsedSec();
							this.renderThinking(loadingEl, liveSteps, elapsedSec, this.chatClient.getActiveModelLabel() ?? undefined);
						}
						if (partialAnswer) {
							const partialEl = loadingEl.createDiv({ cls: "semlink-msg-answer markdown-rendered" });
							await MarkdownRenderer.render(this.app, protectHyphens(partialAnswer), partialEl, "", this);
							this.makeVaultPathsClickable(partialEl);
						}
						loadingEl.createDiv({ cls: "semlink-msg-stopped", text: t("searchStopped") });
						// 部分内容持久化（任一非空且会话已建才记录；重开会话/
						// 历史查看时 thinking 折叠面板照常可展开）
						if ((partialAnswer || liveSteps.length > 0) && runSessionId) {
						await this.recordAssistantMessage(
							partialAnswer,
							liveSteps.length > 0 ? liveSteps : undefined,
							[],
							thinkElapsedSec(),
							[],
							undefined,
							undefined,
							undefined,
							runSessionId,
							true, // stopped——历史渲染补「已停止」提示
						);
						}
					} else {
						const msg = e instanceof Error ? e.message : String(e);
						stopAnswerAnim();
						loadingEl.empty();
						loadingEl.createDiv({ cls: "semlink-msg-error", text: `${t("searchError")} ${msg}` });
						// Keep the thinking process visible even when the answer
						// failed — show what the model did before the error.
						if (liveSteps.length > 0) {
							const elapsedSec = thinkElapsedSec();
							this.renderThinking(loadingEl, liveSteps, elapsedSec, this.chatClient.getActiveModelLabel() ?? undefined);
						}
					}
				}
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			loadingEl.empty();
			loadingEl.createDiv({ cls: "semlink-msg-error", text: `${t("searchError")} ${msg}` });
		} finally {
			// 注销本轮运行（多开注册表）；按钮/idle 态只在视图仍停在本轮
			// 会话时复位——后台完成的运行不能动用户当前看到的会话状态。
			// （runSessionId 为空 = 没建过会话，注册表里本就没有条目。）
			if (runSessionId) {
				this.activeRuns.delete(runSessionId);
				this.activeControllers.delete(runSessionId);
			}
			if (this.currentSessionId === runSessionId) {
				this.isGenerating = false;
				this.setSendButtonState("idle");
			}
			// 队列里有排队的跟进指令且视图仍在本轮会话 → 回填输入区并立即
			// 续跑。后台完成的运行不抢主页的输入区。
			if (this.queuedFollowUps.length > 0 && this.currentSessionId === runSessionId) {
				void this.dequeueNextFollowUp();
			}
			// 后台完成标记：运行结束时用户不在该会话现场（主页/别的会话）
			// → 抽屉该会话行左槽亮一个「刚完成」圆点，点开即消（ZCode 语义）。
			if (runSessionId && this.currentSessionId !== runSessionId) {
				this.unreadDone.add(runSessionId);
				this.refreshPersistentMenu();
			}
		}
	}

	/** 取出队首跟进指令：把快照的输入区内容原样回填（文字+chips），
	 *  走正常 runSearch 路径（气泡/持久化/附件逻辑全部复用）。 */
	private async dequeueNextFollowUp(): Promise<void> {
		const item = this.queuedFollowUps.shift();
		this.renderFollowUpQueue();
		if (!item) return;
		this.restoreComposer(item.content, item.images);
		this.syncAttachmentsFromInput();
		await this.runSearch();
	}

	/** 重渲染排队卡片列表（贴在输入框上方、白色卡片内部顶端）。 */
	private renderFollowUpQueue(): void {
		if (!this.queueEl) return;
		this.queueEl.empty();
		this.queueEl.toggleClass("semlink-hidden", this.queuedFollowUps.length === 0);
		for (let i = 0; i < this.queuedFollowUps.length; i++) {
			const item = this.queuedFollowUps[i];
			const row = this.queueEl.createDiv({ cls: "semlink-queue-item" });
			const texts = row.createDiv({ cls: "semlink-queue-texts" });
			texts.createDiv({ cls: "semlink-queue-text", text: item.text });
			const chips = item.content.querySelectorAll(".semlink-chip, .semlink-attach-chip");
			if (chips.length > 0) {
				texts.createDiv({ cls: "semlink-queue-attach", text: `📎 × ${chips.length}` });
			}
			const actions = row.createDiv({ cls: "semlink-queue-actions" });
			// Steer：插队到队首——本轮结束后第一个执行（ZCode 同名语义的
			// 排队版：不中断当前运行，但抢到下一个执行位）。
			if (i > 0) {
				const steerBtn = actions.createEl("button", { cls: "semlink-queue-steer", attr: { "aria-label": t("queueSteer") } });
				setIcon(steerBtn, "arrow-up-to-line");
				steerBtn.createSpan({ cls: "semlink-queue-steer-label", text: t("queueSteer") });
				steerBtn.addEventListener("click", () => {
					const [steered] = this.queuedFollowUps.splice(i, 1);
					this.queuedFollowUps.unshift(steered);
					this.renderFollowUpQueue();
				});
			}
			const editBtn = actions.createEl("button", { cls: "semlink-search-icon-btn clickable-icon", attr: { "aria-label": t("edit") } });
			setIcon(editBtn, "pencil");
			editBtn.addEventListener("click", () => {
				this.queuedFollowUps.splice(i, 1);
				this.restoreComposer(item.content, item.images);
				this.syncAttachmentsFromInput();
				this.renderFollowUpQueue();
				this.inputEl.focus();
			});
			const delBtn = actions.createEl("button", { cls: "semlink-search-icon-btn clickable-icon", attr: { "aria-label": t("searchNewChat") } });
			setIcon(delBtn, "trash-2");
			delBtn.addEventListener("click", () => {
				this.queuedFollowUps.splice(i, 1);
				this.renderFollowUpQueue();
			});
		}
	}

	/**
	 * Build the "used" source list: the initial context notes plus any notes
	 * the model read/retrieved via tools, deduped by path (initial first).
	 * Tool-only notes have no preview/score — they render as path cards.
	 */
	/** Validate the note paths a model declared in submit_answer's `sources`
	 *  against the paths actually known to this turn. Models sometimes drop
	 *  the folder prefix or reword separators, so exact matches win and
	 *  whole-segment prefix/suffix matches remap to the known path; anything
	 *  else is a hallucination and gets dropped. */
	private matchDeclaredSources(declared: string[], known: Set<string>): string[] {
		const out: string[] = [];
		for (const d of declared) {
			const matched = this.matchDeclaredSource(d, known);
			if (matched && !out.includes(matched)) out.push(matched);
		}
		return out;
	}

	/** Match ONE declared path against the known set (same rules as
	 *  matchDeclaredSources) — returns the canonical known path or "". */
	private matchDeclaredSource(declared: string, known: Set<string>): string {
		const norm = (p: string): string => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
		const nd = norm(declared);
		if (!nd) return "";
		for (const k of known) {
			const nk = norm(k);
			if (nk === nd || nk.endsWith("/" + nd) || nd.endsWith("/" + nk)) return k;
		}
		return "";
	}


	/** Build the sources card ordered by `sourcePaths` (declaration order —
	 *  the model's inline [n] markers follow this same order, so card numbers
	 *  match the body citations). Metadata comes from `contextResults` when
	 *  available; paths without context data get placeholder entries. */
	private buildOrderedSources(contextResults: SearchResult[], sourcePaths: string[]): SearchResult[] {
		const byPath = new Map<string, SearchResult>();
		for (const r of contextResults) {
			byPath.set(r.notePath, r);
		}
		return sourcePaths.map((p) => byPath.get(p) ?? { chunkId: "", notePath: p, heading: "", contentPreview: "", score: -1 });
	}

	private buildUsedSources(contextResults: SearchResult[], usedPaths: string[]): SearchResult[] {
		const byPath = new Map<string, SearchResult>();
		for (const r of contextResults) {
			byPath.set(r.notePath, r);
		}
		for (const p of usedPaths) {
			if (!byPath.has(p)) {
				byPath.set(p, { chunkId: "", notePath: p, heading: "", contentPreview: "", score: -1 });
			}
		}
		return Array.from(byPath.values());
	}

	/** One-line source rows (title + path), numbered like paper references.
	 *  With `numbers`, row [n] is the model's own citation number — gaps are
	 *  honest (uncited notes have no card). */
	/** 让答案正文中的 [n] / [n:L行号] 引用变成可点击：点击打开对应笔记并跳行。
	 *  只处理文本节点（跳过代码/链接），没有对应来源的 [n] 保持原样不误伤。
	 *  行号解析优先级：标记自带的 :L行号（模型显式标注，最准）→ 句子对齐
	 *  （拿标记周边文本与该笔记工具结果里的行做相似度匹配）→ 注册表锚点
	 *  （每笔记一个，read>grep）。 */
	private makeCitationsClickable(root: HTMLElement, numbers: number[], sources: SearchResult[], answer?: string, evidence?: ThinkingStep[]): void {
		const pathByNumber = new Map<number, string>();
		sources.forEach((r, i) => {
			const n = numbers?.[i];
			if (n) pathByNumber.set(n, r.notePath);
		});
		// 全局注册表兜底：被精确过滤丢弃的纯搜索命中（如 [79]）也能通过
		// citeRegistry[n-1] 解析到路径，正文引用全部可点击。行号锚点与注册
		// 表平行：read 注册过的笔记带 1-based 行号，点击直接跳行。
		const lineByNumber = new Map<number, number | undefined>();
		const globalRegistry = this.chatClient.latestCiteRegistry;
		const globalLines = this.chatClient.latestCiteLines ?? [];
		if (globalRegistry.length > 0) {
			globalRegistry.forEach((p: string, idx: number) => {
				const n = idx + 1;
				if (!pathByNumber.has(n)) pathByNumber.set(n, p);
				lineByNumber.set(n, globalLines[idx]);
			});
		}
		// No early return on an empty map: markers must STILL be wrapped so
		// the show-sources toggle can hide them uniformly.
		const walker = this.viewDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
			acceptNode: (node) => {
				const parent = node.parentElement;
				if (!parent) return NodeFilter.FILTER_REJECT;
				const tag = parent.tagName;
				if (tag === "CODE" || tag === "PRE" || tag === "A") return NodeFilter.FILTER_REJECT;
				return NodeFilter.FILTER_ACCEPT;
			},
		});
		const textNodes: Text[] = [];
		while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
		for (const node of textNodes) {
			const text = node.textContent ?? "";
			if (!/\[\d{1,3}(?::L\d{1,5}(?:[\u2010\u2011-]L?\d{1,5})?)?\]/.test(text)) continue;
			const re = /\[(\d{1,3})(?::L(\d{1,5})(?:[\u2010\u2011-]L?\d{1,5})?)?\]/g;
			const parts: Array<{ text?: string; n?: number; line?: number; idx?: number; len?: number }> = [];
			let last = 0;
			let m: RegExpExecArray | null;
			while ((m = re.exec(text))) {
				if (m.index > last) parts.push({ text: text.slice(last, m.index) });
				parts.push({ n: parseInt(m[1], 10), line: m[2] ? parseInt(m[2], 10) : undefined, idx: m.index, len: m[0].length });
				last = m.index + m[0].length;
			}
			if (last < text.length) parts.push({ text: text.slice(last) });
			const frag = createFragment();
			for (const part of parts) {
				if (part.text !== undefined) {
					frag.appendChild(this.viewDoc.createTextNode(part.text));
					continue;
				}
				// Every marker becomes .semlink-cite-ref — hidden by default and
				// revealed by the "show sources" toggle (CSS on the view root).
				// Resolvable ones additionally become clickable links.
				const target = part.n !== undefined ? pathByNumber.get(part.n) : undefined;
				if (target && /^https?:\/\//i.test(target)) {
					frag.createEl("a", {
						cls: "semlink-cite-ref semlink-cite-link external-link",
						text: `[${part.n}]`,
						attr: { href: target, title: target, target: "_blank", rel: "noopener noreferrer" },
					});
					continue;
				}
				const ref = frag.createSpan();
				ref.className = target ? "semlink-cite-ref semlink-cite-link" : "semlink-cite-ref";
				ref.setText(`[${part.n}]`);
				if (target) {
					// 行号：显式标注 > 句子对齐 > 注册表锚点。
					let line = part.line;
					if (line === undefined && answer && evidence && evidence.length > 0 && part.idx !== undefined && part.len !== undefined) {
						const probe = this.markerProbe(text, part.idx, part.len, answer);
						if (probe) line = this.alignEvidenceLine(probe, target, evidence);
					}
					if (line === undefined && part.n !== undefined) line = lineByNumber.get(part.n);
					ref.addEventListener("click", () => {
						void this.openNote(target, "", line);
					});
					}
				}
				node.replaceWith(frag);
			}
		}

		/** 提取标记周边的文本探针（前 80 字符为主，不足则取后 40），并把连字符
	 *  变体统一，供在原文答案串中定位更宽的上下文窗口。 */
	private markerProbe(nodeText: string, idx: number, len: number, answer: string): string | null {
		const norm = (x: string): string => x.replace(/\u2011/g, "-");
		const before = nodeText.slice(Math.max(0, idx - 80), idx);
		const probeRaw = before.trim().length >= 12 ? before : nodeText.slice(idx + len, idx + len + 80);
		const probe = norm(probeRaw);
		if (probe.trim().length < 12) return null;
		const hay = norm(answer);
		const at = hay.indexOf(probe.trim());
		if (at < 0) return probe.trim().length >= 12 ? probe.trim() : null;
		// 在答案原文里取以标记为中心的宽窗口（前后各 ~120 字符）。
		return hay.slice(Math.max(0, at - 120), at + probe.trim().length + 120);
	}

	/** 句子对齐：把探针文本与该笔记所有 read/grep 结果的行做 bigram Dice
	 *  相似度匹配，返回最相似行的行号（阈值 0.32——低于它宁可回退注册表
	 *  锚点，也不跳到似是而非的行）。 */
	private alignEvidenceLine(probe: string, path: string, evidence: ThinkingStep[]): number | undefined {
		const norm = (x: string): string => x.toLowerCase().replace(/\u2011/g, "-").replace(/\[\d{1,3}(?::L\d{1,5}(?:-L\d{1,5})?)?\]/g, "").replace(/\s+/g, "");
		const target = norm(probe);
		if (target.length < 12) return undefined;
		const gramsOf = (t: string): Map<string, number> => {
			const g = new Map<string, number>();
			for (let i = 0; i < t.length - 1; i++) {
				const gr = t.slice(i, i + 2);
				g.set(gr, (g.get(gr) ?? 0) + 1);
			}
			return g;
		};
		const targetGrams = gramsOf(target);
		let targetTotal = 0;
		targetGrams.forEach((v) => (targetTotal += v));
		let best: { line: number; score: number } | undefined;
		for (const step of evidence) {
			if (step.type !== "tool") continue;
			const stepPath = (step.args as { path?: unknown } | null)?.path;
			if (typeof stepPath === "string" && stepPath !== path) continue;
			const re = /^L(\d{1,5}): (.*)$/gm;
			let m: RegExpExecArray | null;
			while ((m = re.exec(step.result))) {
				const lineText = norm(m[2]);
				if (lineText.length < 4) continue;
				const g = gramsOf(lineText);
				let inter = 0;
				let total = targetTotal;
				g.forEach((v, k) => {
					total += v;
					const t = targetGrams.get(k);
					if (t) inter += Math.min(t, v);
				});
				const score = total === 0 ? 0 : (2 * inter) / total;
				if (!best || score > best.score) best = { line: Number(m[1]), score };
			}
		}
		return best && best.score >= 0.32 ? best.line : undefined;
	}

	/** 正文里明确写出的 Vault 路径（…/*.md）转成可点击链接，点击打开笔记。
	 *  只处理文本节点（跳过代码/链接），路径必须在 Vault 中真实存在才转换。 */
	private makeVaultPathsClickable(root: HTMLElement): void {
		const source = "[A-Za-z0-9\u2011\u2013\u2014\u4e00-\u9fff（）()．·._\\-/]+\\.md";
		const candidate = new RegExp(source);
		const global = new RegExp(source, "g");
		const walker = this.viewDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
			acceptNode: (node) => {
				const parent = node.parentElement;
				if (!parent) return NodeFilter.FILTER_REJECT;
				const tag = parent.tagName;
				if (tag === "CODE" || tag === "PRE" || tag === "A") return NodeFilter.FILTER_REJECT;
				return candidate.test(node.textContent ?? "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
			},
		});
		const textNodes: Text[] = [];
		while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
		for (const node of textNodes) {
			const text = node.textContent ?? "";
			const parts: Array<{ text?: string; path?: string }> = [];
			let last = 0;
			let m: RegExpExecArray | null;
			while ((m = global.exec(text))) {
				const file = this.resolveVaultFile(m[0]);
				if (!file) continue;
				if (m.index > last) parts.push({ text: text.slice(last, m.index) });
				parts.push({ path: m[0] });
				last = m.index + m[0].length;
			}
			global.lastIndex = 0;
			if (parts.length === 0) continue;
			if (last < text.length) parts.push({ text: text.slice(last) });
			const frag = createFragment();
			for (const part of parts) {
				if (part.text !== undefined) {
					frag.appendChild(this.viewDoc.createTextNode(part.text));
					continue;
				}
				const link = frag.createSpan();
				link.className = "semlink-cite-link";
				link.setText(part.path!);
				link.addEventListener("click", () => {
					void this.openNote(part.path!, "");
				});
			}
			node.replaceWith(frag);
		}
	}

	/** 阅读模式跳行：等预览把目标行的文本渲染出来，然后 scrollIntoView。
	 *  轮询最多 ~3s（长文档渲染慢）；行文本用行号从 vault 反查，避免依赖
	 *  预览内部的行映射。 */
	private async scrollPreviewToLine(view: MarkdownView, line0: number): Promise<void> {
		try {
			const file = view.file;
			if (!file) return;
			const lines = (await this.app.vault.cachedRead(file)).split("\n");
			let anchor = "";
			for (let i = line0; i >= 0 && i >= line0 - 5; i--) {
				const t = (lines[i] ?? "").trim();
				if (t) { anchor = t.replace(/^#+\s*/, "").slice(0, 60); break; }
			}
			if (!anchor) return;
			const scroller = view.contentEl.querySelector(".markdown-preview-view") ?? view.contentEl;
			for (let attempt = 0; attempt < 30; attempt++) {
				const hit = this.findTextInPreview(scroller, anchor);
				if (hit) {
					hit.scrollIntoView({ block: "start" });
					return;
				}
				await new Promise((r) => window.setTimeout(r, 100));
			}
		} catch {
			// 跳行失败不致命——视图已经打开，只是停在原位。
		}
	}

	/** 在预览 DOM 中找到包含锚文本的元素（跳过代码块），返回它以供滚动。 */
	private findTextInPreview(root: Element, anchor: string): HTMLElement | null {
		const walker = this.viewDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
			acceptNode: (node) => {
				const tag = node.parentElement?.tagName;
				return tag === "CODE" || tag === "PRE" ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
			},
		});
		let node: Node | null;
		while ((node = walker.nextNode())) {
			if ((node.textContent ?? "").includes(anchor)) {
				return node.parentElement;
			}
		}
		return null;
	}

	/** 引用行号锚点：笔记在最近一回合注册表中的 1-based 行号（未 read 过则
	 *  undefined）。来源卡片点击时用它跳行，回退到预览匹配。 */
	private lineForPath(path: string): number | undefined {
		const idx = this.chatClient.latestCiteRegistry.indexOf(path);
		return idx >= 0 ? this.chatClient.latestCiteLines[idx] : undefined;
	}

	/** 解析路径到 Vault 文件：兼容连字符变体（‑ 与 - 互换）后再尝试。 */
	private resolveVaultFile(raw: string): TFile | null {
		const tryPath = (p: string): TFile | null => (this.app.vault.getAbstractFileByPath(p) as TFile | null) ?? null;
		return tryPath(raw) ?? tryPath(raw.replace(/\u2011/g, "-")) ?? tryPath(raw.replace(/-/g, "\u2011"));
	}

	/**
	 * Append copy / save / cite / share / translate action buttons BELOW an
	 * assistant answer's own bubble（内联跟随模式：每个回答的操作行在该轮
	 * 末尾，随气泡归属）。Used for both live answers and restored history
	 * messages.
	 */
	private appendActions(container: HTMLElement, content: string, questionForSave: string, msg?: HistoryMessage): void {
		// 无正文的回答（用户拍板 2026-11-19）：不显示复制/保存/引用/分享/
		// 翻译按钮——没有可操作的内容，一排按钮全是死入口。
		if (!content.trim()) return;
		const turn = container.closest(".semlink-msg-turn") || container;
		const actions = createDiv({ cls: "semlink-msg-actions" });
		this.buildActionButtons(actions, content, questionForSave, msg, turn);
		this.turnActions.set(turn, actions);
		turn.addClass("semlink-has-answer-actions");
		this.syncActionDock();
	}

	/**
	 * Build copy / save / cite / share / translate buttons into any host.
	 * `turn` 是这组按钮所属的回答轮——翻译菜单的译文块/恢复原文都插在
	 * 那个轮的答案之下（内联行传自己的轮，dock 传镜像的目标轮）。
	 */
	private buildActionButtons(
		host: HTMLElement,
		content: string,
		questionForSave: string,
		msg: HistoryMessage | undefined,
		turn: Element,
	): void {
		const copyBtn = host.createEl("button", {
			cls: "semlink-msg-action",
			attr: { "aria-label": t("searchCopy") },
		});
		setIcon(copyBtn, "copy");
		copyBtn.addEventListener("click", () => void this.copyAnswer(content));
		const saveBtn = host.createEl("button", {
			cls: "semlink-msg-action",
			attr: { "aria-label": t("searchSave") },
		});
		setIcon(saveBtn, "save");
		saveBtn.addEventListener("click", () => {
			new SaveNoteModal(this.app, questionForSave, content).open();
		});
		const citeBtn = host.createEl("button", {
			cls: "semlink-msg-action",
			attr: { "aria-label": t("citeToggle"), "aria-pressed": String(this.showCitations) },
		});
		setIcon(citeBtn, "quote");
		citeBtn.addClass("semlink-cite-toggle");
		if (this.showCitations) citeBtn.addClass("is-active");
		citeBtn.addEventListener("click", () => {
			this.setCitationsVisible(!this.showCitations, citeBtn);
		});
		const shareBtn = host.createEl("button", {
			cls: "semlink-msg-action",
			attr: { "aria-label": t("shareLabel") },
		});
		setIcon(shareBtn, "share");
		shareBtn.addEventListener("click", () => void this.shareSession());
		const translateBtn = host.createEl("button", {
			cls: "semlink-msg-action",
			attr: { "aria-label": t("translateAction") },
		});
		setIcon(translateBtn, "languages");
		translateBtn.addEventListener("click", () => {
			this.openTranslateMenu(translateBtn, turn, content, msg);
		});
	}

	/** Keep one toolbar above the composer, bound to the answer being read. */
	private syncActionDock(): void {
		const dock = this.actionDockEl;
		const host = this.actionDockActionsEl;
		if (!dock || !host) return;
		const turns = this.messagesEl.querySelectorAll(".semlink-has-answer-actions");
		this.messagesEl.toggleClass("semlink-has-actions", turns.length > 0);
		const boundary = this.messagesEl.getBoundingClientRect().bottom - 31;
		let current: Element | null = null;
		for (const turn of Array.from(turns)) {
			if (turn.getBoundingClientRect().top >= boundary) break;
			current = turn;
		}
		const actions = current && this.turnActions.get(current);
		dock.toggleClass("semlink-hidden", !actions);
		if (this.dockMirrorTurn === current && host.firstChild === actions) return;
		this.dockMirrorTurn = current;
		host.replaceChildren();
		if (actions) host.appendChild(actions);
	}

	/** Translate action: language picker (same Menu pattern as the UI language
	 *  menu) listing every supported language; picking one streams the
	 *  translation into a per-turn block below the answer. */
	private openTranslateMenu(anchor: HTMLElement, turn: Element, content: string, msg?: HistoryMessage): void {
		const menu = new Menu();
		// 强制 DOM 菜单（2026-11-18 eval 实测定论）：Obsidian 1.15 起
		// macOS 桌面端 Menu 默认 useNativeMenu=true——showAtPosition 走
		// Electron 原生 popup，永远不建 DOM。原生菜单 capturePage 截不到、
		// semlink-debug ui 查不到、合成点击选不了项——E2E/录制工具链整
		// 条断（真机用户不受影响，原生菜单照常弹出，但插件既有的「官网
		// 同款」DOM 菜单形态与跨平台一致性更符合本插件交互拍板）。
		menu.setUseNativeMenu(false);
		// 原文：切回未翻译的原始回答（displayLang 回 null——重进会话显示原文）。
		menu.addItem((item) => {
			item.setTitle(t("translateOriginal")).onClick(() => {
				void this.restoreOriginalAnswer(turn, content, msg);
			});
		});
		menu.addSeparator();
		for (const l of LANGUAGES) {
			menu.addItem((item) => {
				item.setTitle(l.label).onClick(() => {
					void this.translateInto(turn, content, l, msg);
				});
			});
		}
		const rect = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
		const menuEl = (menu as unknown as { menuEl?: HTMLElement }).menuEl;
		if (menuEl) {
			// 视口夹紧：底部放不下 → 翻到按钮上方；水平方向不越界
			//（先例：showModelPopup 的 bottom 锚定夹紧 + openLanguageMenu
			// 的 menuEl 后调整；viewWin 兼容弹窗实例）。
			const vh = this.viewWin.innerHeight;
			const vw = this.viewWin.innerWidth;
			const mh = menuEl.offsetHeight;
			const mw = menuEl.offsetWidth;
			if (rect.bottom + 4 + mh > vh - 8) {
				menuEl.style.top = `${Math.max(8, rect.top - mh - 4)}px`;
			}
			if (rect.left + mw > vw - 8) {
				menuEl.style.left = `${Math.max(8, vw - mw - 8)}px`;
			}
		}
	}

	/** 译文/原文重渲后补挂正文引用标记（2026-11-18 用户实测：翻译成英文后
	 *  [3:L275][9] 裸露成正文——重渲只补了 makeVaultPathsClickable，引用
	 *  包装丢了）。按消息存档的 sources/sourceNumbers 重挂，与历史恢复路
	 *  径同构；无来源存档的旧消息跳过（保持旧行为）。 */
	private restoreCitationMarkers(root: HTMLElement, msg: HistoryMessage | undefined, text: string): void {
		if (!msg?.sources || msg.sources.length === 0) return;
		const usedSources = msg.sources.map((p) => ({ notePath: p, heading: "", contentPreview: "" })) as SearchResult[];
		const thinking = (msg.thinking || []).map((s) => s as ThinkingStep);
		this.makeCitationsClickable(root, msg.sourceNumbers ?? [], usedSources, text, thinking);
	}

	/** Translate `content` into `lang`（Obsidian 官网同款交互 + 用户拍板
	 *  2026-11-18「流式返回满了一段就翻译一段」）：原文保持显示、每块行
	 *  尾挂加载圈；译文流式回传分两层显示——已完成块边界一到就完整渲染
	 *  换入（li 保圆点只换内容，其余块整块替换）；进行中块字到即原位流
	 *  式预览（160ms 节流，加载圈摘除、译文随流生长），边界到达后由完
	 *  整渲染无缝接管。流结束：译文单元与原文块一一对上就就地收尾（补
	 *  引用/路径链接——wrap 非幂等只跑一遍，免整卡重渲闪烁）；对不上退
	 *  回整卡权威渲染兜底。已存译文秒显；失败摘除剩余加载圈 + Notice
	 *  （已换入段落保留）。 */
	private async translateInto(turn: Element, content: string, lang: { value: Lang; label: string }, msg?: HistoryMessage): Promise<void> {
		this.activeTranslateController?.abort();
		const controller = new AbortController();
		this.activeTranslateController = controller;

		const answerEl = turn.querySelector(".semlink-msg-answer");
		if (!answerEl) return;
		const stored = msg?.translations?.[lang.value];

		if (stored !== undefined) {
			// 已翻译过——整体替换为存储译文（秒切，不调模型）。displayLang
			// 同样要持久化（此前只有新翻译分支写——「还原原文→再切已译语言」
			// 重载后回退显示原文，违背「上次看译文→重载仍译文」拍板）。
			answerEl.empty();
			const rendered = answerEl.createDiv({ cls: "markdown-rendered" });
			await MarkdownRenderer.render(this.app, protectHyphens(stored), rendered, "", this);
			this.makeVaultPathsClickable(rendered);
			this.restoreCitationMarkers(rendered, msg, stored);
			if (msg) {
				msg.displayLang = lang.value;
				await this.history.save();
			}
			return;
		}

		// 流式渐进翻译（2026-11-18 用户拍板「流式返回满了一段就翻译一段」）：
		// 行圈注入与换入面对同一组块元素（整卡替换路径会包一层
		// .markdown-rendered——answerBlocksRoot 归一化下钻）。两层显示：
		// ① 已完成块（边界已到）→ 完整渲染换入；② 进行中块（rest）→
		// 字到即原位流式预览（节流 ~160ms），加载圈摘除、译文随流生长，
		// 边界到达后由完整渲染无缝接管。全部渲染走同一条串行链——预览
		// 与完成换入绝不并发写同一目标（边界时刻两者会落到同一块）。
		const root = this.answerBlocksRoot(answerEl);
		this.injectTranslationSpinners(root);
		const targets = this.collectTranslateTargets(root);
		let units: string[] = [];
		let nextUnit = 0;
		let renderBusy = false;
		let renderFailed = false;
		let drainPromise = Promise.resolve();
		let renderChain: Promise<void> = Promise.resolve();
		// 统一串行链：预览与完成换入绝不并发写同一目标（边界时刻两者会落
		// 到同一块）。preview 用原位填充保住 target 元素身份——若预览也用
		// replaceWith 会销毁 target，边界到达后 drain 拿着 detached 引用被
		// isConnected 短路，表格等块永久停留在预览的裸文本形态（真机
		// 2026-11-19 复现：英文译文表格显示为一行裸管道文本且不再修正）。
		const enqueue = (targetEl: Element, md: string, mode: "render" | "preview"): Promise<void> => {
			const p = renderChain.then(async () => {
				if (controller.signal.aborted) return;
				try {
					if (mode === "preview") await this.previewTranslatedUnit(targetEl, md, root);
					else await this.renderTranslatedUnit(targetEl, md, root);
				} catch {
					// 单段渲染失败：跳过；收尾按结构校验走整卡兜底。
					if (mode === "render") renderFailed = true;
				}
			});
			renderChain = p;
			return p;
		};
		// 单飞换入循环：onDelta 只更新 units 并请求 drain；进行中的循环每
		// 轮重读 units/nextUnit，自然接续新到段落。
		const requestDrain = (): Promise<void> => {
			if (renderBusy) return drainPromise;
			renderBusy = true;
			drainPromise = (async () => {
				try {
					while (nextUnit < units.length && nextUnit < targets.length && !controller.signal.aborted) {
						const p = enqueue(targets[nextUnit], units[nextUnit], "render");
						nextUnit++;
						await p;
					}
				} finally {
					renderBusy = false;
				}
			})();
			return drainPromise;
		};
		// 进行中块的流式预览：rest 非空即视为「正在生长的那一段」——首个
		// delta 摘掉它的加载圈，此后按 160ms 节流把最新 rest 原位渲成
		// markdown（走同一渲染链）。文本节点级速度的视觉：不等边界，
		// 译文随流生长。
		let latestAcc = "";
		let previewIdx = -1;
		let previewScheduled = false;
		let previewTimer: number | null = null;
		const clearPreview = (): void => {
			if (previewTimer !== null) {
				try {
					this.viewWin.clearTimeout(previewTimer);
				} catch {
					/* 窗口已毁——定时器随窗口死亡 */
				}
				previewTimer = null;
			}
			previewScheduled = false;
			previewIdx = -1;
		};
		const onDelta = (acc: string): void => {
			latestAcc = acc;
			const parsed = parseTranslationUnits(acc);
			units = parsed.units;
			const rest = parsed.rest.trim();
			const idx = units.length; // 进行中块的目标下标（完成的块由 drain 接管）
			if (rest && idx < targets.length) {
				if (previewIdx !== idx) {
					// 新的进行中块：摘掉加载圈（流式文本本身就是进度指示）
					previewIdx = idx;
					targets[idx].querySelectorAll(".semlink-line-spinner").forEach((el) => el.remove());
				}
				if (!previewScheduled) {
					previewScheduled = true;
					previewTimer = this.viewWin.setTimeout(() => {
						previewScheduled = false;
						previewTimer = null;
						const now = parseTranslationUnits(latestAcc);
						const cur = now.rest.trim();
						const curIdx = now.units.length;
						if (!cur || curIdx >= targets.length || controller.signal.aborted) return;
						void enqueue(targets[curIdx], cur, "preview");
					}, 160);
				}
			}
			void requestDrain();
		};

		try {
			const text = await this.chatClient.translate(content, lang.label, onDelta, controller.signal);
			clearPreview();
			if (controller.signal.aborted) return;
			// 收尾：rest 是最后一段（流已结束必然完整），并入渲染。
			const parsed = parseTranslationUnits(text);
			const allUnits = parsed.rest.trim().length > 0 ? [...parsed.units, parsed.rest] : parsed.units;
			units = allUnits;
			await requestDrain();
			await renderChain;
			if (controller.signal.aborted) return;
			if (!renderFailed && targets.length > 0 && allUnits.length === targets.length) {
				// 一段段换入且块数一一对上：就地收尾（引用/路径链接只跑一遍
				// ——wrap 非幂等，重跑会双层包裹），免整卡重渲闪烁。
				root.querySelectorAll(".semlink-line-spinner").forEach((el) => el.remove());
				this.restoreCitationMarkers(root, msg, text);
				this.makeVaultPathsClickable(root);
			} else {
				// 结构对不上（模型改写了分块）：整卡权威渲染兜底。
				answerEl.empty();
				const rendered = answerEl.createDiv({ cls: "markdown-rendered" });
				await MarkdownRenderer.render(this.app, protectHyphens(text), rendered, "", this);
				this.makeVaultPathsClickable(rendered);
				this.restoreCitationMarkers(rendered, msg, text);
			}
			if (msg) {
				msg.translations = { ...(msg.translations ?? {}), [lang.value]: text };
				msg.displayLang = lang.value;
				await this.history.save();
			}
		} catch (e) {
			clearPreview();
			if (controller.signal.aborted || (e as { name?: string } | undefined)?.name === "AbortError") return;
			// 失败：摘除剩余加载圈 + Notice（已换入的段落保留，未换入段落原文不动）。
			answerEl.querySelectorAll(".semlink-line-spinner").forEach((el) => el.remove());
			new Notice(t("translateFailed"));
		}
	}

	/** 翻译操作的内容根：新答案的块是 .semlink-msg-answer 直接子节点，但
	 *  整卡替换路径（已译秒切/还原原文/上次翻译完成）会包一层
	 *  .markdown-rendered——存在唯一该包裹时下钻一层，行圈注入与渐进换入
	 *  面对同一组块元素。 */
	private answerBlocksRoot(answerEl: Element): HTMLElement {
		const first = answerEl.firstElementChild;
		if (answerEl.children.length === 1 && first instanceof HTMLElement && first.classList.contains("markdown-rendered")) {
			return first;
		}
		return answerEl as HTMLElement;
	}

	/** 原文答案的渐进替换单元（与行圈注入同粒度）：顶层块逐个；列表逐 li
	 *  ——「翻译一段就显示一段」的最小自然单位；hr 无译文，跳过。 */
	private collectTranslateTargets(root: Element): Element[] {
		const targets: Element[] = [];
		for (const block of Array.from(root.children)) {
			if (block.tagName === "HR") continue;
			if (block.tagName === "UL" || block.tagName === "OL") {
				for (const li of Array.from(block.children)) {
					if (li.tagName === "LI") targets.push(li);
				}
				continue;
			}
			targets.push(block);
		}
		return targets;
	}

	/** 原位换入一段已完成译文：li 目标保圆点（清空后搬入渲染出的 li 内
	 *  内容），其余块级目标整块替换（同形换入）——加载圈随 swap 消失。在
	 *  隐藏临时容器里渲染完再搬节点，避免闪现半成品。 */
	private async renderTranslatedUnit(target: Element, md: string, root: HTMLElement): Promise<void> {
		const temp = root.createDiv({ cls: "semlink-hidden" });
		try {
			await MarkdownRenderer.render(this.app, protectHyphens(md), temp, "", this);
			if (!target.isConnected) return; // 期间 DOM 已被换（重译/还原原文）
			if (target.tagName === "LI") {
				const renderedLi = temp.querySelector("li");
				target.empty();
				const source = renderedLi ?? temp;
				while (source.firstChild) target.appendChild(source.firstChild);
			} else {
				// createFragment（全局，主文档）替代 temp.ownerDocument.createDocumentFragment：
				// 跨文档 appendChild 由 DOM 规范自动 adopt，replaceWith 插入行为不变。
				const frag = createFragment();
				while (temp.firstChild) frag.appendChild(temp.firstChild);
				target.replaceWith(frag);
			}
		} finally {
			temp.detach();
		}
	}

	/** 流式预览（进行中块的原位填充）：与 renderTranslatedUnit 的差别在
	 *  **保留 target 元素身份**——empty+appendChild 而非 replaceWith。预览
	 *  若 replaceWith 会销毁 target，边界到达后 drain 的完整换入面对
	 *  detached 引用被 isConnected 短路跳过，该块（典型=表格）永久停留
	 *  在预览裸文本形态。中间态可能出现 p 落进 table 标签的临时结构，
	 *  边界一到由 renderTranslatedUnit 的同形换入修正。 */
	private async previewTranslatedUnit(target: Element, md: string, root: HTMLElement): Promise<void> {
		const temp = root.createDiv({ cls: "semlink-hidden" });
		try {
			await MarkdownRenderer.render(this.app, protectHyphens(md), temp, "", this);
			if (!target.isConnected) return;
			target.empty();
			while (temp.firstChild) target.appendChild(temp.firstChild);
		} finally {
			temp.detach();
		}
	}

	/** 翻译进行中：原文每个块级元素行尾挂加载圈（ul/ol 逐 li；hr 跳过）。
	 *  先清旧圈防重复注入。root 由 answerBlocksRoot 归一化，保证与渐进换
	 *  入面对同一组块元素。 */
	private injectTranslationSpinners(root: Element): void {
		root.querySelectorAll(".semlink-line-spinner").forEach((el) => el.remove());
		for (const block of Array.from(root.children)) {
			if (block.tagName === "HR") continue;
			const targets = block.tagName === "UL" || block.tagName === "OL"
				? Array.from(block.children).filter((c) => c.tagName === "LI")
				: [block];
			for (const t of targets) {
				t.createSpan({ cls: "semlink-line-spinner" });
			}
		}
	}

	/** Re-render the original (untranslated) answer markdown, removing any
	 *  translation spinners. displayLang 回 null——重进会话恢复显示原文。 */
	private async restoreOriginalAnswer(turn: Element, content: string, msg?: HistoryMessage): Promise<void> {
		const answerEl = turn.querySelector(".semlink-msg-answer");
		if (!answerEl) return;
		answerEl.empty();
		const rendered = answerEl.createDiv({ cls: "markdown-rendered" });
		await MarkdownRenderer.render(this.app, protectHyphens(content), rendered, "", this);
		this.makeVaultPathsClickable(rendered);
		// 切回原文同样要补挂引用标记（此前连原文的 [n] 都会裸露）
		this.restoreCitationMarkers(rendered, msg, content);
		if (msg) {
			msg.displayLang = null;
			void this.history.save();
		}
	}

	/** Toggle citation-marker visibility for the WHOLE view: CSS class on the
	 *  view root flips every rendered marker at once (past answers and future
	 *  ones), no re-render needed. */
	private setCitationsVisible(visible: boolean, btn?: HTMLElement): void {
		this.showCitations = visible;
		this.contentEl.toggleClass("semlink-show-citations", visible);
		if (btn) {
			btn.toggleClass("is-active", visible);
			btn.setAttr("aria-pressed", String(visible));
		}
	}

	/** Base 设置行推送（2026-11-13）：全局默认变更时由宿主对全部已开视图
	 *  调用——翻转根类并同步每条回答的 [n] 按钮态（否则按钮与实际显隐
	 *  脱节，下一次点击从错误状态起翻）。 */
	applyCiteMarkersSetting(visible: boolean): void {
		this.setCitationsVisible(visible);
		this.contentEl.querySelectorAll(".semlink-cite-toggle").forEach((b) => {
			b.toggleClass("is-active", visible);
			b.setAttr("aria-pressed", String(visible));
		});
	}

	// ──── Project 选择器（检索范围限定，2026-11-16）────

	/** 当前项目名解析（dangling → 灰态「已删除项目」）。 */
	private projectNameById(id: string): string | null {
		return this.plugin.settings.projects.find((p) => p.id === id)?.name ?? null;
	}

	/** chip 文本/态刷新（独立于 setProject：loadSession 切换时不重开会话）。
	 *  无项目显示「选择项目」CTA（2026-11-18 拍板，参考「选择分组 ∨」设
	 *  计）——点击弹层选择；范围实际仍是全库，弹层首行照常提供「全部笔
	 *  记」。 */
	private renderProjectChip(): void {
		if (!this.projectChipEl) return;
		const started = this.currentSessionId !== null;
		this.projectChipEl.toggleClass("semlink-hidden", started);
		if (started) {
			this.hideProjectPopup();
			return;
		}
		this.projectChipEl.empty();
		const icon = this.projectChipEl.createSpan({ cls: "semlink-project-chip-icon" });
		setIcon(icon, "folder");
		if (this.activeProject) {
			const clear = this.projectChipEl.createSpan({ cls: "semlink-project-chip-x", attr: {
				role: "button", tabindex: "0", "aria-label": t("remove") + " " + this.activeProject.name,
			} });
			setIcon(clear, "x");
			clear.addEventListener("click", event => {
				event.stopPropagation();
				this.hideProjectPopup();
				this.switchProject(null);
			});
			clear.addEventListener("keydown", event => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				clear.click();
			});
		}
		this.projectChipEl.createSpan({
			cls: "semlink-project-chip-text",
			text: this.activeProject ? this.activeProject.name : t("projectChoose"),
		});
		const caret = this.projectChipEl.createSpan({ cls: "semlink-project-chip-caret" });
		setIcon(caret, "chevron-down");
		this.projectChipEl.toggleClass("is-active", this.activeProject !== null);
	}

	private toggleProjectPopup(): void {
		if (this.projectPopupEl && !this.projectPopupEl.hasClass("semlink-hidden")) {
			this.hideProjectPopup();
			return;
		}
		this.showProjectPopup();
	}

	private hideProjectPopup(): void {
		this.projectPopupEl?.addClass("semlink-hidden");
	}

	private showProjectPopup(): void {
		// 锚点：输入卡底行的项目 chip（弹层向上展开）。
		const anchorEl = this.projectChipEl;
		if (!anchorEl) return;
		if (!this.projectPopupEl) {
			this.projectPopupEl = this.viewDoc.body.createDiv({ cls: "semlink-search-depth-popup semlink-project-popup semlink-hidden" });
		}
		const popup = this.projectPopupEl;
		this.repatriateToCurrentWindow(popup);
		popup.empty();

		// 「全部笔记」行已摘（2026-11-25 用户拍板）：取消范围入口移到
		// chip 本体（悬停变 ✕、点击清除）。

		// 已有项目行：名称 + 文件夹数 + 编辑钮
		for (const p of this.plugin.settings.projects) {
			const row = popup.createDiv({ cls: "semlink-project-popup-row" });
			row.toggleClass("is-active", this.activeProject?.id === p.id);
			row.createSpan({ cls: "semlink-project-popup-name", text: p.name });
			row.createSpan({ cls: "semlink-project-popup-meta", text: p.folders.length ? String(p.folders.length) : t("projectAllFolders") });
			row.addEventListener("click", () => {
				this.hideProjectPopup();
				this.switchProject(p);
			});
			const editBtn = row.createSpan({ cls: "semlink-project-popup-edit", attr: { "aria-label": t("projectEditTitle") } });
			setIcon(editBtn, "pencil");
			editBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				this.hideProjectPopup();
				this.openProjectModal(p);
			});
		}

		// 新建项目入口
		const newRow = popup.createDiv({ cls: "semlink-project-popup-row is-new" });
		newRow.createSpan({ cls: "semlink-project-popup-name", text: t("projectNew") });
		newRow.addEventListener("click", () => {
			this.hideProjectPopup();
			this.openProjectModal(undefined);
		});

		// 定位：锚点在视口下半（主页 chip）→ 弹层向上（原行为）；在上半
		// （头部「项目名称 ›」行）→ 弹层向下（标题行的下拉语义）。先按
		// 方向摆好，显示后按实际尺寸夹紧越界（上下溢/右越界）。
		const rect = anchorEl.getBoundingClientRect();
		const vh = this.viewWin.innerHeight;
		const vw = this.viewWin.innerWidth;
		popup.style.left = rect.left + "px";
		if (rect.top > vh / 2) {
			popup.style.removeProperty("top");
			popup.style.bottom = (vh - rect.top + 4) + "px";
		} else {
			popup.style.removeProperty("bottom");
			popup.style.top = (rect.bottom + 4) + "px";
		}
		popup.removeClass("semlink-hidden");
		const pr = popup.getBoundingClientRect();
		if (pr.top < 8) {
			popup.style.removeProperty("bottom");
			popup.setCssProps({ top: "8px" });
		} else if (pr.bottom > vh - 8) {
			popup.style.removeProperty("top");
			popup.setCssProps({ bottom: "8px" });
		}
		if (pr.left + pr.width > vw - 8) {
			popup.style.left = Math.max(8, vw - pr.width - 8) + "px";
		}
	}

	/** 切换项目：新范围 = 新会话（有消息时先确认，与 doNewChat 同语义）。 */
	private switchProject(p: ProjectDef | null): void {
		this.activeProject = p;
		this.renderProjectChip();
		if (this.currentMessages.length > 0 || this.isGenerating) {
			// 生成中先确认中断；否则直接开新会话（干净进入新范围）。
			if (this.isGenerating) {
				new ConfirmModal(this.app, t("projectNew"), t("projectConfirmSwitch"), () => {
					this.doNewChat();
				});
				return;
			}
			this.doNewChat();
		}
	}

	private projectLimitReached(): boolean {
		return this.plugin.settings.projects.length >= 1 && !this.plugin.licenseManager.isPro();
	}

	/** 创建/编辑弹窗入口：保存 → 落 settings.projects + 推送全部视图 +
	 *  新建后由调用方处理后续操作，默认切到新项目。 */
	private openProjectModal(project: ProjectDef | undefined, onCreate?: (saved: ProjectDef) => void): void {
		const blocked = () => {
			if (project || !this.projectLimitReached()) return false;
			new LicenseModal(this.app, this.plugin).open();
			return true;
		};
		if (blocked()) return;
		new ProjectModal(this.app, project, (saved) => {
			// Another window may have used the last slot while the form was open.
			if (blocked()) return;
			const list = this.plugin.settings.projects;
			const at = list.findIndex((p) => p.id === saved.id);
			if (at >= 0) list[at] = saved;
			else list.push(saved);
			void this.plugin.saveSettings();
			if (!project && onCreate) {
				onCreate(saved);
				return;
			}
			if (!project) this.switchProject(saved);
			else if (this.activeProject?.id === saved.id) this.activeProject = saved;
			this.renderProjectChip();
			// 抽屉项目行同步重渲（2026-11-25 用户报「保存后左侧项目名没变」
			// ——编辑/新建只刷了 chip 徽章，抽屉行停在旧名；删除路径本有
			// render()，此处补齐同款刷新）。
			this.refreshPersistentMenu();
		}).open();
	}


	/** Share the CURRENT conversation to the LAN: render the whole session
	 *  into a standalone HTML page and register it with the share server,
	 *  then show the reachable URLs. Re-sharing the same session keeps the
	 *  same URL (snapshot refreshed); the URL keeps working across restarts. */
	private async shareSession(): Promise<void> {
		if (!this.currentSessionId || this.currentMessages.length === 0) {
			new Notice(t("shareNothing"));
			return;
		}
		try {
			const sessionId = this.currentSessionId;
			// Lock what the sharer sees INTO the link: UI language + light/dark.
			const lang = getLang();
			const theme = this.viewDoc.body.classList.contains("theme-dark") ? "dark" : "light";
			const sharedAt = Date.now();
			const html = await renderSharePage(this.app, this.currentMessages, this.firstQuestion || t("shareTitle"), this, theme, sharedAt);
			await this.plugin.shareServer.ensureStarted(this.plugin.settings.sharePort);
			const token = this.plugin.shareServer.register(sessionId, html, sharedAt);
			const query = `lang=${lang}&theme=${theme}`;
			new ShareQrModal(this.app, {
				url: this.plugin.shareServer.urls(token, query)[0],
				name: (this.firstQuestion || t("shareTitle")).replace(/\s+/g, " ").trim(),
				onRevoke: () => this.plugin.shareServer.revokeSession(sessionId),
			}).open();
		} catch (e) {
			console.error("[Semlink] share failed:", e);
			new Notice(t("shareFailed"));
		}
	}

	// ── Dropped-note attachments (tag chips above the input) ──

	/** Handle a drop of vault files onto the attachment bar. */
	private imageUrls(): string[] {
		return Array.from(this.imageTray.querySelectorAll("img"), img => img.src);
	}

	private showImage(url: string, tray = this.imageTray): void {
		const card = tray.createDiv({ cls: "semlink-note-card" });
		card.createEl("img", { cls: "semlink-chat-image", attr: { src: url, alt: t("attachImage") } });
		if (tray !== this.imageTray) return;
		const remove = card.createEl("button", { cls: "semlink-note-remove", attr: { type: "button", "aria-label": t("remove") } });
		setIcon(remove, "x");
		remove.onclick = () => {
			card.remove();
			this.inputEl.dispatchEvent(new Event("input"));
			this.inputEl.focus();
		};
	}

	private showSentImages(turn: HTMLElement, images?: string[]): void {
		if (!images?.length) return;
		const tray = turn.createDiv({ cls: "semlink-note-tray semlink-history-notes" });
		turn.prepend(tray);
		for (const url of images) if (url.startsWith("data:image/jpeg;base64,")) this.showImage(url, tray);
	}

	private async addImages(files: (File | TFile)[]): Promise<void> {
		const epoch = this.imageEpoch;
		for (const file of files) {
			if (epoch !== this.imageEpoch) return;
			if (this.imageTray.childElementCount + this.loadingImages >= 4) { new Notice(t("imageLimit")); break; }
			this.loadingImages++;
			try {
				if ((file instanceof TFile ? file.stat.size : file.size) > 20 * 1024 * 1024) throw new Error();
				const blob = file instanceof TFile ? new Blob([await this.vault.readBinary(file)]) : file;
				const url = await encodeChatImage(blob);
				if (epoch !== this.imageEpoch) return;
				this.showImage(url);
				this.inputEl.dispatchEvent(new Event("input"));
			} catch { new Notice(t("imageLimit")); }
			finally { this.loadingImages--; }
		}
	}

	private async handleFileDrop(e: DragEvent): Promise<void> {
		const dt = e.dataTransfer;
		if (!dt) return;
		const images = Array.from(dt.files).filter(f => f.type.startsWith("image/"));
		const vaultImages = new Set<TFile>();
		const candidates: string[] = [];

		// 1. Read EVERY type the drop carries. Obsidian's file explorer hands
		//    vault files as text/uri-list / text/plain (`obsidian://open?file=`),
		//    but it may add custom types too — parse them all instead of hoping
		//    for one specific format.
		for (const type of Array.from(dt.types || [])) {
			let data = "";
			try {
				data = dt.getData(type);
			} catch {
				continue;
			}
			if (!data) continue;
			// obsidian://open?vault=..&file=..  — the `file` param is the
			// vault-relative path (URL-encoded).
			const uri = data.match(/obsidian:\/\/open\?[^#]*file=([^&#]+)/);
			if (uri) {
				try {
					candidates.push(decodeURIComponent(uri[1]));
				} catch {
					// ignore malformed encoding
				}
			} else if (data.startsWith("file://")) {
				// OS-level file URI (e.g. dragged from a file manager).
				try {
					candidates.push(decodeURIComponent(data.slice(7)));
				} catch {
					// ignore
				}
			}
		}

		// 2. OS-level File objects (drag from outside Obsidian). Electron's
		//    File exposes a `path`; plain browser File objects only have `name`.
		const osFiles = Array.from(dt.files || []) as Array<{ path?: string; name?: string }>;
		for (const f of osFiles) {
			if (f.path) candidates.push(f.path);
		}

		// 3. Normalize & resolve to vault-relative paths. Only cheap index
		//    lookups here — heavy DOM work is deferred to the next frame below.
		const added: string[] = [];
		for (const rawPath of candidates) {
			const resolved = this.resolveNotePath(rawPath);
			if (!resolved) continue;
			if (/\.(png|jpe?g|webp|gif)$/i.test(resolved)) {
				const file = this.vault.getAbstractFileByPath(resolved);
				if (file instanceof TFile) vaultImages.add(file);
				continue;
			}
			if (!this.attachments.includes(resolved)) {
				this.attachments.push(resolved);
				added.push(resolved);
			}
		}

		if (images.length || vaultImages.size) void this.addImages(images.length ? images : [...vaultImages]);
		if (added.length === 0) return;
		this.insertAttachmentChips(added);
		new Notice(t("attachAdded").replace("{n}", String(added.length)));
	}

	/** Resolve an absolute/bare path to a vault note by basename (cached). */
	private matchNoteByBasename(p: string): string | undefined {
		if (!this.basenameCache) {
			this.basenameCache = new Map();
			for (const f of this.vault.getFiles()) {
				this.basenameCache.set(f.basename.toLowerCase(), f.path);
			}
		}
		const baseName = p.split("/").pop()?.toLowerCase().replace(/\.(md|txt|markdown)$/i, "");
		return baseName ? this.basenameCache.get(baseName) : undefined;
	}

	private snapshotComposer(): HTMLElement {
		const clone = this.inputEl.cloneNode(true) as HTMLElement;
		for (const card of Array.from(this.noteTray.children).reverse()) {
			const link = this.createWikilink(card.getAttr("data-path")!);
			link.addClass("semlink-dropped-note");
			clone.prepend(link, " ");
		}
		return clone;
	}

	private restoreComposer(content: HTMLElement, images: string[]): void {
		this.clearInputText();
		for (const url of images) this.showImage(url);
		this.noteTray.empty();
		for (const link of Array.from(content.querySelectorAll(".semlink-dropped-note"))) {
			this.addNotePreview(link.getAttr("data-path")!);
			if (link.nextSibling?.textContent === " ") link.nextSibling.remove();
			link.remove();
		}
		this.inputEl.replaceChildren(...Array.from(content.childNodes));
	}

	private addNotePreview(path: string, tray = this.noteTray): void {
		const name = path.split("/").pop() || path;
		const card = tray.createDiv({ cls: "semlink-note-card", attr: { "data-path": path } });
		const open = card.createEl("button", { cls: "semlink-note-open", attr: { type: "button", "aria-label": path } });
		const preview = open.createSpan({ cls: "semlink-note-preview", text: name });
		const footer = open.createSpan({ cls: "semlink-note-caption" });
		setIcon(footer.createSpan(), "file-text");
		footer.createSpan({ text: name });
		open.onclick = () => { void this.app.workspace.openLinkText(path, "", false); };
		if (tray === this.noteTray) {
			const remove = card.createEl("button", { cls: "semlink-note-remove", attr: { type: "button", "aria-label": t("remove") + " " + name } });
			setIcon(remove, "x");
			remove.onclick = () => {
				card.remove();
				this.syncAttachmentsFromInput();
				this.inputEl.focus();
			};
		}
		const file = this.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			void this.vault.cachedRead(file).then(text => {
				const snippet = text.slice(0, 4096).replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
					.replace(/^#{1,6} +/gm, "").trim().slice(0, 320);
				preview.setText(snippet || name);
			}).catch(() => { /* Keep the filename when preview is unavailable. */ });
		}
	}

	/**
	 * Insert note chips at the current caret position inside the
	 * contenteditable input (appended at the end if there's no selection).
	 * All chips share one range operation, then the caret is placed once.
	 */
	private insertAttachmentChips(paths: string[]): void {
		for (const path of paths) if (/\.(md|markdown)$/i.test(path)) this.addNotePreview(path);
		paths = paths.filter(path => !/\.(md|markdown)$/i.test(path));
		this.inputEl.focus();
		if (paths.length === 0) return;
		const sel = this.viewWin.getSelection();
		let range: Range | null = null;
		let inInput = false;
		if (sel && sel.rangeCount > 0) {
			const r = sel.getRangeAt(0);
			if (this.inputEl.contains(r.commonAncestorContainer)) {
				range = r;
				inInput = true;
			}
		}
		if (inInput && range) {
			range.deleteContents();
			for (const path of paths) {
				range.insertNode(this.createWikilink(path));
				// A space after each link keeps surrounding words separated.
				const space = this.viewDoc.createTextNode(" ");
				range.insertNode(space);
				range.setStartAfter(space);
				range.collapse(true);
			}
			sel?.removeAllRanges();
			sel?.addRange(range);
		} else {
			for (const path of paths) {
				this.inputEl.appendChild(this.createWikilink(path));
				this.inputEl.appendChild(this.viewDoc.createTextNode(" "));
			}
		}
		this.inputEl.focus();
	}

	/**
	 * Build the inline wiki-link element rendered as `[[filename]]`. It is
	 * atomic (contenteditable="false") so backspace removes it as a unit, and
	 * clickable to open the note directly.
	 */
	private createWikilink(path: string): HTMLElement {
		const link = createSpan({
			cls: "semlink-wikilink",
			attr: { contenteditable: "false", "data-path": path, title: path },
		});
		const base = path.split("/").pop() || path;
		const name = base.replace(/\.(md|txt|markdown)$/i, "");
		link.setText(`[[${name}]]`);
		link.addEventListener("click", (e) => {
			e.stopPropagation();
			void this.app.workspace.openLinkText(path, "", false);
		});
		return link;
	}

	/** Plain text of the input with wiki links (and their labels) excluded. */
	private extractInputText(): string {
		const clone = this.inputEl.cloneNode(true) as HTMLElement;
		clone.querySelectorAll(".semlink-wikilink").forEach((c) => c.remove());
		let out = "";
		const walk = (node: Node): void => {
			if (node.nodeType === Node.TEXT_NODE) {
				out += node.textContent || "";
				return;
			}
			if (node.nodeType !== Node.ELEMENT_NODE) return;
			const el = node as HTMLElement;
			if (el.tagName === "BR") {
				out += "\n";
				return;
			}
			if (el.tagName === "DIV" || el.tagName === "P") {
				out += "\n";
				el.childNodes.forEach(walk);
				out += "\n";
				return;
			}
			el.childNodes.forEach(walk);
		};
		walk(clone);
		// Squash the line breaks introduced around block elements.
		return out.replace(/\u200B/g, "").replace(/\n{3,}/g, "\n\n").trim();
	}

	/** Clear the input content (text + chips) after sending. */
	private clearInputText(): void {
		this.inputEl.empty();
		this.imageEpoch++;
		this.imageTray.empty();
		this.noteTray.empty();
		this.attachments = [];
	}

	/**
	 * Insert pasted text at the caret. [[...]] tokens are resolved to vault
	 * notes and inserted as styled wiki links (highlight + click-to-open +
	 * attachment tracking); the rest becomes plain text (newlines as <br>).
	 */
	private insertTextWithWikilinks(text: string): void {
		const sel = this.viewWin.getSelection();
		if (!sel || sel.rangeCount === 0) return;
		const range = sel.getRangeAt(0);
		range.deleteContents();
		const insert = (node: Node): void => {
			range.insertNode(node);
			range.setStartAfter(node);
			range.collapse(true);
		};

		const added: string[] = [];
		for (const part of text.split(/(\[\[[^\]]*\]\])/g).filter((s) => s.length > 0)) {
			const m = part.match(/^\[\[(.+?)\]\]$/);
			if (m) {
				// [[target]] or [[target|alias]] — resolve to an existing note.
				const target = m[1].split("|")[0].trim();
				const resolved = this.resolveNotePath(target);
				if (resolved) {
					insert(this.createWikilink(resolved));
					added.push(resolved);
				} else {
					insert(this.viewDoc.createTextNode(part));
				}
			} else {
				part.split(/\r?\n/).forEach((line, i) => {
					if (i > 0) insert(createEl("br"));
					insert(this.viewDoc.createTextNode(line));
				});
			}
		}
		for (const p of added) {
			if (!this.attachments.includes(p)) this.attachments.push(p);
		}
		sel.removeAllRanges();
		sel.addRange(range);
		this.inputEl.focus();
	}

	/** Fill the input with text, converting [[...]] tokens into clickable
	 *  wikilink chips (used by the suggestion cards) — same path as typed
	 *  or pasted wiki links, so they stay clickable in the sent bubble. */
	private setInputWithWikilinks(text: string): void {
		this.clearInputText();
		this.inputEl.focus();
		// Place the caret at the start so insertTextWithWikilinks has a range.
		const sel = this.viewWin.getSelection();
		const range = this.viewDoc.createRange();
		range.selectNodeContents(this.inputEl);
		range.collapse(true);
		sel?.removeAllRanges();
		sel?.addRange(range);
		this.insertTextWithWikilinks(text);
		this.syncAttachmentsFromInput();
		this.sanitizeInputLayout();
	}

	/** Resolve a bare/absolute path to an existing vault note, or null. */
	private resolveNotePath(rawPath: string): string | null {
		let p = rawPath.replace(/\\/g, "/");
		// Strip the vault base dir if the drop carried an absolute OS path.
		try {
			const base = (this.app.vault.adapter as unknown as { getBasePath?: () => string }).getBasePath?.();
			if (base && p.startsWith(base.replace(/\\/g, "/") + "/")) {
				p = p.slice(base.length + 1);
			}
		} catch {
			// ignore
		}
		if (!p || p.startsWith("obsidian://")) return null;

		// Try as-is, then with note extensions appended.
		let resolved = p;
		if (!this.vault.getAbstractFileByPath(resolved)) {
			for (const ext of [".md", ".txt", ".markdown"]) {
				if (this.vault.getAbstractFileByPath(resolved + ext)) {
					resolved += ext;
					break;
				}
			}
		}
		// Last resort: match by basename (cached lookup).
		if (!this.vault.getAbstractFileByPath(resolved)) {
			const hit = this.matchNoteByBasename(p);
			if (hit) resolved = hit;
		}
		return this.vault.getAbstractFileByPath(resolved) ? resolved : null;
	}

	/**
	 * Rebuild the attachment list from the wiki links currently in the input.
	 * Links can be removed while editing (backspace, cut), and the list must
	 * reflect what the user actually kept.
	 */
	private syncAttachmentsFromInput(): void {
		this.attachments = [...new Set([
			...Array.from(this.noteTray.children),
			...Array.from(this.inputEl.querySelectorAll(".semlink-wikilink[data-path]")),
		].map(el => el.getAttr("data-path")!))];
	}

	/**
	 * Remove layout artifacts left by editing next to inline chips. When the
	 * user deletes the text in front of a chip, the browser keeps the caret
	 * line alive by inserting a <br> — a forced line break that visually moves
	 * the chip to the next line. A <br> that only has line breaks / whitespace
	 * before it (or sits at the very start) is such an artifact; drop it.
	 */
	private sanitizeInputLayout(): void {
		for (const br of Array.from(this.inputEl.querySelectorAll("br"))) {
			let prev: Node | null = br.previousSibling;
			let onlyBreaksBefore = true;
			while (prev) {
				if (prev.nodeType === Node.ELEMENT_NODE) {
					if ((prev as HTMLElement).tagName === "BR") {
						prev = prev.previousSibling;
						continue;
					}
					onlyBreaksBefore = false;
					break;
				}
				if (prev.nodeType === Node.TEXT_NODE && (prev.textContent || "").trim().length > 0) {
					onlyBreaksBefore = false;
					break;
				}
				prev = prev.previousSibling;
			}
			if (onlyBreaksBefore) br.remove();
		}
	}

	/** Insert a <br> at the caret (Ctrl+Enter). Works without execCommand. */
	private insertLineBreakAtCaret(): void {
		const sel = this.viewWin.getSelection();
		if (!sel || sel.rangeCount === 0) return;
		const range = sel.getRangeAt(0);
		// Only act when the caret is inside our input.
		if (!this.inputEl.contains(range.commonAncestorContainer)) return;
		range.deleteContents();
		const br = createEl("br");
		range.insertNode(br);
		// Move the caret after the new break.
		range.setStartAfter(br);
		range.collapse(true);
		sel.removeAllRanges();
		sel.addRange(range);
		// Run the same bookkeeping as a native edit (attachments sync +
		// layout sanitize).
		this.inputEl.dispatchEvent(new InputEvent("input", { bubbles: true }));
	}

	/** Read dropped notes' content (capped) to fold into the query context. */
	private async buildAttachmentContext(paths: string[]): Promise<string> {
		if (paths.length === 0) return "";
		const parts: string[] = [];
		for (const path of paths) {
			try {
				const file = this.vault.getAbstractFileByPath(path);
				if (file instanceof TFile) {
					const content = await this.vault.cachedRead(file);
					parts.push(`【笔记 ${paths.indexOf(path) + 1}/${paths.length}：${path}】\n${content.slice(0, 3000)}`);
				}
			} catch {
				// skip unreadable attachments
			}
		}
		return parts.length
			? `\n\n用户拖入了 ${parts.length} 个笔记，以下内容必须仔细阅读，并直接基于这些内容回答用户的问题：\n${parts.join("\n\n")}`
			: "";
	}

	/**
	 * Render the "thinking" collapsible (default closed) listing the model's
	 * thoughts and tool calls in chronological order, above the answer. The
	 * label shows how long the model spent, e.g. "思考了 30 秒"; 消息记录了
	 * 模型标签时追加「· 模型 ID」（2026-11-18 用户拍板：模型归属放摘要行
	 * 一次，不逐段重复——历史无记录的消息如实不加）。
	 */
	private renderThinking(container: HTMLElement, thinking: ThinkingStep[], elapsedSec: number, model?: string): void {
		const details = container.createEl("details", { cls: "semlink-thinking" });
		// 模型 ID 独立 span 常规字重（2026-11-18 用户拍板「模型 ID 不要
		// 加粗」）：摘要行整体 600，Latin 字形视觉上比 CJK 更重，模型 ID
		// 拆出降回 normal——时长标签保持原字重不变。
		const summary = details.createEl("summary", {
			cls: "semlink-thinking-summary",
			text: t("searchThinkingDuration").replace("{seconds}", this.formatDuration(elapsedSec)),
		});
		// 模型 ID 去分隔点、右对齐到行尾（2026-11-18 用户拍板）——摘要行
		// flex 布局，margin-left:auto 吸走富余。
		if (model) summary.createSpan({ cls: "semlink-thinking-model", text: model });

		// 完成态：一次性全量渲染后把收尾段（最后一段思考）也折叠——
		// 打开「▸ 思考了 N 秒」看到的是标题行 + 工具主干，不再无限长。
		const segState: ThinkSegState = { seg: null, summary: null };
		this.renderThinkingSteps(details, thinking, segState);
		this.closeThinkSegment(segState);
	}

	/**
	 * Render the thinking steps (thoughts + tool calls) into a container.
	 * Shared by the finished answer's collapsible section and the LIVE
	 * preview shown while the answer is still being generated.
	 */
	/**
	 * Render the thinking steps (thoughts + tool calls) into a container.
	 * Shared by the finished answer's collapsible section and the LIVE
	 * preview shown while the answer is still being generated.
	 *
	 * 思考段自动折叠（2026-11-18）：连续的 💭 思考打包进 <details> 段落
	 * ——工具落位自动把前段折叠成一行摘要（💭 首行截断，点击展开全文），
	 * 工具行保持平铺（进度主干一眼可见）。思考不再无限堆高面板。
	 * segState 由调用方持有（live 逐 step 调用须跨调用持续）；不给或在
	 * 完成态调用结束时由调用方收尾关段。
	 */
	private renderThinkingSteps(container: HTMLElement, steps: ThinkingStep[], segState?: ThinkSegState): void {
		const seg = segState;
		for (const step of steps) {
			if (!step) continue; // defensive: never crash on a malformed step
			if (step.type === "thought") {
				if (seg && !seg.seg) {
					// 段标题（2026-11-18 终版·用户拍板）：brain 图标 + 固定文案
					// 「模型推理」，不带时长后缀——正文完整展示，无去重需求。
					const box = container.createEl("details", { cls: "semlink-thinking-segment" });
					seg.summary = box.createEl("summary", { cls: "semlink-thinking-segment-summary" });
					this.prefixRowIcon(seg.summary, "brain", t("thinkingSegmentTitle"));
					seg.seg = box;
				}
				// 段内思考行：剥前导空白，完整渲染（标题已是固定文案，无重复）。
				let body = (step.text ?? "").replace(/^[\s\r\n]+/, "");
				if (seg && seg.seg && body) {
					const thoughtRow = seg.seg.createDiv({ cls: "semlink-thinking-thought" });
					thoughtRow.setText(body);
				} else if (!seg || !seg.seg) {
					const thoughtRow = container.createDiv({ cls: "semlink-thinking-thought" });
					thoughtRow.setText(body);
				}
			} else {
				// 工具落位 = 前段思考已完成 → 折叠成标题行
				this.closeThinkSegment(seg);
				// Each tool call is one line by default; click to expand and
				// see the full request args and response.
				const callDetails = container.createEl("details", { cls: "semlink-tool-call" });
				const summary = callDetails.createEl("summary", { cls: "semlink-tool-call-summary" });
				this.renderThinkingToolLabel(summary, step.name, step.args);

				callDetails.createDiv({ cls: "semlink-tool-call-label", text: t("searchToolRequest") });
				callDetails.createEl("pre", { cls: "semlink-tool-call-pre", text: this.prettyJson(step.args) });

				// Response: nested <details> — 点开工具行时**同步展开**（不用
				// 再点一次「返回」，2026-11-18）；返回体高由 CSS 钳 10 行内滚。
				const responseDetails = callDetails.createEl("details", { cls: "semlink-tool-call-response" });
				responseDetails.createEl("summary", {
					cls: "semlink-tool-call-label semlink-tool-call-response-summary",
					text: t("searchToolResponse"),
				});
				responseDetails.createEl("pre", { cls: "semlink-tool-call-pre", text: this.prettyJson(step.result) });
				callDetails.addEventListener("toggle", () => {
					responseDetails.open = callDetails.open;
				});
			}
		}
	}

	/** 关闭思考段：标题即固定文案「模型推理」（2026-11-18 用户拍板去时长
	 *  后缀），折叠。 */
	private closeThinkSegment(seg: ThinkSegState | undefined): void {
		if (!seg?.seg) return;
		seg.seg.open = false;
		seg.seg = null;
		seg.summary = null;
	}

	/** Analysis-heavy prompts (设计需求/总结/对比 etc.) get the "enhanced"
	 *  depth: full-note reads allowed and a larger per-result cap, so the
	 *  model can read related protocol/design docs before answering. */
	/** 工具名 → Lucide 图标：一图一义，一眼可辨在调什么。含旧名别名
	 *  （历史会话残留 search_notes/get_note 等旧字样也能取到图），
	 *  未知名回退 wrench。 */
	private static readonly TOOL_ICONS: Record<string, string> = {
		search: "search", search_notes: "search", search_bm25: "search", search_vector: "search",
		keyword: "text-search",
		semantic: "library-big", get_similar_notes: "sparkles",
		read_image: "image", read: "book-open", get_note: "book-open", get_section: "book-open",
		grep: "file-text", grep_notes: "file-text",
		ls: "list", list_indexed: "list", list_indexed_detailed: "list",
		find: "folder-search",
		headings: "list-tree",
		links: "link",
		active: "file", get_active_note: "file",
		status: "activity",
		reindex: "refresh-cw",
		web_search: "globe",
		mcp_info: "info",
	};

	/** 工具行图标名（未知工具回退 wrench）。 */
	private toolIcon(name: string): string {
		return SemanticSearchView.TOOL_ICONS[name?.trim()] ?? "wrench";
	}

	/** 行首原生图标（Lucide，替代 💭/🔧 emoji 前缀）：图标 inline-flex 贴
	 *  首行、color 继承行色——is-pending 的运行态淡灰随行变色。文本 span
	 *  挂 semlink-row-text 类，运行中的流光动画只上文本（图标不吃）。 */
	private prefixRowIcon(row: HTMLElement, iconName: string, text: string, iconLabel?: string): HTMLElement {
		const iconSpan = row.createSpan({ cls: "semlink-row-icon" });
		setIcon(iconSpan, iconName);
		if (iconLabel) {
			iconSpan.setAttr("role", "img");
			iconSpan.setAttr("aria-label", iconLabel);
		} else {
			iconSpan.setAttr("aria-hidden", "true");
		}
		row.createSpan({ cls: "semlink-row-text", text });
		return iconSpan;
	}

	private renderThinkingToolLabel(row: HTMLElement, name: string, args: unknown): void {
		const detail = this.toolArgText(args);
		const icon = this.prefixRowIcon(row, this.toolIcon(name), detail || name, detail ? name : undefined);
		setTooltip(icon, name, { placement: "bottom" });
	}

	/** Use the primary argument as the preview. Full arguments remain in the tool details. */
	private toolArgText(args: unknown): string {
		const a = (args ?? {}) as Record<string, unknown>;
		const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
		// 只显示主参数（search 的 query / grep 的 pattern / read 的 path 即
		// 本体）——path 过滤条件不再拼进行内（长路径占满整行，请求详情里
		// 本就有完整 args，2026-11-18 用户拍板）。
		return str(a.query) || str(a.pattern) || str(a.path);
	}

	/** Compact one-line preview of the request args, e.g. " — MIBT". */
	private summarizeArgs(args: unknown): string {
		if (args && typeof args === "object") {
			const first = Object.entries(args as Record<string, string>).find(([, v]) => typeof v === "string" && v.length > 0);
			if (first) return ` — ${first[1]}`;
		}
		return "";
	}

	/** JSON in tool-call pre blocks — hyphens protected from line breaks. */
	private prettyJson(value: unknown): string {
		let out: string;
		if (typeof value === "string") out = value;
		else {
			try {
				out = JSON.stringify(value, null, 2);
			} catch {
				out = String(value);
			}
		}
		return protectHyphens(out);
	}

	/** Entry point for the settings page: an explicit setup intent ("对话配
	 *  置" / "开始配置") walks the matching catalog directly — no hub. The
	 *  hub is only for the generic entries (help icon / Get Started). */
	openSetupGuide(kind: "chat" | "embed" = "chat"): void {
		this.openGuide(kind, "settings");
	}

	/** Open the guide area (help icon, Get Started, or asking without any
	 *  API key). Always lands on the GENERIC HUB first — a previous run's
	 *  "chat"/"embed" selection never sticks. Only openSetupGuide passes an
	 *  explicit mode to skip the hub. A fresh run resets step ① (configured
	 *  providers are untouched). `from` records the originating screen for
	 *  the guide's back button (settings screen vs home). */
	private openGuide(mode: "hub" | "chat" | "embed" = "hub", from: "home" | "settings" = "home"): void {
		this.pushTrace(`openGuide mode=${mode} from=${from}`);
		this.guideMode = mode;
		this.guideReturn = from;
		this.guideDirect = mode !== "hub";
		// 从设置屏进入引导（清单「开始配置」等入口）：先退出设置屏
		this.settingsMode = false;
		this.settingsInitialTab = undefined;
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.guideStartOverride = false;
		this.guideRequested = true;
		this.guideDismissed = false;
		this.plugin.settings.onboarding = { done: false };
		void this.plugin.saveSettings();
		this.startNewSession();
		this.messagesEl.empty();
		this.statusEl.textContent = "";
		this.renderWelcome();
		this.updateCompactHeader();
	}

	/** Whether the first-run guide currently owns the welcome screen. */
	private guideModeActive(): boolean {
		// No API key anywhere → the guide is the default landing page. A skip
		// only suppresses it for this view session (guideDismissed); a fresh
		// open without any key brings the guide back.
		const noKey = !this.plugin.settings.providers.some((p) => p.apiKey.trim());
		return this.guideRequested
			|| guideInProgress(this.plugin)
			|| onboardingActive(this.plugin)
			|| (noKey && !this.guideDismissed);
	}

	/**
	 * Render a time-aware welcome message in the center of the conversation
	 * area when it's empty. Removed as soon as the user sends their first
	 * message. Greeting adapts to morning/afternoon/evening/night.
	 *
	 * While the first-run guide is active it owns the whole screen: no
	 * greeting trio, no prompt cards, no index stats, and the composer is
	 * hidden (setGuideChrome).
	 */
	private renderWelcome(): void {
		this.detailHeaderEl?.remove();
		// 每次渲染先清掉遗留的引导弹窗（app 级 DOM 不随视图重排走——半途
		// 的 BAAI endpoint 弹窗曾因此在重渲染后「复活」，见 onboarding.ts
		// 引导弹窗生命周期注释）。设置页正常使用的共享 modal（AddProvider/
		// AddModel）不经 openGuideModal 登记，不受影响。
		closeAllGuideModals();
		this.pushTrace(`renderWelcome mode=${this.settingsMode ? "settings" : this.detailScreenOpen ? this.detailScreenKind : this.guideModeActive() ? "guide" : "home"}`);
		// 离开主页先摘 ZCode 式主页网格开关（2026-11-22）：设置/用量/引导
		// 分支提前 return、不经过 updateCompactHeader——残留类会把
		// .semlink-search-messages 变 display:contents，屏幕内容被网格
		// 0.9fr 夹行裁掉（用户报的设置屏截断严重 bug）。主页分支由尾部
		// updateCompactHeader 依 -home 标记重新挂上。
		this.contentEl.removeClass("semlink-welcome-center");
		// 操作 dock 同步：屏幕切换后消息区重建，内联行清空 → dock 隐藏
		// （回到会话时随渲染 + updateCompactHeader 恢复）。
		this.syncActionDock();
		// Track the greeting slot + language in every mode so the 60s timer
		// only reacts to real time-slot changes and refreshLanguage only
		// rebuilds the welcome when the language actually changed.
		this.currentWelcomeKey = this.welcomeKeyForHour();
		this.welcomeLang = getLang();
		// The guide shows for first-run users, on demand via the header help
		// icon (guideRequested), or while a run is mid-flight (the first
		// saved key would otherwise make onboardingActive() drop the guide).
		// 设置屏/用量统计屏打开中：占据同一块欢迎区，引导 chrome 让位。
		const guideMode = this.guideModeActive() && !this.settingsMode && !this.detailScreenOpen;
		this.setGuideChrome(guideMode);
		this.setSettingsChrome(this.settingsMode || this.detailScreenOpen);

		if (this.settingsMode) {
			this.renderSettingsScreen();
			return;
		}
		if (this.detailScreenOpen) {
			this.renderDetailScreen();
			return;
		}
		if (guideMode) {
			// Top strip mirroring the real header (which guide mode hides):
			// skip icon left, purple brand center, language + settings right.
			const corners = this.messagesEl.createDiv({ cls: "semlink-search-header semlink-guide-corners" });
			const leftSide = corners.createDiv({ cls: "semlink-search-header-side" });
			// 返回（左侧唯一按钮）：setup 页 → 回 Get Started（hub），进度
			// 保留；hub → 回来源界面（设置页进来回设置页；无明确来源/主页
			// 进来 → 结束引导回主页）。
			const backBtn = leftSide.createEl("button", {
				cls: "semlink-search-icon-btn clickable-icon",
				attr: { "aria-label": t("historyBack") },
			});
			setIcon(backBtn, "arrow-left");
			backBtn.addEventListener("click", () => {
				// 显式配置意图（设置页进入）直达来源屏——"从哪里跳进去，
				// 就从返回到哪里"；泛入口的 setup 页仍先落回 hub。
				if (this.guideMode !== "hub" && !this.guideDirect) {
					this.guideMode = "hub";
					this.guideStartOverride = false;
					this.messagesEl.empty();
					this.renderWelcome();
					return;
				}
				// End a help-icon-triggered run too, or guideMode below would
				// re-render the guide right after the skip.
				this.guideRequested = false;
				this.guideStartOverride = false;
				this.guideDismissed = true;
				this.plugin.settings.onboarding = { ...(this.plugin.settings.onboarding ?? {}), done: true };
				void this.plugin.saveSettings();
				if (this.guideReturn === "settings") {
					this.openSettingsScreen();
				} else {
					this.messagesEl.empty();
					this.renderWelcome();
				}
			});
			// 关闭（X，返回钮右侧）：任何引导屏一步直达主页——结束本次引导
			// （done 置位，不再自动弹出），嵌入中的索引照常转后台（与进度页
			// 「Done」同语义，不暂停调度器）。返回钮是逐级回退，X 是退场。
			const closeBtn = leftSide.createEl("button", {
				cls: "semlink-search-icon-btn clickable-icon",
				attr: { "aria-label": t("close") },
			});
			setIcon(closeBtn, "x");
			closeBtn.addEventListener("click", () => {
				this.guideRequested = false;
				this.guideStartOverride = false;
				this.guideDismissed = true;
				this.plugin.settings.onboarding = { ...(this.plugin.settings.onboarding ?? {}), done: true };
				void this.plugin.saveSettings();
				this.messagesEl.empty();
				this.renderWelcome();
			});
			const brandGroup = corners.createDiv({ cls: "semlink-search-brand-group" });
			// logo 去掉（2026-11-22 用户拍板）：引导条中央只留 "Semlink" 文字。
			brandGroup.createSpan({ cls: "semlink-search-brand", text: "Semlink" });
			const rightSide = corners.createDiv({ cls: "semlink-search-header-side semlink-search-header-right" });
			const langBtn = rightSide.createEl("button", {
				cls: "semlink-search-icon-btn clickable-icon",
				attr: { "aria-label": t("language") },
			});
			setIcon(langBtn, "languages");
			langBtn.addEventListener("click", () => this.openLanguageMenu(langBtn));
			// 窗口切换按钮（用户拍板"设置按钮改成窗口切换的图标"）：与设置
			// 屏/聊天顶栏同款 picture-in-picture-2，弹窗/收回引导所在窗口；
			// 提示文案按所在位置翻转（togglePopout 异步搬迁后延迟回读）
			const inPopGuide = this.inPopoutWindow();
			const guidePopBtn = rightSide.createEl("button", {
				cls: "semlink-search-icon-btn clickable-icon",
				attr: { "aria-label": inPopGuide ? t("dockBackWindow") : t("popOutWindow") },
			});
			setIcon(guidePopBtn, "picture-in-picture-2");
			guidePopBtn.addEventListener("click", () => {
				this.togglePopout();
				window.setTimeout(() => {
					const nowPop = this.inPopoutWindow();
					guidePopBtn.setAttr("aria-label", nowPop ? t("dockBackWindow") : t("popOutWindow"));
				}, 1200);
			});

			// Modifier class: the guide fills the block top-down so the
			// stepper can pin to the top while step content scrolls.
			const guide = this.messagesEl.createDiv({ cls: "semlink-search-welcome semlink-search-welcome-guide" });
			const mode = this.guideMode;
			if (mode === "hub") {
				// Generic entry: site / Discord / the two setup guides.
				renderGuideHub(guide, this.plugin, (kind) => {
					this.guideMode = kind;
					// 从 hub 卡片进入的流程，返回的父级是 hub（非直达来源屏）
					this.guideDirect = false;
					this.messagesEl.empty();
					this.renderWelcome();
				});
				// 新用户欢迎：引导尚未完成（没配完也没跳过）时进入 hub，
				// 彩带飘落表示欢迎；完成/跳过后再进来就不再放了。
				if (!this.plugin.settings.onboarding?.done) this.showWelcomeConfetti();
				this.updateHomeIconVisibility();
				return;
			}
			renderOnboarding(guide, this.plugin, () => {
				// Guide skipped/dismissed: end any help-triggered run and
				// swap it for the plain welcome. Empty the whole slot — the
				// corners strip lives outside the guide block and would
				// otherwise survive. Back to the hub: the user may want the
				// other setup guide next.
				this.guideRequested = false;
				this.guideStartOverride = false;
				this.guideMode = "hub";
				this.messagesEl.empty();
				this.renderWelcome();
				// 引导完成：清掉遗留的"先去设置配置供应商"提示，并让模型
				// 触发器立即显示刚选中的模型（否则要重开视图才刷新）。
				if (this.hasApiKey()) this.statusEl.setText("");
				this.updateModelLabel();
				// 完成引导的彩带庆祝 🎉（跳过引导不触发）。嵌入引导的 Done
				// 只是索引转后台 + 回主页，不放礼花。
				if (mode !== "embed") this.showWelcomeConfetti();
			}, mode, {
				// 「回到开始」控制：Get Started 图标 → 强制渲染第一步；
				// 用户再次选择供应商（onPickProvider 路径）即恢复正常流程。
				forceStart: () => this.guideStartOverride,
				onLeaveStart: () => {
					this.guideStartOverride = false;
				},
			});
			this.updateHomeIconVisibility();
			return;
		}

		const key = this.currentWelcomeKey;

		// i18n string: "emoji line1\nline2" — the leading emoji becomes a
		// floating badge, the rest the primary greeting, then the care note.
		const lines = t(key).split("\n");
		const welcome = this.messagesEl.createDiv({ cls: "semlink-search-welcome semlink-search-welcome-home" });
		const hero = welcome.createDiv({ cls: "semlink-search-welcome-hero" });

		const firstLine = lines[0] || "";
		const emojiMatch = firstLine.match(/^(\p{Extended_Pictographic})\s*(.*)$/u);
		const emoji = emojiMatch ? emojiMatch[1] : "";
		const greetingText = emojiMatch ? emojiMatch[2] : firstLine;
		if (emoji) {
			// Fluent flat SVG 优先（用户拍板：苹果原生 emoji 立体阴影太重
			// ——flat 风格轻盈）；未收录的 emoji 回退系统字形
			const badge = hero.createDiv({ cls: "semlink-search-welcome-emoji" });
			const flat = fluentEmojiSvg(emoji);
			if (flat) setSvgIcon(badge, flat);
			else badge.setText(emoji);
		}
		hero.createDiv({ cls: "semlink-search-welcome-greeting", text: greetingText });
		if (lines[1]) {
			hero.createDiv({ cls: "semlink-search-welcome-sub", text: lines[1] });
		}

		// ZCode 式「试试这些任务」清单：纯行 + 换一批/×；× 收起本块
		// （内存态，视图重载恢复）。索引统计行已删（用户拍板）。
		if (!this.sugDismissed) {
			const sugRow = welcome.createDiv({ cls: "semlink-search-welcome-sugs" });
			this.renderFallbackCards(sugRow);
		}

		this.updateHomeIconVisibility();
		// Welcome screen: subtitle/scroll-button states re-evaluated.
		this.updateCompactHeader();
	}

	/** Guide-mode chrome: while the first-run guide owns the welcome screen
	 *  there is nothing to compose yet, so the input footer stays hidden.
	 *  Handing the screen back also ends a help-icon-triggered guide run. */
	private setGuideChrome(active: boolean): void {
		this.contentEl.toggleClass("semlink-guide-active", active);
		if (!active) this.guideRequested = false;
	}

	/** 设置屏 chrome：与引导同款——隐藏输入 footer / 真实头部 / 状态行，
	 *  设置屏自带返回条。 */
	private setSettingsChrome(active: boolean): void {
		this.contentEl.toggleClass("semlink-settings-active", active);
		this.contentEl.toggleClass("semlink-settings-root", active && this.settingsMode && !this.detailScreenOpen);
	}

	/** 打开视图内嵌设置屏（替代设置弹窗）：会话进行中先快照当前对话，
	 *  退出时经 loadSession 原样恢复。tab 深链直达详情页（窄幅为钻入态）；
	 *  modelTab 是旧布尔入口，等价 tab:"model"。 */
	private openSettingsScreen(opts?: { tab?: SettingsTab; modelTab?: boolean }): void {
		this.pushTrace(`openSettingsScreen tab=${String(opts?.tab ?? opts?.modelTab ? "model" : "default")}`);
		this.detailSettingsScrollTop = null;
		this.settingsInitialTab = opts?.tab ?? (opts?.modelTab ? "model" : undefined);
		if (this.detailScreenOpen) {
			this.detailScreenOpen = false;
		} else if (!this.settingsMode) {
			this.captureDetailReturn();
		}
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.settingsMode = true;
		this.messagesEl.empty();
		this.renderWelcome();
	}

	private closeSettingsScreen(): void {
		this.pushTrace(`closeSettingsScreen snap=${this.settingsConvSnapshot ? "yes" : "no"}`);
		this.settingsMode = false;
		this.settingsInitialTab = undefined;
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.setSettingsChrome(false);
		this.messagesEl.empty();
		const snap = this.settingsConvSnapshot;
		this.settingsConvSnapshot = null;
		if (snap && snap.sessionId && snap.messages.length > 0) {
			// 从快照原样恢复对话（loadSession 会整屏重渲并滚动到底）
			void this.loadSession({
				id: snap.sessionId,
				title: snap.firstQuestion,
				messages: snap.messages,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
			return;
		}
		this.renderWelcome();
	}

	/** 设置屏：返回条 + 品牌 + 嵌入的完整设置 Tab（同 Get Started hub 的
	 *  占屏形态）。宽度自适应：主区域限宽列 / 弹窗 / 侧栏通用。
	 *  顶条 ←  = 退出设置屏（导航已改为横向 tab 栏，无逐级返回层级）。
	 *  中央品牌字恒为「设置」。 */
	private renderSettingsScreen(): void {
		// semlink-settings-corners：入场淡入动画 + reduced-motion 豁免的
		// 作用域钩子（corners 类与主页/引导共用，不能直接动画共享类）。
		const corners = this.messagesEl.createDiv({ cls: "semlink-search-header semlink-guide-corners semlink-settings-corners" });
		const leftSide = corners.createDiv({ cls: "semlink-search-header-side" });
		const backBtn = leftSide.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
			attr: { "aria-label": t("historyBack") },
		});
		setIcon(backBtn, "arrow-left");
		backBtn.addEventListener("click", () => {
			this.closeSettingsScreen();
		});
		const brandGroup = corners.createDiv({ cls: "semlink-search-brand-group" });
		// 设置屏不放品牌 logo（用户拍板）：中央只留页面名文字，恒为「设置」
		// ——tab 归属由页内横向 tab 栏的高亮表达，无需随导航同步。
		brandGroup.createSpan({ cls: "semlink-search-brand", text: t("settingsMenuTitle") });
		// 右上角：独立弹窗按钮（语言左侧，用户需求）+ 语言切换（标题块
		// 省略后语言挪到这里，与左侧返回对称，品牌仍居中）。弹窗按钮与
		// 聊天顶栏同款：图标统一用 picture-in-picture-2（用户拍板，收回
		// 态不再换 minimize-2），aria 提示仍随所在位置翻转。
		const rightSide = corners.createDiv({ cls: "semlink-search-header-side semlink-search-header-right" });
		const inPop = this.inPopoutWindow();
		const popBtn = rightSide.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
			attr: { "aria-label": inPop ? t("dockBackWindow") : t("popOutWindow") },
		});
		setIcon(popBtn, "picture-in-picture-2");
		popBtn.addEventListener("click", () => {
			this.togglePopout();
			// 迁移/收回是异步 DOM 搬迁——按钮本体随 leaf 保留，稍后按新
			// 位置翻转提示（图标固定，下一次设置屏重渲也会自然正确）。
			window.setTimeout(() => {
				const nowPop = this.inPopoutWindow();
				popBtn.setAttr("aria-label", nowPop ? t("dockBackWindow") : t("popOutWindow"));
			}, 1200);
		});
		// 语言切换按钮已撤（用户拍板"设置页去掉这个"）：语言入口只留
		// Base 页偏好组的下拉。
		const host = this.messagesEl.createDiv({ cls: "semlink-search-welcome semlink-settings-screen semlink-settings-page" });
		this.settingsEmbed = renderSettingsTabInto(host, this.plugin, {
			tab: this.settingsInitialTab,
			openFeature: (feature) => this.openSettingsDetail(feature),
			openModelGuide: kind => this.openSetupGuide(kind),
		});
	}

	private captureDetailReturn(): void {
		const onHome = !!this.messagesEl.querySelector(".semlink-search-welcome");
		this.settingsConvSnapshot = onHome ? null : {
			sessionId: this.currentSessionId,
			firstQuestion: this.firstQuestion,
			messages: [...this.currentMessages],
		};
	}

	openSettingsDetail(feature: SettingsDetail): void {
		this.openDetailScreen(feature, true);
	}

	private openDetailScreen(kind: SemanticSearchView["detailScreenKind"], returnToSettings = false): void {
		this.pushTrace(`openDetailScreen kind=${kind}`);
		if (this.detailScreenOpen && this.detailScreenKind === kind) return;
		const withinDocumentSetup = this.detailScreenOpen &&
			((this.detailScreenKind === "documents" && kind === "document-ocr") ||
				(this.detailScreenKind === "document-ocr" && kind === "documents"));
		if (!withinDocumentSetup) {
			this.detailSettingsScrollTop = returnToSettings
				? this.messagesEl.querySelector(".semlink-settings-panel")?.scrollTop ?? 0
				: null;
		}
		if (this.settingsMode) {
			this.settingsMode = false;
			this.settingsInitialTab = undefined;
		} else if (!this.detailScreenOpen) {
			this.captureDetailReturn();
		}
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.detailScreenKind = kind;
		this.detailScreenOpen = true;
		this.messagesEl.empty();
		this.renderWelcome();
	}

	private closeDetailScreen(): void {
		if (this.detailScreenKind === "document-ocr") {
			this.openDetailScreen("documents");
			return;
		}
		if (this.detailSettingsScrollTop !== null) {
			const scrollTop = this.detailSettingsScrollTop;
			this.openSettingsScreen({ tab: "general" });
			const panel = this.messagesEl.querySelector(".semlink-settings-panel");
			if (panel) panel.scrollTop = scrollTop;
			return;
		}
		this.detailHeaderEl?.remove();
		this.pushTrace(`closeDetailScreen snap=${this.settingsConvSnapshot ? "yes" : "no"}`);
		this.detailScreenOpen = false;
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.setSettingsChrome(false);
		this.messagesEl.empty();
		const snap = this.settingsConvSnapshot;
		this.settingsConvSnapshot = null;
		if (snap && snap.sessionId && snap.messages.length > 0) {
			// 从快照原样恢复对话（loadSession 会整屏重渲并滚动到底）
			void this.loadSession({
				id: snap.sessionId,
				title: snap.firstQuestion,
				messages: snap.messages,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
			return;
		}
		this.renderWelcome();
	}

	/** Render the selected sidebar page with its own header. */
	private renderDetailScreen(): void {
		// Keep the heading centered independently of the side buttons.
		const corners = this.contentEl.createDiv({ cls: "semlink-search-header semlink-settings-corners semlink-usage-corners" });
		this.contentEl.insertBefore(corners, this.messagesEl);
		this.detailHeaderEl = corners;
		const leftSide = corners.createDiv({ cls: "semlink-search-header-side" });
		const backBtn = leftSide.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
			attr: { "aria-label": t("historyBack") },
		});
		setIcon(backBtn, "arrow-left");
		backBtn.addEventListener("click", () => {
			this.closeDetailScreen();
		});
		const brandGroup = corners.createDiv({ cls: "semlink-search-brand-group" });
		const titles = {
			documents: documentLabel(),
			ocr: t("settingsOcrModel"),
			"document-ocr": t("settingsOcrModel"),
			share: t("tabShare"),
			usage: t("usageStatsEntry"),
		};
		const titleText = titles[this.detailScreenKind];
		brandGroup.createSpan({ cls: "semlink-search-brand", text: titleText });
		const rightSide = corners.createDiv({ cls: "semlink-search-header-side semlink-search-header-right" });
		const popoutLabel = t(this.inPopoutWindow() ? "dockBackWindow" : "popOutWindow");
		const popoutButton = rightSide.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon semlink-usage-popout",
			attr: { "aria-label": popoutLabel },
		});
		setIcon(popoutButton, "picture-in-picture-2");
		popoutButton.addEventListener("click", () => this.togglePopout());
		if (this.detailScreenKind === "documents" && this.documentScreen) {
			this.documentScreen.attach(this.messagesEl);
			return;
		}
		const host = this.messagesEl.createDiv({ cls: "semlink-search-welcome semlink-usage-screen" });
		if (this.detailScreenKind === "documents") {
			host.addClass("semlink-document-screen");
			this.documentScreen = new DocumentScreen(this.app, host, this.plugin,
				() => this.openDetailScreen("document-ocr"),
				() => new LicenseModal(this.app, this.plugin).open());
		} else if (this.detailScreenKind === "ocr" || this.detailScreenKind === "document-ocr") {
			host.addClass("semlink-document-screen");
			const setup = host.createDiv({ cls: "semlink-ocr-setup" });
			const { settings } = this.plugin;
			renderDocumentOcrSetup(setup, readDocumentOptions(settings.documentConverter), settings.providers, async selection => {
				await saveOcrSelection(this.plugin, selection);
				if (setup.isConnected) this.closeDetailScreen();
			}, this.detailScreenKind === "document-ocr");
		} else if (this.detailScreenKind === "usage") {
			host.addClass("semlink-statistics-screen");
			renderUsageDashboard(host.createDiv({ cls: "semlink-usage-dashboard" }), this.plugin);
		} else {
			host.addClass("semlink-share-screen");
			renderShareScreen(host, this.plugin);
		}
	}

	/** 语言切换菜单（引导页与设置屏共用）：列出全部 UI 语言（原生标签），
	 *  当前项高亮；菜单右缘对齐锚点按钮右缘。saveSettings 驱动 setLang +
	 *  refreshLanguage，语言相关的界面随之重建。 */
	private openLanguageMenu(anchor: HTMLElement): void {
		const menu = new Menu();
		for (const l of LANGUAGES) {
			menu.addItem((item) => {
				item.setTitle(l.label).onClick(() => {
					this.plugin.settings.language = l.value;
					void this.plugin.saveSettings();
				});
				if (l.value === getLang()) {
					// titleEl isn't in the pinned Obsidian typings yet — it
					// exists at runtime (menu item's label span).
					const titleEl = (item as unknown as { titleEl: HTMLElement }).titleEl;
					titleEl.addClass("semlink-lang-active");
				}
			});
		}
		const rect = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
		const menuEl = (menu as unknown as { menuEl?: HTMLElement }).menuEl;
		if (menuEl) menuEl.style.left = `${rect.right - menuEl.offsetWidth}px`;
	}

	/** Rough full-index estimate for the guide's final step: markdown notes
	 *  (minus excludes) × an average ~2.4k chars per note, chunked and
	 *  batched with per-request latency + throttle delay. */
	/** Fixed question cards: follow the active document when one is open,
	 *  otherwise three random examples from the static pool. */
	private renderFallbackCards(sugRow: HTMLElement): void {
		// ZCode 式任务清单（2026-11-22 拍板）：头部「试试这些任务」+
		// 换一批 + ×；条目去卡片化成纯行。换一批从池里排除当前三个
		// （6 选 3，剩余恰好 3 个 → 必出全新组合）；× 收起本块（内存态，
		// 视图重载恢复）。
		const fillRows = (body: HTMLElement): void => {
			const pool = HOME_SUGGESTION_POOL.map((p) => ({ key: p.key, text: t(p.key), icon: p.icon }));
			const fresh = pool.filter((p) => !this.lastSugKeys.has(p.key));
			const cards = (fresh.length >= 3 ? fresh : pool)
				.map((p) => ({ p, r: Math.random() }))
				.sort((a, b) => a.r - b.r)
				.slice(0, 3)
				.map((x) => x.p);
			this.lastSugKeys = new Set(cards.map((c) => c.key));
			for (const card of cards) {
				const el = body.createDiv({ cls: "semlink-search-welcome-sug" });
				el.createSpan({ cls: "semlink-search-welcome-sug-icon", text: card.icon });
				el.createSpan({ cls: "semlink-search-welcome-sug-text", text: card.text });
				el.addEventListener("click", () => {
					// A run is already in flight — don't start a second one.
					if (this.isGenerating) return;
					this.setInputWithWikilinks(card.text);
					void this.runSearch();
				});
			}
		};

		const head = sugRow.createDiv({ cls: "semlink-search-welcome-sugs-head" });
		head.createSpan({ cls: "semlink-search-welcome-sugs-title", text: t("sugTryTitle") });
		const acts = head.createDiv({ cls: "semlink-search-welcome-sugs-acts" });
		// 换一批用图标钮（2026-11-22 用户反馈「文字按钮突兀」）：与右侧
		// × 同款轻量灰阶，悬停提亮；语义保留在 aria-label。
		const shuffleBtn = acts.createEl("button", {
			cls: "semlink-search-welcome-sugs-btn clickable-icon",
			attr: { "aria-label": t("sugShuffle") },
		});
		setIcon(shuffleBtn, "refresh-cw");
		const closeBtn = acts.createEl("button", {
			cls: "semlink-search-welcome-sugs-btn clickable-icon",
			attr: { "aria-label": t("sugDismiss") },
		});
		setIcon(closeBtn, "x");
		closeBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.sugDismissed = true;
			sugRow.remove();
		});
		const body = sugRow.createDiv({ cls: "semlink-search-welcome-sugs-body" });
		fillRows(body);
		shuffleBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			body.empty();
			fillRows(body);
		});
	}

	/** 主页/会话态的头部图标联动（抽屉新对话 pill 已常驻，不随态隐藏）。 */
	private updateHomeIconVisibility(): void {
		const onHome = !!this.messagesEl.querySelector(".semlink-search-welcome");
		// 菜单右侧动态按钮：主页=对话引导；会话中=回到主页
		if (this.guideHomeBtnEl) {
			setIcon(this.guideHomeBtnEl, onHome ? "help-circle" : "home");
			if (onHome && !this.guideHomeBtnEl.firstChild) setIcon(this.guideHomeBtnEl, "circle-help");
			const label = onHome ? t("guideTitle") : t("searchNewChat");
			this.guideHomeBtnEl.setAttr("aria-label", label);
			this.guideHomeBtnEl.onclick = onHome
				? () => this.openGuide()
				: () => this.newChatFromUi();
		}
	}

	/** Re-render language-dependent UI after a language switch (settings). */
	refreshLanguage(): void {
		this.contentEl.querySelector(".semlink-home-quick-tool-label")?.setText(documentLabel());
		// Input placeholder.
		this.inputEl.setAttr("data-placeholder", t("searchPlaceholder"));
		this.inputEl.setAttr("aria-label", t("searchPlaceholder"));
		// Header icon accessible names.
		const settingsBtn = this.headerRightIconsEl.querySelector(".semlink-header-settings");
		settingsBtn?.setAttr("aria-label", t("openSettings"));
		if (this.menuBtnEl) {
			this.menuBtnEl.setAttr("aria-label", t("historyTitle"));
		}
		if (this.upgradeBtnEl) {
			this.upgradeBtnEl.setAttr("aria-label", t("upgradeProBtn"));
		}
		if (this.guideHomeBtnEl) {
			this.guideHomeBtnEl.onclick = this.messagesEl.querySelector(".semlink-search-welcome")
				? () => this.openGuide()
				: () => this.newChatFromUi();
		}
		// New-chat pill: label + aria-label were set once at construction, so
		// they would keep the old language after a switch — refresh them here.
		if (this.newChatPillEl) {
			this.newChatPillEl.setAttr("aria-label", t("searchNewChat"));
			this.newChatPillEl.querySelector(".semlink-search-newchat-label")?.setText(t("searchNewChat"));
		}
		// Drag overlay hint: same once-at-construction staleness as the pill
		// — refresh here too.
		this.dragOverlayEl?.querySelector(".semlink-drag-overlay-text")?.setText(t("dragOverlayHint"));
		this.setSendButtonState(this.isGenerating ? "stop" : "idle");
		// Re-render the welcome screen (greeting, suggestions, stats) only
		// when the LANGUAGE actually changed — refreshLanguage also runs on
		// every settings save, and rebuilding mid-guide would wipe the
		// user's in-progress form input.
		const welcome = this.messagesEl.querySelector(".semlink-search-welcome");
		if (welcome && getLang() !== this.welcomeLang) {
			this.pushTrace(`refreshLanguage re-render ${this.welcomeLang}->${getLang()}`);
			this.messagesEl.empty();
			this.renderWelcome();
		}
		// 抽屉多语言（2026-11-23 用户报「切英文后更多/项目/对话仍是中文」）：
		// 行标签构建时定格，语言变了整栏拆除重建（常显与浮层两种形态）。
		if (this.drawerLang && getLang() !== this.drawerLang) {
			const persistent = this.hasPersistentMenu();
			if (persistent) {
				this.contentEl.querySelector(":scope > .semlink-history-drawer.is-persistent")?.remove();
				this.persistentMenuRefresh = null;
				void this.showHistoryDrawer(true);
			} else {
				const floating = this.contentEl.querySelector(":scope > .semlink-history-drawer:not(.is-persistent)");
				if (floating) {
					this.contentEl.querySelector(":scope > .semlink-history-backdrop")?.remove();
					floating.remove();
					void this.showHistoryDrawer(false);
				}
			}
		}
	}

	/** Show/hide the header upgrade button with the license state. Called on
	 *  every settings save (activation/deactivation persist through it). */
	refreshLicenseUI(): void {
		this.upgradeBtnEl?.toggleClass("semlink-hidden", this.plugin.licenseManager.isPro());
	}

	/** Time-slot key of the greeting for the current hour. */
	private welcomeKeyForHour(): string {
		const hour = new Date().getHours();
		if (hour < 5) return "welcomeMidnight";
		if (hour < 7) return "welcomeDawn";
		if (hour < 9) return "welcomeEarlyMorn";
		if (hour < 12) return "welcomeMorning";
		if (hour < 13) return "welcomeLunch";
		if (hour < 14) return "welcomeNap";
		if (hour < 15) return "welcomeAfternoon1";
		if (hour < 16) return "welcomeAfternoon2";
		if (hour < 17) return "welcomeAfternoon3";
		if (hour < 18) return "welcomeAfternoon4";
		if (hour < 19) return "welcomeAfternoon5";
		if (hour < 21) return "welcomeDusk";
		if (hour < 22) return "welcomeNight";
		return "welcomeLateNight";
	}

	// ── Chat history: session lifecycle ──

	/** Seal the current session (if any) and reset to a blank conversation. */
	/** New-chat action shared by the header house button and the toolbar pill:
	 *  archive the current session, clear the transcript, show the welcome.
	 *  While a generation is running, ask first — new chat interrupts it, and
	 *  an accidental click would silently throw away the in-flight answer. */
	private newChatFromUi(): void {
		// 生成中回主页：运行**继续**（不 abort 不确认）——答案完成时经
		// history.addMessage 正常落盘，抽屉里该会话不丢进度；生成态下
		// 发送按钮仍是 stop（点它才中止）。旧确认框会杀掉运行，与
		// 「回到主页只是换个视图」的预期相悖（2026-11-18 用户拍板）。
		this.doNewChat();
	}

	private doNewChat(): void {
		this.pushTrace("doNewChat");
		this.exitSettingsAndDetailForChat();
		this.startNewSession();
		this.messagesEl.empty();
		this.statusEl.textContent = "";
		this.clearInputText();
		this.renderWelcome();
		// Empty area cannot hide a first question — drop the subtitle row.
		this.updateCompactHeader();
		// 主页无当前会话 → 无生成态（后台运行不受影响，注册表照常管理）。
		this.isGenerating = false;
		this.setSendButtonState("idle");
		this.inputEl.focus();
	}

	private startNewSession(): void {
		this.currentSessionId = null;
		this.renderProjectChip();
		this.currentMessages = [];
		this.attachments = [];
		// Clear the subtitle until a question is asked.
		this.firstQuestion = "";
		// No conversation → hide the context-usage ring again.
		if (this.contextUsageEl) this.contextUsageEl.addClass("semlink-hidden");
		this.updateCompactHeader();
		this.refreshUserEditAvailability();
	}

	private projectLimitModal: LicenseModal | null = null;

	private canAddProjectConversation(projectId?: string, sessionId?: string): boolean {
		if (!projectId || this.plugin.licenseManager.isPro()) return true;
		const count = this.history.list().filter((session) =>
			!session.archived && session.projectId === projectId && session.id !== sessionId,
		).length;
		if (count < 5) return true;
		if (!this.projectLimitModal) {
			this.projectLimitModal = new LicenseModal(this.app, this.plugin, () => {
				this.projectLimitModal = null;
				this.refreshPersistentMenu();
			});
			this.projectLimitModal.open();
		}
		return false;
	}

	/** Record a user question into the current session (creating one if needed). */
	private async recordUserMessage(content: string, segments?: HistorySegment[], images?: string[]): Promise<HistoryMessage | null> {
		// CRITICAL: load() first — otherwise a fresh store (after a plugin
		// reload) starts with an empty array and save() would overwrite all
		// previously persisted sessions with just this one.
		await this.history.load();
		if (!this.currentSessionId) {
			if (!this.canAddProjectConversation(this.activeProject?.id)) return null;
			this.currentSessionId = this.history.createSession(content);
			// Project 绑定（2026-11-16）：新会话继承当前选择器里的项目。
			if (this.activeProject) {
				this.history.updateSession(this.currentSessionId, { projectId: this.activeProject.id });
			}
			this.renderProjectChip();
		}
		// The FIRST question becomes the header's subtitle row.
		if (!this.firstQuestion) {
			this.firstQuestion = (
				segments && segments.length > 0
					? segments.map((s) => (s.type === "file" ? `[[${s.value}]]` : s.value)).join("")
					: content
			)
				.replace(/\s+/g, " ")
				.trim();
		}
		const msg: HistoryMessage = { role: "user", content, segments, images: images?.length ? images : undefined, timestamp: Date.now() };
		this.currentMessages.push(msg);
		this.history.addMessage(this.currentSessionId, msg);
		void this.history.save();
		this.refreshPersistentMenu();
		return msg;
	}

	/** Record an assistant answer into the current session. */
	private async recordAssistantMessage(
		content: string,
		thinking?: ThinkingStep[],
		sources?: string[],
		elapsedSec?: number,
		sourceNumbers?: number[],
		contextTokens?: number,
		contextBreakdown?: ContextBreakdown,
		cacheHitRate?: number | null,
		runSessionId?: string,
		stopped?: boolean,
	): Promise<HistoryMessage | null> {
		// 会话定位：优先调用方传入的运行会话（后台完成时 currentSessionId
		// 已被主页清空，没有它答案会被静默丢弃——2026-11-18 空页事故根因）。
		const sid = runSessionId ?? this.currentSessionId;
		if (!sid) return null;
		await this.history.load();
		const msg: HistoryMessage = {
			role: "assistant",
			content: content.split("[NaN]").join(""),
			thinking: thinking?.map((s) => ({
				type: s.type,
				text: s.type === "thought" ? (s.text ?? "").split("[NaN]").join("") : undefined,
				name: s.type === "tool" ? s.name : undefined,
				args: s.type === "tool" ? s.args : undefined,
				result: s.type === "tool" ? s.result : undefined,
				// 到达时间戳透传：完成态重渲的段标题「持续了 N 秒」靠它
				at: (s as { at?: number }).at,
			})),
			sources,
			sourceNumbers: sourceNumbers?.filter((n) => Number.isFinite(n)),
			elapsedSec,
			// 中断的部分回答标记（2026-11-19）：历史渲染补「已停止」提示
			stopped: stopped || undefined,
			// 思考摘要行的「· 模型」后缀数据源（2026-11-18）：落盘当轮真实
			// 模型，历史恢复如实显示；旧消息无此字段（不加后缀）。
			model: this.chatClient.getActiveModelLabel() ?? undefined,
			contextTokens,
			contextBreakdown,
			cacheHitRate,
			timestamp: Date.now(),
		};
		// 内存数组只在该会话正是当前视图会话时才推（后台完成时视图可能
		// 在主页/别的会话——各自的 currentMessages 不能污染）。
		if (this.currentSessionId === sid) this.currentMessages.push(msg);
		this.history.addMessage(sid, msg);
		void this.history.save();
		this.refreshPersistentMenu();
		return msg;
	}

	private clearDocumentScreen(): void {
		this.documentScreen?.dispose();
		this.documentScreen = undefined;
	}

	/** Direct chat navigation discards the return snapshot from settings or usage. */
	private exitSettingsAndDetailForChat(): void {
		if (!this.settingsMode && !this.detailScreenOpen) return;
		this.detailHeaderEl?.remove();
		this.settingsMode = false;
		this.detailScreenOpen = false;
		this.settingsInitialTab = undefined;
		this.settingsEmbed?.destroy();
		this.settingsEmbed = null;
		this.settingsConvSnapshot = null;
		this.setSettingsChrome(false);
	}

	/** Render a previously-saved session into the conversation area. */
	private async loadSession(session: ChatSession): Promise<void> {
		const stack = (new Error().stack ?? "").split("\n").slice(2, 6).map((s) => s.trim().replace(/^at /, "")).join(" <- ");
		this.pushTrace(`loadSession id=${String(session.id).slice(0, 8)} exitSettings=${this.settingsMode} via=${stack.slice(0, 160)}`);
		this.exitSettingsAndDetailForChat();
		if (this.guideModeActive()) {
			this.guideRequested = false;
			this.guideDismissed = true;
			this.guideStartOverride = false;
			this.setGuideChrome(false);
		}
		this.currentSessionId = session.id;
		this.currentMessages = [...session.messages];
		// Project 同步（2026-11-16）：继续旧会话 = 回到它的检索范围，
		// 输入卡底行 chip 随之刷新（悬空项目回退全库）——chip 即会话
		// 归属标识（2026-11-18 二次拍板：头部徽章撤除）。
		const sessionProj = session.projectId
			? this.plugin.settings.projects.find((p) => p.id === session.projectId) ?? null
			: null;
		this.activeProject = sessionProj;
		this.renderProjectChip();
		// Header subtitle = the session's first question (same as live chats).
		const firstUser = session.messages.find((m) => m.role === "user");
		if (firstUser) {
			this.firstQuestion = (
				firstUser.segments && firstUser.segments.length > 0
					? firstUser.segments.map((s) => (s.type === "file" ? `[[${s.value}]]` : s.value)).join("")
					: firstUser.content
			)
				.replace(/\s+/g, " ")
				.trim();
		} else {
			this.firstQuestion = "";
		}
		this.messagesEl.empty();
		this.statusEl.textContent = "";
		// A restored conversation is never the welcome screen → show the home button.
		this.updateHomeIconVisibility();
		// Restoring a conversation with content → show the context-usage ring.
		if (this.contextUsageEl && session.messages.length > 0) {
			this.contextUsageEl.removeClass("semlink-hidden");
		}
		let lastUserQuery = "";
		for (const msg of session.messages) {
			if (msg.role === "user") {
				lastUserQuery = msg.content;
				const userTurn = (msg.segments && msg.segments.length > 0)
					? this.appendUserMessageFromSegments(msg.segments)
					: this.appendUserMessage(msg.content);
				this.showSentImages(userTurn, msg.images);
				userTurn.dataset.msgTs = String(msg.timestamp);
				this.attachUserTurnActions(userTurn, msg.timestamp);
				} else {
					const bubble = this.appendAssistantMessage("");
					const thinking = (msg.thinking || []).map((s) => s as ThinkingStep);
					if (thinking.length > 0) this.renderThinking(bubble, thinking, msg.elapsedSec || 0, msg.model);
					const answerEl = bubble.createDiv({ cls: "semlink-msg-answer markdown-rendered" });
					await MarkdownRenderer.render(this.app, protectHyphens(msg.content), answerEl, "", this);
					// 中断的部分回答（2026-11-19 拍板：部分思考/正文持久化）：
					// 补「已停止」提示，让短/空正文的中断消息有可读解释。
					if (msg.stopped) {
						bubble.createDiv({ cls: "semlink-msg-stopped", text: t("searchStopped") });
					}
					if (msg.sources && msg.sources.length > 0) {
						const usedSources = msg.sources.map((p) => ({ notePath: p, heading: "", contentPreview: "" }));
						this.makeCitationsClickable(answerEl, msg.sourceNumbers ?? [], usedSources as SearchResult[], msg.content, thinking);
						this.makeVaultPathsClickable(answerEl);
					}
					// Copy / save / translate actions for history answers too
					// （内联在各自气泡下方，随气泡归属）。
					this.appendActions(bubble, msg.content, lastUserQuery, msg);
					// 翻译持久化：该消息上次查看的是译文 → 重载仍显示译文
					// （用户拍板：翻译完成后再进历史，默认显示翻译后的文字）。
					const showLang = msg.displayLang && msg.translations?.[msg.displayLang] ? msg.displayLang : null;
					if (showLang) {
						answerEl.empty();
						const translated = answerEl.createDiv({ cls: "markdown-rendered" });
						await MarkdownRenderer.render(this.app, protectHyphens(msg.translations![showLang]), translated, "", this);
							this.makeVaultPathsClickable(translated);
							this.restoreCitationMarkers(translated, msg, msg.translations![showLang]);
						}
					// Restore this turn's context usage (ring + tooltip). Old
					// sessions saved before these fields existed simply skip.
					if (msg.contextTokens !== undefined || msg.contextBreakdown !== undefined || msg.cacheHitRate !== undefined) {
						this.updateContextInfo(msg.contextTokens, msg.contextBreakdown, msg.cacheHitRate);
					}
				}
			// Keep the view pinned to the newest content WHILE the session
			// renders — the final scroll below would otherwise land at a
			// stale bottom and clip the action buttons.
			this.scrollToBottom();
		}
		this.scrollToBottom();
		// After the last await, layout can still settle (code highlight,
		// image decode, font swap) — re-pin on the next frames so the bottom
		// row ends up fully visible. rAF 绑视图所在窗口（弹窗里主窗被遮挡
		// 时 window rAF 会停摆，重钉延迟数秒）。
		this.viewWin.requestAnimationFrame(() => this.scrollToBottom());
		window.setTimeout(() => this.scrollToBottom(), 80);
		this.scrollToBottom();
		// 恢复会话后按"最后一条提问"规则重算编辑钮归属。
		this.refreshUserEditAvailability();
		// scrollToBottom may not fire a scroll event when the session is
		// shorter than the viewport — re-check the subtitle row manually.
		this.updateCompactHeader();
		// 后台运行重挂载：点回正在生成的会话 → 把 detach 的助手气泡（思考
		// 面板/流式区，闭包仍在实时写入）接回消息区末尾，思考进度与流式
		// 答案无缝续显；运行已完成时注册表已注销，走上面的存档渲染。
		// 打开的是跑着的会话 → 视图恢复生成态（stop 按钮/编辑钮规则）。
		const runBubble = this.activeRuns.get(session.id)?.bubble;
		if (runBubble && !runBubble.isConnected) {
			this.messagesEl.appendChild(runBubble);
			this.scrollToBottom();
		}
		// 打开即消后台完成点（无论该会话是否还在跑）。
		if (this.unreadDone.delete(session.id)) {
			this.refreshPersistentMenu();
		}
		this.isGenerating = this.activeRuns.has(session.id);
		this.setSendButtonState(this.isGenerating ? "stop" : "idle");
		// 抽屉列表无条件重渲（2026-11-19 用户拍板「当前会话行要有选中色」）：
		// is-current 是 render 时按 currentSessionId 静态判定的——切会话不落
		// 盘不触发刷新，高亮会停在旧会话上。
		this.refreshPersistentMenu();
		this.inputEl.focus();
	}

	// ── Chat history: drawer UI ──

	/** Slide in a left-side drawer listing saved chat sessions. 主区域（新
	 *  标签页）实例传 persistent=true：常驻左栏、无遮罩，点击会话
	 *  不收起；同一个 leaf 里只允许存在一个（重复调用直接忽略）。 */
	private async showHistoryDrawer(persistent = false): Promise<void> {
		if (this.hasPersistentMenu()) {
			// 常显菜单已在屏（含 LicenseModal 激活后的 reopen 回调路径）：
			// 不再叠加浮层抽屉，只把列表按当前许可状态重渲染。
			this.persistentMenuRefresh?.();
			return;
		}
		// Menu chrome must not wait for the DB worker to start after reload.
		let historyReady = this.history.isLoaded;
		const backdrop = persistent ? null : this.contentEl.createDiv({ cls: "semlink-history-backdrop" });
		const drawer = this.contentEl.createDiv({
			cls: "semlink-history-drawer" + (persistent ? " is-persistent" : ""),
		});
		const header = drawer.createDiv({ cls: "semlink-history-header" });
		const titleEl = header.createDiv({ cls: "semlink-history-title", text: t("historyTitle") });
		let view: "main" | "archive" = "main";
		const sidebarBtn = header.createEl("button", {
			cls: "semlink-search-icon-btn clickable-icon",
			attr: { "aria-label": t("close") },
		});
		setIcon(sidebarBtn, persistent ? "panel-left-close" : "x");
		const closeBtn = persistent ? null : sidebarBtn;
		if (persistent) {
			sidebarBtn.addEventListener("click", () => {
				this.persistentMenuOn = false;
				this.refreshMainTabUI();
			});
		}

		const menuRows = drawer.createDiv({ cls: "semlink-history-menu-rows" });
		const drawerNewChat = menuRows.createEl("button", {
			cls: "semlink-history-new-task",
			attr: { type: "button" },
		});
		const rowIcon = drawerNewChat.createSpan({ cls: "semlink-history-menu-row-icon", attr: { "aria-hidden": "true" } });
		setIcon(rowIcon, "message-square-plus");
		drawerNewChat.createSpan({ cls: "semlink-search-newchat-label", text: t("searchNewChat") });
		drawerNewChat.addEventListener("click", () => {
			if (persistent) {
				this.newChatFromUi();
			} else {
				// 浮层抽屉：先收起再新开，避免抽屉挡住新会话画面
				closeBtn?.click();
				this.newChatFromUi();
			}
		});
		this.newChatPillEl = drawerNewChat;

		const shareRow = menuRows.createDiv({ cls: "semlink-history-menu-row" });
		setIcon(shareRow.createSpan({ cls: "semlink-history-menu-row-icon" }), "share-2");
		shareRow.createSpan({ cls: "semlink-history-menu-row-label", text: t("tabShare") });
		shareRow.addEventListener("click", () => {
			if (!persistent) closeBtn?.click();
			this.openDetailScreen("share");
		});

		let freeLimit: number | null = null;
		let pro = false;

		const historyList = drawer.createDiv({ cls: "semlink-history-list" });
		const projectHeader = historyList.createDiv({ cls: "semlink-history-group semlink-history-folders-head" });
		const sectionToggle = projectHeader.createEl("button", {
			cls: "semlink-history-section-toggle",
			attr: { type: "button", "aria-expanded": "true" },
		});
		sectionToggle.createSpan({ cls: "semlink-history-folder-name", text: t("historyGroupConversations") });
		const sectionChevron = sectionToggle.createSpan({ cls: "semlink-history-folder-chev", attr: { "aria-hidden": "true" } });
		const actions = projectHeader.createDiv({ cls: "semlink-history-section-actions" });
		const action = (icon: string, label: string): HTMLButtonElement => {
			const button = actions.createEl("button", {
				cls: "semlink-history-head-btn clickable-icon",
				attr: { type: "button", "aria-label": label },
			});
			setIcon(button, icon);
			return button;
		};
		const archiveToggle = action("archive", t("historyArchiveEntry"));
		const searchToggle = action("search", t("historySearch"));
		searchToggle.setAttr("aria-expanded", "false");
		const addProject = action("plus", t("projectNew"));

		// Keep the search input mounted while results re-render so CJK IME composition survives.
		const tools = historyList.createDiv({ cls: "semlink-history-tools semlink-hidden" });
		const searchInput = tools.createEl("input", {
			cls: "semlink-history-search",
			attr: { type: "text", placeholder: t("historySearch"), "aria-label": t("historySearch") },
		});
		const list = historyList.createDiv();
		let query = "";
		let composing = false;
		let sectionCollapsed = false;
		const setSearchOpen = (open: boolean): void => {
			tools.toggleClass("semlink-hidden", !open);
			searchToggle.toggleClass("is-active", open);
			searchToggle.setAttr("aria-expanded", String(open));
			if (open) searchInput.focus();
			else {
				query = "";
				composing = false;
				searchInput.value = "";
			}
		};
		searchToggle.addEventListener("click", () => {
			setSearchOpen(tools.hasClass("semlink-hidden"));
			render();
		});
		archiveToggle.addEventListener("click", () => {
			setSearchOpen(false);
			view = view === "archive" ? "main" : "archive";
			render();
		});
		sectionToggle.addEventListener("click", () => {
			if (view === "archive" || query) {
				view = "main";
				setSearchOpen(false);
			} else {
				sectionCollapsed = !sectionCollapsed;
			}
			render();
		});
		addProject.addEventListener("click", () => createHistoryProject());
		const applySearch = (): void => {
			query = searchInput.value.trim().toLowerCase();
			view = "main";
			render();
		};
		searchInput.addEventListener("compositionstart", () => { composing = true; });
		searchInput.addEventListener("compositionend", () => { composing = false; applySearch(); });
		searchInput.addEventListener("input", () => { if (!composing) applySearch(); });
		searchInput.addEventListener("click", () => {
			if (!searchInput.readOnly) return;
			this.closeHistoryDrawer(backdrop, drawer);
			new LicenseModal(this.app, this.plugin, () => void this.showHistoryDrawer()).open();
		});

		// Outside the scrolling list: settings stays reachable even during DB startup.
		// 网易UU远程式（2026-12-03 用户拍板）：齿轮在左 +「设置」文字，
		// 与上方菜单行同构，替掉「Semlink ⚙」两端式布局。
		const menuFooter = drawer.createDiv({ cls: "semlink-history-footer" });
		const settingsEntry = menuFooter.createEl("button", {
			cls: "semlink-history-settings",
			attr: { "aria-label": t("openSettings") },
		});
		setIcon(settingsEntry.createSpan({ cls: "semlink-history-settings-icon" }), "settings");
		settingsEntry.createSpan({ cls: "semlink-history-settings-label", text: t("openSettings") });
		settingsEntry.addEventListener("click", () => {
			if (!persistent) closeBtn?.click();
			this.openSettingsScreen();
		});
		const collapsed = new Set<string>();

		// Paging counters live OUTSIDE render() so "Show more" survives
		// re-renders (they were per-render locals once — the button reset
		// itself on every click).
		let showMorePages = 0;
		let lockedPages = 0;
		const LOCKED_PAGE = 30;
		const now = Date.now();
		const MONTH_MS = 30 * 24 * 3600 * 1000;
		const PAGE = 100;

		const createHistoryProject = (onCreate?: (saved: ProjectDef) => void): void => {
			if (this.projectLimitReached()) {
				this.closeHistoryDrawer(backdrop, drawer);
				new LicenseModal(this.app, this.plugin, () => void this.showHistoryDrawer()).open();
				return;
			}
			this.openProjectModal(undefined, onCreate);
		};

		const render = (): void => {
			const cachedSessions = historyReady ? [] : this.history.listPreview();
			list.setAttribute("aria-busy", String(!historyReady));
			freeLimit = this.plugin.licenseManager.freeHistoryLimit();
			pro = freeLimit === null;
			titleEl.setText(t("historyTitle"));
			archiveToggle.toggleClass("is-active", view === "archive");
			archiveToggle.setAttr("aria-pressed", String(view === "archive"));
			searchInput.readOnly = !pro;
			searchInput.toggleClass("semlink-history-search-locked", !pro);
			const expanded = !sectionCollapsed || view === "archive" || !!query;
			sectionToggle.setAttr("aria-expanded", String(expanded));
			setIcon(sectionChevron, expanded ? "chevron-down" : "chevron-right");
			list.empty();
			if (!expanded) return;
			if (!historyReady && !cachedSessions.length) {
				list.setText(getLang().startsWith("zh") ? "正在加载对话…" : "Loading conversations…");
				return;
			}
			const allSessions = historyReady ? this.history.list() : cachedSessions;
			if (view === "archive") {
				const archived = allSessions.filter(session => session.archived);
				if (!archived.length) {
					list.createDiv({ cls: "semlink-history-empty", text: t("historyArchiveEmptyPro") });
				} else {
					const items = list.createDiv({ cls: "semlink-history-group-items semlink-history-archive-items" });
					for (const session of archived) renderArchivedItem(items, session, true);
				}
				return;
			}
			const all = allSessions.filter(session => !session.archived);

			// ── Main view ──
			let pool = all;
			if (pro && query) {
				pool = pool.filter((s) =>
					s.title.toLowerCase().includes(query) ||
					s.messages.some((m) => (m.content || "").toLowerCase().includes(query))
				);
			}
			let visibleCount = freeLimit !== null
				? Math.min(freeLimit, pool.length)
				: pool.filter((s) => s.updatedAt >= now - MONTH_MS).length;
			if (freeLimit === null && pool.length > 0 && visibleCount === 0) {
				visibleCount = Math.min(PAGE, pool.length);
			}
			if (freeLimit === null) visibleCount = Math.min(pool.length, visibleCount + showMorePages * PAGE);

			const projects = this.plugin.settings.projects ?? [];
			const projectIds = new Set(projects.map(project => project.id));
			const isUnfiled = (session: ChatSession): boolean => !session.projectId || !projectIds.has(session.projectId);
			// Project conversations stay nested. Search results use one flat list.
			if (!query) {
				for (const p of projects) {
					const filed = pool.filter((s) => s.projectId === p.id);
					const pCollapsed = collapsed.has(p.id);
					const row = list.createDiv({
						cls: "semlink-history-folder semlink-history-project-row"
							+ (pCollapsed ? " is-collapsed" : "")
							+ (this.activeProject?.id === p.id ? " is-active" : ""),
					});
					// 项目行文件夹图标（2026-11-25 用户拍板回归：区分项目与
					// 项目下的对话行——对话行无图标）+ 开合两态：折叠 =
					// folder-closed（合上），展开 = folder-open（打开）。
					// 注意不能用 "folder"——这版 Obsidian 的 lucide 库把 folder
					// 注册成与 folder-open 同图（实测 CSSOM class 即证）。
					const icon = row.createSpan({ cls: "semlink-history-folder-chev semlink-history-folder-icon" });
					setIcon(icon, pCollapsed ? "folder-closed" : "folder-open");
					row.createSpan({ cls: "semlink-history-folder-name", text: p.name });
					const pacts = row.createSpan({ cls: "semlink-history-folder-acts" });
					const more = pacts.createSpan({
						cls: "semlink-history-folder-act",
						attr: { "aria-label": t("historyMore"), "aria-haspopup": "menu", "aria-expanded": "false" },
					});
					setIcon(more, "ellipsis");
					more.addEventListener("click", (e) => {
						e.stopPropagation();
						const menu = new Menu();
						// 官网同款 DOM 菜单形态（与翻译菜单同口径，见 2440 注释；
						// macOS 原生 popup 查不到、E2E 不可测）
						menu.setUseNativeMenu(false);
						menu.addItem((item) => {
							item.setTitle(t("projectEditTitle")).setIcon("pencil").onClick(() => {
								this.openProjectModal(p);
							});
						});
						menu.addItem((item) => {
							item.setTitle(t("projectDeleteTitle")).setIcon("trash-2").onClick(() => {
								new ConfirmModal(this.app, t("projectDeleteTitle"), t("projectDeleteBody"), () => {
									const plist = this.plugin.settings.projects;
									const at = plist.findIndex((x) => x.id === p.id);
									if (at >= 0) plist.splice(at, 1);
									void this.plugin.saveSettings();
									// 引用它的会话全部解绑 → 回时间流；当前范围命中
									// 则 chip 回全库（不强制打断当前会话）。
									for (const s of this.history.list()) {
										if (s.projectId === p.id) {
											this.history.updateSession(s.id, { projectId: "" });
										}
									}
									void this.history.save();
									if (this.activeProject?.id === p.id) {
										this.activeProject = null;
										this.renderProjectChip();
									}
									render();
								}).open();
							});
						});
						row.addClass("is-menu-open");
						more.setAttribute("aria-expanded", "true");
						menu.onHide(() => {
							row.removeClass("is-menu-open");
							more.setAttribute("aria-expanded", "false");
						});
						menu.showAtPosition({ x: more.getBoundingClientRect().left, y: row.getBoundingClientRect().bottom }, more.ownerDocument);
					});
					const newChatBtn = pacts.createSpan({
						cls: "semlink-history-folder-act",
						attr: { "aria-label": t("searchNewChat") },
					});
					setIcon(newChatBtn, "message-square-plus");
					newChatBtn.addEventListener("click", (e) => {
						e.stopPropagation();
						if (!this.canAddProjectConversation(p.id)) return;
						this.switchProject(p);
						this.closeHistoryDrawer(backdrop, drawer);
						// 会话中 switchProject 已自管新开（生成中走确认框）——
						// 此处只在主页态补一次新会话，避免双重重置。
						if (this.currentMessages.length > 0 || this.isGenerating) return;
						this.newChatFromUi();
					});
					// 行点击=折叠/展开（归档容器语义；范围切换在输入卡 chip）
					row.addEventListener("click", () => {
						if (collapsed.has(p.id)) collapsed.delete(p.id);
						else collapsed.add(p.id);
						render();
					});
					row.addEventListener("dragover", (e) => {
						const dt = e.dataTransfer;
						if (dt?.types.includes("text/semlink-session")) {
							e.preventDefault();
							e.stopPropagation();
							// Must match the dragstart effectAllowed("move"),
							// or Chromium silently cancels the drop.
							dt.dropEffect = "move";
							row.addClass("is-drop");
						}
					});
					row.addEventListener("dragleave", () => row.removeClass("is-drop"));
					row.addEventListener("drop", (e) => {
						e.preventDefault();
						e.stopPropagation();
						row.removeClass("is-drop");
						const id = e.dataTransfer?.getData("text/semlink-session");
						if (!id || !this.canAddProjectConversation(p.id, id)) return;
						this.history.updateSession(id, { projectId: p.id });
						void this.history.save();
						render();
					});
					if (!pCollapsed) {
						const body = list.createDiv({ cls: "semlink-history-folder-body" });
						// 组内行不重复项目名（showProj=false）：组头即项目。
						for (const session of filed) renderItem(body, session, true, false);
					}
				}
			}

			if (pool.length === 0) {
				const text = query ? t("historyNoMatch") : t("historyEmpty");
				list.createDiv({ cls: "semlink-history-empty", text });
				return;
			}
			const flow = query ? pool : pool.filter(isUnfiled);
			if (pro) {
				const pinned = flow.filter(session => session.pinned);
				if (pinned.length > 0) {
					list.createDiv({ cls: "semlink-history-group", text: t("historyPinnedGroup") });
					const pinnedItems = list.createDiv({ cls: "semlink-history-group-items" });
					// 置顶组行右缘同样显示相对天数（与时间流一致）
					for (const session of pinned) renderItem(pinnedItems, session);
				}
			}
			const timePool = pro ? flow.filter((session) => !session.pinned) : flow;
			const visibleTasks = timePool.slice(0, visibleCount);
			if (visibleTasks.length > 0) {
				const items = list.createDiv({ cls: "semlink-history-group-items" });
				for (const session of visibleTasks) renderItem(items, session);
			}
			if (freeLimit === null && visibleCount < timePool.length) {
				const more = list.createDiv({ cls: "semlink-history-more", text: t("historyShowMore") });
				more.addEventListener("click", () => { showMorePages++; render(); });
			}
			if (freeLimit !== null) {
				// Free tier: locked earlier chats live HERE (bottom of the
				// list, where the user wanted to read them) — NOT in
				// the archive view; manual archiving is a different thing.
				const locked = all.slice(Math.min(freeLimit, all.length)).filter(isUnfiled);
				const lockedVisible = Math.min(locked.length, LOCKED_PAGE + lockedPages * LOCKED_PAGE);
				if (locked.length > 0) {
					const lockedItems = list.createDiv({ cls: "semlink-history-group-items semlink-history-archive-items" });
					for (const session of locked.slice(0, lockedVisible)) renderArchivedItem(lockedItems, session, false);
					if (lockedVisible < locked.length) {
						const more = lockedItems.createDiv({ cls: "semlink-history-more", text: t("historyShowMore") });
						more.addEventListener("click", () => { lockedPages++; render(); });
					}
				}
			}
		};

		const renderArchivedItem = (container: HTMLElement, session: ChatSession, manual: boolean): void => {
			const item = container.createDiv({ cls: "semlink-history-item semlink-history-item-archived" });
			item.dataset.sessionId = session.id;
			const info = item.createDiv({ cls: "semlink-history-item-info" });
			info.createDiv({ cls: "semlink-history-item-title", text: session.title });
			// ZCode 式相对天数右缘（与时间流同款单行）。
			item.createSpan({ cls: "semlink-history-item-time", text: historyDaysAgo(session.updatedAt, Date.now()) });
			if (manual) {
				const restoreBtn = item.createEl("button", {
					cls: "semlink-history-item-del clickable-icon",
					attr: { "aria-label": t("historyUnarchive") },
				});
				setIcon(restoreBtn, "archive-restore");
				restoreBtn.addEventListener("click", (e) => {
					e.stopPropagation();
					if (!this.canAddProjectConversation(session.projectId, session.id)) return;
					this.history.updateSession(session.id, { archived: false });
					void this.history.save();
					render();
				});
			} else {
				const lock = item.createEl("button", { cls: "semlink-history-item-lock clickable-icon", attr: { "aria-label": t("historyLockedHint") } });
				setIcon(lock, "lock");
			}
			const delBtn = item.createEl("button", { cls: "semlink-history-item-del clickable-icon" });
			setIcon(delBtn, "trash");
			delBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				this.history.deleteSession(session.id);
				void this.history.save();
				render();
			});
			item.addEventListener("click", () => {
				if (!manual) {
					this.closeHistoryDrawer(backdrop, drawer);
					new LicenseModal(this.app, this.plugin, () => void this.showHistoryDrawer()).open();
				}
			});
		};

	const renderItem = (container: HTMLElement, session: ChatSession, showPin = true, showProj = true): HTMLElement => {
		// 当前打开的会话行带选中色（2026-11-19 用户拍板）：抽屉里一眼可辨
		// 「正在看哪条」；切换会话后高亮随 render 跟随。
		const item = container.createDiv({
			cls: "semlink-history-item" + (session.id === this.currentSessionId ? " is-current" : "")
				+ (this.unreadDone.has(session.id) ? " is-unread" : ""),
		});
		item.dataset.sessionId = session.id;
		// 后台完成未读点：左槽亮品牌色圆点（此行隐藏 pin 避免重叠），点开即消。
		// 行级 is-unread 类与圆点同源同刻（替代 :has 圆点选择器，审查性能警告）。
		if (this.unreadDone.has(session.id)) {
			item.createDiv({ cls: "semlink-history-item-unread" });
		}
			// Drag a conversation onto a folder row (Folders tab) to file it.
			item.draggable = true;
			item.addEventListener("dragstart", (e) => {
				e.dataTransfer?.setData("text/semlink-session", session.id);
				e.dataTransfer!.effectAllowed = "move";
			});
			// showPin=false (Folders-tab un-filed rows): no pin at all —
			// pinning belongs to the Time tab, and no sibling row there
			// shows one, so there is no slot to keep aligned.
			const info = item.createDiv({ cls: "semlink-history-item-info" });
			info.createDiv({ cls: "semlink-history-item-title", text: session.title });
			// ZCode 式单行（2026-11-22 拍板）：绝对日期行取消，相对天数挪到
			// 行右缘（hover 时让位给置顶和更多按钮）。项目名
			// （用户拍板 2026-11-16）收进右缘做淡标签——文件夹组内与其组头
			// 冗余，调用方传 showProj=false 关掉。
			const projName = session.projectId
				? this.plugin.settings.projects.find((p) => p.id === session.projectId)?.name ?? null
				: null;
			const timeEl = item.createSpan({ cls: "semlink-history-item-time" });
			if (projName && showProj) {
				timeEl.createSpan({ cls: "semlink-history-item-proj", text: projName });
			}
			timeEl.createSpan({ text: historyDaysAgo(session.updatedAt, Date.now()) });
			if (showPin) {
				// 置顶在更多按钮左侧。
				const pinBtn = item.createEl("button", {
					cls: "semlink-history-item-pin clickable-icon" + (session.pinned ? " is-pinned" : ""),
					attr: { "aria-label": t("historyPin") },
				});
				setIcon(pinBtn, session.pinned ? "pin-off" : "pin");
				if (pro) {
					pinBtn.addEventListener("click", (e) => {
						e.stopPropagation();
						this.history.updateSession(session.id, { pinned: !session.pinned });
						void this.history.save();
						render();
					});
				} else {
					pinBtn.addEventListener("click", (e) => {
						e.stopPropagation();
						this.closeHistoryDrawer(backdrop, drawer);
						new LicenseModal(this.app, this.plugin, () => void this.showHistoryDrawer()).open();
					});
				}
			}
			const moreBtn = item.createEl("button", {
				cls: "semlink-history-item-del semlink-history-item-more clickable-icon",
				attr: { "aria-label": t("historyMore"), "aria-haspopup": "menu" },
			});
			setIcon(moreBtn, "ellipsis");
			moreBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				const projects = this.plugin.settings.projects.filter((p) => p.id !== session.projectId);
				const position = { x: moreBtn.getBoundingClientRect().left, y: item.getBoundingClientRect().bottom };
				const move = (projectId: string): void => {
					if (!this.canAddProjectConversation(projectId, session.id)) return;
					this.history.updateSession(session.id, { projectId });
					if (session.id === this.currentSessionId) {
						this.activeProject = this.plugin.settings.projects.find((p) => p.id === projectId) ?? null;
						this.renderProjectChip();
					}
					void this.history.save();
					render();
				};
				const menu = new Menu().setUseNativeMenu(false);
				menu.addItem((entry) => {
					entry.setTitle(t("historyMoveAction"))
						.setIcon("folder-input")
						.onClick(() => {
							const destinations = new Menu().setUseNativeMenu(false);
							if (session.projectId) {
								destinations.addItem((destination) => {
									destination.setTitle(t("projectRemoveSession")).setIcon("folder-minus")
										.onClick(() => move(""));
								});
							}
							for (const project of projects) {
								destinations.addItem((destination) => {
									destination.setTitle(project.name).setIcon("folder")
										.onClick(() => move(project.id));
								});
							}
							if (session.projectId || projects.length > 0) destinations.addSeparator();
							destinations.addItem((destination) => {
								destination.setTitle(t("projectNew")).setIcon("folder-plus")
									.onClick(() => createHistoryProject((saved) => {
										sectionCollapsed = false;
										move(saved.id);
									}));
							});
							destinations.showAtPosition(position, moreBtn.ownerDocument);
						});
				});
				menu.addItem((entry) => {
					entry.setTitle(t("historyArchiveAction")).setIcon("archive").onClick(() => {
						this.history.updateSession(session.id, { archived: true });
						void this.history.save();
						render();
					});
				});
				menu.showAtPosition(position, moreBtn.ownerDocument);
			});
			item.addEventListener("click", () => {
				this.closeHistoryDrawer(backdrop, drawer);
				void this.loadSession(session);
			});
			return item;
		};

		let pendingClick = 0;
		list.addEventListener("click", (event) => {
			if (historyReady) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			const target = event.target as HTMLElement;
			const row = target.closest<HTMLElement>("[data-session-id]");
			if (!row) {
				new Notice(getLang().startsWith("zh") ? "正在加载完整对话，请稍候…" : "Loading full conversations, please wait…");
				return;
			}
			const id = row.dataset.sessionId;
			const buttonClass = target.closest("button")?.className;
			const request = ++pendingClick;
			list.querySelectorAll(".is-opening").forEach(el => el.removeClass("is-opening"));
			row.addClass("is-opening");
			void this.history.load().then(() => {
				if (request !== pendingClick || !drawer.isConnected || drawer.hasClass("semlink-history-drawer-closing")) return;
				historyReady = true;
				render();
				const current = Array.from(list.querySelectorAll<HTMLElement>("[data-session-id]"))
					.find(el => el.dataset.sessionId === id);
				if (!current) return;
				const button = buttonClass ? Array.from(current.querySelectorAll("button")).find(el => el.className === buttonClass) : null;
				if (buttonClass) button?.click();
				else current.click();
			});
		}, true);
		for (const eventName of ["dragstart", "drop", "contextmenu"] as const) {
			list.addEventListener(eventName, event => {
				if (!historyReady) { event.preventDefault(); event.stopImmediatePropagation(); }
			}, true);
		}
		render();

		// Load in the background; a closed/replaced drawer must not be updated.
		void this.history.load().then(() => {
			historyReady = true;
			if (drawer.isConnected) render();
		});

		// 记录构建语言：语言切换时 refreshLanguage 依此重建整栏。
		this.drawerLang = getLang();

		if (persistent) {
			// 常显菜单：无滑入动画、无遮罩/关闭钮；render 句柄交给视图，
			// 会话落盘与许可激活后的刷新都走它。
			this.persistentMenuRefresh = render;
		} else {
			// 浮层抽屉同样登记 render 句柄（2026-11-25）：开着时编辑项目/
			// 删会话等操作经 refreshPersistentMenu 就地重渲。
			this.drawerFloatRefresh = render;
			// rAF 必须取视图所在 window：主窗被遮挡/最小化时主窗 rAF 暂停，
			// 弹窗里的抽屉会永远停在屏外（点 ☰ 无响应）。
			this.viewWin.requestAnimationFrame(() => {
				drawer.addClass("semlink-history-drawer-open");
				backdrop?.addClass("semlink-history-backdrop-open");
			});
			closeBtn?.addEventListener("click", () => this.closeHistoryDrawer(backdrop, drawer));
			backdrop?.addEventListener("click", () => this.closeHistoryDrawer(backdrop, drawer));
		}
	}

	private closeHistoryDrawer(backdrop: HTMLElement | null, drawer: HTMLElement): void {
		// 常显菜单不随会话点击/锁定弹窗路径收起——它只由菜单按钮开关。
		if (drawer.hasClass("is-persistent")) return;
		// 浮层句柄随关即清（动画 300ms 后 DOM 才移除，但刷新已无意义；
		// 不清的话下一次 refreshPersistentMenu 会刷到已脱离文档的闭包）。
		this.drawerFloatRefresh = null;
		drawer.addClass("semlink-history-drawer-closing");
		drawer.removeClass("semlink-history-drawer-open");
		backdrop?.removeClass("semlink-history-backdrop-open");
		// 视图所在 window 的 timer（主窗后台节流会拖慢弹窗里的移除）
		this.viewWin.setTimeout(() => {
			backdrop?.remove();
			drawer.remove();
		}, 300);
	}

	// ── 主区域（新标签页）实例：常显历史菜单 ──

	/** leaf 是否在主工作区（不在左右侧栏）。新标签页主页场景成立。 */
	private isMainTab(): boolean {
		const el = (this.leaf as unknown as { containerEl: HTMLElement }).containerEl;
		return el.closest(".mod-right-split, .mod-left-split") === null;
	}

	/** 视图是否已运行在独立弹窗里：popout 的 DOM 属于另一个 window/document，
	 *  与主窗口的 document 不同。 */
	/** 本视图当前所在的 window/document：侧栏与主窗实例是主 window，
	 *  迁入弹窗后是弹窗自己的 window——contenteditable 的选区/Range/DOM
	 *  构造必须用节点所在 window 的 API，跨 window 操作会抛
	 *  WrongDocumentError（弹窗里点击建议卡无响应的根因）。 */
	/** 懒创建后缓存的 body 弹层（模型弹层/tooltip）在视图跨窗迁移后会
	 *  滞留在旧 window 的 body 上——显示前把它搬回当前 window 的 body
	 *  （跨 document appendChild 自动 adopt，监听器保留）。 */
	private repatriateToCurrentWindow(el: HTMLElement): void {
		if (el.ownerDocument !== this.viewDoc) {
			this.viewDoc.body.appendChild(el);
			el.addClass("semlink-hidden");
		}
	}

	private get viewDoc(): Document {
		return this.contentEl.ownerDocument;
	}
	private get viewWin(): Window {
		return this.contentEl.ownerDocument.defaultView ?? window;
	}

	private inPopoutWindow(): boolean {
		return this.contentEl.ownerDocument.defaultView !== window;
	}

	private hasPersistentMenu(): boolean {
		return !!this.contentEl.querySelector(":scope > .semlink-history-drawer.is-persistent");
	}

	/** 菜单按钮在主区域实例的开关行为：只切显示状态，不销毁 DOM。 */
	private togglePersistentMenu(): void {
		this.persistentMenuOn = !this.contentEl.hasClass("semlink-menu-persistent");
		this.contentEl.toggleClass("semlink-menu-persistent", this.persistentMenuOn);
	}

	/** 按当前 leaf 位置校正主区域样式与常显菜单（onOpen 与 layout-change 都走）。 */
	private refreshMainTabUI(): void {
		const isMain = this.isMainTab();
		const inPopout = this.inPopoutWindow();
		this.contentEl.toggleClass("semlink-popout-window", inPopout);
		// 弹窗宽度联动：换绑 resize 监听到当前弹窗 window，跨越 720px
		// 边界时经本方法自动增减常显菜单（onPopoutResize → 这里）
		const usagePopoutButton = this.contentEl.querySelector(".semlink-usage-popout");
		if (usagePopoutButton) {
			const label = t(inPopout ? "dockBackWindow" : "popOutWindow");
			usagePopoutButton.setAttribute("aria-label", label);
		}
		const popoutWin = inPopout ? this.contentEl.ownerDocument.defaultView ?? null : null;
		if (this.popoutResizeWin && this.popoutResizeWin !== popoutWin) {
			this.popoutResizeWin.removeEventListener("resize", this.onPopoutResize);
			this.popoutResizeWin = null;
			this.restorePopoutTitle?.();
			this.restorePopoutTitle = null;
		}
		if (popoutWin && this.popoutResizeWin !== popoutWin) {
			popoutWin.addEventListener("resize", this.onPopoutResize);
			this.popoutResizeWin = popoutWin;
			const doc = popoutWin.document;
			const title = "Semlink";
			let originalTitle = "";
			const updateTitle = () => {
				if (doc.title.startsWith("Semlink - ")) {
					originalTitle = doc.title;
					doc.title = title;
				}
			};
			const observer = new MutationObserver(updateTitle);
			const titleEl = doc.head.querySelector("title");
			if (titleEl) observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
			updateTitle();
			this.restorePopoutTitle = () => {
				observer.disconnect();
				if (originalTitle && doc.title === title) doc.title = originalTitle;
			};
		}
		// 独立弹窗与主区域标签页同享宽幅样式（底色/限宽/常显菜单）
		this.contentEl.toggleClass("semlink-main-tab", isMain);
		const tabs = inPopout ? this.containerEl.closest<HTMLElement>(".workspace-leaf:only-child")?.closest<HTMLElement>(".workspace-tabs") ?? null : null;
		if (this.standaloneTabs !== tabs) {
			this.standaloneTabs?.removeClass("semlink-standalone-tabs");
			tabs?.addClass("semlink-standalone-tabs");
			this.standaloneTabs = tabs;
		}
		// 弹出/收回按钮（设置左侧）：图标统一 picture-in-picture-2（用户拍板，
		// 收回态不再换反向搭档图标）；aria 提示仍随所在位置翻转。仅在形态
		// 翻转时重设提示（布局事件高频触发，避免反复重画 SVG）。
		if (this.popoutBtnEl && this.lastPopoutBtnDocked !== inPopout) {
			this.lastPopoutBtnDocked = inPopout;
			setIcon(this.popoutBtnEl, "picture-in-picture-2");
			this.popoutBtnEl.setAttribute("aria-label", inPopout ? t("dockBackWindow") : t("popOutWindow"));
		}
		// 独立弹窗：隐藏 Obsidian 的视图标题头（Semlink 名牌/图标），
		// 对话区顶满整窗；窗口自身的系统标题栏负责拖动/关闭
		this.contentEl.parentElement?.querySelector(":scope > .view-header")
			?.toggleClass("semlink-hidden", inPopout);
		// 宽度驱动（2026-11-18 用户拍板）：视图宽度 >720px 自动展开左侧
		// 菜单、≤720px 自动收起——跨边界时改写偏好，同侧内 ☰ 手动开关
		// 不被覆盖。视图宽度：主区域=leaf 宽，弹窗=窗口宽（等价）。
		const viewWidth = this.contentEl.getBoundingClientRect().width;
		// Obsidian gives inactive tabs zero width. Keep the menu state until the tab is visible.
		if (viewWidth === 0) return;
		const wide = viewWidth > 720;
		if (wide !== this.lastWidthSide) {
			this.lastWidthSide = wide;
			this.persistentMenuOn = wide;
		}
		// 窄幅（≤720px）：常显菜单自动收起，点菜单按钮出浮层抽屉。
		// 不限主区域——侧栏实例拖宽 >720 同样自动展开（2026-11-18 拍板）。
		const persistent = wide && this.persistentMenuOn;
		this.contentEl.toggleClass("semlink-menu-persistent", persistent);
		if (!persistent) {
			// 拖回侧栏 / 窄幅 / 用户收起过：常显菜单就地拆除，
			// 回落为浮层抽屉模式（宽幅恢复时跨边界重建）
			this.contentEl.querySelector(":scope > .semlink-history-drawer.is-persistent")?.remove();
			this.persistentMenuRefresh = null;
			return;
		}
		if (this.hasPersistentMenu() || this.buildingPersistentMenu) return;
		// 跨界（窄→宽）常显展开前：收掉可能残留的浮层抽屉/遮罩，避免
		// 双抽屉叠屏（窄态开着浮层拖宽窗口的路径）
		this.contentEl.querySelectorAll(
			":scope > .semlink-history-drawer:not(.is-persistent), :scope > .semlink-history-backdrop",
		).forEach((el) => el.remove());
		// buildingPersistentMenu 同步置位——layout-change 高频连发时，
		// history.load() 的 await 间隙里不会重复构建出第二个抽屉。
		this.buildingPersistentMenu = true;
		void this.showHistoryDrawer(true).finally(() => {
			this.buildingPersistentMenu = false;
		});
	}

	/** 视图是否处于窄幅（≤720px）：常显菜单收起，历史走浮层抽屉。
	 *  按视图宽度（主区域=leaf 宽，弹窗=窗口宽）而非窗口宽度——侧栏
	 *  拖宽/分栏变化同样驱动。 */
	private isNarrowWidth(): boolean {
		return this.contentEl.getBoundingClientRect().width <= 720;
	}

	/** 会话落盘后刷新常显菜单列表（浮层抽屉每次打开重建，无需此步）。 */
	private refreshPersistentMenu(): void {
		if (this.hasPersistentMenu()) this.persistentMenuRefresh?.();
		else this.drawerFloatRefresh?.();
	}

	/**
	 * Serialize the input's DOM (text + chips, in order) into segments for
	 * chat-history persistence. Text runs are merged; chips become file
	 * segments carrying their vault path.
	 */
	private snapshotSegments(root: HTMLElement): HistorySegment[] {
		const segs: HistorySegment[] = [];
		const pushText = (t: string): void => {
			if (!t) return;
			const last = segs[segs.length - 1];
			if (last && last.type === "text") last.value += t;
			else segs.push({ type: "text", value: t });
		};
		const walk = (node: Node): void => {
			if (node.nodeType === Node.TEXT_NODE) {
				pushText(node.textContent || "");
				return;
			}
			if (node.nodeType !== Node.ELEMENT_NODE) return;
			const el = node as HTMLElement;
			if (el.tagName === "BR") {
				pushText("\n");
				return;
			}
			if (el.classList.contains("semlink-wikilink")) {
				const path = el.getAttribute("data-path");
				if (path) segs.push({ type: "file", value: path });
				return; // don't descend into the wiki-link internals
			}
			if (el.tagName === "DIV" || el.tagName === "P") {
				pushText("\n");
				el.childNodes.forEach(walk);
				pushText("\n");
				return;
			}
			el.childNodes.forEach(walk);
		};
		walk(root);
		// Trim leading/trailing whitespace from the first/last text segments.
		if (segs.length > 0) {
			const first = segs[0];
			if (first.type === "text") first.value = first.value.replace(/^[\s\n]+/, "");
			const last = segs[segs.length - 1];
			if (last.type === "text") last.value = last.value.replace(/[\s\n]+$/, "");
		}
		return segs.filter((s) => !(s.type === "text" && s.value.length === 0));
	}

	/**
	 * Append a right-aligned user bubble rebuilt from persisted segments
	 * (used when loading a chat session from history).
	 */
	/** Hover-revealed edit/delete actions for a user message turn. The turn
	 *  is stamped with the message timestamp (data-msg-ts) so the handlers
	 *  can locate the history entry. */
	private attachUserTurnActions(turn: HTMLElement, ts: number): void {
		const row = turn.createDiv({ cls: "semlink-msg-user-actions" });
		const copyBtn = row.createEl("button", {
			cls: "semlink-msg-user-action",
			attr: { "aria-label": t("searchCopy") },
		});
		setIcon(copyBtn, "copy");
		copyBtn.addEventListener("click", () => {
			const msg = this.currentMessages.find((m) => m.role === "user" && m.timestamp === ts);
			if (!msg) return;
			void navigator.clipboard.writeText(msg.content);
			new Notice(t("searchCopied"));
		});
		const editBtn = row.createEl("button", {
			cls: "semlink-msg-user-action semlink-msg-user-edit",
			attr: { "aria-label": t("editMsg") },
		});
		setIcon(editBtn, "pencil");
		editBtn.addEventListener("click", () => {
			if (this.isGenerating) return;
			this.startEditUserTurn(turn, ts);
		});
		const delBtn = row.createEl("button", {
			cls: "semlink-msg-user-action",
			attr: { "aria-label": t("deleteMsg") },
		});
		setIcon(delBtn, "trash-2");
		delBtn.addEventListener("click", () => {
			if (this.isGenerating) return;
			void this.deleteUserTurn(turn, ts);
		});
		this.refreshUserEditAvailability();
	}

	/** 用户拍板：只有最后一条提问可编辑——其余历史提问隐藏编辑钮
	 * （复制/删除不受限）。删除/新增消息后重算归属。 */
	private refreshUserEditAvailability(): void {
		let lastTs: number | null = null;
		for (const m of this.currentMessages) {
			if (m.role === "user") lastTs = m.timestamp;
		}
		this.messagesEl.querySelectorAll(".semlink-msg-user-turn").forEach((turn) => {
			const ts = Number(turn.getAttribute("data-msg-ts"));
			const editBtn = turn.querySelector<HTMLElement>(".semlink-msg-user-edit");
			if (!editBtn) return;
			editBtn.toggleClass("semlink-hidden", !(lastTs !== null && ts === lastTs));
		});
	}

	/** Edit state（豆包式）：气泡原地变身——accent 底换成白底黑字输入卡，
	 *  取消/发送在气泡内右下；原内容子节点暂存、关闭时精确恢复。全局同时
	 *  只允许一个编辑态；编辑中悬停的编辑/删除按钮被 CSS 隐藏。 */
	private startEditUserTurn(turn: HTMLElement, ts: number): void {
		if (this.isGenerating) return;
		this.closeEditState();
		const bubble = turn.querySelector<HTMLElement>(".semlink-msg-bubble.semlink-msg-user");
		const msg = this.currentMessages.find((m) => m.role === "user" && m.timestamp === ts);
		if (!bubble || !msg) return;
		turn.classList.add("is-editing");
		const saved = Array.from(bubble.childNodes);
		bubble.empty();
		bubble.addClass("is-editing");

		const textarea = bubble.createEl("textarea", {
			cls: "semlink-msg-edit-input",
			attr: { "aria-label": t("editMsg"), rows: "1" },
		});
		textarea.value = msg.content;
		const grow = (): void => {
			// setCssProps: Obsidian 的动态样式正规通道（静态赋值/setProperty
			// 都会被 no-static-styles-assignment 点名）。
			textarea.setCssProps({ height: "auto" });
			textarea.setCssProps({ height: `${textarea.scrollHeight}px` });
		};
		grow();
		const actions = bubble.createDiv({ cls: "semlink-msg-edit-actions" });
		const cancelBtn = actions.createEl("button", { cls: "semlink-msg-edit-cancel", text: t("msgCancel") });
		const sendBtn = actions.createEl("button", { cls: "semlink-msg-edit-send", text: t("msgSend") });
		cancelBtn.addEventListener("click", () => this.closeEditState());
		textarea.addEventListener("keydown", (e) => {
			if (e.key === "Escape") {
				e.preventDefault();
				this.closeEditState();
				return;
			}
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				sendBtn.click();
			}
		});
		textarea.addEventListener("input", grow);
		sendBtn.addEventListener("click", () => {
			const newText = textarea.value.trim();
			if (!newText) return;
			this.closeEditState();
			void this.sendEditedUserTurn(turn, ts, newText);
		});
		this.editingState = { turn, bubble, saved, ts };
		textarea.focus();
	}

	/** Restore the editing bubble's original children and clear the state. */
	private closeEditState(): void {
		const st = this.editingState;
		if (!st) return;
		st.bubble.empty();
		st.bubble.removeClass("is-editing");
		for (const n of st.saved) st.bubble.appendChild(n);
		st.turn.classList.remove("is-editing");
		this.editingState = null;
	}

	/** Send an edited user message: truncate everything after it (its
	 *  assistant reply and any later turns), update the stored text, and
	 *  regenerate — the edited question becomes the new conversation tail. */
	private async sendEditedUserTurn(turn: HTMLElement, ts: number, newText: string): Promise<void> {
		if (this.isGenerating) return;
		if (!this.hasApiKey()) {
			this.openGuide();
			return;
		}
		const idx = this.currentMessages.findIndex((m) => m.role === "user" && m.timestamp === ts);
		if (idx < 0) return;
		// Preserve only the original turn's files, never the pending composer draft.
		const images = this.currentMessages[idx].images ?? [];
		if (images.length && !this.acceptsImages()) return;
		const paths = [...new Set(this.currentMessages[idx].segments
			?.filter(segment => segment.type === "file").map(segment => segment.value))];
		// 移除被编辑的 user 消息及其后全部——编辑后的新消息由 runSearch 的
		// recordUserMessage 全新记录（若只改旧对象再 push 新对象，会出现
		// 同文双份 user 消息，真机实测）。
		this.currentMessages.splice(idx);
		if (this.currentSessionId) {
			this.history.spliceMessages(this.currentSessionId, idx);
			if (idx === 0) {
				// Edited first question → the session title follows it.
				const session = this.history.get(this.currentSessionId);
				if (session) session.title = newText.slice(0, 40) || "新对话";
				this.firstQuestion = newText.replace(/\s+/g, " ").trim();
				this.refreshPersistentMenu();
			}
			void this.history.save();
		}
		// DOM: remove this turn and everything after it.
		let el: Element | null = turn;
		while (el) {
			const next: Element | null = el.nextElementSibling;
			el.remove();
			el = next;
		}
		await this.runSearch(newText, paths, images);
	}

	/** Delete a user turn together with its assistant reply (the next message
	 *  when it is an assistant one). Later turns are kept. */
	/** 删除该轮（二次确认，用户拍板）；若删空整段会话 → 会话一并从历史删除，
	 *  回欢迎页。 */
	private deleteUserTurn(turn: HTMLElement, ts: number): void {
		if (this.isGenerating) return;
		const idx = this.currentMessages.findIndex((m) => m.role === "user" && m.timestamp === ts);
		if (idx < 0) return;
		const doDelete = (): void => {
			// DOM 先清：按 data-msg-ts 现场重定位该轮（闭包里的 turn 引用可能
			// 因重渲染失效——真机实测：删空分支 return 早于 DOM 清理，残留
			// 回答卡片 + 欢迎页被追加到其下）。
			const liveTurn = this.messagesEl.querySelector(`.semlink-msg-user-turn[data-msg-ts="${ts}"]`);
			let el: Element | null = liveTurn;
			while (el) {
				const next: Element | null = el.nextElementSibling;
				el.remove();
				if (!next || next.classList.contains("semlink-msg-user-turn")) break;
				el = next;
			}
			const removeCount = this.currentMessages[idx + 1]?.role === "assistant" ? 2 : 1;
			this.currentMessages.splice(idx, removeCount);
			if (this.currentSessionId) {
				this.history.spliceMessages(this.currentSessionId, idx, removeCount);
				// 删空整段会话 → 连会话一并删除（用户拍板：不留空壳会话）。
				if (this.currentMessages.length === 0) {
					this.history.deleteSession(this.currentSessionId);
					this.refreshPersistentMenu();
					void this.history.save();
					this.startNewSession();
					this.renderWelcome();
					return;
				}
				void this.history.save();
			}
			this.refreshUserEditAvailability();
		};
		new ConfirmModal(this.app, t("deleteTurnTitle"), t("deleteTurnBody"), doDelete, t("deleteMsg")).open();
	}

	private appendUserMessageFromSegments(segments: HistorySegment[]): HTMLElement {
		this.messagesEl.querySelector(".semlink-search-welcome")?.remove();
		this.updateHomeIconVisibility();
		const turn = this.messagesEl.createDiv({ cls: "semlink-msg-turn semlink-msg-user-turn" });
		const notes = new Set(segments.filter(seg => seg.type === "file" && /\.(md|markdown)$/i.test(seg.value)).map(seg => seg.value));
		if (notes.size) {
			const tray = turn.createDiv({ cls: "semlink-note-tray semlink-history-notes" });
			for (const path of notes) this.addNotePreview(path, tray);
		}
		const bubble = turn.createDiv({ cls: "semlink-msg-bubble semlink-msg-user" });
		for (const seg of segments) {
			if (seg.type === "text") {
				const value = notes.size && !bubble.firstChild ? seg.value.trimStart() : seg.value;
				if (value) bubble.append(value);
			} else if (!notes.has(seg.value)) {
				bubble.appendChild(this.createWikilink(seg.value));
			}
		}
		if (!bubble.textContent?.trim()) bubble.remove();
		return turn;
	}

	/**
	 * Append a right-aligned user query bubble. When `content` (a DOM snapshot
	 * of the input) is provided, the bubble reproduces the text + inline
	 * wiki-link mix the user composed; otherwise it renders plain `text`.
	 */
	private appendUserMessage(text: string, content?: HTMLElement): HTMLElement {
		// Remove the welcome placeholder once the first real message arrives.
		this.messagesEl.querySelector(".semlink-search-welcome")?.remove();
		this.updateHomeIconVisibility();
		const turn = this.messagesEl.createDiv({ cls: "semlink-msg-turn semlink-msg-user-turn" });
		const bubble = turn.createDiv({ cls: "semlink-msg-bubble semlink-msg-user" });
		if (content) {
			this.sanitizeBubbleContent(content);
			bubble.appendChild(content);
		} else {
			// Resolve [[...]] tokens into clickable wiki links at render time
			// (plain-text queries / history without segments).
			this.appendTextWithWikilinks(bubble, text);
		}
		return turn;
	}

	/** Append text, resolving [[...]] tokens into clickable wikilink chips
	 *  (unresolvable tokens stay as plain text). */
	private appendTextWithWikilinks(container: HTMLElement, text: string): void {
		for (const part of text.split(/(\[\[[^\]]*\]\])/g).filter((s) => s.length > 0)) {
			const m = part.match(/^\[\[(.+?)\]\]$/);
			if (m) {
				const target = m[1].split("|")[0].trim();
				const resolved = this.resolveNotePath(target);
				if (resolved) container.appendChild(this.createWikilink(resolved));
				else container.append(part);
			} else {
				container.append(part);
			}
		}
	}

	/**
	 * Prepare an input snapshot for rendering in a sent bubble:
	 * - drop `contenteditable` from the root AND the wiki links (the message
	 *   must not remain editable),
	 * - keep wiki links clickable to open their note,
	 * - strip the trailing blank line(s) browsers leave in contenteditable
	 *   (a trailing `<div><br></div>` would render as empty lines).
	 */
	private sanitizeBubbleContent(content: HTMLElement): void {
		content.removeAttribute("contenteditable");
		// Drop the input class so the bubble's own color (white) applies —
		// otherwise `.semlink-search-input`'s `color: var(--text-normal)`
		// overrides the inherited bubble color.
		content.removeClass("semlink-search-input");
		content.querySelectorAll(".semlink-wikilink").forEach((link) => {
			link.removeAttribute("contenteditable");
			const path = link.getAttribute("data-path");
			if (path) {
				link.addEventListener("click", (e) => {
					e.stopPropagation();
					void this.app.workspace.openLinkText(path, "", false);
				});
			}
		});
		// Trim trailing whitespace / <br> / empty block elements.
		for (;;) {
			const last = content.lastChild;
			if (!last) break;
			if (last.nodeType === Node.TEXT_NODE && (last.textContent || "").trim() === "") {
				content.removeChild(last);
				continue;
			}
			if (last.nodeType === Node.ELEMENT_NODE) {
				const el = last as HTMLElement;
				if (el.tagName === "BR") {
					content.removeChild(el);
					continue;
				}
				if ((el.tagName === "DIV" || el.tagName === "P") && (el.textContent || "").trim() === "") {
					content.removeChild(el);
					continue;
				}
			}
			break;
		}
	}

	/** Append a left-aligned assistant container and return it for population. */
	private appendAssistantMessage(initialText: string): HTMLElement {
		const turn = this.messagesEl.createDiv({ cls: "semlink-msg-turn semlink-msg-assistant-turn" });
		const bubble = turn.createDiv({ cls: "semlink-msg-bubble semlink-msg-assistant" });
		if (initialText) {
			bubble.createDiv({ cls: "semlink-msg-loading", text: initialText });
		}
		return bubble;
	}

	/** Render result cards inside an assistant bubble. */
	private renderResultsIn(container: HTMLElement, results: SearchResult[]): void {
		for (const r of results) {
			const card = container.createDiv({ cls: "semlink-search-result" });

			const title = r.heading || this.basename(r.notePath);
			card.createDiv({ cls: "semlink-search-result-title", text: title });
			card.createDiv({ cls: "semlink-search-result-path", text: r.notePath });

			if (r.contentPreview) {
				card.createDiv({ cls: "semlink-search-result-preview", text: r.contentPreview });
			}

			const meta = card.createDiv({ cls: "semlink-search-result-meta" });
			// Only show a similarity badge when we actually have a score
			// (tool-only source cards carry score -1).
			if (r.score > 0) {
				const scorePct = Math.round(r.score * 100);
				meta.createSpan({
					cls: "semlink-search-score",
					text: `${t("searchScoreLabel")} ${scorePct}%`,
				});
			}

			card.addEventListener("click", () => {
				void this.openNote(r.notePath, r.contentPreview, this.lineForPath(r.notePath));
			});
		}
	}

	private scrollToBottom(): void {
		this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
	}

	/** Subtitle row visibility: while the first user message is scrolled under
	 *  the header, show the first question as a second, small-text row (the
	 *  brand row above stays untouched). Re-checked on scroll and after any
	 *  state change (new session / session load). */
	private updateCompactHeader(): void {
		// Sync the welcome layout when the view switches between home and chat.
		this.contentEl.toggleClass(
			"semlink-welcome-center",
			!!this.messagesEl.querySelector(".semlink-search-welcome-home"),
		);
		// 头部标题（2026-11-23 用户拍板「对话内容页的标题固定显示为当前
		// 对话的第一个提问」）：会话中品牌位固定显示对话标题，主页恢复
		// 品牌名；长标题由 brand 自带 ellipsis 截断。
		if (this.brandTextEl) {
			const title = this.currentSessionId && this.firstQuestion ? this.firstQuestion : "Semlink";
			if (this.brandTextEl.textContent !== title) {
				this.brandTextEl.setText(title);
			}
		}
		// Keep the fixed toolbar bound to the visible answer.
		this.syncActionDock();
		const first = this.messagesEl.querySelector<HTMLElement>(".semlink-msg-user-turn .semlink-msg-user");
		const compact =
			!!first && first.getBoundingClientRect().top < this.headerEl.getBoundingClientRect().bottom;
		if (compact !== this.headerCompact) {
			this.headerCompact = compact;
			this.headerEl.toggleClass("semlink-search-header--compact", compact);
		}
		if (compact) {
			// Keep the subtitle in sync even when the compact state itself
			// didn't flip (e.g. another session was loaded while scrolled
			// down — the question text must follow the new session).
			// 全文写入，截断交给 CSS（flex + min-width:0 + ellipsis）：可显示
			// 字数随头部可用宽度自然增减，不再写死 20 字上限。
			if (this.firstQuestionTextEl?.textContent !== this.firstQuestion) {
				this.firstQuestionTextEl?.replaceChildren(this.firstQuestion);
			}
		}
		// 回到底部浮动钮：长对话上滚离开底部时出现（welcome/贴底时隐藏）。
		if (this.scrollBottomBtn) {
			const el = this.messagesEl;
			const farFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight > 160;
			this.scrollBottomBtn.toggleClass("is-shown", farFromBottom && this.currentMessages.length > 0);
		}
	}

	/** Update the context-usage donut with the latest turn's token count. */
	private updateContextRing(tokens: number): void {
		if (!this.contextRingEl) return;
		const window = this.chatClient.getActiveContextWindow();
		if (!window) return;

		const pct = Math.min(100, Math.max(0, Math.round((tokens / window) * 100)));
		const fg = this.contextRingEl.querySelector(".ring-fg");
		const C = 2 * Math.PI * 15.9;
		if (fg) {
			fg.setAttribute("stroke-dasharray", String(C));
			fg.setAttribute("stroke-dashoffset", String(C * (1 - pct / 100)));
			fg.classList.toggle("is-high", pct >= 80);
			fg.classList.toggle("is-warn", pct >= 60 && pct < 80);
		}
		if (this.contextPctEl) this.contextPctEl.textContent = `${pct}%`;
	}

	/** Store the latest usage info (ring + tooltip data) after each turn. */
	private updateContextInfo(tokens?: number, breakdown?: ContextBreakdown, cacheHitRate?: number | null): void {
		if (breakdown !== undefined) this.lastBreakdown = breakdown;
		if (cacheHitRate !== undefined) this.lastCacheHitRate = cacheHitRate;
		if (tokens !== undefined) this.updateContextRing(tokens);
	}

	/** Show the context-usage tooltip next to the donut. */
	private showContextTooltip(): void {
		if (!this.contextRingEl) return;
		// Lazily create the tooltip on document.body (see onOpen comment).
		if (!this.tooltipEl) {
			this.tooltipEl = this.viewDoc.body.createDiv({ cls: "semlink-context-tooltip semlink-hidden" });
			// Hovering the tooltip itself keeps it open (otherwise moving the
			// mouse from the ring onto the tooltip hides it immediately).
			this.tooltipEl.addEventListener("mouseenter", () => {
				// Pointer arrived — cancel any pending hide (gap crossing).
				if (this.tooltipHideTimer) window.clearTimeout(this.tooltipHideTimer);
				this.tooltipHideTimer = null;
				if (this.tooltipEl) this.tooltipEl.removeClass("semlink-hidden");
			});
			this.tooltipEl.addEventListener("mouseleave", () => this.hideContextTooltip());
		}
		const el = this.tooltipEl;
		this.repatriateToCurrentWindow(el);
		const bd = this.lastBreakdown;
		const used = bd?.used ?? 0;
		// The capacity ceiling is FIXED by the active model — before any turn
		// it must show the model's window (e.g. 0/100万), never 0/0.
		const capacity = bd?.capacity ?? this.chatClient.getActiveContextWindow() ?? 0;

		el.empty();
		// Header: 上下文容量 (left) + 55.1万/100万（55.1%）(right-aligned)
		const totalPct = capacity > 0 ? (used / capacity) * 100 : 0;
		const headerRow = el.createDiv({ cls: "ctx-row ctx-capacity" });
		headerRow.createSpan({ cls: "ctx-name", text: t("ctxCapacity") });
		headerRow.createSpan({
			cls: "ctx-tokens",
			text: `${this.formatWan(used)}/${this.formatWan(capacity)}（${this.formatPct(totalPct)}%）`,
		});

		// One overall progress bar for the whole context usage.
		const bar = el.createDiv({ cls: "ctx-total-bar" });
		bar.createDiv({ cls: "ctx-total-bar-fill", attr: { style: `width:${Math.min(100, totalPct)}%` } });

		// Category rows in a stable display order: name + share % only.
		// 系统工具 / 技能 are noise for the user — they are not shown.
		// Before the first turn the breakdown is null — synthesize the rows at
		// 0% so the structure is always visible, not an empty list.
		const order = ["messages", "system_tools", "skills", "mcp_tools", "system_prompt", "other"];
		const source = bd ? bd.categories : order.map((key) => ({ key, tokens: 0 }));
		const cats = source
			.filter((c) => c.key !== "system_tools" && c.key !== "skills")
			.sort((a, b) => {
				const ia = order.indexOf(a.key);
				const ib = order.indexOf(b.key);
				return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
			});
		for (const cat of cats) {
			const pct = used > 0 ? (cat.tokens / used) * 100 : 0;
			const row = el.createDiv({ cls: "ctx-row" });
			row.createSpan({ cls: "ctx-name", text: this.categoryLabel(cat.key) });
			row.createSpan({ cls: "ctx-tokens", text: `${this.formatPct(pct)}%` });
		}

		// Before the first turn there is no cache statistic — show 0% as a
		// placeholder rather than a dash. Same left/right layout as the
		// category rows so the percentage aligns with them.
		const cacheText = this.lastCacheHitRate === null ? "0%" : `${this.formatPct(this.lastCacheHitRate * 100)}%`;
		const cacheRow = el.createDiv({ cls: "ctx-row ctx-cache" });
		cacheRow.createSpan({ cls: "ctx-name", text: t("ctxCacheHit") });
		cacheRow.createSpan({ cls: "ctx-tokens", text: cacheText });

		// Position the tooltip BELOW-LEFT of the donut (viewport-fixed on
		// document.body). The ring now sits in the top header, so it must open
		// downward — upward would clip off the top of the viewport.
		const rect = this.contextRingEl.getBoundingClientRect();
		el.style.left = Math.max(8, rect.left - el.offsetWidth + rect.width + 8) + "px";
		el.style.top = rect.bottom + 8 + "px";
		el.removeClass("semlink-hidden");

		// Keep it inside the viewport.
		const vw = window.innerWidth;
		if (el.offsetLeft + el.offsetWidth > vw - 8) {
			el.style.left = Math.max(8, vw - el.offsetWidth - 8) + "px";
		}
	}

	/** 551000 → "55.1万"; 1000000 → "100万"; values < 10000 stay raw. */
	private formatWan(n: number): string {
		// Always express in 万 so the two sides of "x万/y万" stay consistent,
		// even for small values (8171 → "0.8万", not the raw "8171").
		const w = n / 10000;
		return (Number.isInteger(w) ? String(w) : w.toFixed(1).replace(/\.0$/, "")) + "万";
	}

	/** 7528 → "2小时5分" / 65 → "1分5秒" / 30 → "30秒" (zh);
	 *  7528 → "2h 5m" / 65 → "1m 5s" / 30 → "30s" (en). */
	private formatDuration(totalSec: number): string {
		const s = Math.max(0, Math.round(totalSec));
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const sec = s % 60;
		const parts: string[] = [];
		if (getLang() === "zh") {
			if (h > 0) parts.push(`${h}小时`);
			if (m > 0) parts.push(`${m}分`);
			if (sec > 0 || parts.length === 0) parts.push(`${sec}秒`);
		} else {
			if (h > 0) parts.push(`${h}h`);
			if (m > 0) parts.push(`${m}m`);
			if (sec > 0 || parts.length === 0) parts.push(`${sec}s`);
		}
		return parts.join(" ");
	}

	/** 0.551 → "55.1" (one decimal, trailing .0 stripped). */
	private formatPct(p: number): string {
		return (Math.round(p * 10) / 10).toFixed(1).replace(/\.0$/, "");
	}

	private hideContextTooltip(): void {
		if (this.tooltipEl) this.tooltipEl.addClass("semlink-hidden");
	}

	private categoryLabel(key: string): string {
		switch (key) {
			case "messages": return t("ctxMessages");
			case "system_tools": return t("ctxSystemTools");
			case "mcp_tools": return t("ctxMcpTools");
			case "skills": return t("ctxSkills");
			case "system_prompt": return t("ctxSystemPrompt");
			default: return t("ctxOther");
		}
	}

	// ──── Model switcher popup ────

	private toggleModelPopup(): void {
		if (this.modelPopupEl && !this.modelPopupEl.hasClass("semlink-hidden")) {
			this.hideModelPopup();
		} else {
			this.showModelPopup();
		}
	}

	private showModelPopup(): void {
		if (!this.modelTriggerEl) return;
		// Lazily create the popup on document.body so fixed positioning is
		// not thrown off by transformed/clipping ancestors.
		if (!this.modelPopupEl) {
			this.modelPopupEl = this.viewDoc.body.createDiv({ cls: "semlink-search-depth-popup semlink-search-model-popup semlink-hidden" });
		}
		const popup = this.modelPopupEl;
		this.repatriateToCurrentWindow(popup);
		this.renderModelPopupContent(popup);

		// Position ABOVE the trigger (bottom edge of the window is tight).
		// 坐标一律取触发器所在 window（viewWin）——主窗 innerHeight 配弹窗
		// rect 会把弹层打到屏幕中部。先显示、后按实测 rect 夹紧视口。
		const rect = this.modelTriggerEl.getBoundingClientRect();
		const vh = this.viewWin.innerHeight;
		const vw = this.viewWin.innerWidth;
		popup.style.left = rect.left + "px";
					popup.style.removeProperty("top");
		popup.style.bottom = (vh - rect.top + 4) + "px";
		popup.removeClass("semlink-hidden");

		// 实测校验：弹层顶部越出视口、或压住触发器 → 改用 top 锚定在触发器上方。
		const pr = popup.getBoundingClientRect();
		if (pr.top < 8 || pr.bottom > rect.top - 2) {
			popup.style.removeProperty("bottom");
			popup.style.top = Math.max(8, Math.min(rect.top - pr.height - 4, vh - pr.height - 8)) + "px";
		}
		// 水平夹紧视口。
		const pr2 = popup.getBoundingClientRect();
		if (pr2.left + pr2.width > vw - 8) {
			popup.style.left = Math.max(8, vw - pr2.width - 8) + "px";
		}
	}

	/** Popup content: active-model header card + flat model rows (no provider
	 *  group headers) + a "Manage models" footer. Rebuilt in place after a
	 *  drag reorder while the popup stays open. */
	private renderModelPopupContent(popup: HTMLElement): void {
		popup.empty();

		const active = this.chatClient.getActiveModel();
		const shortName = (id: string): string => {
			const slash = id.lastIndexOf("/");
			return slash >= 0 ? id.slice(slash + 1) : id;
		};

		// Header card: the ACTIVE model — brand logo + "Provider: Model" +
		// context window on the right (reference: ZCode's model switcher).
		if (active) {
			const header = popup.createDiv({ cls: "semlink-search-model-popup-header" });
			const headerLogo = header.createSpan({ cls: "semlink-search-model-popup-logo" });
			setSvgIcon(headerLogo, brandLogoOf(active.provider.name || active.provider.id).svg || llmIconSvg);
			header.createSpan({
				cls: "semlink-search-model-popup-title",
				text: `${providerLabel(active.provider.name)}: ${shortName(active.model.id)}`,
			});
			if (active.model.contextWindow > 0) {
				header.createSpan({ cls: "semlink-search-model-popup-ctx", text: formatContextWindow(active.model.contextWindow) });
			}
			const key = active.provider.id + "/" + active.model.id;
			const labels = [t("effortAuto"), t("effortLight"), t("effortStandard"), t("effortDeep")];
			const native = active.provider.apiFormat !== "anthropic" && effortMode(active.provider.baseUrl, active.model.id) !== "prompt";
			const title = t(native ? "effortTitle" : "effortDepth");
			const panel = popup.createDiv({ cls: "semlink-effort" });
			panel.createSpan({ text: title });
			const value = panel.createSpan({ cls: "semlink-effort-value" });
			const slider = panel.createEl("input", { attr: { type: "range", min: "0", max: "3", step: "1", "aria-label": title } });
			const ticks = panel.createDiv({ cls: "semlink-effort-ticks" });
			const refresh = () => {
				value.setText(labels[slider.valueAsNumber]);
				slider.setAttr("aria-valuetext", value.textContent ?? "");
				Array.from(ticks.children).forEach((el, index) => el.toggleClass("is-active", index === slider.valueAsNumber));
			};
			const save = () => {
				const settings = this.plugin.settings;
				(settings.reasoningLevels ??= {})[key] = slider.valueAsNumber;
				void this.plugin.saveSettings();
			};
			labels.forEach((text, index) => {
				const tick = ticks.createEl("button", { text, cls: "clickable-icon" });
				tick.onclick = () => { slider.valueAsNumber = index; refresh(); save(); };
			});
			slider.valueAsNumber = this.plugin.settings.reasoningLevels?.[key] ?? 0;
			slider.oninput = refresh;
			slider.onchange = save;
			refresh();
		}

		// Flat model rows (provider groups removed) — the order mirrors each
		// provider's real models array; dragging reorders that array.
		const flat = this.chatClient.getModelOptions().flatMap((g) =>
			g.models.map((m) => ({ providerId: g.providerId, providerName: g.providerName, model: m })),
		);
		flat.forEach((opt, index) => {
			const row = popup.createDiv({ cls: "semlink-search-model-popup-row" });
			// 左侧移动滑块：拖动调整顺序（写入真实 provider.models 并落盘；
			// 跨供应商拖放不排序——顺序归属各自供应商的数组）
			const grip = row.createDiv({ cls: "semlink-search-model-popup-grip" });
			setIcon(grip, "grip-vertical");
			grip.addEventListener("click", (e) => e.stopPropagation());
			row.draggable = true;
			row.addEventListener("dragstart", (e) => {
				e.dataTransfer?.setData("text/semlink-model-option", String(index));
				if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
			});
			row.addEventListener("dragover", (e) => {
				e.preventDefault();
				if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
			});
			row.addEventListener("drop", (e) => {
				e.preventDefault();
				const raw = e.dataTransfer?.getData("text/semlink-model-option");
				const from = raw === undefined ? -1 : parseInt(raw, 10);
				if (!Number.isFinite(from) || from === index || !flat[from]) return;
				const src = flat[from];
				const providers = this.plugin.settings.providers;
				if (src.providerId === opt.providerId) {
					// 同供应商：在它的 models 数组内把源模型插到目标模型之前
					const provider = providers.find((p) => p.id === src.providerId);
					if (!provider) return;
					const srcIdx = provider.models.indexOf(src.model);
					if (srcIdx === -1) return;
					provider.models.splice(srcIdx, 1);
					provider.models.splice(provider.models.indexOf(opt.model), 0, src.model);
				} else {
					// 跨供应商：整体移动源供应商到目标供应商的位置（"落到哪行，
					// 供应商块就移到那个块之前"），顺序持久化在 providers 数组
					const srcP = providers.find((p) => p.id === src.providerId);
					const dstP = providers.find((p) => p.id === opt.providerId);
					if (!srcP || !dstP) return;
					providers.splice(providers.indexOf(srcP), 1);
					providers.splice(providers.indexOf(dstP), 0, srcP);
				}
				void this.plugin.saveSettings();
				this.renderModelPopupContent(popup);
			});

			const logoEl = row.createSpan({ cls: "semlink-search-model-popup-logo" });
			setSvgIcon(logoEl, brandLogoOf(opt.providerName).svg || llmIconSvg);
			// Full model id in the list (org/model) — more complete than
			// the toolbar's short name, disambiguates same-name models
			// from different orgs on multi-provider hosts.
			row.createSpan({ cls: "semlink-search-model-popup-name", text: opt.model.id });
			if (opt.model.contextWindow > 0) {
				row.createSpan({ cls: "semlink-search-model-popup-ctx", text: formatContextWindow(opt.model.contextWindow) });
			}
			row.addEventListener("click", () => {
				if (this.chatClient.setActiveModel(opt.providerId, opt.model.id)) this.hideModelPopup();
			});
		});

		// 管理模型入口：打开设置页并定位到 Model 标签
		const manageRow = popup.createDiv({ cls: "semlink-search-model-popup-manage" });
		const manageIcon = manageRow.createSpan({ cls: "semlink-search-model-popup-manage-icon" });
		setIcon(manageIcon, "settings");
		manageRow.createSpan({ cls: "semlink-search-model-popup-manage-label", text: t("manageModels") });
		manageRow.addEventListener("click", () => {
			this.hideModelPopup();
			this.openModelSettings();
		});
	}

	/** Open the plugin settings with the Model detail active ("Manage models"). */
	private openModelSettings(): void {
		this.openSettingsScreen({ tab: "model" });
	}

	/** 引导完成后的彩带庆祝 🎉：临时画布上撒彩色纸屑，约 2.8 秒后自毁。
	 *  纯手写 rAF 粒子（无第三方依赖），挂在消息区之上、不拦截点击。 */
	private showWelcomeConfetti(): void {
		const host = this.messagesEl;
		const canvas = host.createEl("canvas", { cls: "semlink-welcome-confetti" });
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const w = host.clientWidth || 400;
		const h = host.clientHeight || 600;
		canvas.style.width = `${w}px`;
		canvas.style.height = `${h}px`;
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			canvas.remove();
			return;
		}
		ctx.scale(dpr, dpr);

		const colors = ["#7c3aed", "#a78bfa", "#f472b6", "#fbbf24", "#34d399", "#60a5fa"];
		const parts = Array.from({ length: 140 }, () => ({
			x: w / 2 + (Math.random() - 0.5) * 90,
			y: h * 0.32,
			vx: (Math.random() - 0.5) * 11,
			vy: -(Math.random() * 10 + 6),
			rot: Math.random() * Math.PI * 2,
			vr: (Math.random() - 0.5) * 0.3,
			w: 5 + Math.random() * 6,
			h: 3 + Math.random() * 4,
			color: colors[Math.floor(Math.random() * colors.length)],
			circle: Math.random() < 0.3,
		}));

		const started = performance.now();
		const tick = (): void => {
			const t = performance.now() - started;
			ctx.clearRect(0, 0, w, h);
			let alive = false;
			for (const p of parts) {
				p.vy += 0.3;
				p.x += p.vx;
				p.y += p.vy;
				p.rot += p.vr;
				p.vx *= 0.99;
				if (p.y < h + 20) alive = true;
				ctx.save();
				ctx.translate(p.x, p.y);
				ctx.rotate(p.rot);
				ctx.globalAlpha = Math.max(0, 1 - t / 1300);
				ctx.fillStyle = p.color;
				if (p.circle) {
					ctx.beginPath();
					ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
					ctx.fill();
				} else {
					ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
				}
				ctx.restore();
			}
			if (alive && t < 1600) viewWin.requestAnimationFrame(tick);
			else canvas.remove();
		};
		// 动画循环绑在视图所在窗口：canvas 在弹窗文档里，主窗 window 的
		// rAF 会被遮挡节流——礼花卡成幻灯片（同咖啡杯的跨窗口问题）。
		// 同步先画一帧（咖啡杯同款）：点击后立即起爆，不等 rAF 第一拍；
		// tick 内部会自调度后续帧。
		const viewWin = this.viewWin;
		tick();
	}

	private hideModelPopup(): void {
		if (this.modelPopupEl) this.modelPopupEl.addClass("semlink-hidden");
	}

	/** Refresh the model label and the context ring after switching. */
	updateModelLabel(): void {
		// The active provider's brand logo on the left (generic LLM mark when
		// the provider has no known logo); the model id on its right —
		// provider names are skipped to keep the row compact.
		if (this.modelNameEl) {
			const active = this.chatClient.getActiveModel();
			const brand = active ? brandLogoOf(active.provider.name || active.provider.id).svg : undefined;
			setSvgIcon(this.modelNameEl, brand || llmIconSvg);
		}
		if (this.modelLabelEl) {
			const active = this.chatClient.getActiveModel();
			// Display the bare model name — strip the "org/" prefix
			// ("deepseek-ai/DeepSeek-V4-Flash" → "DeepSeek-V4-Flash") to save
			// toolbar space. Display only: selection keeps the full id.
			const id = active ? active.model.id : "";
			const slash = id.lastIndexOf("/");
			this.modelLabelEl.setText(slash >= 0 ? id.slice(slash + 1) : id);
		}
		// The context window may differ across models — recompute the ring
		// against the last turn's usage.
		if (this.lastBreakdown) {
			this.updateContextRing(this.lastBreakdown.used);
		}
	}

	/** Copy the answer markdown to the clipboard. Obsidian's Electron host
	 *  is a secure context, so the async Clipboard API is always available. */
	private async copyAnswer(text: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(text);
			new Notice(t("searchCopied"));
		} catch {
			new Notice(t("searchCopyFailed"));
		}
	}

	private async openNote(notePath: string, preview: string, lineHint?: number): Promise<void> {
		if (/^https?:\/\//i.test(notePath)) {
			window.open(notePath, "_blank", "noopener,noreferrer");
			return;
		}
		const file = this.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) return;

		const leaf = this.app.workspace.getLeaf(false);
		// Read-anchored citations carry a 1-based registry line — pass it as
		// eState INTO openFile: Obsidian applies it AFTER its own scroll
		// restoration, which would otherwise reset a post-open setCursor back
		// to the file's last position (the "jumps to page 1" bug). Same
		// mechanism the obsidian://…&line= URL scheme uses.
		if (lineHint !== undefined && lineHint > 0) {
			const line = lineHint - 1;
			await leaf.openFile(file, {
				eState: {
					line,
					cursor: { from: { line, ch: 0 }, to: { line, ch: 0 } },
				},
			});
			const view = leaf.view;
			if (view instanceof MarkdownView) {
				if (view.getMode() === "source") {
					// Source-mode backup for hosts where eState didn't take.
					const editor = view.editor;
					if (editor.getCursor().line !== line) {
						editor.setCursor({ line, ch: 0 });
						editor.scrollIntoView({
							from: { line, ch: 0 },
							to: { line: Math.min(line + 3, editor.lastLine()), ch: 0 },
						}, true);
					}
				} else {
					// Reading view: eState.line only lands on already-rendered
					// views — a FIRST open renders asynchronously and resets
					// scroll to 0. Anchor on the line's own text instead and
					// scroll the preview once that text shows up.
					await this.scrollPreviewToLine(view, line);
				}
			}
			return;
		}

		// No anchor — open, then scroll to the line that best matches the
		// chunk's preview text.
		await leaf.openFile(file);
		const view = leaf.view;
		if (!(view instanceof MarkdownView)) return;
		const editor = view.editor;
		const line = this.findMatchingLine(editor.getValue(), preview);
		if (line >= 0) {
			editor.setCursor({ line, ch: 0 });
			editor.scrollIntoView({
				from: { line, ch: 0 },
				to: { line: Math.min(line + 3, editor.lastLine()), ch: 0 },
			}, true);
		}
	}

	/**
	 * Find the line number in `content` whose text best matches `preview`.
	 * The preview is a flattened snippet (newlines collapsed to spaces by
	 * makePreview), so we match on its leading run of non-space characters
	 * and fall back to a token-based best match.
	 */
	private findMatchingLine(content: string, preview: string): number {
		if (!preview) return -1;
		const lines = content.split("\n");

		// Take the first chunk of the preview that looks like real text and
		// try an exact substring search against each line.
		const anchor = preview.replace(/\s+/g, " ").trim().slice(0, 40);
		if (anchor) {
			for (let i = 0; i < lines.length; i++) {
				if (lines[i].includes(anchor)) return i;
			}
			// The preview may start mid-line: try the tail of the anchor.
			const tail = anchor.slice(-20);
			if (tail.length >= 5) {
				for (let i = 0; i < lines.length; i++) {
					if (lines[i].includes(tail)) return i;
				}
			}
		}

		// Fall back to matching the longest preview token anywhere in a line.
		const tokens = preview.split(/\s+/).filter((w) => w.length >= 4);
		if (tokens.length === 0) return -1;
		let bestLine = -1;
		let bestHits = 0;
		for (let i = 0; i < lines.length; i++) {
			let hits = 0;
			for (const tok of tokens) {
				if (lines[i].includes(tok)) hits++;
			}
			if (hits > bestHits) {
				bestHits = hits;
				bestLine = i;
			}
		}
		return bestHits > 0 ? bestLine : -1;
	}

	private basename(path: string): string {
		const slash = path.lastIndexOf("/");
		const name = slash >= 0 ? path.slice(slash + 1) : path;
		const dot = name.lastIndexOf(".");
		return dot > 0 ? name.slice(0, dot) : name;
	}
}
