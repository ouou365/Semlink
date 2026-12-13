export function modelEndpoint(base: string, override: string | undefined, fallback: string): string {
	const root = base.trim().replace(/\/+$/, "");
	const path = override?.trim();
	if (path === "/") return root;
	if (path) return root + (path.startsWith("/") ? path : "/" + path);
	return root + (/\/v1$/i.test(root) ? fallback.replace(/^\/v1\//, "/") : fallback);
}

export function modelsUrl(base: string): string {
	const root = base.replace(/\/+$/, "");
	const consoleRoot = root.replace(/^(https:\/\/opencode\.ai\/inference(?:\/go)?)\/openai(?:\/v1)?$/, "$1");
	return consoleRoot + (/\/v\d+$/.test(consoleRoot) ? "/models" : "/v1/models");
}

export function goHeaders(url: string, session?: string): Record<string, string> {
	if (!url.startsWith("https://opencode.ai/inference/go/openai/v1/chat/")) return {};
	return { "User-Agent": "Semlink/Obsidian", "x-opencode-session": session || crypto.randomUUID() };
}
