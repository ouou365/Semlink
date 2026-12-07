// ========================================
// Semlink - Debug MCP Server (semlink-debug)
// ========================================
// 调试 MCP：ask（真实问答管线端到端回归）、jump、measure、shot、ui、
// stats、opfs（OPFS 存储监测）、reload。
// 用途：ZCode 等 agent 对问答与索引功能做端到端回归 / 诊断。
// 仅监听 127.0.0.1——它能触发真实的 LLM API 调用，不暴露到局域网。

import { createServer, IncomingMessage, ServerResponse, Server } from "http";
import { debugLog } from "./log";

/** ask 工具执行器：由 main.ts 注入（复用侧栏同一条 chat 管线）。 */
export type DebugAskRunner = (question: string, project?: string) => Promise<unknown>;

/** jump 工具执行器：由 main.ts 注入——调用侧栏 openNote 打开笔记并跳行，
 *  然后回报实际光标/滚动位置，用于自动验证引用跳行链路。 */
export type DebugJumpRunner = (path: string, line: number) => Promise<unknown>;

/** measure 工具执行器：由 main.ts 注入——回报输入区相关元素的实际布局。 */
export type DebugMeasureRunner = (opts?: { popout?: boolean; sidebarWidth?: number }) => Promise<unknown>;

/** shot 工具执行器：由 main.ts 注入——Electron capturePage 截取窗口 PNG。 */
export type DebugShotRunner = (opts?: { target?: string | number; resize?: { index?: number; width?: number; height?: number; x?: number; y?: number }; zoom?: number }) => Promise<unknown>;

/** stats 工具执行器：由 main.ts 注入——回报 RAG 卡四格（Indexed/Embedded/
 *  Skipped/Excluded）+ 块统计 + 运行状态；op 参数触发补救动作
 *  （save/compact——大库全量导出有成本，见 db-engine）。 */
export type DebugStatsRunner = (opts?: { op?: string }) => Promise<unknown>;

/** ui 工具执行器：由 main.ts 注入——在插件可见的各窗口文档（主窗 +
 *  popout）里按 CSS 选择器/可见文本查找元素并交互（query/click/type/
 *  scroll/hover/key）。通用的界面交互入口：新走查不再需要给 measure
 *  加一次性 boolean 开关。 */
export type DebugSqlRunner = (query: string) => Promise<unknown>;

/** debug 面板五件套的 runner 束（2026-11-18）：logs/sqlwrite/runtrace/
 * queuefailures/dbstate——一个对象收口，不再拉长构造器位置参数链。 */
export interface DebugDebugRunner {
	logs(args?: { clear?: boolean }): unknown;
	sqlwrite(args?: { sql?: string }): Promise<unknown>;
	runtrace(): unknown;
	queuefailures(): unknown;
	dbstate(): unknown;
}

export type DebugUiRunner = (opts?: {
	action?: string;
	selector?: string;
	text?: string;
	value?: string;
	index?: number;
	doc?: string;
	to?: string;
	dy?: number;
	key?: string;
	includeHidden?: boolean;
	timeout?: number;
	patterns?: string[];
}) => Promise<unknown>;

/** opfs 工具执行器：由 main.ts 注入——主线程直读 OPFS（配额/用量/
 *  persisted + 递归树），不依赖 DB worker 存活，与 stats.storage.opfs
 *  （worker 侧 fsList/fsProbe，仅 browser-worker 模式）互补。 */
export type DebugOpfsRunner = (opts?: { maxDepth?: number; maxEntries?: number }) => Promise<unknown>;

/** model 工具执行器：由 main.ts 注入——查询/切换/添加/移除当前对话模型
 *  （chatClient.getActiveModel/setActiveModel + settings.providers 模型清单
 *  增删 + saveSettings 落盘），供 agent 程序化切模型做端到端验证。 */
export type DebugModelRunner = (opts?: {
	op?: string;
	provider?: string;
	model?: string;
	contextWindow?: number;
}) => Promise<unknown>;

/** chatview 工具执行器：由 main.ts 注入——读取侧栏聊天视图的实时状态
 *  （状态头/思考预览/流式正文/最终答案文本），供 agent 观察流式渲染。 */
export type DebugChatViewRunner = () => Promise<unknown>;

/** record 工具执行器：由 main.ts 注入——录制任意 Obsidian 窗口为 WebM
 * （capturePage 逐帧 + WebCodecs VP9），供产品宣传素材生产。 */
export type DebugRecordRunner = (opts?: {
	action?: string;
	target?: number;
	fps?: number;
	crop?: string;
	bitrate?: number;
	zoom?: number;
	name?: string;
	region?: { x: number; y: number; w: number; h: number };
}) => Promise<unknown>;

/** session 工具执行器：由 main.ts 注入——演示/E2E 的会话夹具管理
 * （new/home 回干净首页、list 枚举、delete 清理演示会话）。 */
export type DebugSessionRunner = (opts?: { op?: string; id?: string; index?: number; title?: string }) => Promise<unknown>;

/** fixture 工具执行器：由 main.ts 注入——first-run demo 的插件状态夹具
 * （clean 恢复「从未配置」态、restore-backup 写回、rebuild 直调重建、
 * rebuild-path 分区重建、snapshot/restore 命名快照、seed-keys 从备份
 * 回填 key、guide-open/reset 引导导航）。 */
export type DebugFixtureRunner = (opts?: { op?: string; path?: string; name?: string; provider?: string; flow?: string }) => Promise<unknown>;

/** browser 工具执行器：由 main.ts 注入——Electron 新窗口加载 URL，
 *  供录制「浏览器查看分享页」镜头（系统浏览器无法被 capturePage 捕捉）。 */
export type DebugBrowserRunner = (opts?: { op?: string; url?: string; width?: number; height?: number; dy?: number; to?: string }) => Promise<unknown>;

/** settings 工具执行器：由 main.ts 注入——白名单键的 get/set（写盘 +
 *  热生效；凭据键不在白名单，绝不经 MCP 传输）。 */
export type DebugSettingsRunner = (opts?: { op?: string; patch?: Record<string, unknown> }) => Promise<unknown>;

/** share 工具执行器：由 main.ts 注入——直接创建 LAN 分享（不弹 UI），
 *  一次调用返回 url + token。 */
export type DebugShareRunner = (opts?: { op?: string; sessionId?: string }) => Promise<unknown>;

/** eval 工具执行器：由 main.ts 注入——在 Semlink 视图所在窗口上下文里
 *  求值任意 JS 表达式（绑定 view/plugin/app/obsidian/win/doc），返回
 *  JSON 结果。诊断「改构建产物插桩→reload→点击→猜」循环的终极杠杆：
 *  原型打补丁捕获实例、直读内部状态、探测 computed style 一次到位。 */
export type DebugEvalRunner = (expr: string) => Promise<unknown>;

interface JsonRpcRequest {
	jsonrpc: "2.0";
	id?: string | number | null;
	method: string;
	params?: { name?: string; arguments?: { question?: string; path?: string; line?: number } };
}

interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: string | number | null;
	result?: unknown;
	error?: { code: number; message: string };
}

const ASK_TOOL = {
	name: "ask",
	description:
		"Ask the Semlink knowledge base a question end-to-end: runs the REAL chat pipeline " +
		"(retrieval + agentic tool loop with search/grep/read, the same one the sidebar uses) " +
		"and returns the final answer plus the COMPLETE thinking process — every thought and " +
		"every tool call with its arguments and results — and the notes used. " +
		"Use it to test/verify Q&A behavior and diagnose answer instability.",
	// MCP 规范字段名是 inputSchema（驼峰，同 Anthropic API 的 input_schema 不同名）
	inputSchema: {
		type: "object",
		properties: {
			question: { type: "string", description: "The question to ask, in any language" },
			project: { type: "string", description: "Optional Project name or id — limits retrieval to that project's source folders (agent answers only see notes inside the scope)" },
		},
		required: ["question"],
	},
};

const JUMP_TOOL = {
	name: "jump",
	description:
		"Open a vault note in Obsidian and jump to a 1-based line (the same " +
		"openNote path citation clicks use), then report the resulting view " +
		"mode, cursor line and scroll position. Use it to verify line-anchored " +
		"citations end-to-end without touching the UI.",
	inputSchema: {
		type: "object",
		properties: {
			path: { type: "string", description: "Vault path of the note" },
			line: { type: "number", description: "1-based line to jump to" },
		},
		required: ["path", "line"],
	},
};

const MEASURE_TOOL = {
	name: "measure",
	description:
		"Measure the chat input footer layout in the main window: bounding rects " +
		"and computed paddings/margins of .semlink-search-view, -footer, " +
		"-input-wrapper, -input-row, -input. For diagnosing spacing issues. " +
			"Also drives UI for walkthroughs: nav=\"settings\" opens the embedded " +
			"settings screen; nav=0..4 switches to Model/RAG/MCP/Share/Pro " +
			"detail (narrow container drills in, so detail pages become visible). " +
			"Always reports winState: every Semlink view instance with its window " +
			"kind (popout / sidebar-left / sidebar-right / main-area), viewport and " +
			"OS window size, and the settings container breakpoint (narrow ≤480 / " +
			"mid ≤720 / wide).",
	inputSchema: {
		type: "object",
		properties: {
			popout: { type: "boolean", description: "Move the search view into a popout window first, then measure the popout instance." },
			width: { type: "number", description: "Popout window width in CSS px (with popout:true; re-moves an already-popped-out leaf at the new size). Default 420 (popout:true) / 780 (popout:string)." },
			height: { type: "number", description: "Popout window height in CSS px (with popout:true). Default 800 (popout:true) / 720 (popout:string)." },
			dock: { type: "boolean", description: "Dock a popped-out instance back into the sidebar first (clicks the view's own dock-back button)." },
			sidebarWidth: { type: "number", description: "Sidebar mode only: resize the sidebar split holding the view to this width in CSS px (200-900, collapses are expanded first, layout persists like a manual drag). Height follows the main window — for full control of both use popout:true + width/height." },
			repro: { type: "boolean", description: "Reproduce the guide-to-popout coffee-cup loss: open embed guide in sidebar, click the real popout button, probe the canvas over time." },
			nav: { description: "\"settings\" | number 0-5: open the settings screen / switch detail page before measuring.", type: ["string", "number"] },
			scrollPanel: { description: "Scroll the settings panel to this scrollTop before measuring (-1 = scroll to bottom). The license card occupies the first screen; toggles/buttons below the fold need this.", type: "number" },
			scrollConfig: { description: "Scroll the Model tab config pane (.semlink-mt-config) to this scrollTop before measuring (-1 = scroll to bottom). The collapsed Advanced options section lives below the fold.", type: "number" },
			advClick: { description: "Click the Advanced options header (expands the collapsed section) after nav, before scrolling.", type: "boolean" },
			keyEditClick: { description: "Click the pencil button in the read-only API Key pill row (switches to the edit input mode).", type: "boolean" },
			keyProbeFill: { description: "Fill the API Key input (input event; with keyProbeCommit also a change event which saves).", type: "boolean" },
			keyProbeValue: { description: "Custom value for keyProbeFill (default sk-test-verification; pass empty string plus keyProbeCommit to clear the saved key).", type: "string" },
			keyProbeCommit: { description: "Dispatch a change event after fill (commits the value like blur-save does).", type: "boolean" },
			keyKebabClick: { description: "Click the kebab button in the API Key row (opens the Test connection / Clear settings menu).", type: "boolean" },
			fmtClick: { description: "Click the API Type dropdown trigger (opens the Obsidian menu; use shot right after to capture it).", type: "boolean" },
			fmtPick: { description: "Menu item text to pick in the API Type dropdown (e.g. Anthropic) — verifies selection, label update and endpoint recompute.", type: "string" },
			pickProvider: { description: "Click the visible provider row whose name contains this text (switches the config pane to that provider).", type: "string" },
			keySaveClick: { description: "Click the Save button in the API Key row (saves the value and collapses back to the read-only pill).", type: "boolean" },
			keyModalProbe: { description: "Inside the open Key modal: fill an invalid key, click Test & Save, wait for the failure, and report input/status gap geometry (modal stays open).", type: "boolean" },
			keyModalClose: { description: "Click the visible Cancel/Close button of any open Key modal.", type: "boolean" },
			epClick: { description: "Click the visible Endpoint row in the config pane (opens the variant picker for series providers).", type: "boolean" },
			variantPick: { description: "Click the variant row whose name contains this text in the open variant picker modal.", type: "string" },
			epPick: { description: "Click the variant row whose name contains this text in the modal opened by epClick.", type: "string" },
			ragDomProbe: { description: "Dump the DOM class tree of the first Setting in the RAG advanced-options body.", type: "boolean" },
			guideBackProbe: { description: "Click the RAG Embedding Configure button, then the guide back arrow, and report the landing screen.", type: "boolean" },
			onboardOpen: { description: "Click the settings guide-row Open button to open the guide hub.", type: "boolean" },
			drillClick: { description: "Click the first visible provider row (drills into the config pane on narrow containers).", type: "boolean" },
			backClick: { description: "Click the Providers back link (returns to the provider list from the drilled config pane).", type: "boolean" },
		},
		required: [],
	},
};

const SHOT_TOOL = {
	name: "shot",
	description:
		"Capture PNG screenshot(s) of the Obsidian window(s) via Electron " +
		"capturePage (whole window, all leaves). Returns absolute file paths " +
		"plus each window's title/bounds. Pair with measure {nav} to visually " +
		"inspect specific screens. Files are overwritten per call (same names).",
	inputSchema: {
		type: "object",
		properties: {
			target: { description: "\"all\" (default) captures every window; a number captures that window index only.", type: ["string", "number"] },
			resize: {
				description: "Optional: move/resize a window before capturing (Electron setBounds — bypasses moveLeafToPopout's 600px min, for narrow-layout walkthroughs). x/y default to the current position; width/height to the current size. index defaults to 0.",
				type: "object",
				properties: {
					index: { type: "number" },
					x: { type: "number" },
					y: { type: "number" },
					width: { type: "number" },
					height: { type: "number" },
				},
				required: [],
			},
			zoom: { description: "Page zoom factor during the capture, 0.5-3 (e.g. 1.25): text pixel density +56% on non-Retina screens. Restored after the capture.", type: "number" },
		},
		required: [],
	},
};

const SESSION_TOOL = {
	name: "session",
	description:
		"Manage Semlink chat sessions as demo/E2E fixtures: op=\"list\" " +
		"enumerates sessions (index/id/title/message count/updatedAt), " +
		"op=\"new\" (alias \"home\") resets the view to the clean home screen, " +
		"op=\"delete\" removes a session by id, index or title substring and " +
		"falls back to the home screen (persists like the in-app delete). " +
		"Use it to reset between demo recordings and to clean up test " +
		"sessions without touching chat history by hand.",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", description: "\"list\" (default) | \"new\" | \"home\" | \"delete\"." },
			id: { type: "string", description: "op=\"delete\": exact session id." },
			index: { type: "number", description: "op=\"delete\": session index from op=\"list\"." },
			title: { type: "string", description: "op=\"delete\": case-insensitive title substring match." },
		},
		required: [],
	},
};

const FIXTURE_TOOL = {
	name: "fixture",
	description:
		"Plugin-state fixtures for first-run demos and E2E: op=\"clean-" +
		"first-run\" snapshots the current model configuration in memory " +
		"(API keys NEVER leave the plugin process) and restores the " +
		"never-configured state — every provider API key cleared, all " +
		"models disabled, embedding model key and active chat model reset, " +
		"onboarding state cleared so the next view open behaves like a " +
		"first run (guide reachable from the home screen). op=\"restore-" +
		"backup\" writes the snapshot back and clears it. op=\"rebuild\" " +
		"starts a full re-index (same as the settings Rebuild button: " +
		"abort running index, clear the store, re-run from zero). " +
		"Typical demo loop: clean-first-run → record (drive onboarding) → " +
		"mid-recording restore-backup when real keys must work → stop → " +
		"restore-backup if not yet done.",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", enum: ["clean-first-run", "restore-backup", "rebuild"], description: "Fixture operation." },
		},
		required: [],
	},
};

const BROWSER_TOOL = {
	name: "browser",
	description:
		"Open a URL in a NEW Electron window (e.g. a Semlink share page at " +
		"http://127.0.0.1:<port>/s/<token>) so the page can be RECORDED by " +
		"the record tool — the OS default browser cannot be captured. The " +
		"window appears in record start's windows[] table (usually as the " +
		"last index) and in shot's window list. op=\"open\" loads the url " +
		"(width/height optional), op=\"close\" destroys the preview window, " +
		"default reports its status.",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", enum: ["open", "close", "status"], description: "Default status." },
			url: { type: "string", description: "op=\"open\": http(s) URL to load." },
			width: { type: "number", description: "op=\"open\": window width (default 1280)." },
			height: { type: "number", description: "op=\"open\": window height (default 860)." },
			dy: { type: "number", description: "op=\"scroll\": scroll delta in px (default 600; -999999 for to=top)." },
			to: { type: "string", description: "op=\"scroll\": \"top\" scrolls the page to the very top." },
		},
		required: [],
	},
};

const SETTINGS_TOOL = {
	name: "settings",
	description:
		"Read/write whitelisted plugin settings in one call (no UI clicks): " +
		"op=\"get\" returns their current values, op=\"set\" applies a patch " +
		"object and persists it (hot-effective; sharePort also restarts the " +
		"LAN share server). Whitelist: excludePaths (newline-separated " +
		"string, same as the settings page), autoIndex (bool), chunkSize " +
		"(number), sharePort (number), showCiteMarkers (bool), debugLogging " +
		"(bool), debugMcpPort (number), lang, maxSourcesPerAnswer. API keys " +
		"and license state are NOT addressable — they never travel over MCP.",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", enum: ["get", "set"], description: "Default get." },
			patch: {
				description: "op=\"set\": object of whitelisted keys → new values, e.g. {\"excludePaths\": \"templates/\\n.Raw/\\n规范标准/\", \"showCiteMarkers\": true}.",
				type: "object",
			},
		},
		required: [],
	},
};

const SHARE_TOOL = {
	name: "share",
	description:
		"Create a LAN share of a chat session directly (no UI clicks, no " +
		"modal): returns url + token in one call. sessionId defaults to the " +
		"active view session. Same pipeline as the in-app share button — " +
		"pair with browser op=open to record the shared page.",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", description: "\"create\" (default)." },
			sessionId: { type: "string", description: "Session id; defaults to the active view session." },
		},
		required: [],
	},
};

const UI_TOOL = {
	name: "ui",
	description:
		"Interact with the plugin UI directly at the DOM level (runs inside the " +
		"Obsidian renderer, across the main window and popout windows): query " +
		"elements by CSS selector or visible text, click, type (contenteditable "
		+ "goes through the native editing pipeline — works on the chat input), "
		+ "scroll, hover (REAL mouseMove via Electron input pipeline — CSS "
		+ ":hover applies, e.g. history-row pin appears; popouts fall back to "
		+ "synthetic events), or inject keyboard events (Enter/Escape). " +
		"Returns every match with tag/classes/text/attrs/rect/visibility so you can " +
		"pick an index. Prefer this over OS-level UI automation — selectors " +
		"are the plugin's own class names (.semlink-*). Typical walkthrough: " +
		"ui{action:\"click\",selector:...} then shot to inspect.",
	inputSchema: {
		type: "object",
		properties: {
			action: { type: "string", description: "\"query\" (default: report matches only) | \"click\" | \"type\" | \"scroll\" | \"hover\" | \"key\"." },
			selector: { type: "string", description: "CSS selector. Optional for click/hover when `text` is given; optional for key (defaults to the focused element)." },
			text: { type: "string", description: "Visible-text match (substring, trimmed): clicked/queried element whose textContent contains this. Use alone (no selector) or as a filter on query results." },
			value: { type: "string", description: "Value to set (action=\"type\"): input/textarea/select value or contenteditable text; dispatches input+change like real editing." },
			index: { type: "number", description: "Which visible match to act on (0-based, default 0). query returns all matches; pick the index from its output." },
			doc: { type: "string", description: "Restrict to one window document: \"main\" or \"popout\" — same-named buttons exist in both when a popout is open." },
			to: { type: "string", description: "action=\"scroll\": \"bottom\" | \"top\" (scrolls the matched container to its limit)." },
			dy: { type: "number", description: "action=\"scroll\": relative scroll delta in px (overrides to)." },
			key: { type: "string", description: "action=\"key\": the key to inject, e.g. \"Enter\" | \"Escape\" | \"ArrowDown\". Dispatches keydown+keyup with legacy keyCode." },
			includeHidden: { type: "boolean", description: "query: include zero-rect (hidden/inactive-tab) matches, flagged hidden:true — locate elements inside collapsed or inactive containers." },
		},
		required: [],
	},
};

const RELOAD_TOOL = {
	name: "reload",
	description:
		"Reload the Obsidian app WITHOUT saving (same as the 'Reload app without saving' command). " +
		"Use it after the plugin source was rebuilt to load the new build. " +
		"IMPORTANT: the reload tears down this MCP server ~0.5s after the call — this response " +
		"usually arrives, but the CONNECTION will drop and later calls will fail until the app is " +
		"back. After calling reload, poll GET /health until it responds again, then re-initialize. " +
		"Note: tools newly registered in the rebuilt plugin only appear in your toolset after " +
		"the MCP client reconnects — until then call them via a fresh session or work around " +
		"with the already-exposed tools (e.g. eval).",
	inputSchema: { type: "object", properties: {}, required: [] },
};

const SQL_TOOL = {
	name: "sql",
	description:
		"Run a READ-ONLY SQL query against the index database (SELECT/EXPLAIN "
		+ "only, enforced) with wall-clock ms — ground-truth timing for "
		+ "retrieval tuning (FTS5 MATCH vs LIKE). The chunks_fts virtual table "
		+ "holds tokenized chunk content (MATCH queries, 91k docs).",
	inputSchema: {
		type: "object",
		properties: { query: { type: "string", description: "SELECT/EXPLAIN statement." } },
		required: ["query"],
	},
};

// ── debug 面板五件套（2026-11-18）：worker 环形日志 / 可回滚 SQL 沙箱 /
// run 生命周期 / 队列失败聚合 / 连接状态——生产环境远程取证不再靠改码
// 重建重启的循环。
const LOGS_TOOL = {
	name: "logs",
	description:
		"Dump the DB worker's in-memory error log ring (last 200 entries): "
		+ "RPC op errors with stacks, slow ops (>2s), console.error/warn "
		+ "mirrors, unhandled rejections. Works even when the engine failed "
		+ "to init (init-crash forensics).",
	inputSchema: {
		type: "object",
		properties: { clear: { type: "boolean", description: "Clear the ring after dumping." } },
	},
};

const SQLWRITE_TOOL = {
	name: "sqlwrite",
	description:
		"Run ONE arbitrary SQL statement inside BEGIN...ROLLBACK — all side "
		+ "effects are rolled back, zero residue. SELECT/PRAGMA return rows; "
		+ "writes return changes. Errors carry the failing SQL + first param. "
		+ "Use to reproduce write failures with real payloads or trial "
		+ "candidate SQL without touching real data. txDepth-aware: nested "
		+ "inside an open transaction it becomes a SAVEPOINT.",
	inputSchema: {
		type: "object",
		properties: { sql: { type: "string", description: "Single SQL statement (no ; separators)." } },
		required: ["sql"],
	},
};

const RUNTRACE_TOOL = {
	name: "runtrace",
	description:
		"Last 10 index-run lifecycles: trigger source, start/end times, "
		+ "phase timeline, enqueued/processed/failed counts, crash stack. "
		+ "Distinguishes a live run from a stale progress label at a glance.",
	inputSchema: { type: "object", properties: {} },
};

const QUEUEFAIL_TOOL = {
	name: "queuefailures",
	description:
		"Failed queue rows grouped by error signature: count, first/last "
		+ "seen, sample note path, max retries — failure patterns (e.g. "
		+ "'152 x nested BEGIN') visible in one call.",
	inputSchema: { type: "object", properties: {} },
};

const DBSTATE_TOOL = {
	name: "dbstate",
	description:
		"DB connection state snapshot: txDepth, PRAGMA in_transaction, "
		+ "statement-cache size, vector cache flags, queue row count. "
		+ "For transaction-bookkeeping bugs (nested BEGIN, leaked tx).",
	inputSchema: { type: "object", properties: {} },
};

const EVAL_TOOL = {
	name: "eval",
	description:
		"Evaluate an arbitrary JS expression in the Semlink view's window "
		+ "context and return the JSON result. Bindings: view "
		+ "(SemanticSearchView instance), plugin (SmartVaultPlugin), app "
		+ "(Obsidian App), obsidian (the obsidian module — Menu, Notice…), "
		+ "win/doc (the view's window/document), workspace, vault. Await is "
		+ "supported — write an expression or an async IIFE. The single "
		+ "lever for \"why doesn't X render/behave\": monkey-patch a "
		+ "prototype to capture live instances (e.g. wrap Menu.prototype."
		+ "showAtPosition to inspect the real Menu), read internal state, "
		+ "probe computed styles — replaces the edit-build-instrumentation "
		+ "reload loop. Local-only debug server; it already drives the UI.",
	inputSchema: {
		type: "object",
		properties: { expr: { type: "string", description: "JS expression or async IIFE; the value you want JSON-serialized." } },
		required: ["expr"],
	},
};

const STATS_TOOL = {
	name: "stats",
	description:
		"Report the RAG index stats shown on the settings card: the four stat " +
		"cells (Indexed / Embedded / Skipped / Excluded notes), chunk counts, " +
		"the indexable-note total (card denominator). Also returns the FULL " +
		"progress-modal card (Semlink Index Progress) as plain data — phase, " +
		"processed/total, embedded chunks, failed, skipped, current file, " +
		"active files, avg response, network health, failures/backoff/last " +
		"error, pause state, ETA — plus index queue diagnostics (pending rows " +
		"by action, duplicate pending paths, oldest pending age), the silent " +
		"reconcile trigger state, the whole-vault vectorless-note census and a " +
		"pending-row mtime/content sample. Read this instead of taking " +
		"screenshots when monitoring or debugging indexing.",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", description: "Optional remediation action instead of a plain read: \"save\" (persist the in-memory DB — a full export, slow on large DBs), \"compact\" (VACUUM + save, reclaims ghost pages once; run right after a reload while the DB is at its on-disk size), or \"noteprobe\" (query one note's index state — requires `path`; returns registered/file stat + chunks/active/withVector/maxMtime/skipFlag/stale)." },
			path: { type: "string", description: "Vault-relative note path — required only for op=\"noteprobe\"." },
		},
		required: [],
	},
};

const OPFS_TOOL = {
	name: "opfs",
	description:
		"Monitor the OPFS storage Semlink's SQLite database lives in: " +
		"navigator.storage.estimate() (quota/usage/usageDetails), persisted() " +
		"state, and a recursive walk of the whole OPFS tree read from the MAIN " +
		"thread — independent of the DB worker, so it still works when the " +
		"worker is dead or the index failed to load (use it alongside stats to " +
		"tell 'wiped' from 'unloadable'). Per file: size/lastModified when " +
		"readable; files held open by a sync access handle (the opfs-sahpool " +
		"slot files and the semlink-db fs-shim namespace) report locked:true " +
		"with no size. Per-namespace totals for growth tracking. Note the " +
		"semlink-db/vault.db lastModified = the last durable snapshot moment.",
	inputSchema: {
		type: "object",
		properties: {
			maxDepth: { type: "number", description: "Walk depth cap (default 5, max 10)." },
			maxEntries: { type: "number", description: "Total entry cap across the whole walk (default 300, max 2000)." },
		},
		required: [],
	},
};


const RPCDIAG_TOOL = {
	name: "rpcdiag",
	description:
		"Report main-thread-side worker RPC observability: in-flight RPC " +
		"requests (op name + how long each has been waiting) and the last 40 " +
		"completed RPCs with durations. Reads ONLY main-thread state — it " +
		"never touches the DB worker, so it still answers while the worker " +
		"is stuck. Use this FIRST when indexing appears frozen: the op with " +
		"the largest waitMs is what the worker is blocked on.",
	inputSchema: { type: "object", properties: {}, required: [] },
};

const CHAT_TOOL = {
	name: "chatview",
	description:
		"Read the LIVE state of the sidebar chat view: the status header " +
		"('思考了 N 秒…'), the live thinking preview text, the STREAMING " +
		"answer body (with its length, so repeated calls reveal the " +
		"typewriter growth curve), and the last finalized answer text. " +
		"Use it to observe streaming behavior or to capture what the user " +
		"is currently seeing, without screenshots.",
	inputSchema: { type: "object", properties: {}, required: [] },
};

const RECORD_TOOL = {
	name: "record",
	description:
		"Record as WebM video (product-promo capture). Records ANY Obsidian " +
		"window: target=window index (see the windows[] table in the start " +
		"result — index 0 is usually main, popouts are separate entries). " +
		"crop=view records just the Semlink view region inside that window " +
		"(default, clean promo framing); crop=window records the ENTIRE " +
		"window incl. vault sidebar — use it to show the plugin in " +
		"Obsidian context or to capture a Semlink popout's full frame. " +
		"Occlusion-proof: background throttling is disabled on target+main " +
		"for the capture, the cadence runs on a Worker heartbeat (frames " +
		"keep flowing when the window is hidden), and the target window is " +
		"auto-raised. status reports actualFps (frames/elapsed — a big drop " +
		"means throttling). action=start begins capture (default 20fps, " +
		"VP9 8Mbps quality-latency, max 10 min auto-stop), action=stop " +
		"writes the file to the plugin data dir and returns its absolute " +
		"path + stats + a last-frame PNG thumb; zoom/bitrate are restored " +
		"to their previous values. The real mouse pointer is drawn onto " +
		"every frame (arrow with flight animation + click ripple), so " +
		"viewers see where clicks happen — synthetic ui{click} events " +
		"appear in the video too (ui{doc:\"popout\"} drives popout clicks " +
		"for popout recordings). Drive ui{click/type} DURING the recording " +
		"to demo features, then stop.",
	inputSchema: {
		type: "object",
		properties: {
			action: { type: "string", enum: ["start", "stop", "status"], description: "start/stop/status" },
			target: { type: "number", description: "Window index — see windows[] table in the start result (same ordering as shot)" },
			fps: { type: "number", description: "Capture fps 5-30 (default 20)" },
			crop: { type: "string", enum: ["view", "window"], description: "view = Semlink region only (default); window = entire window incl. vault UI / popout frame" },
			bitrate: { type: "number", description: "VP9 bitrate in bits/s, 1-30M (default 8M). Text-heavy content: keep 6-10M or edges blur." },
			zoom: { type: "number", description: "Page zoom factor during the recording, 0.5-3 (e.g. 1.25). Restored on stop. Sharpens text on non-Retina screens; folds into the same scale channel as DPR." },
		},
	},
};

const MODEL_TOOL = {
	name: "model",
	description:
		"Inspect and manage the ACTIVE CHAT MODEL of the sidebar chat (the " +
		"same model the ask pipeline uses). Default (no op) returns the " +
		"current model (provider, model id, apiFormat, endpoint, context " +
		"window) plus every switchable option grouped by provider. " +
		"op=\"switch\" changes it: pass provider (id or name substring) and " +
		"model (id substring) — persisted immediately. op=\"add\" adds a " +
		"model id to a provider's chat list (contextWindow optional). " +
		"op=\"remove\" deletes a model id from a provider (if it was active, " +
		"the selection falls back to the provider's first model). " +
		"op=\"list\" lists providers and models without the active block. " +
		"Use it to switch providers/models programmatically before running " +
		"ask or streaming walkthroughs (e.g. test a coding-plan endpoint vs " +
		"deepseek).",
	inputSchema: {
		type: "object",
		properties: {
			op: { type: "string", description: "\"get\" (default) | \"switch\" | \"add\" | \"remove\" | \"list\"." },
			provider: { type: "string", description: "Provider id or name substring (required for switch/add/remove)." },
			model: { type: "string", description: "Model id (exact for add; substring match for switch/remove)." },
			contextWindow: { type: "number", description: "Context window in tokens for op=add (default 128000)." },
		},
		required: [],
	},
};

export class DebugMcpServer {
	private server: Server | null = null;
	private _port: number;
	private runAsk: DebugAskRunner;
	private runReload: () => void;
	/** 串行化：一次只跑一个 ask（聊天管线占上下文与 API 配额）。 */
	private busy = false;

	constructor(port: number, runAsk: DebugAskRunner, runReload: () => void, private runJump?: DebugJumpRunner, private runMeasure?: DebugMeasureRunner, private runShot?: DebugShotRunner, private runStats?: DebugStatsRunner, private runUi?: DebugUiRunner, private runOpfs?: DebugOpfsRunner, private runRpcDiag?: () => unknown, private runModel?: DebugModelRunner, private runChatView?: DebugChatViewRunner, private runRecord?: DebugRecordRunner, private runSession?: DebugSessionRunner, private runFixture?: DebugFixtureRunner, private runBrowser?: DebugBrowserRunner, private runSettings?: DebugSettingsRunner, private runShare?: DebugShareRunner, private runSql?: DebugSqlRunner, private runDebug?: DebugDebugRunner, private runEval?: DebugEvalRunner) {
		this._port = port;
		this.runAsk = runAsk;
		this.runReload = runReload;
	}

	updatePort(port: number) {
		this._port = port;
	}

	get port(): number {
		return this._port;
	}

	start(allowPortFallback = true): Promise<void> {
		return new Promise((resolve, reject) => {
			this.server = createServer((req, res) => {
				void this.handleRequest(req, res);
			});
			this.server.on("error", (err: NodeJS.ErrnoException) => {
				if (allowPortFallback && err.code === "EADDRINUSE" && this._port < 65535) {
					console.warn(`[Semlink] debug MCP port ${this._port} in use, trying ${this._port + 1}`);
					this._port++;
					this.server!.listen(this._port, "127.0.0.1");
				} else {
					reject(err instanceof Error ? err : new Error(String(err)));
				}
			});
			this.server.listen(this._port, "127.0.0.1", () => {
				debugLog(`[Semlink] debug MCP listening on http://127.0.0.1:${this._port}/mcp`);
				resolve();
			});
		});
	}

	stop(): Promise<void> {
		return new Promise((resolve) => {
			if (this.server) {
				this.server.close(() => {
					this.server = null;
					resolve();
				});
			} else {
				resolve();
			}
		});
	}

	private async handleRequest(req: IncomingMessage, res: ServerResponse) {
		if (req.method === "OPTIONS") {
			res.writeHead(204);
			res.end();
			return;
		}
		if (req.method === "GET" && req.url === "/health") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ status: "ok", server: "semlink-debug", port: this._port, busy: this.busy }));
			return;
		}
		if (req.method === "POST" && (req.url === "/mcp" || req.url === "/")) {
			try {
				const body = await this.readBody(req);
				const request = JSON.parse(body) as JsonRpcRequest;
				// 通知（无 id，如 notifications/initialized）：规范要求不回正文，202 即可
				if (request.id == null) { res.writeHead(202); res.end(); return; }
				const response = await this.route(request);
				this.send(res, response);
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				this.send(res, { jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${msg}` } }, 400);
			}
			return;
		}
		res.writeHead(404);
		res.end("Not found");
	}

	private async route(request: JsonRpcRequest): Promise<JsonRpcResponse> {
		const { method, params, id } = request;
		try {
			let result: unknown;
			switch (method) {
				case "initialize":
					result = {
						protocolVersion: "2024-11-05",
						capabilities: { tools: { listChanged: false } },
						serverInfo: { name: "semlink-debug", version: "0.1.0" },
					};
					break;
				case "ping":
					result = {};
					break;
				case "tools/list":
					result = { tools: [ASK_TOOL, JUMP_TOOL, MEASURE_TOOL, SHOT_TOOL, RELOAD_TOOL, STATS_TOOL, SQL_TOOL, UI_TOOL, OPFS_TOOL, RPCDIAG_TOOL, MODEL_TOOL, CHAT_TOOL, RECORD_TOOL, SESSION_TOOL, FIXTURE_TOOL, BROWSER_TOOL, SETTINGS_TOOL, SHARE_TOOL, LOGS_TOOL, SQLWRITE_TOOL, RUNTRACE_TOOL, QUEUEFAIL_TOOL, DBSTATE_TOOL, EVAL_TOOL] };
					break;
				case "tools/call": {
					if (!params) {
						result = { jsonrpc: "2.0", id: id ?? null, error: { code: -32602, message: "Missing params" } };
						break;
					}
					if (params.name === "reload") {
						result = this.handleReload();
					} else if (params.name === "jump") {
						const jp = String(params.arguments?.path ?? "");
						const jl = Number(params.arguments?.line ?? 0);
						if (!jp || !(jl > 0)) throw new Error("jump needs path and a positive line");
						result = { content: [{ type: "text", text: JSON.stringify((await this.runJump?.(jp, jl)) ?? { error: "no jump runner" }, null, 2) }] };
					} else if (params.name === "measure") {
							result = { content: [{ type: "text", text: JSON.stringify((await this.runMeasure?.(params.arguments as { popout?: boolean; repro?: boolean; sessionIdx?: number; nav?: number | string; width?: number; height?: number; dock?: boolean; sidebarWidth?: number; scrollPanel?: number; scrollConfig?: number; advClick?: boolean; keyEditClick?: boolean; keyProbeFill?: boolean; keyProbeValue?: string; keyProbeCommit?: boolean; keyKebabClick?: boolean; keySaveClick?: boolean; fmtClick?: boolean; fmtPick?: string; pickProvider?: string; drillClick?: boolean; backClick?: boolean; keyModalProbe?: boolean; keyModalClose?: boolean; variantPick?: string; epClick?: boolean; epPick?: string; addProviderProbe?: boolean; scrollPerf?: boolean; countProbe?: boolean; forcePro?: boolean } | undefined)) ?? { error: "no measure runner" }, null, 2) }] };
					} else if (params.name === "stats") {
							result = { content: [{ type: "text", text: JSON.stringify((await this.runStats?.(params.arguments as { op?: string } | undefined)) ?? { error: "no stats runner" }, null, 2) }] };
						} else if (params.name === "opfs") {
							result = { content: [{ type: "text", text: JSON.stringify((await this.runOpfs?.(params.arguments as { maxDepth?: number; maxEntries?: number } | undefined)) ?? { error: "no opfs runner" }, null, 2) }] };
						} else if (params.name === "rpcdiag") {
						result = { content: [{ type: "text", text: JSON.stringify(this.runRpcDiag?.() ?? { error: "no rpcdiag runner" }, null, 2) }] };
					} else if (params.name === "model") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runModel?.(params.arguments as { op?: string; provider?: string; model?: string; contextWindow?: number } | undefined)) ?? { error: "no model runner" }, null, 2) }] };
					} else if (params.name === "chatview") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runChatView?.()) ?? { error: "no chatview runner" }, null, 2) }] };
					} else if (params.name === "record") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runRecord?.(params.arguments as { action?: string; target?: number; fps?: number; crop?: string; bitrate?: number; zoom?: number } | undefined)) ?? { error: "no record runner" }, null, 2) }] };
					} else if (params.name === "session") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runSession?.(params.arguments as { op?: string; id?: string; index?: number; title?: string } | undefined)) ?? { error: "no session runner" }, null, 2) }] };
					} else if (params.name === "fixture") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runFixture?.(params.arguments)) ?? { error: "no fixture runner" }, null, 2) }] };
					} else if (params.name === "browser") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runBrowser?.(params.arguments as { op?: string; url?: string; width?: number; height?: number; dy?: number; to?: string } | undefined)) ?? { error: "no browser runner" }, null, 2) }] };
					} else if (params.name === "settings") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runSettings?.(params.arguments as { op?: string; patch?: Record<string, unknown> } | undefined)) ?? { error: "no settings runner" }, null, 2) }] };
					} else if (params.name === "share") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runShare?.(params.arguments as { op?: string; sessionId?: string } | undefined)) ?? { error: "no share runner" }, null, 2) }] };
					} else if (params.name === "ui") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runUi?.(params.arguments as { action?: string; selector?: string; text?: string; value?: string; index?: number; doc?: string; to?: string; dy?: number; key?: string; includeHidden?: boolean; timeout?: number; patterns?: string[] } | undefined)) ?? { error: "no ui runner" }, null, 2) }] };
					} else if (params.name === "shot") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runShot?.(params.arguments as { target?: string | number; resize?: { index?: number; width?: number; height?: number; x?: number; y?: number }; zoom?: number } | undefined)) ?? { error: "no shot runner" }, null, 2) }] };
					} else if (params.name === "sql") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runSql?.(String((params.arguments as { query?: string } | undefined)?.query ?? ""))) ?? { error: "no sql runner" }, null, 2) }] };
					} else if (params.name === "logs") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runDebug?.logs(params.arguments as { clear?: boolean } | undefined)) ?? { error: "no debug runner" }, null, 2) }] };
					} else if (params.name === "sqlwrite") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runDebug?.sqlwrite(params.arguments as { sql?: string } | undefined)) ?? { error: "no debug runner" }, null, 2) }] };
					} else if (params.name === "runtrace") {
						result = { content: [{ type: "text", text: JSON.stringify(this.runDebug?.runtrace() ?? { error: "no debug runner" }, null, 2) }] };
					} else if (params.name === "queuefailures") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runDebug?.queuefailures()) ?? { error: "no debug runner" }, null, 2) }] };
					} else if (params.name === "dbstate") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runDebug?.dbstate()) ?? { error: "no debug runner" }, null, 2) }] };
					} else if (params.name === "eval") {
						result = { content: [{ type: "text", text: JSON.stringify((await this.runEval?.(String((params.arguments as { expr?: string } | undefined)?.expr ?? ""))) ?? { error: "no eval runner" }, null, 2) }] };
					} else {
						result = await this.handleAsk(params);
					}
					break;
				}
				default:
					if (id == null) return { jsonrpc: "2.0", id: null, result: {} };
					return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
			}
			return { jsonrpc: "2.0", id: id ?? null, result };
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			return { jsonrpc: "2.0", id: id ?? null, error: { code: -32603, message: `Internal error: ${msg}` } };
		}
	}

	private async handleAsk(params: { name?: string; arguments?: { question?: string; project?: string } }): Promise<unknown> {
		if (params.name !== "ask") throw new Error(`Unknown tool: ${params.name}`);
		const question = (params.arguments?.question ?? "").trim();
		if (!question) throw new Error("Missing question");
		const project = (params.arguments?.project ?? "").trim() || undefined;
		if (this.busy) throw new Error("Another ask is still running — poll /health or retry later");
		this.busy = true;
		try {
			const result = await this.runAsk(question, project);
			return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
		} finally {
			this.busy = false;
		}
	}

	/** 先应答再延迟重载：给响应留出落网时间（reload 会连带杀掉本服务，
	 *  调用方按工具描述改为轮询 /health 等待应用恢复）。 */
	private handleReload(): unknown {
		window.setTimeout(() => {
			debugLog("[Semlink] debug MCP: reloading the app now");
			this.runReload();
		}, 500);
		return {
			content: [{
				type: "text",
				text: "Reload scheduled in ~0.5s (app:reload, without saving). This MCP connection will drop — " +
					"poll GET /health until it responds again, then re-initialize before the next call.",
			}],
		};
	}

	private readBody(req: IncomingMessage): Promise<string> {
		return new Promise((resolve, reject) => {
			let body = "";
			req.on("data", (c) => (body += c));
			req.on("end", () => resolve(body));
			req.on("error", reject);
		});
	}

	private send(res: ServerResponse, payload: JsonRpcResponse, status = 200) {
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(JSON.stringify(payload));
	}
}
