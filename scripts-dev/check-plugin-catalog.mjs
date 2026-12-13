import { build } from "esbuild";
import assert from "node:assert/strict";
const output = await build({
	stdin: { contents: 'export * from "./src/model-endpoints"; export * from "./src/provider-display"; export * from "./src/plugin-catalog"; export * from "./src/collected-models"', resolveDir: process.cwd() },
	write:false, platform:"node", format:"esm", bundle:true,
});
const { modelEndpoint, modelsUrl, goHeaders, SERIES_FOLDER, collectedModels, presets, missingModels, syncCatalogModels, serviceAddress } = await import("data:text/javascript;base64," + Buffer.from(output.outputFiles[0].contents).toString("base64"));
const chat = presets([], false);
const embed = presets([], true);
for (const entries of [chat,embed]) {
	assert(entries.length);
	for (const entry of entries) {
		assert(entry.models.length);
		assert.equal(entry.models.length,new Set(entry.models.map(m => m.id)).size);
		const endpoint = modelEndpoint(entry.baseUrl, entry.wirePath ?? entry.embedPath, "/invalid");
		for (const m of entry.models) {
			assert(collectedModels.some(r => r.endpoint === endpoint && r.id === m.id));
		}
	}
}
const entry = chat.find(e => e.name === "OpenAI");
const p = {name:entry.name,apiBase:entry.baseUrl,apiFormat:entry.apiFormat,apiKey:"test",models:[{id:entry.models[0].id,contextWindow:42,enabled:false},{id:"my-custom"}]};
const before = JSON.stringify(p);
assert.equal(missingModels({...p,apiBase:"https://custom.invalid"},entry).length,0);
const additions = missingModels(p,entry);
assert.equal(JSON.stringify(p),before);
assert.equal(additions.length,entry.models.length-1);
assert(additions.every(m => m.enabled === false));
p.models.push(...additions);
assert.equal(missingModels(p,entry).length,0);
console.log({chat:chat.flatMap(e=>e.models).length, embeddings:embed.flatMap(e=>e.models).length, total:collectedModels.length});
for (const entry of [...chat, ...embed]) {
	const endpoint = modelEndpoint(entry.baseUrl, entry.wirePath ?? entry.embedPath, "/invalid");
	const address = serviceAddress(endpoint);
	assert.equal(new URL(address).origin, new URL(endpoint).origin);
	assert(!/\/(messages|chat\/completions|embeddings)$/.test(address));
}
for (const name of ["Z.AI", "Z.AI CN"]) {
	const address = n => serviceAddress(chat.find(e => e.name === n).baseUrl);
	assert.notEqual(address(name), address(name.replace("Z.AI", "Z.AI Coding")));
}

const saved = JSON.parse(before);
const original = structuredClone(saved.models);
saved.excludedCatalogModels = [entry.models[1].id];
assert(syncCatalogModels([saved], chat));
assert.deepEqual(saved.models.slice(0, original.length), original);
assert(saved.models.slice(original.length).every(m => m.enabled === false));
assert(!saved.models.some(m => m.id === saved.excludedCatalogModels[0]));
assert(!syncCatalogModels([saved], chat));
assert(!syncCatalogModels([{...saved, models: [], apiBase: "https://custom.invalid"}], chat));

for (const name of ["OpenCode", "OpenCode Go"]) {
	assert.equal(SERIES_FOLDER[name], "OpenCode");
	const root = "https://opencode.ai/inference" + (name.endsWith(" Go") ? "/go" : "");
	const e = chat.find(x => x.name === name);
	assert.equal(modelsUrl(e.baseUrl), root + "/v1/models");
	const url = modelEndpoint(e.baseUrl, e.wirePath, "/v1/chat/completions");
	assert.equal(url, root + "/openai/v1/chat/completions");
	assert.equal(goHeaders(url, "session")["x-opencode-session"], name.endsWith(" Go") ? "session" : undefined);
}
assert(embed.some(e => e.name === "OpenCode Go"));
assert.equal(modelEndpoint("https://example.org/v1/", undefined, "/v1/embeddings"), "https://example.org/v1/embeddings");
assert.equal(modelEndpoint("https://example.org/", "/", "/v1/messages"), "https://example.org");
