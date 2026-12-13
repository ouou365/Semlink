import { requestUrl } from "obsidian";
import type { SmartVaultSettings } from "./types";

/** requestUrl has no timeout of its own (same trap as embedding-client). */
const SEARCH_TIMEOUT_MS = 20_000;
/** Per-result summary clip — the API's long summary runs 600-800 chars;
 *  300 keeps the default 8-result page inside the chat tool-result cap. */
const SUMMARY_CLIP = 300;
/** Per-result body clip (need_content=true). Bodies can be huge. */
const CONTENT_CLIP = 900;

export interface WebSearchDeps {
	/** Live settings (called per request — provider edits apply instantly). */
	getSettings: () => SmartVaultSettings;
}

interface DeepSeekSearchResult {
	rerank_score?: number;
	title?: string;
	url?: string;
	snippet?: string;
	summary?: string;
	content?: string;
	site_name?: string | null;
	date?: string | null;
	authority?: number;
}

export const SEARCH_PROVIDERS = {
	Tavily: "https://api.tavily.com/search",
	Perplexity: "https://api.perplexity.ai/search",
	"Brave Search": "https://api.search.brave.com/res/v1/web/search",
	Exa: "https://api.exa.ai/search",
	SerpApi: "https://serpapi.com/search.json",
	"You.com": "https://ydc-index.io/v1/search",
	DeepSeek: "https://api.deepseek.com/v1/tools/search",
};
export type SearchProvider = keyof typeof SEARCH_PROVIDERS;
export const searchProviders = Object.keys(SEARCH_PROVIDERS) as SearchProvider[];

export class WebSearchService {
	constructor(private deps: WebSearchDeps) {}

	key(name: SearchProvider): string {
		const settings = this.deps.getSettings();
		const explicit = settings.webSearchProviders?.[name]?.apiKey?.trim();
		if (explicit || name !== "DeepSeek") return explicit || "";
		return settings.providers?.find(p => /^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(p.apiBase) && p.apiKey?.trim())?.apiKey.trim() || "";
	}

	enabled(name: SearchProvider): boolean {
		return this.deps.getSettings().webSearchProviders?.[name]?.enabled ?? (name === "DeepSeek" && !!this.key(name));
	}

	activeProviders(): SearchProvider[] {
		return searchProviders.filter(name => this.enabled(name) && this.key(name));
	}

	available(): boolean { return this.activeProviders().length > 0; }

	async search(query: string, count = 8, oriQuestion?: string | null, needContent = false, requested?: string, cite?: (url: string) => number | null): Promise<string> {
		const active = this.activeProviders();
		const name = requested ? active.find(item => item.toLowerCase() === requested.toLowerCase()) : active[0];
		if (!name) return "Error: select an enabled search provider with a key in Settings → Connections.";
		return this.runSearch(name, this.key(name), query, count, oriQuestion, needContent, cite);
	}

	async testKey(name: SearchProvider, key: string) {
		const result = await this.runSearch(name, key, "Obsidian", 1);
		return { ok: !result.startsWith("Error:"), message: result.startsWith("Error:") ? result : "" };
	}

	private async runSearch(name: SearchProvider, key: string, query: string, count: number, oriQuestion?: string | null, needContent = false, cite?: (url: string) => number | null): Promise<string> {
		const q = query.trim();
		if (!q) return "Error: missing query";
		const clippedQuery = name === "DeepSeek" ? Array.from(q).slice(0,128).join("") : q;
		const n = Math.min(10, Math.max(1, Math.floor(Number(count) || 8)));
		const body: Record<string, unknown> = { query: clippedQuery, count: n, need_content: needContent };
		if (oriQuestion && oriQuestion.trim()) {
			const oq = oriQuestion.trim();
			body.ori_question = oq.length > 128 ? Array.from(oq).slice(0, 128).join("") : oq;
		}

		let url = SEARCH_PROVIDERS[name];
		const headers: Record<string,string> = {};
		let payload: Record<string,unknown> | undefined;
		switch (name) {
			case "DeepSeek":
				payload = body;
				break;
			case "Tavily":
			case "Perplexity":
				payload = {query: q, max_results: n};
				break;
			case "Brave Search":
				url += "?" + new URLSearchParams({q, count: String(n), text_decorations: "false"}).toString();
				headers["X-Subscription-Token"] = key;
				break;
			case "SerpApi":
				url += "?" + new URLSearchParams({engine: "google", q, num: String(n), api_key: key}).toString();
				break;
			case "Exa":
				headers["x-api-key"] = key;
				payload = {query: q, numResults: n, contents: {highlights: true}};
				break;
			case "You.com":
				headers["X-API-Key"] = key;
				payload = {query: q, count: n};
				break;
		}
		if (name === "DeepSeek" || name === "Perplexity" || name === "Tavily") headers.Authorization = "Bearer " + key;
		let timer: number | undefined;
		let results: DeepSeekSearchResult[];
		try {
			const request = requestUrl({url, method: payload ? "POST" : "GET", headers,
				contentType: payload ? "application/json" : undefined, body: payload ? JSON.stringify(payload) : undefined, throw: false});
			const response = await Promise.race([request, new Promise<never>((_, reject) => {
				timer = window.setTimeout(() => reject(new Error("timeout")), SEARCH_TIMEOUT_MS);
			})]);
			if (response.status !== 200) return `Error: ${name} search returned HTTP ${response.status}`;
			const data = response.json as {
				error?: unknown;
				web?: { results?: unknown };
				organic_results?: unknown;
				results?: { web?: unknown } | DeepSeekSearchResult[];
			};
			if (data.error) return `Error: ${name} rejected the search`;
			const rows = name === "Brave Search" ? data.web?.results : name === "SerpApi" ? data.organic_results :
				name === "You.com" && !Array.isArray(data.results) ? data.results?.web : data.results;
			if (rows != null && !Array.isArray(rows)) return `Error: ${name} returned an unexpected response`;
			results = (rows ?? []).slice(0,n).map((row: DeepSeekSearchResult & { link?: string; description?: string; highlights?: string[]; snippets?: string[] }) => ({
				...row, url: row.url || row.link,
				snippet: row.snippet || row.description || row.content || (row.highlights || row.snippets || []).join(" "),
			}));
		} catch {
			return `Error: ${name} search failed or timed out`;
		} finally { window.clearTimeout(timer); }
		if (results.length === 0) return `Web search "${clippedQuery}" — no results.`;

		const clip = (s: string, max: number): string => {
			const chars = Array.from(s);
			return chars.length > max ? chars.slice(0, max).join("") + "…" : s;
		};
		const lines: string[] = [`Web search "${clippedQuery}" — ${results.length} results:`];
		results.forEach((r, i) => {
			let number: number | null = i + 1;
			if (cite) {
				try {
					const url = new URL(r.url ?? "");
					if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
					number = cite(url.href);
				} catch { return; }
			}
			const date = r.date ? ` · ${r.date.slice(0, 10)}` : "";
			const site = r.site_name ? ` · ${r.site_name}` : "";
			const auth = typeof r.authority === "number" && r.authority >= 0 ? ` · authority ${r.authority}/4` : "";
			lines.push(`[${number ?? i + 1}] ${clip(r.title || "(untitled)", 120)}${site}${date}${auth}`);
			if (r.url) lines.push(`    ${r.url}`);
			const bodyText = (needContent && r.content ? r.content : r.summary || r.snippet || "").trim();
			if (bodyText) lines.push(`    ${clip(bodyText, needContent && r.content ? CONTENT_CLIP : SUMMARY_CLIP)}`);
		});
		return lines.join("\n");
	}
}
