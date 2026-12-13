import { normalizePath, requestUrl, type Vault } from "obsidian";
import workerSource from "semlink:local-ocr-worker";
import type { PdfLayoutRegion, PdfOcrPass } from "./document-converter";
import type { LocalOcrReply, LocalOcrRequest } from "./document-ocr-local.worker";

const paddleAssets = "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/";
const assets = [
	["ort-wasm-simd-threaded.wasm", "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm", "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d"],
	["PP-OCRv6_small_det_onnx_infer.tar", paddleAssets + "PP-OCRv6_small_det_onnx_infer.tar", "d218f6fbf0f1c23d2161bd6ac7f5eaa6104fa89955c09290497e31008e2618e4"],
	["PP-OCRv6_small_rec_onnx_infer.tar", paddleAssets + "PP-OCRv6_small_rec_onnx_infer.tar", "d267ab077a44a0eedb1ea8f8c542d263f211de8e9d7a029bf9fcfff7e5a88fb1"],
	["pp_doclayout_s.onnx", "https://huggingface.co/stefanj0/PP-DocLayout-S-ONNX/resolve/main/pp_doclayout_s.onnx", "33688dbee1c23e34b81777e97cb428eb40f24b242c02b5f623484959e830aec8"],
] as const;
type LocalOcrCommand = { assets: ArrayBuffer[] } | { image: string; pass: PdfOcrPass; count: number };

async function matchesHash(data: ArrayBuffer, expected: string): Promise<boolean> {
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
	return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") === expected;
}

async function loadAssets(vault: Vault, signal: AbortSignal): Promise<ArrayBuffer[]> {
	const dir = normalizePath(`${vault.configDir}/plugins/semlink/data/local-ocr-v1`);
	for (const path of [dir.slice(0, dir.lastIndexOf("/")), dir]) {
		if (!await vault.adapter.exists(path)) {
			try { await vault.adapter.mkdir(path); }
			catch (error) { if (!await vault.adapter.exists(path)) throw error; }
		}
	}
	const results: ArrayBuffer[] = [];
	for (const [name, url, hash] of assets) {
		signal.throwIfAborted();
		const path = `${dir}/${name}`;
		const cached = await vault.adapter.readBinary(path).catch(() => undefined);
		if (cached && await matchesHash(cached, hash)) {
			results.push(cached);
			continue;
		}
		let data: ArrayBuffer;
		try {
			let response = await requestUrl({ url, throw: false }).catch(() => undefined);
			if (response?.status !== 200 && name === "pp_doclayout_s.onnx") {
				response = await requestUrl({ url: url.replace("https://huggingface.co/", "https://hf-mirror.com/"), throw: false });
			}
			if (!response) throw new Error("network request failed");
			if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
			data = response.arrayBuffer;
			if (!await matchesHash(data, hash)) throw new Error("SHA-256 mismatch");
		} catch (error) {
			throw new Error(`Local OCR could not download ${name}: ${error instanceof Error ? error.message : String(error)}`);
		}
		signal.throwIfAborted();
		await vault.adapter.writeBinary(path, data);
		results.push(data);
	}
	return results;
}

function createOcrWorker(vault: Vault, signal: AbortSignal, ownerWindow: Window & typeof globalThis) {
	let worker: Worker | undefined;
	let nextId = 0;
	let closed = false;
	let ready: Promise<void> | undefined;
	const pending = new Map<number, { resolve: (regions: PdfLayoutRegion[]) => void; reject: (error: unknown) => void }>();
	const stopWorker = (error: unknown): void => {
		worker?.terminate();
		worker = undefined;
		for (const { reject } of pending.values()) reject(error instanceof Error ? error : new Error(String(error)));
		pending.clear();
	};
	const close = (): void => {
		closed = true;
		signal.removeEventListener("abort", close);
		stopWorker(signal.reason ?? new Error("Local OCR stopped."));
	};
	signal.addEventListener("abort", close, { once: true });
	const call = (command: LocalOcrCommand, transfer: ArrayBuffer[] = []): Promise<PdfLayoutRegion[]> => {
		signal.throwIfAborted();
		const thread = worker;
		if (!thread || closed) return Promise.reject(new Error("Local OCR worker is unavailable."));
		return new Promise((resolve, reject) => {
			const id = ++nextId;
			pending.set(id, { resolve, reject });
			try {
				const request: LocalOcrRequest = { id, ...command };
				thread.postMessage(request, transfer);
			} catch (error) {
				pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	};
	const prepare = (): Promise<void> => ready ??= (async () => {
		if (!ownerWindow.Worker || !ownerWindow.OffscreenCanvas || !ownerWindow.createImageBitmap) {
			throw new Error("Local OCR needs an Obsidian version with Web Workers and OffscreenCanvas.");
		}
		const models = await loadAssets(vault, signal);
		signal.throwIfAborted();
		if (closed) throw new Error("Local OCR stopped.");
		const script = ownerWindow.URL.createObjectURL(new ownerWindow.Blob([workerSource], { type: "text/javascript" }));
		try { worker = new ownerWindow.Worker(script); }
		finally { ownerWindow.URL.revokeObjectURL(script); }
		worker.onmessage = (event: MessageEvent<LocalOcrReply>) => {
			const { id, regions, error } = event.data;
			const request = pending.get(id);
			if (!request) return;
			pending.delete(id);
			if (error) request.reject(new Error(error));
			else request.resolve(regions ?? []);
		};
		worker.onerror = event => stopWorker(new Error(event.message || "Local OCR worker failed."));
		await call({ assets: models }, models);
	})().catch(error => {
		stopWorker(error);
		ready = undefined;
		throw error;
	});
	return {
		prepare,
		recognize: async (image: string, pass: PdfOcrPass, count = 0) => {
			await prepare();
			return call({ image, pass, count });
		},
		close,
	};
}

// Keep one worker for small jobs. Additional workers start only when there
// are concurrent requests, after the first worker has cached the models.
export function createLocalDocumentOcr(vault: Vault, signal: AbortSignal, ownerWindow: Window & typeof globalThis) {
	const concurrency = Math.max(1, Math.min(3, Math.floor((ownerWindow.navigator.hardwareConcurrency || 2) / 2)));
	const slots = Array.from({ length: concurrency }, () => ({
		client: createOcrWorker(vault, signal, ownerWindow), load: 0,
	}));
	return {
		concurrency,
		prepare: slots[0].client.prepare,
		recognize: async (image: string, pass: PdfOcrPass, count = 0) => {
			const slot = slots.reduce((a, b) => a.load <= b.load ? a : b);
			slot.load++;
			try {
				return await slot.client.recognize(image, pass, count);
			} finally { slot.load--; }
		},
		close: () => slots.forEach(slot => slot.client.close()),
	};
}
