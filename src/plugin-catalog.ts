import type { CatalogEntry } from "./settings-models";
import type { ModelProvider } from "./types";
import { collectedModels, type CollectedModel } from "./collected-models";

export function routeName(row: CollectedModel): string {
	if (row.provider !== "iFlytek") return row.provider;
	if (row.endpoint.endsWith("/messages")) return "iFlytek Anthropic";
	if (row.endpoint.startsWith("https://spark-api-open.")) return "iFlytek Spark";
	return row.provider;
}

// Only expose wire formats implemented by the two request clients.
export function presets(legacy: CatalogEntry[], embedding: boolean): CatalogEntry[] {
	const entries = new Map<string, CatalogEntry>();
	for (const row of collectedModels) {
		const { endpoint, id, contextWindow, priceIn, priceOut } = row;
		const suffix = embedding ? "/embeddings" : endpoint.endsWith("/messages") ? "/messages" : "/chat/completions";
		if (!endpoint.startsWith("https://") || !endpoint.endsWith(suffix) || endpoint.includes("{")) continue;
		// Perplexity chat uses /orchestrator, embeddings use the API root.
		const name = embedding && row.provider === "Perplexity" ? "Perplexity Embeddings" : routeName(row);
		let entry = entries.get(name);
		if (!entry) {
			const baseUrl = endpoint.slice(0, -suffix.length).replace(/\/v1$/, "");
			const path = endpoint.slice(baseUrl.length);
			entry = {
				name, baseUrl, models: [],
				keysUrl: legacy.find(e => e.name === name)?.keysUrl,
				apiFormat: suffix === "/messages" ? "anthropic" : "openai",
				...(embedding ? { embedPath: path } : { wirePath: path }),
			};
			entries.set(name, entry);
		}
		if (entry.baseUrl + (entry.embedPath ?? entry.wirePath ?? "") !== endpoint) throw new Error("Conflicting routes: " + name);
		if (!entry.models.some(m => m.id === id)) {
			entry.models.push({ id, contextWindow, priceIn, priceOut, kind: embedding ? "embedding" : "chat" });
		}
	}
	const result = legacy.map(old => entries.get(old.name) ?? old);
	return result.concat([...entries.values()].filter(e => !legacy.some(old => old.name === e.name)));
}

export function missingModels(provider: ModelProvider, entry: CatalogEntry) {
	if (provider.name !== entry.name || provider.apiFormat !== entry.apiFormat) return [];
	const base = provider.apiBase.trim().replace(/\/+$/, "");
	const path = provider.wirePath || (base.endsWith("/v1") ? "" : "/v1") +
		(provider.apiFormat === "anthropic" ? "/messages" : "/chat/completions");
	if (base + (path === "/" ? "" : path) !== entry.baseUrl + entry.wirePath) return [];
	const ids = new Set(provider.models.map(m => m.id.toLowerCase()));
	for (const id of provider.excludedCatalogModels ?? []) ids.add(id.toLowerCase());
	return entry.models.filter(m => !ids.has(m.id.toLowerCase())).map(m => ({ ...m, enabled: false }));
}

// Display only. Custom gateway prefixes must not be inferred from the hostname.
export function serviceAddress(endpoint: string): string {
	try {
		const url = new URL(endpoint);
		if (!/^https?:$/.test(url.protocol)) return endpoint;
		if (url.hostname === "opencode.ai" && url.pathname.startsWith("/inference/go/")) return url.origin + "/inference/go/";
		if (url.pathname.startsWith("/api/coding/")) return url.origin + "/api/coding/";
		if (url.hostname === "maas-api.cn-huabei-1.xf-yun.com" && url.pathname.startsWith("/anthropic/")) {
			return url.origin + "/anthropic/";
		}
		return url.origin + "/";
	} catch {
		return endpoint;
	}
}

export function syncCatalogModels(providers: ModelProvider[], catalog: CatalogEntry[]): boolean {
	let changed = false;
	for (const provider of providers) {
		const entry = catalog.find(e => e.name === provider.name);
		if (!entry) continue;
		const additions = missingModels(provider, entry);
		if (!additions.length) continue;
		provider.models.push(...additions);
		changed = true;
	}
	return changed;
}
