// Keep catalog keys stable for saved credentials, logos and route lookups.
const labels = new Map([
	["SpaceXAI", "xAI"],
	["Qwen", "Alibaba Cloud"],
	["Qwen CN", "Alibaba Cloud CN"],
	["Qwen Token Plan", "Alibaba Cloud Token Plan"],
]);

export function providerLabel(name: string): string {
	return labels.get(name) ?? name;
}

const brands = [
	"OpenAI", "Google", "Anthropic", "OpenRouter", "Meta", "xAI",
	"OpenCode", "Perplexity", "Cohere", "DeepSeek", "Alibaba Cloud", "Mistral",
	"Together AI", "Fireworks AI", "Moonshot", "MiniMax", "Z.AI", "Groq",
	"Xiaomi", "Siliconflow", "Baidu", "Volcengine", "iFlytek",
];

export function providerRank(name: string): number {
	const index = brands.indexOf(providerLabel(name));
	return index < 0 ? brands.length : index;
}

export const SERIES_FOLDER: Record<string, string> = {
	"OpenCode": "OpenCode",
	"OpenCode Go": "OpenCode",
	"iFlytek": "iFlytek",
	"iFlytek Anthropic": "iFlytek",
	"iFlytek Spark": "iFlytek",
	"MiniMax": "MiniMax",
	"MiniMax CN": "MiniMax",
	"Z.AI": "Z.AI",
	"Z.AI CN": "Z.AI",
	"Z.AI Coding": "Z.AI",
	"Z.AI Coding CN": "Z.AI",
	"Moonshot": "Moonshot",
	"Moonshot CN": "Moonshot",
	"Kimi For Coding": "Moonshot",
	"Qwen": "Qwen",
	"Qwen CN": "Qwen",
	"Qwen Token Plan": "Qwen",
	"Xiaomi": "Xiaomi",
	"Xiaomi Token Plan AMS": "Xiaomi",
	"Xiaomi Token Plan CN": "Xiaomi",
	"Xiaomi Token Plan SGP": "Xiaomi",
};

export function providerGroupRank(name: string): number {
	return providerRank(SERIES_FOLDER[name] ?? name);
}

export function compareProviders(a: { name: string }, b: { name: string }): number {
	return providerGroupRank(a.name) - providerGroupRank(b.name) || providerRank(a.name) - providerRank(b.name);
}
