import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
	stdin: { contents: `
		export { runDocumentQueue } from "./src/document-queue";
		export { documentOcrWaiter } from "./src/document-output";
		export { readDocumentOptions, maxParallelFiles } from "./src/document-options";
	`, resolveDir: process.cwd() },
	bundle: true, platform: "node", format: "cjs", write: false,
	external: ["obsidian", "./chat-client", "./i18n", "./model-endpoints"],
});
let now = 0;
const timers = [];
const module = {};
new Function("module", "require", "performance", "window", outputFiles[0].text)(
	module, () => ({ FuzzySuggestModal: class {} }), { now: () => now },
	{ setTimeout: (fn, ms) => timers.push({ fn, due: now + ms }) },
);
const { runDocumentQueue, documentOcrWaiter, readDocumentOptions, maxParallelFiles } = module.exports;
const tick = () => new Promise(resolve => setImmediate(resolve));
assert.equal(readDocumentOptions().parallelFiles, 2);
assert.equal(maxParallelFiles(false), 3);
assert.equal(maxParallelFiles(true), 10);
assert.equal(readDocumentOptions({ parallelFiles: 99 }).parallelFiles, 10);

const controller = new AbortController();
const pending = [1];
const finish = new Map();
const batch = runDocumentQueue(pending, 2, controller.signal, id =>
	new Promise(resolve => finish.set(id, resolve)));
pending.push(2, 3, 4);
batch.fill();
assert.deepEqual([...finish.keys()], [1, 2]);
finish.get(2)();
await tick();
assert.deepEqual([...finish.keys()], [1, 2, 3]);
finish.get(3)();
await tick();
finish.get(4)();
finish.get(1)();
await batch.done;
assert.deepEqual(pending, []);

const stopped = [1, 2, 3];
const abort = new AbortController();
const running = runDocumentQueue(stopped, 2, abort.signal, () =>
	new Promise((_, reject) => abort.signal.addEventListener("abort", reject)));
abort.abort();
await running.done;
assert.deepEqual(stopped, [1, 2, 3]);

// Ten parallel files with multiple page requests, sharing a single rolling limit.
const starts = [];
const wait = documentOcrWaiter(readDocumentOptions({ ocrRequestsPerMinute: 18 }), () => true);
const queuedFiles = Array.from({ length: 10 }, (_, i) => i);
const files = runDocumentQueue(queuedFiles, maxParallelFiles(true), controller.signal, async () => {
	await Promise.all(Array.from({ length: 10 }, async () => {
		await wait(async () => {}, controller.signal);
		starts.push(now);
	}));
});
await tick();
assert.equal(starts.length, 18);
for (const count of [36, 54, 72, 90, 100]) {
	now += 60000;
	for (const timer of timers.splice(0)) {
		assert.equal(timer.due, now);
		timer.fn();
	}
	await tick();
	assert.equal(starts.length, count);
}
await files.done;
console.log("Queue, cancellation and shared OCR rate checks passed.");
