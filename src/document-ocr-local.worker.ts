import { PaddleOCR } from "@paddleocr/paddleocr-js";
import * as cvModule from "@techstark/opencv-js";
import type { OpenCv } from "@techstark/opencv-js";
import { env, InferenceSession, Tensor } from "onnxruntime-web";
import type { PdfLayoutCategory, PdfLayoutRegion, PdfOcrPass } from "./document-converter";

export type LocalOcrRequest =
	| { id: number; assets: ArrayBuffer[] }
	| { id: number; image: string; pass: PdfOcrPass; count: number };
export type LocalOcrReply = { id: number; regions?: PdfLayoutRegion[]; error?: string };

const scope = self as unknown as {
	onmessage: (event: MessageEvent<LocalOcrRequest>) => void;
	postMessage: (reply: LocalOcrReply) => void;
};
const labels: PdfLayoutCategory[] = [
	"Section-header", "Picture", "Text", "Page-footer", "Text", "Text", "Caption", "Formula",
	"Table", "Caption", "Text", "Title", "Footnote", "Page-header", "Text", "Page-footer",
	"Picture", "Caption", "Picture", "Text", "Picture", "Picture", "Text",
];
let layout: InferenceSession;
let ocr: Awaited<ReturnType<typeof PaddleOCR.create>>;
let cv: OpenCv;

async function initialize([wasm, detection, recognition, layoutModel]: ArrayBuffer[]): Promise<void> {
	env.wasm.wasmBinary = wasm;
	env.wasm.numThreads = 1;
	const base = "https://semlink.invalid/local-ocr/";
	const models = new Map([[base + "det", detection], [base + "rec", recognition]]);
	layout = await InferenceSession.create(layoutModel, { executionProviders: ["wasm"] });
	ocr = await PaddleOCR.create({
		textDetectionModelName: "PP-OCRv6_small_det",
		textDetectionModelAsset: { url: base + "det" },
		textRecognitionModelName: "PP-OCRv6_small_rec",
		textRecognitionModelAsset: { url: base + "rec" },
		fetch: input => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const asset = models.get(url);
			return Promise.resolve(new Response(asset, { status: asset ? 200 : 404 }));
		},
		ortOptions: { backend: "wasm", numThreads: 1, proxy: false },
	});
	// PaddleOCR.js accepts a Mat directly. Its Blob adapter uses the DOM.
	const module = cvModule as OpenCv & { default?: OpenCv | Promise<OpenCv> };
	const source = module.default ?? module;
	cv = source instanceof Promise ? await source : source;
}

async function detectLayout(blob: Blob): Promise<PdfLayoutRegion[]> {
	const image = await createImageBitmap(blob);
	const size = 480;
	const width = image.width, height = image.height;
	const canvas = new OffscreenCanvas(size, size);
	const ctx = canvas.getContext("2d");
	if (!ctx) {
		image.close();
		throw new Error("Local OCR could not initialize a canvas.");
	}
	ctx.drawImage(image, 0, 0, size, size);
	image.close();
	const { data } = ctx.getImageData(0, 0, size, size);
	const plane = size * size;
	const normalized = new Float32Array(3 * plane);
	const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
	for (let channel = 0; channel < 3; channel++) {
		for (let i = 0; i < plane; i++) normalized[channel * plane + i] = (data[i * 4 + channel] / 255 - mean[channel]) / std[channel];
	}
	const outputs = Object.values(await layout.run({
		image: new Tensor("float32", normalized, [1, 3, size, size]),
		scale_factor: new Tensor("float32", Float32Array.of(size / height, size / width), [1, 2]),
	}));
	const boxes = outputs.find(output => output.dims.at(-1) === 6);
	const count = outputs.find(output => output !== boxes);
	if (!boxes || !count) throw new Error("Local OCR received an invalid layout result.");
	const dataRows = boxes.data;
	const limit = (coordinate: number) => Math.min(1000, Math.max(0, coordinate));
	const regions: Extract<PdfLayoutRegion, { bbox: unknown }>[] = [];
	for (let index = 0; index < Number(count.data[0]); index++) {
		const offset = index * 6;
		const category = labels[Number(dataRows[offset])];
		const score = Number(dataRows[offset + 1]);
		if (!category || score < 0.3) continue;
		const left = limit(Number(dataRows[offset + 2]) * 1000 / width);
		const top = limit(Number(dataRows[offset + 3]) * 1000 / height);
		const right = limit(Number(dataRows[offset + 4]) * 1000 / width);
		const bottom = limit(Number(dataRows[offset + 5]) * 1000 / height);
		if (right > left && bottom > top) regions.push({ category, bbox: [left, top, right, bottom], confidence: score });
	}
	return regions.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
}

async function predict(input: string, pass: PdfOcrPass, count: number): Promise<PdfLayoutRegion[]> {
	if (!input.startsWith("data:image/")) throw new Error("Local OCR requires a local page image.");
	const header = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(input);
	if (!header) throw new Error("Invalid local OCR image format.");
	const bytes = atob(input.slice(header[0].length));
	const buffer = new Uint8Array(bytes.length);
	for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
	const blob = new Blob([buffer], { type: header[1] });
	if (pass === "pictures") return detectLayout(blob);
	const bitmap = await createImageBitmap(blob);
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	try {
		if (!ctx) throw new Error("Local OCR could not initialize a text canvas.");
		ctx.drawImage(bitmap, 0, 0);
	} finally { bitmap.close(); }
	const mat = cv.matFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
	const items = await ocr.predict(mat).then(([result]) => result.items).finally(() => { mat.delete(); });
	if (pass === "cells") {
		const cells = Array.from({length: count}, () => [] as string[]);
		for (const { text, poly } of items) {
			const x = poly.reduce((sum, point) => sum + point[0], 0) / poly.length;
			const y = poly.reduce((sum, point) => sum + point[1], 0) / poly.length;
			const column = Math.floor(x / 500);
			const cell = cells[Math.floor(y / 94) * 2 + column];
			if (!cell || x % 500 < 54) continue;
			cell.push(text);
		}
		return cells.map((lines, index) => ({ category: "CellText", index: index + 1, text: lines.join("\n") }));
	}
	const regions: PdfLayoutRegion[] = [];
	for (const item of items) {
		const top = Math.min(...item.poly.map(point => point[1])) * 1000 / canvas.height;
		const marker = /^SEMLINK[\s_-]*FIGURE[\s:_-]*(\d+)$/i.exec(item.text.trim());
		const index = Number(marker?.[1]);
		if (marker && index > 0 && index <= count) {
			regions.push({ category: "PictureReference", index, top });
		} else {
			const centerX = item.poly.reduce((sum, point) => sum + point[0], 0) * 1000 / (item.poly.length * canvas.width);
			const xs = item.poly.map(point => point[0] * 1000 / canvas.width);
			const bottom = Math.max(...item.poly.map(point => point[1])) * 1000 / canvas.height;
			regions.push({ category: "Text", text: item.text, top, centerX,
				lineBox: [Math.min(...xs), top, Math.max(...xs), bottom] });
		}
	}

	return regions;
}

let pending = Promise.resolve();
scope.onmessage = (event) => {
	const request = event.data;
	pending = pending.then(async () => {
		try {
			if ("assets" in request) {
				await initialize(request.assets);
				scope.postMessage({ id: request.id });
			} else {
				const regions = await predict(request.image, request.pass, request.count);
				scope.postMessage({ id: request.id, regions });
			}
		} catch (error) {
			scope.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
		}
	});
};
