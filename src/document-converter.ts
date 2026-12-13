import { renderPresentationSlide } from "./presentation-markdown";
import { nativeLayout, type TextRun } from "./document-native-layout";
import { recognizeGlyphChart } from "./document-glyphs";
import { intersection as pdfCropOverlap, renderPage, uncoveredLines, type PageElement } from "./document-page-layout";
import { contentsRows } from "./document-contents";
import { posix } from "path";
import { loadPdfJs, sanitizeHTMLToDom } from "obsidian";
import { find, read } from "cfb";
import { readRasterTableCells } from "./document-raster-grid";
import { cropRasterTableIcons } from "./document-raster-icons";
import { planPdfTextBlocks } from "./document-text-blocks";
import { OcrResponseFormatError, shouldFilterPdfMargin, type PdfMarginOptions } from "./document-options";

interface PdfViewport { width: number; height: number; transform: number[] }

type PdfLayoutBox = [left: number, top: number, right: number, bottom: number];

export type PdfLayoutCategory =
	| "Caption" | "Footnote" | "Formula" | "List-item" | "Page-footer" | "Page-header"
	| "Picture" | "Section-header" | "Table" | "Text" | "Title";

export type PdfLayoutRegion =
	| { category: PdfLayoutCategory; bbox: PdfLayoutBox; containsPictures?: boolean; confidence?: number }
	| { category: "Text"; text: string; top?: number; centerX?: number; lineBox?: PdfLayoutBox; bounds?: PdfCrop }
	| { category: "TableContent"; bbox: PdfLayoutBox; text: string }
	| { category: "PictureReference"; index: number; top?: number }
	| { category: "CellText"; index: number; text: string };

export type PdfOcrPass = "pictures" | "text" | "cells";

const OCR_ATTEMPT_TIMEOUT_MS = 90_000;
const OCR_MAX_RETRIES = 3;

interface DocumentConversionOptions extends Partial<PdfMarginOptions> {
	hidePdfPageNumbers?: boolean;
	ocr?: (image: string, pass: PdfOcrPass, pictureCount?: number) => Promise<PdfLayoutRegion[] | null>;
	signal?: AbortSignal;
	image?: (data: ArrayBuffer, contentType: string) => Promise<string>;
	onProgress?: (completed: number, total: number) => void;
	onCharacterCount?: (count: number) => void;
	onPdfExtractingImages?: () => void;
	onPdfImageOnly?: () => void;
	ocrConcurrency?: number;
	localBlockConcurrency?: number;
	rebuildPdfTextTables?: boolean;
	onOcrLog?: (message: string) => void;
	onMarkdownChunk?: (chunk: string) => void;
	waitIfPaused?: () => Promise<void>;
	waitForOcrSlot?: () => Promise<void>;
}

interface PdfImage {
	width: number;
	height: number;
	kind?: number;
	data?: Uint8Array | Uint8ClampedArray;
	bitmap?: ImageBitmap;
}

interface PdfImageStore {
	get(id: string, callback: (image: PdfImage | null) => void): void;
}

interface PdfPage {
	getTextContent(): Promise<{ items: (TextRun | { type: string })[] }>;
	getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
	objs: PdfImageStore;
	commonObjs: PdfImageStore;
	getViewport(options: { scale: number }): PdfViewport;
	render(options: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: PdfViewport; intent: "print" }): { promise: Promise<void> };
	cleanup(): void;
}

interface PdfLoadingTask {
	promise: Promise<{ numPages: number; getPage(page: number): Promise<PdfPage> }>;
	destroy(): Promise<void>;
}

interface PdfJs {
	OPS: Record<string, number>;
	getDocument(options: { data: Uint8Array }): PdfLoadingTask;
}

async function encodePdfImage(image: PdfImage): Promise<ArrayBuffer | undefined> {
	const { width, height, bitmap, data, kind } = image;
	if (!width || !height || (!bitmap && !data)) return;
	const canvas = createEl("canvas");
	canvas.width = width;
	canvas.height = height;
	try {
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Could not decode an embedded PDF image.");
		if (bitmap) {
			context.drawImage(bitmap, 0, 0);
		} else if (data && (kind === 1 || kind === 2 || kind === 3)) {
			const pixels = context.createImageData(width, height);
			if (kind === 3) {
				pixels.data.set(data);
			} else {
				const stride = Math.ceil(width / 8);
				for (let y = 0; y < height; y++) {
					for (let x = 0; x < width; x++) {
						const pixel = y * width + x;
						const gray = kind === 1 ? ((data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) * 255 : 0;
						for (let channel = 0; channel < 3; channel++) {
							pixels.data[pixel * 4 + channel] = kind === 1 ? gray : data[pixel * 3 + channel];
						}
						pixels.data[pixel * 4 + 3] = 255;
					}
				}
			}
			context.putImageData(pixels, 0, 0);
		} else return;
		const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
		if (!blob) throw new Error("Could not encode an embedded PDF image.");
		return await blob.arrayBuffer();
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}

async function readPdfText(page: PdfPage): Promise<string> {
	const { items } = await page.getTextContent();
	return items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
}

const PDF_CONTENTS_ENTRY = /^(.+?)\s*(?:[.．·…⋯]\s*){3,}(?:\d{1,4}|[ivxlcdm]{1,7})\s*$/i;

function pdfSectionNumber(title: string): string | undefined {
	return /^(\d+(?:[.．\-－–]\d+)*)(?:\s|[、.．)]|[\u3400-\u9fff])/.exec(title)?.[1]
		.normalize("NFKC").replace(/[–-]/g, ".");
}

function pdfContentsLabel(body: string): string {
	const lines = body.split("\n").map(line => line.trim()).filter(Boolean);
	for (const line of lines.slice(0, 10)) {
		const heading = line.replace(/<\/?h[1-6]\b[^>]*>/gi, "").replace(/^[#*\s]+|[#*:：\s]+$/g, "");
		if (/^目\s*[录錄]$/.test(heading)) return heading.includes("錄") ? "目錄" : "目录";
		if (/^(?:table\s+of\s+)?contents$/i.test(heading) || /^c\s+o\s+n\s+t\s+e\s+n\s+t\s+s$/i.test(heading)) {
			return "Table of Contents";
		}
	}
	const entries = lines.filter(line => PDF_CONTENTS_ENTRY.test(line));
	if (entries.length < 3) return "";
	return entries.some(line => /[\u3400-\u9fff]/.test(line)) ? "目录" : "Table of Contents";
}

async function recognizePdfLayout(
	image: string,
	ocr: NonNullable<DocumentConversionOptions["ocr"]>,
	options: DocumentConversionOptions,
	pass: PdfOcrPass,
	pictureCount?: number,
): Promise<PdfLayoutRegion[] | null> {
	let formatError: OcrResponseFormatError | undefined;
	for (let attempt = 0; attempt <= OCR_MAX_RETRIES; attempt++) {
		await options.waitIfPaused?.();
		options.signal?.throwIfAborted();
		await options.waitForOcrSlot?.();
		options.signal?.throwIfAborted();
		options.onOcrLog?.(`OCR [${pass}] · #${attempt + 1}`);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const timeout = new Promise<null>(resolve => {
				timer = setTimeout(() => resolve(null), OCR_ATTEMPT_TIMEOUT_MS);
			});
			const regions = await Promise.race([ocr(image, pass, pictureCount), timeout]);
			if (regions) return regions;
			options.onOcrLog?.(`OCR [${pass}] · Timeout / no layout`);
		} catch (error) {
			options.signal?.throwIfAborted();
			options.onOcrLog?.(`OCR [${pass}] · ${String(error)}`);
			if (error instanceof OcrResponseFormatError) formatError = error;
		} finally {
			clearTimeout(timer);
		}
	}
	if (formatError) throw formatError;
	return null;
}

interface PdfCrop {
	x: number;
	y: number;
	width: number;
	height: number;
}

function pdfPictureCrop(
	canvas: HTMLCanvasElement,
	context: CanvasRenderingContext2D,
	bbox: PdfLayoutBox,
	headings: PdfLayoutBox[],
): PdfCrop {
	const [left, top, right, bottom] = bbox;
	const margin = 15;
	const x = Math.floor(Math.max(0, left - margin) * canvas.width / 1000);
	const paddedTop = Math.floor(Math.max(0, top - margin) * canvas.height / 1000);
	const paddedBottom = Math.ceil(Math.min(1000, bottom + margin) * canvas.height / 1000);
	const width = Math.ceil(Math.min(1000, right + margin) * canvas.width / 1000) - x;
	// Keep vertical padding only through the blank space next to the figure.
	// Nearby body text can otherwise leak into the crop as half a line.
	const clearPadding = (start: number, end: number, step: 1 | -1): number => {
		if (start === end) return start;
		const first = step < 0 ? end : start - 1;
		const { data } = context.getImageData(x, first, width, Math.abs(end - start) + 1);
		const dark = (row: number, column: number): boolean => {
			const pixel = (row * width + column) * 4;
			return data[pixel + 3] > 127 && Math.min(data[pixel], data[pixel + 1], data[pixel + 2]) < 200;
		};
		const outside = (step < 0 ? start - 1 : start) - first;
		let crossesBoundary = false;
		for (let column = 0; column < width; column++) {
			if (dark(outside, column) && dark(outside - step, column)) {
				crossesBoundary = true;
				break;
			}
		}
		for (let edge = start; edge !== end; edge += step) {
			const row = (step < 0 ? edge - 1 : edge) - first;
			let hasInk = false;
			for (let column = 0; column < width; column++) {
				if (dark(row, column)) {
					hasInk = true;
					break;
				}
			}
			// Continue a figure across the proposed edge until the next blank row.
			// After that, the next ink belongs outside the padded crop.
			if (!hasInk) crossesBoundary = false;
			else if (!crossesBoundary) return edge;
		}
		return end;
	};
	let topEdge = clearPadding(Math.floor(top * canvas.height / 1000), paddedTop, -1);
	let bottomEdge = clearPadding(Math.ceil(bottom * canvas.height / 1000), paddedBottom, 1);
	// Only nearby headings that touch a horizontal crop edge can change the crop.
	// A heading deep inside a panel can be part of the screenshot itself.
	const maxOverlap = Math.min(50, (bottom - top) / 4);
	for (const [headingLeft, headingTop, headingRight, headingBottom] of headings) {
		if (headingLeft * canvas.width / 1000 >= x + width || headingRight * canvas.width / 1000 <= x) continue;
		const center = (headingTop + headingBottom) / 2;
		const afterHeading = Math.ceil((headingBottom + 2) * canvas.height / 1000);
		const beforeHeading = Math.floor((headingTop - 2) * canvas.height / 1000);
		if (center <= top + maxOverlap && afterHeading > topEdge && afterHeading < bottomEdge) {
			topEdge = afterHeading;
		} else if (center >= bottom - maxOverlap && beforeHeading < bottomEdge && beforeHeading > topEdge) {
			bottomEdge = beforeHeading;
		}
	}
	const trimClippedLine = (edge: number, direction: 1 | -1): number => {
		const depth = Math.min(Math.floor(canvas.height * 0.025), Math.floor((bottomEdge - topEdge) / 8));
		if (depth < 6) return edge;
		const first = direction > 0 ? edge : edge - depth;
		const { data } = context.getImageData(x, first, width, depth);
		let blankRows = 0;
		for (let offset = 0; offset < depth; offset++) {
			const row = direction > 0 ? offset : depth - 1 - offset;
			let ink = 0;
			for (let pixel = row * width * 4; pixel < (row + 1) * width * 4; pixel += 4) {
				if (data[pixel + 3] > 127 && Math.min(data[pixel], data[pixel + 1], data[pixel + 2]) < 200) ink++;
			}
			if (offset === 0 && ink < width * 0.02) return edge;
			blankRows = ink ? 0 : blankRows + 1;
			if (blankRows >= 5) return edge + direction * (offset - 1);
		}
		return edge;
	};
	// A wide screenshot can be returned with a short external heading inside its box.
	// Keep the heading in the text input when a white gap separates it from the panel.
	const excludeHeadingAbovePanel = (edge: number): number => {
		if (width < canvas.width * 0.65) return edge;
		const depth = Math.min(Math.floor(canvas.height * 0.065), Math.floor((bottomEdge - edge) / 4));
		if (depth < 12) return edge;
		const { data } = context.getImageData(x, edge, width, depth);
		let firstText = -1;
		let lastText = -1;
		let panelStart = -1;
		const minGap = Math.ceil(canvas.height * 0.009);
		for (let row = 0; row < depth; row++) {
			let panelPixels = 0;
			let lastInk = -1;
			let coloredInk = 0;
			for (let column = 0; column < width; column++) {
				const pixel = (row * width + column) * 4;
				const light = Math.min(data[pixel], data[pixel + 1], data[pixel + 2]);
				if (data[pixel + 3] < 128 || light >= 250) continue;
				panelPixels++;
				if (light < 200) {
					lastInk = column;
					if (Math.max(data[pixel], data[pixel + 1], data[pixel + 2]) - light > 35) coloredInk++;
				}
			}
			if (lastText >= 0 && row - lastText > minGap) {
				if (panelStart < 0 && panelPixels > width * 0.005) panelStart = row;
				if (panelPixels > width * 0.55 || lastInk > width * 0.7) {
					return lastText - firstText + 1 < canvas.height * 0.018
						? edge + Math.max(lastText + 1, panelStart - minGap) : edge;
				}
				if (panelStart >= 0 && row - panelStart > minGap * 2) return edge;
				continue;
			}
			if (panelPixels > width * 0.55 || lastInk > width * 0.42) return edge;
			if (lastInk < 0) continue;
			if (coloredInk >= 2) return edge;
			if (firstText < 0) firstText = row;
			lastText = row;
		}
		return edge;
	};
	const y = trimClippedLine(excludeHeadingAbovePanel(topEdge), 1);
	const height = trimClippedLine(bottomEdge, -1) - y;
	return { x, y, width, height };
}

function exactPdfCrop(canvas: HTMLCanvasElement, [left, top, right, bottom]: PdfLayoutBox): PdfCrop {
	const x = Math.floor(left * canvas.width / 1000);
	const y = Math.floor(top * canvas.height / 1000);
	return { x, y, width: Math.ceil(right * canvas.width / 1000) - x,
		height: Math.ceil(bottom * canvas.height / 1000) - y };
}

/** Read the original rectangular cell paths and graphics from the PDF operator list. */
async function readVectorTableCells(page: PdfPage, viewport: PdfViewport, ops: PdfJs["OPS"]) {
	const { fnArray, argsArray } = await page.getOperatorList();
	const cells: PdfCrop[] = [];
	const graphics: PdfCrop[] = [];
	const embeddedImages: PdfCrop[] = [];
	const rules: PdfCrop[] = [];
	const strokes: PdfCrop[] = [];
	let matrix = new DOMMatrix(viewport.transform);
	const stack: DOMMatrix[] = [];
	for (const [i, op] of fnArray.entries()) {
		const args = argsArray[i];
		if (op === ops.save) stack.push(matrix);
		else if (op === ops.restore) matrix = stack.pop() ?? matrix;
		else if (op === ops.transform && args.length === 6) matrix = matrix.multiply(new DOMMatrix(args as number[]));
		else if (op === ops.paintImageXObject || op === ops.paintInlineImageXObject) {
			const points = [new DOMPoint(0, 0), new DOMPoint(1, 0), new DOMPoint(0, 1), new DOMPoint(1, 1)]
				.map(point => matrix.transformPoint(point));
			const x = Math.min(...points.map(point => point.x));
			const y = Math.min(...points.map(point => point.y));
			const width = Math.max(...points.map(point => point.x)) - x;
			const height = Math.max(...points.map(point => point.y)) - y;
			if (width >= 4 && height >= 4) embeddedImages.push({ x, y, width, height });
		} else if (op === ops.constructPath) {
			const [paint, paths, bounds] = args;
			if (!Array.isArray(paths) || !ArrayBuffer.isView(bounds)) continue;
			const path = paths[0] as ArrayLike<number> | undefined;
			if (!path) continue;
			const [left, bottom, right, top] = Array.from(bounds as Float32Array);
			const corners = [[left, bottom], [left, top], [right, bottom], [right, top]]
				.map(([x, y]) => matrix.transformPoint(new DOMPoint(x, y)));
			const x = Math.min(...corners.map(p => p.x));
			const y = Math.min(...corners.map(p => p.y));
			const width = Math.max(...corners.map(p => p.x)) - x;
			const height = Math.max(...corners.map(p => p.y)) - y;
			const rect = { x, y, width, height };
			const unit = Math.hypot(viewport.transform[0], viewport.transform[1]);
			if (paint === ops.fill && path.length === 13 && Math.min(width, height) <= 2 * unit &&
				Math.max(width, height) >= 3 * unit) rules.push(rect);
			if (paint === ops.stroke) strokes.push(rect);
			if (width < 4 || height < 4) continue;
			if (paint === ops.endPath && path.length === 13 && path[0] === 0 &&
				path[3] === 1 && path[6] === 1 && path[9] === 1 && (path[12] === 3 || path[12] === 4) &&
				path[2] === path[5] && path[4] === path[7] && path[8] === path[11] && path[1] === path[10]) {
				cells.push(rect);
			} else if (paint === ops.stroke || paint === ops.closeStroke || paint === ops.fillStroke ||
				paint === ops.eoFillStroke || paint === ops.closeFillStroke || paint === ops.closeEOFillStroke) {
				graphics.push(rect);
			}
		}
	}
	return { cells, graphics, embeddedImages, rules, strokes };
}

function cropVectorTableGraphics(
	context: CanvasRenderingContext2D, table: PdfCrop,
	vector: Awaited<ReturnType<typeof readVectorTableCells>>,
): { cell: PdfCrop; crop: PdfCrop }[] {
	const inside = (inner: PdfCrop, outer: PdfCrop, slack = 0) =>
		inner.x >= outer.x - slack && inner.y >= outer.y - slack &&
		inner.x + inner.width <= outer.x + outer.width + slack &&
		inner.y + inner.height <= outer.y + outer.height + slack;
	const cells = vector.cells.filter(cell => inside(cell, table, 8));
	if (cells.length < 4) return [];
	const selected = new Set<PdfCrop>();
	for (const graphic of vector.graphics) {
		const matches = cells.filter(cell => inside(graphic, cell, 0.5));
		if (matches.length === 1) selected.add(matches[0]);
	}
	const narrowColumns = new Map<string, number>();
	const columnKey = (cell: PdfCrop) => `${Math.round(cell.x)}:${Math.round(cell.width)}`;
	for (const cell of selected) {
		if (cell.width > table.width * 0.055 || cell.height > cell.width * 2) continue;
		const key = columnKey(cell);
		narrowColumns.set(key, (narrowColumns.get(key) ?? 0) + 1);
	}
	// Some dashed symbols are made of short individual strokes. A repeated
	// narrow graphics column also identifies those cells from the grid.
	for (const cell of cells) {
		if ((narrowColumns.get(columnKey(cell)) ?? 0) >= 4 && cell.height <= cell.width * 2) selected.add(cell);
	}
	return [...selected].flatMap(cell => {
		const x = Math.ceil(cell.x) + 2;
		const y = Math.ceil(cell.y) + 2;
		const width = Math.floor(cell.x + cell.width) - x - 2;
		const height = Math.floor(cell.y + cell.height) - y - 2;
		if (width <= 0 || height <= 0) return [];
		const { data } = context.getImageData(x, y, width, height);
		let left = width, right = -1, top = height, bottom = -1;
		for (let row = 0; row < height; row++) {
			for (let col = 0; col < width; col++) {
				const offset = (row * width + col) * 4;
				if (data[offset + 3] < 128 || Math.min(data[offset], data[offset + 1], data[offset + 2]) > 220) continue;
				left = Math.min(left, col);
				right = Math.max(right, col);
				top = Math.min(top, row);
				bottom = Math.max(bottom, row);
			}
		}
		if (right < left || bottom < top) return [];
		return [{ cell, crop: { x: x + left, y: y + top, width: right - left + 1, height: bottom - top + 1 } }];
	}).sort((a, b) => a.crop.y - b.crop.y || a.crop.x - b.crop.x);
}

function readVectorTableGrid(table: PdfCrop, candidates: PdfCrop[], minimumCells = 4) {
	const within = candidates.filter(c => c.x >= table.x - 8 && c.y >= table.y - 8 &&
		c.x + c.width <= table.x + table.width + 8 && c.y + c.height <= table.y + table.height + 8);
	const cells = within.filter((cell, id) => !within.some((other, otherId) => {
		if (id === otherId) return false;
		const contains = cell.x >= other.x - 0.5 && cell.y >= other.y - 0.5 &&
			cell.x + cell.width <= other.x + other.width + 0.5 &&
			cell.y + cell.height <= other.y + other.height + 0.5;
		return contains && (other.width * other.height > cell.width * cell.height + 4 ||
			(otherId < id && Math.abs(other.width * other.height - cell.width * cell.height) <= 4));
	}));
	if (cells.length < minimumCells) return;
	const axes = (values: number[]) => {
		const edges: number[] = [];
		for (const n of values.sort((a, b) => a - b)) {
			if (!edges.length || n - edges[edges.length - 1] > 2.5) edges.push(n);
		}
		return edges;
	};
	const xs = axes(cells.flatMap(c => [c.x, c.x + c.width]));
	const ys = axes(cells.flatMap(c => [c.y, c.y + c.height]));
	const index = (edges: number[], value: number) => edges.findIndex(edge => Math.abs(edge - value) <= 2.5);
	const grid = cells.map(cell => ({
		cell, col: index(xs, cell.x), row: index(ys, cell.y),
		right: index(xs, cell.x + cell.width), bottom: index(ys, cell.y + cell.height),
	}));
	const occupied = new Set<number>();
	for (const { col, row, right, bottom } of grid) {
		if (col < 0 || row < 0 || right <= col || bottom <= row) return;
		for (let y = row; y < bottom; y++) for (let x = col; x < right; x++) {
			const key = y * xs.length + x;
			if (occupied.has(key)) return;
			occupied.add(key);
		}
	}
	if (occupied.size !== (xs.length - 1) * (ys.length - 1)) return;
	return {
		cells, grid, rows: ys.length - 1,
		bounds: { x: xs[0], y: ys[0], width: xs[xs.length - 1] - xs[0], height: ys[ys.length - 1] - ys[0] },
	};
}

function completeVectorTableRows(
	initial: NonNullable<ReturnType<typeof readVectorTableGrid>>,
	candidates: PdfCrop[],
) {
	let grid = initial;
	const tolerance = 2.5;
	for (const side of ["above", "below"] as const) {
		for (;;) {
			const { x, y, width, height } = grid.bounds;
			const boundary = side === "above" ? y : y + height;
			const adjacent = candidates.filter(cell => cell.x >= x - tolerance &&
				cell.x + cell.width <= x + width + tolerance &&
				Math.abs((side === "above" ? cell.y + cell.height : cell.y) - boundary) <= tolerance &&
				(side === "above" ? cell.y < y - tolerance : cell.y + cell.height > y + height + tolerance));
			// A standalone neighboring clipping rectangle is not a table row.
			if (adjacent.length < 2) break;
			const top = side === "above" ? Math.min(...adjacent.map(cell => cell.y)) : y;
			const bottom = side === "below" ? Math.max(...adjacent.map(cell => cell.y + cell.height)) : y + height;
			const expanded = readVectorTableGrid({ x, y: top, width, height: bottom - top }, candidates);
			if (!expanded || expanded.cells.length <= grid.cells.length ||
				Math.abs(expanded.bounds.x - x) > tolerance || Math.abs(expanded.bounds.width - width) > tolerance ||
				!grid.cells.every(cell => expanded.cells.includes(cell))) break;
			grid = expanded;
		}
	}
	return grid;
}

async function renderVectorTable(
	canvas: HTMLCanvasElement, table: PdfCrop,
	vector: Awaited<ReturnType<typeof readVectorTableCells>>, options: DocumentConversionOptions,
	outside: PdfCrop[],
	source: "vector" | "raster" = "vector",
): Promise<string | undefined> {
	const { ocr, image } = options;
	if (!ocr || !image) return;
	const structure = readVectorTableGrid(table, vector.cells, source === "raster" ? 3 : 4);
	if (!structure) return;
	const { cells, grid } = structure;
	const context = canvas.getContext("2d");
	if (!context) return;
	const graphics = source === "raster" ? cropRasterTableIcons(context, cells)
		: new Map(cropVectorTableGraphics(context, table, { ...vector, cells }).map(({ cell, crop }) => [cell, crop]));
	const cellImages = new Map<PdfCrop, PdfCrop[]>();
	for (const image of vector.embeddedImages) {
		const cell = cells.find(c => image.x >= c.x - 0.5 && image.y >= c.y - 0.5 &&
			image.x + image.width <= c.x + c.width + 0.5 && image.y + image.height <= c.y + c.height + 0.5);
		if (!cell) continue;
		const entries = cellImages.get(cell) ?? [];
		entries.push(image);
		cellImages.set(cell, entries);
		graphics.delete(cell);
	}
	if (!options.rebuildPdfTextTables && !graphics.size && !cellImages.size) return;
	const pending = [...outside.map(cell => ({ cell })), ...grid.filter(({ cell }) => !graphics.has(cell))].flatMap(({ cell }) => {
		const x = Math.ceil(cell.x) + 2, y = Math.ceil(cell.y) + 2;
		const w = Math.floor(cell.width) - 6, h = Math.floor(cell.height) - 6;
		if (w <= 0 || h <= 0) return [];
		const { data } = context.getImageData(x, y, w, h);
		let left = w, top = h, right = -1, bottom = -1;
		for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
			const p = (row * w + col) * 4;
			if (data[p + 3] < 128 || Math.min(data[p], data[p + 1], data[p + 2]) >= 185) continue;
			if (cellImages.get(cell)?.some(img => x + col >= img.x - 1 && x + col <= img.x + img.width + 1 &&
				y + row >= img.y - 1 && y + row <= img.y + img.height + 1)) continue;
			left = Math.min(left, col);
			right = Math.max(right, col);
			top = Math.min(top, row);
			bottom = Math.max(bottom, row);
		}
		if (right < left || bottom < top) return [];
		left = Math.max(0, left - 2);
		top = Math.max(0, top - 2);
		return [{ cell, crop: { x: x + left, y: y + top, width: Math.min(w, right + 3) - left, height: Math.min(h, bottom + 3) - top } }];
	});
	const glyphs = options.rebuildPdfTextTables && !graphics.size && !cellImages.size && !outside.length
		? recognizeGlyphChart(context, pending) : undefined;
	const text = glyphs ?? new Map<PdfCrop, string>();
	// A tall or wide cell compressed into a strip loses fine strokes.
	// Read dense paragraphs at source resolution with a white gutter.
	if (options.rebuildPdfTextTables && !cellImages.size) {
		for (const { cell, crop } of pending) {
			if (crop.height < 105 || crop.width < 260 || text.has(cell)) continue;
			const tile = createEl("canvas");
			tile.width = crop.width + 40;
			tile.height = crop.height + 40;
			try {
				const ctx = tile.getContext("2d");
				if (!ctx) continue;
				ctx.fillStyle = "white";
				ctx.fillRect(0, 0, tile.width, tile.height);
				ctx.drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 20, 20, crop.width, crop.height);
				const result = await recognizePdfLayout(tile.toDataURL("image/png"), ocr, options, "text");
				const lines = result?.flatMap(r => "text" in r ? [r.text.trim()] : []).filter(Boolean);
				if (lines?.length) text.set(cell, lines.join("\n"));
			} finally { tile.width = tile.height = 0; }
		}
	}
	if (options.rebuildPdfTextTables && !glyphs && !cellImages.size) {
		const heights = pending.map(i => i.crop.height).sort((a, b) => a - b);
		const typicalHeight = heights[Math.floor(heights.length / 2)];
		for (const { cell, crop } of pending) {
			// Isolated horizontal marks are often ignored by text detection.
			// Exclude grid edges and distinguish a low underscore by baseline.
			const w = crop.width - 4, h = crop.height - 4;
			const center = (crop.y + crop.height / 2 - cell.y) / cell.height;
			if (h < 1 || h > 4 || w < 5 || w < h * 2.5 || w > cell.width * 0.5 ||
				center < 0.3 || center > 0.8) continue;
			const { data } = context.getImageData(crop.x + 2, crop.y + 2, w, h);
			let continuous = true;
			for (let col = 0; col < w; col++) {
				let ink = false;
				for (let row = 0; row < h; row++) if (data[4 * (row * w + col)] < 185) ink = true;
				if (!ink) continuous = false;
			}
			if (continuous) text.set(cell, center > 0.68 ? "_" : w > typicalHeight * 0.7 ? "—" : "-");
		}
	}
	const remaining = pending.filter(item => !text.has(item.cell));
	const batchSize = glyphs ? 1 : 24;
	if (glyphs) options.onOcrLog?.(`Matched ${glyphs.size} isolated glyphs, reading ${remaining.length} cells separately`);
	// Each strip contains independently numbered cell interiors. OCR sees
	// the words but never has to reconstruct rows, columns, or image anchors.
	for (let first = 0; first < remaining.length; first += batchSize) {
		await options.waitIfPaused?.();
		const batch = remaining.slice(first, first + batchSize);
		const strip = createEl("canvas");
		const rowHeight = 94;
		strip.width = 1000;
		strip.height = Math.ceil(batch.length / 2) * rowHeight;
		try {
			const ctx = strip.getContext("2d");
			if (!ctx) return;
			ctx.fillStyle = "#fff";
			ctx.fillRect(0, 0, strip.width, strip.height);
			ctx.fillStyle = "#000";
			ctx.font = "bold 20px sans-serif";
			for (const [i, { crop }] of batch.entries()) {
				// Stagger short values so the detector cannot read down a
				// column of unrelated cells as one vertical word.
				const shift = options.rebuildPdfTextTables && crop.width < 95 && i % 4 >= 2 ? 190 : 0;
				const x = i % 2 * 500 + shift, y = Math.floor(i / 2) * rowHeight;
				const w = crop.width, h = crop.height;
				const local = options.rebuildPdfTextTables;
				const scale = Math.min(local ? 2.5 : 1.4, (410 - shift) / w, 82 / h);
				if (!local) ctx.fillText(String(i + 1) + ":", x + 6, y + 43);
				ctx.drawImage(canvas, crop.x, crop.y, w, h,
					x + 54, y + 4, w * scale, h * scale);
				ctx.fillStyle = "#fff";
				for (const img of cellImages.get(batch[i].cell) ?? []) {
					const left = Math.max(crop.x, img.x - 1), top = Math.max(crop.y, img.y - 1);
					const right = Math.min(crop.x + w, img.x + img.width + 1);
					const bottom = Math.min(crop.y + h, img.y + img.height + 1);
					if (right > left && bottom > top) ctx.fillRect(x + 54 + (left - crop.x) * scale,
						y + 4 + (top - crop.y) * scale, (right - left) * scale, (bottom - top) * scale);
				}
				ctx.fillStyle = "#000";
			}
			const result = await recognizePdfLayout(strip.toDataURL("image/jpeg", 0.92), ocr, options, "cells", batch.length);
			if (!result) return;
			const ids = new Set<number>();
			for (const region of result) {
				if (region.category !== "CellText" || !batch[region.index - 1] || ids.has(region.index)) return;
				ids.add(region.index);
				text.set(batch[region.index - 1].cell, region.text);
			}
			if (ids.size !== batch.length) return;
		} finally { strip.width = 0; strip.height = 0; }
	}
	if (options.rebuildPdfTextTables && pending.length && ![...text.values()].some(value => value.trim())) return;
	// A lowercase letter can be read as a capital when isolated. Only
	// correct it inside a consecutive lowercase sequence, with x-height
	// evidence from a taller neighbour in the same column.
	if (options.rebuildPdfTextTables && !glyphs) {
		const boxes = new Map(pending.map(({ cell, crop }) => [cell, crop]));
		const byIndex = new Map(grid.map(item => [item.row + "/" + item.col, item.cell]));
		for (const { cell, row, col } of grid) {
			const value = text.get(cell);
			if (!value || !/^[CEOSUVWXZ]$/.test(value)) continue;
			const above = byIndex.get((row - 1) + "/" + col);
			const below = byIndex.get((row + 1) + "/" + col);
			if (!above || !below) continue;
			const code = value.toLowerCase().charCodeAt(0);
			if (text.get(above) !== String.fromCharCode(code - 1) || text.get(below) !== String.fromCharCode(code + 1)) continue;
			const height = boxes.get(cell)?.height;
			if (height && height < 0.9 * Math.max(boxes.get(above)?.height ?? 0, boxes.get(below)?.height ?? 0))
				text.set(cell, value.toLowerCase());
		}
	}
	const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;").replace(/\r?\n/g, "<br>");
	const unreadable = new Map(source === "raster" ? pending.filter(item => !text.get(item.cell)?.trim())
		.map(({ cell, crop }) => [cell, crop] as const) : []);
	const rows = Array.from({ length: structure.rows }, () => [] as string[]);
	for (const { cell, row, col, right, bottom } of grid.sort((a, b) => a.row - b.row || a.col - b.col)) {
		await options.waitIfPaused?.();
		let content = escape(text.get(cell) ?? "");
		const graphic = graphics.get(cell) ?? unreadable.get(cell);
		const crops = graphic ? [graphic] : cellImages.get(cell) ?? [];
		for (const crop of crops) {
			const icon = createEl("canvas");
			icon.width = Math.ceil(crop.width);
			icon.height = Math.ceil(crop.height);
			try {
				const ctx = icon.getContext("2d");
				if (!ctx) return;
				ctx.drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
				const blob = await new Promise<Blob | null>(resolve => icon.toBlob(resolve, "image/png"));
				if (!blob) return;
				const tag = `<img src="${escape(await image(await blob.arrayBuffer(), "image/png"))}" alt="">`;
				content = content ? `${content}<br>${tag}` : tag;
			} finally { icon.width = 0; icon.height = 0; }
		}
		const rowspan = bottom - row > 1 ? ` rowspan="${bottom - row}"` : "";
		const colspan = right - col > 1 ? ` colspan="${right - col}"` : "";
		rows[row].push(`<td${rowspan}${colspan}>${content}</td>`);
	}
	options.onOcrLog?.(`Rebuilt PDF table from ${cells.length} ${source} cells, including ${graphics.size + cellImages.size} graphic cells`);
	const before = outside.filter(crop => crop.y < table.y).map(crop => text.get(crop));
	const after = outside.filter(crop => crop.y >= table.y).map(crop => text.get(crop));
	const html = `<table>${rows.map(row => "<tr>" + row.join("") + "</tr>").join("\n")}</table>`;
	return [...before, html, ...after].filter(Boolean).join("\n\n");
}

function readPdfTableGrid(context: CanvasRenderingContext2D, table: PdfCrop) {
	const { x, y, width, height } = table;
	const pixels = context.getImageData(x, y, width, height).data;
	const ink = (col: number, row: number): boolean => {
		const offset = (row * width + col) * 4;
		return pixels[offset + 3] > 127 && Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) < 180;
	};
	const rules = (horizontal: boolean): number[] => {
		const count = horizontal ? height : width;
		const span = horizontal ? width : height;
		const result: number[] = [];
		for (let i = 0; i < count; i++) {
			let run = 0;
			for (let j = 0; j < span; j++) {
				run = (horizontal ? ink(j, i) : ink(i, j)) ? run + 1 : 0;
				if (run >= span * 0.30) {
					result.push(i);
					break;
				}
			}
		}
		return result;
	};
	const rows = rules(true);
	const columns = rules(false);
	return (crop: PdfCrop): PdfCrop | undefined => {
		if (rows.length < 2 || columns.length < 2) return;
		const cx = Math.floor(crop.x + crop.width / 2) - x;
		const cy = Math.floor(crop.y + crop.height / 2) - y;
		if (cx < 0 || cx >= width || cy < 0 || cy >= height || rows.includes(cy) || columns.includes(cx)) return;
		// Only use rules that actually cross the center of this cell. A rule
		// elsewhere on the page may end at a merged cell.
		const bounds = (lines: number[], center: number, crosses: (line: number) => boolean) => {
			const before = lines.filter(line => line < center && crosses(line)).at(-1);
			const after = lines.find(line => line > center && crosses(line));
			return before === undefined || after === undefined ? undefined : [before + 1, after];
		};
		const horizontal = bounds(columns, cx, col => ink(col, cy));
		const vertical = bounds(rows, cy, row => ink(cx, row));
		if (!horizontal || !vertical) return;
		const left = Math.max(crop.x - x, horizontal[0]);
		const top = Math.max(crop.y - y, vertical[0]);
		const right = Math.min(crop.x + crop.width - x, horizontal[1]);
		const bottom = Math.min(crop.y + crop.height - y, vertical[1]);
		if (right <= left || bottom <= top || (right - left) * (bottom - top) < crop.width * crop.height * 0.8) return;
		// An inked crop edge can be a severed symbol, even when the box
		// is entirely inside a cell. Prefer the original table in that case.
		for (let col = left; col < right; col++) if (ink(col, top) || ink(col, bottom - 1)) return;
		for (let row = top; row < bottom; row++) if (ink(left, row) || ink(right - 1, row)) return;
		return { x: x + left, y: y + top, width: right - left, height: bottom - top };
	};
}

function boxContainsCenter(box: PdfLayoutBox, item: PdfLayoutBox): boolean {
	const x = (item[0] + item[2]) / 2;
	const y = (item[1] + item[3]) / 2;
	return x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
}

function pdfPictureBoxes(layout: PdfLayoutRegion[]): PdfLayoutBox[] {
	const boxes: PdfLayoutBox[] = [];
	const tables = layout.flatMap(region => region.category === "Table" && "bbox" in region ? [region.bbox] : []);
	let previous: PdfLayoutBox | undefined;
	for (const region of layout) {
		if (region.category !== "Picture") {
			previous = undefined;
			continue;
		}
		const [left, top, right, bottom] = region.bbox;
		// Compact UI panels can be split at internal white space (for example
		// a login illustration and its form). Keep separate panels if another
		// layout block intervenes, or their horizontal edges do not align.
		if (previous && !tables.some(table => boxContainsCenter(table, region.bbox) || (previous && boxContainsCenter(table, previous))) && right - left < 450 &&
			Math.abs(previous[0] - left) <= 20 && Math.abs(previous[2] - right) <= 20 &&
			top >= previous[3] - 5 && top - previous[3] <= 35 && bottom > previous[3]) {
			previous[0] = Math.min(previous[0], left);
			previous[2] = Math.max(previous[2], right);
			previous[3] = bottom;
			continue;
		}
		previous = [left, top, right, bottom];
		boxes.push(previous);
	}
	return boxes;
}

// Render figure references into a separate OCR image so the model cannot turn
// the pixels inside an application screenshot into a second copy of its text.
function renderPdfTextInput(
	canvas: HTMLCanvasElement,
	pictures: PdfCrop[],
	hiddenMargins: PdfLayoutBox[],
	rebuiltTables: PdfCrop[],
	positioned: boolean,
): HTMLCanvasElement {
	if (!pictures.length && !hiddenMargins.length && !rebuiltTables.length) return canvas;
	const masked = createEl("canvas");
	masked.width = canvas.width;
	masked.height = canvas.height;
	try {
		const ctx = masked.getContext("2d");
		if (!ctx) throw new Error("Could not prepare the PDF text input.");
		ctx.drawImage(canvas, 0, 0);
		ctx.fillStyle = "#fff";
		for (const { x, y, width, height } of rebuiltTables) ctx.fillRect(x, y, width, height);
		for (const [left, top, right, bottom] of hiddenMargins) {
			// Layout models sometimes end the box before the last glyph.
			const x = Math.floor(Math.max(0, left - 18) * canvas.width / 1000);
			const y = Math.floor(Math.max(0, top - 2) * canvas.height / 1000);
			const rightEdge = Math.ceil(Math.min(1000, right + 18) * canvas.width / 1000);
			const bottomEdge = Math.ceil(Math.min(1000, bottom + 2) * canvas.height / 1000);
			ctx.fillRect(x, y, rightEdge - x, bottomEdge - y);
		}
		for (const [index, { x, y, width, height }] of pictures.entries()) {
			ctx.fillStyle = "#fff";
			ctx.fillRect(x, y, width, height);
			if (positioned) continue;
			ctx.fillStyle = "#334155";
			ctx.font = "bold " + Math.min(32, Math.max(12, height * 0.5)) + "px sans-serif";
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText(`SEMLINK FIGURE ${index + 1}`, x + width / 2, y + height / 2, width * 0.9);
		}
		return masked;
	} catch (error) {
		masked.width = 0;
		masked.height = 0;
		throw error;
	}
}

async function recognizePositionedPdfText(
	canvas: HTMLCanvasElement,
	ocr: NonNullable<DocumentConversionOptions["ocr"]>,
	options: DocumentConversionOptions,
	hints: PdfCrop[],
	anchors: PdfCrop[],
) {
	const context = canvas.getContext("2d");
	const page = { x: 0, y: 0, width: canvas.width, height: canvas.height };
	const pagePosition = (box: PdfCrop) => box.y * 1000 / page.height;
	const recognizePage = async () => ({
		regions: await recognizePdfLayout(canvas.toDataURL("image/jpeg", 0.92), ocr, options, "text"),
		position: pagePosition,
	});
	if (!context) return recognizePage();
	const plan = planPdfTextBlocks(context, page, hints, anchors);
	const nonempty = plan.filter(block => block.ink);
	if (!nonempty.length) return { regions: [], position: pagePosition };

	const chunk = createEl("canvas");
	const results = plan.map(() => [] as PdfLayoutRegion[]);
	const missing = new Set<number>();
	const acceptedText: { x: number; y: number; key: string }[] = [];
	const textKey = (text: string) => text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
	const locateBlock = (x: number, y: number) => plan.findIndex(({ area }) =>
		x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height);
	const orderAt = (index: number, y: number) => {
		const { area } = plan[index];
		return index * 1000 + (y - area.y) * 1000 / area.height;
	};
	try {
		const lanes = Math.max(1, Math.min(nonempty.length, options.localBlockConcurrency ?? 1));
		options.onOcrLog?.(`Recognizing ${nonempty.length} text blocks with ${lanes} lane(s)`);
		const entries = plan.entries();
		const runBlocks = async () => {
			// Each lane owns its crop. Store results by source index, not completion order.
			const chunk = createEl("canvas");
			try {
				for (const [index, block] of entries) {
					if (!block.ink) continue;
					await options.waitIfPaused?.();
					options.signal?.throwIfAborted();
					const { area, ink } = block;
					const x = Math.max(area.x, ink.x - 12), y = Math.max(area.y, ink.y - 12);
					const right = Math.min(area.x + area.width, ink.x + ink.width + 12);
					const bottom = Math.min(area.y + area.height, ink.y + ink.height + 12);
					const width = right - x, height = bottom - y;
					const inset = 12;
					chunk.width = width + 2 * inset;
					chunk.height = height + 2 * inset;
					const ctx = chunk.getContext("2d");
					if (!ctx) throw new Error("Could not prepare a text block.");
					ctx.fillStyle = "#fff";
					ctx.fillRect(0, 0, chunk.width, chunk.height);
					ctx.drawImage(canvas, x, y, width, height, inset, inset, width, height);
					const result = await recognizePdfLayout(chunk.toDataURL("image/jpeg", 0.92), ocr, options, "text");
					if (!result?.length) {
						missing.add(index);
						continue;
					}
					for (const region of result) {
						if ("top" in region && region.top !== undefined) {
							const absoluteY = y + region.top * chunk.height / 1000 - inset;
							if ("centerX" in region && region.centerX !== undefined) {
								acceptedText.push({
									x: x + region.centerX * chunk.width / 1000 - inset,
									y: absoluteY,
									key: textKey(region.text),
								});
							}
							if ("lineBox" in region && region.lineBox) {
								const bounds = exactPdfCrop(chunk, region.lineBox);
								bounds.x += x - inset;
								bounds.y += y - inset;
								results[index].push({ ...region, bounds, top: orderAt(index, absoluteY) });
							} else results[index].push({ ...region, top: orderAt(index, absoluteY) });
						} else results[index].push(region);
					}
				}
			} finally { chunk.width = chunk.height = 0; }
		};
		const outcomes = await Promise.allSettled(Array.from({ length: lanes }, runBlocks));
		for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
		if (missing.size) {
			options.onOcrLog?.(`Rechecking ${missing.size} empty text block(s) at page scale`);
			// Retain page coordinates and detection scale without recognizing all
			// the lines that have already succeeded a second time.
			chunk.width = page.width;
			chunk.height = page.height;
			const retry = chunk.getContext("2d");
			if (retry) {
				retry.fillStyle = "white";
				retry.fillRect(0, 0, page.width, page.height);
				for (const index of missing) {
					const { x, y, width, height } = plan[index].area;
					retry.drawImage(canvas, x, y, width, height, x, y, width, height);
				}
			}
			const full = retry ? {
				regions: await recognizePdfLayout(chunk.toDataURL("image/jpeg", 0.92), ocr, options, "text"),
				position: pagePosition,
			} : await recognizePage();
			if (!full.regions && !results.some(block => block.length)) return full;
			for (const region of full.regions ?? []) {
				if (!("centerX" in region) || region.centerX === undefined || region.top === undefined) return full;
				const x = region.centerX * page.width / 1000, y = region.top * page.height / 1000;
				const index = locateBlock(x, y);
				if (!missing.has(index)) continue;
				const key = textKey(region.text);
				if (acceptedText.some(line => line.key === key && Math.abs(line.y - y) <= page.height * 0.014 &&
					Math.abs(line.x - x) <= page.width * 0.07)) continue;
				const edgeStroke = /^[一—–－_=-]{1,3}$/.test(key) && anchors.some(anchor =>
					x >= anchor.x && x <= anchor.x + anchor.width &&
					Math.min(Math.abs(y - anchor.y), Math.abs(y - anchor.y - anchor.height)) <= Math.max(5, page.height * 0.004));
				if (!edgeStroke) results[index].push({ ...region, top: orderAt(index, y) });
			}
		}
		// A successful block can still omit individual lines. Limit retries
		// per page and avoid revisiting blocks already checked at page scale.
		const gaps = plan.flatMap(({ ink }, index) => {
			if (!ink || missing.has(index)) return [];
			const boxes = results[index].flatMap(r => "bounds" in r && r.bounds ? [r.bounds] : []);
			if (!boxes.length) return [];
			return uncoveredLines(context, ink, boxes).map(line => ({ index, line }));
		});
		if (gaps.length) options.onOcrLog?.(`Checking ${Math.min(6, gaps.length)} of ${gaps.length} uncovered line(s)`);
		for (const { line, index } of gaps.slice(0, 6)) {
			const scale = Math.min(2, 64 / line.height, 1800 / line.width);
			chunk.width = Math.ceil(line.width * scale) + 48;
			chunk.height = Math.ceil(line.height * scale) + 48;
			const ctx = chunk.getContext("2d");
			if (!ctx) break;
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, chunk.width, chunk.height);
			ctx.drawImage(canvas, line.x, line.y, line.width, line.height, 24, 24, line.width * scale, line.height * scale);
			try {
				const supplement = await recognizePdfLayout(chunk.toDataURL("image/png"), ocr, options, "text");
				const text = supplement?.flatMap(r => "text" in r ? [r.text.trim()] : []).join(" ");
				if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
				results[index].push({ category: "Text", text, bounds: line, top: orderAt(index, line.y) });
				options.onOcrLog?.(`Recovered text at y=${line.y}`);
			} catch (error) {
				options.signal?.throwIfAborted();
				options.onOcrLog?.(`Supplemental OCR failed: ${String(error)}`);
			}
		}
		return {
			regions: results.flat(),
			position: (box: PdfCrop) => {
				const index = locateBlock(box.x + box.width / 2, box.y + box.height / 2);
				return index === -1 ? pagePosition(box) : orderAt(index, box.y);
			},
		};
	} finally {
		chunk.width = 0;
		chunk.height = 0;
	}
}

async function preparePdfLayout(page: PdfPage, ops: PdfJs["OPS"], signal?: AbortSignal) {
	const base = page.getViewport({ scale: 1 });
	const viewport = page.getViewport({ scale: Math.min(3, 2400 / Math.max(base.width, base.height)) });
	const canvas = createEl("canvas");
	canvas.width = Math.ceil(viewport.width);
	canvas.height = Math.ceil(viewport.height);
	try {
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Could not render the PDF page.");
		// PDF.js print rendering does not wait for window animation frames.
		await page.render({ canvas, canvasContext: context, viewport, intent: "print" }).promise;
		signal?.throwIfAborted();
		const vector = await readVectorTableCells(page, viewport, ops).catch(() => undefined);
		signal?.throwIfAborted();
		return { page, canvas, context, vector, viewport };
	} catch (error) {
		canvas.width = 0;
		canvas.height = 0;
		throw error;
	}
}

type PreparedPdfLayout = Awaited<ReturnType<typeof preparePdfLayout>>;

function releasePdfLayout({ page, canvas }: PreparedPdfLayout): void {
	canvas.width = 0;
	canvas.height = 0;
	page.cleanup();
}

async function readContentsRows(context: CanvasRenderingContext2D, options: DocumentConversionOptions) {
	const rows = contentsRows(context);
	if (!options.ocr || rows.length < 3) return;
	const lines: string[] = [];
	const strip = createEl("canvas");
	try {
		for (let offset = 0; offset < rows.length; offset += 10) {
			const batch = rows.slice(offset, offset + 10);
			strip.width = 1000;
			strip.height = 94 * batch.length;
			const ctx = strip.getContext("2d");
			if (!ctx) return;
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, strip.width, strip.height);
			for (const [index, row] of batch.entries()) {
				for (const [col, crop] of [row.title, row.page].entries()) {
					const scale = Math.min(60 / crop.height, 410 / crop.width);
					ctx.drawImage(context.canvas, crop.x, crop.y, crop.width, crop.height,
						col * 500 + 64, index * 94 + 16, crop.width * scale, crop.height * scale);
				}
			}
			const result = await recognizePdfLayout(strip.toDataURL("image/png"), options.ocr, options, "cells", batch.length * 2);
			if (!result) return;
			const text = new Map(result.flatMap(r => r.category === "CellText" ? [[r.index, r.text.replace(/\s+/g, " ").trim()] as const] : []));
			for (let i = 0; i < batch.length; i++) {
				const title = text.get(i * 2 + 1)?.replace(/^(\d+(?:[.．-]\d+)*)(?=[\u3400-\u9fff])/, "$1 ");
				const page = text.get(i * 2 + 2);
				if (!title || !page || !/^\d{1,4}$/.test(page)) return;
				const depth = (pdfSectionNumber(title)?.split(".").length ?? 1) - 1;
				lines.push("  ".repeat(depth) + "- " + title + " ……… " + page);
			}
		}
		return rows.map(({ title }, i) => ({ ...title, text: lines[i] }));
	} finally { strip.width = strip.height = 0; }
}

async function readNativeLayout(
	{ page, canvas, viewport, vector }: PreparedPdfLayout,
	options: DocumentConversionOptions,
) {
	const save = options.image;
	if (!vector || !save) return;
	const text = await page.getTextContent().catch(() => undefined);
	if (!text) return;
	const crop = createEl("canvas");
	try {
		return await nativeLayout(
			text.items,
			viewport,
			vector,
			shouldFilterPdfMargin(options, "Page-header"),
			shouldFilterPdfMargin(options, "Page-footer"),
			async ({ x, y, width, height }, checkInk) => {
				await options.waitIfPaused?.();
				options.signal?.throwIfAborted();
				crop.width = width;
				crop.height = height;
				const ctx = crop.getContext("2d");
				if (!ctx) throw new Error("Could not crop a PDF picture.");
				ctx.drawImage(canvas, x, y, width, height, 0, 0, width, height);
				if (checkInk && !ctx.getImageData(0, 0, width, height).data.some((v, i) => i % 4 !== 3 && v < 245))
					return "";
				const blob = await new Promise<Blob | null>((resolve) => crop.toBlob(resolve, "image/png"));
				if (!blob) throw new Error("Could not encode a PDF picture.");
				return save(await blob.arrayBuffer(), "image/png");
			},
			options.onOcrLog,
		);
	} finally {
		crop.width = 0;
		crop.height = 0;
	}
}

async function convertPdfLayout(
	prepared: PreparedPdfLayout,
	options: DocumentConversionOptions,
): Promise<string> {
	const { page, canvas, context, vector } = prepared;
	if (!options.ocr) return "";
	try {
		await options.waitIfPaused?.();
		if (options.rebuildPdfTextTables) {
			const native = await readNativeLayout(prepared, options);
			if (native) {
				options.onOcrLog?.("Native PDF layout");
				return native;
			}
		}
		const layout = await recognizePdfLayout(canvas.toDataURL("image/jpeg", 0.92), options.ocr, options, "pictures");
		await options.waitIfPaused?.();
		const headings = (layout ?? []).flatMap(region => "bbox" in region && (region.category === "Section-header" || region.category === "Title" || region.category === "Caption") ? [region.bbox] : []);
		const screenshots = new Set<PdfCrop>();
		// A picture prediction can be a ruled table. Require a complete
		// vector grid occupying the detection, not just nearby line art.
		const candidates = [...layout ?? []];
		if (options.rebuildPdfTextTables && vector) {
			for (const region of layout ?? []) {
				if (region.category !== "Picture") continue;
				const box = exactPdfCrop(canvas, region.bbox);
				if (candidates.some(r => r.category === "Table" && boxContainsCenter(r.bbox, region.bbox))) continue;
				const grid = readVectorTableGrid(box, vector.cells, 8);
				if (grid && grid.rows >= 3 && grid.bounds.width * grid.bounds.height > box.width * box.height * 0.75)
					candidates.push({ category: "Table", bbox: region.bbox });
			}
		}
		const tables = candidates.flatMap(region => {
			if (region.category !== "Table") return [];
			const modelBounds = exactPdfCrop(canvas, region.bbox);
			let grid = vector && readVectorTableGrid(modelBounds, vector.cells);
			if (grid && vector && options.rebuildPdfTextTables) grid = completeVectorTableRows(grid, vector.cells);
			let raster = false;
			if (!grid && options.rebuildPdfTextTables) {
				const padding = Math.max(5, Math.round(Math.min(canvas.width, canvas.height) * 0.012));
				const left = Math.max(0, modelBounds.x - padding);
				const top = Math.max(0, modelBounds.y - padding);
				const search = {
					x: left, y: top,
					width: Math.min(canvas.width, modelBounds.x + modelBounds.width + padding) - left,
					height: Math.min(canvas.height, modelBounds.y + modelBounds.height + padding) - top,
				};
				grid = readVectorTableGrid(search, readRasterTableCells(context, search), 3);
				raster = Boolean(grid);
				if (!grid && vector) {
					// A separately embedded image can be an app screenshot or terminal
					// capture. Only a confirmed grid lets it replace its source image.
					const screenshot = vector.embeddedImages.find(image => {
						const overlap = pdfCropOverlap(modelBounds, image);
						return overlap >= modelBounds.width * modelBounds.height * 0.85 &&
							image.width * image.height < canvas.width * canvas.height * 0.75;
					});
					if (screenshot) {
						screenshots.add(screenshot);
						return [];
					}
				}
			}
			const bounds = grid?.bounds ?? modelBounds;
			const x = Math.floor(bounds.x), y = Math.floor(bounds.y);
			const rasterBounds = { x, y, width: Math.ceil(bounds.x + bounds.width) - x,
				height: Math.ceil(bounds.y + bounds.height) - y };
			return [{
				bbox: region.bbox, bounds: rasterBounds, grid, raster, containsPictures: region.containsPictures,
				figures: new Set<number>(), unsafe: false, cropCell: readPdfTableGrid(context, rasterBounds),
			}];
		});
		const membership = new Map<number, typeof tables[number]>();
		if (!options.rebuildPdfTextTables && vector && tables.length === 1) {
			const table = tables[0].bounds;
			// For table-dominated pages the geometry can drive extraction
			// without losing surrounding body text.
			if (table.width * table.height > canvas.width * canvas.height * 0.65) {
				const outside = layout?.flatMap(region => "bbox" in region && region.category !== "Table" &&
					!boxContainsCenter(tables[0].bbox, region.bbox) && !shouldFilterPdfMargin(options, region.category) ? [region] : []) ?? [];
				const html = outside.some(region => region.category === "Picture") ? undefined :
					await renderVectorTable(canvas, table, vector, options, outside.map(region => exactPdfCrop(canvas, region.bbox)));
				if (html) return html;
			}
		}
		const rebuilt = new Map<typeof tables[number], string>();
		if (options.rebuildPdfTextTables) {
			for (const table of tables) {
				if (!table.grid || tables.some(other => other !== table && pdfCropOverlap(table.bounds, other.bounds) > 0)) continue;
				try {
					const geometry = table.raster ? { cells: table.grid.cells, graphics: [], embeddedImages: [], strokes: [], rules: [] } : vector;
					if (!geometry) continue;
					const html = await renderVectorTable(canvas, table.bounds, geometry, options, [], table.raster ? "raster" : "vector");
					if (html) rebuilt.set(table, html);
				} catch (error) {
					options.signal?.throwIfAborted();
					options.onOcrLog?.(`Table reconstruction failed: ${String(error)}`);
				}
			}
		}
		const vectorCrops = new Map(tables.map((table): [typeof table, PdfCrop[]] => {
			if (rebuilt.has(table) || !vector || !table.grid) return [table, []];
			const { cells } = table.grid;
			const crops = cropVectorTableGraphics(context, table.bounds, { ...vector, cells }).map(({ crop }) => crop);
			for (const image of vector.embeddedImages) {
				if (!cells.some(cell => pdfCropOverlap(image, cell) === image.width * image.height)) continue;
				if (!crops.some(crop => pdfCropOverlap(image, crop) > 0)) crops.push(image);
			}
			return [table, crops];
		}));
		// A single screenshot can produce nested detections and a broad box
		// spanning two screenshots. Anchor them to actual PDF placements.
		if (options.rebuildPdfTextTables && vector && layout && options.image) {
			const detections = layout.flatMap(r => "bbox" in r && (r.category === "Picture" || r.category === "Formula")
				? [exactPdfCrop(canvas, r.bbox)] : []);
			// PDF image placements can include screenshots missed entirely by
			// the detector. Trust separate panels, but not a page scan, a tiled
			// background, overlapping layers or graphics inside a table.
			// Retain adjacent square graphics together, including QR pairs
			// when the model labels only one as a picture.
			const squares = vector.embeddedImages.filter(b => b.width >= canvas.width * 0.055 &&
				b.width < canvas.width * 0.2 && Math.abs(b.width - b.height) < 0.05 * b.width &&
				!tables.some(t => pdfCropOverlap(t.bounds, b) > 0));
			for (const a of squares) {
				if (!detections.some(box => pdfCropOverlap(box, a) > a.width * a.height * 0.7)) continue;
				for (const b of squares) {
					if (a === b || Math.abs(a.y - b.y) > a.height * 0.2 ||
						Math.abs(a.width - b.width) > a.width * 0.2 ||
						Math.abs(a.x - b.x) > a.width * 1.5 || pdfCropOverlap(a, b)) continue;
					screenshots.add(a);
					screenshots.add(b);
				}
			}
			const panels = vector.embeddedImages.filter(image =>
				image.width >= canvas.width * 0.25 && image.height >= canvas.height * 0.05 &&
				image.width * image.height < canvas.width * canvas.height * 0.5 &&
				image.x >= 0 && image.y >= 0 && image.x + image.width <= canvas.width &&
				image.y + image.height <= canvas.height &&
				!tables.some(t => pdfCropOverlap(t.bounds, image) > 0) &&
				!vector.embeddedImages.some(other => other !== image && pdfCropOverlap(image, other) > 0));
			if (panels.length >= 2 && panels.some(image => detections.some(box => pdfCropOverlap(box, image) >
				0.5 * Math.min(image.width * image.height, box.width * box.height)))) {
				for (const panel of panels) screenshots.add(panel);
			}
			for (const image of vector.embeddedImages) {
				if (image.width < canvas.width * 0.15 || image.height < canvas.height * 0.04 ||
					image.width * image.height > canvas.width * canvas.height * 0.75 ||
					tables.some(t => pdfCropOverlap(t.bounds, image) > 0)) continue;
				if (detections.some(box => pdfCropOverlap(box, image) >=
					0.65 * Math.max(box.width * box.height, image.width * image.height))) screenshots.add(image);
			}
		}
		const usedEmbedded = new Set(screenshots);
		const independentFigures: PdfCrop[] = [];
		const readingOrigins = new Map<PdfCrop, PdfCrop>();
		let figureIndex = 0;
		const figures = pdfPictureBoxes(layout ?? []).flatMap(bbox => {
			const original = exactPdfCrop(canvas, bbox);
			if ([...screenshots].some(image =>
				pdfCropOverlap(original, image) >= Math.min(original.width * original.height, image.width * image.height) * 0.85)) return [];
			const overlappingTables = tables.filter(table => pdfCropOverlap(original, table.bounds) > 0);
			if (overlappingTables.some(table => rebuilt.has(table) &&
				pdfCropOverlap(original, table.bounds) >= 0.9 * original.width * original.height)) return [];
			const table = overlappingTables[0];
			// An overlapping image box can describe the whole table. Only crop
			// the part on one side when the original PDF confirms the boundary.
			let crop: PdfCrop | undefined;
			let tableMember: typeof table | undefined = table;
			if (!table) {
				if (options.rebuildPdfTextTables) {
					const embedded = vector?.embeddedImages.find(image => pdfCropOverlap(original, image) >=
						0.8 * Math.max(original.width * original.height, image.width * image.height));
					if (embedded) {
						if (usedEmbedded.has(embedded)) return [];
						usedEmbedded.add(embedded);
					}
				}
				const padded = pdfPictureCrop(canvas, context, bbox, headings);
				// Printed forms often have an outer and inner stroked frame.
				// The detector may omit the title or clip the last line.
				const frame = options.rebuildPdfTextTables && vector?.graphics.find(g =>
					g.width * g.height < canvas.width * canvas.height * 0.65 &&
					pdfCropOverlap(g, original) > Math.max(g.width * g.height, original.width * original.height) * 0.73 &&
					vector.graphics.some(inner => inner.x > g.x && inner.y > g.y &&
						inner.x + inner.width < g.x + g.width && inner.y + inner.height < g.y + g.height &&
						inner.width > g.width * 0.94 && inner.height > g.height * 0.94));
				if (frame) {
					padded.x = Math.max(0, Math.floor(frame.x) - 4);
					padded.y = Math.max(0, Math.floor(frame.y) - 4);
					padded.width = Math.min(canvas.width, Math.ceil(frame.x + frame.width) + 4) - padded.x;
					padded.height = Math.min(canvas.height, Math.ceil(frame.y + frame.height) + 4) - padded.y;
				}
				// A heading just to the left of a diagram can share its top
				// margin. Order by the actual start of the diagram.
				if (!frame && options.rebuildPdfTextTables && padded.y < original.y && headings.some(h =>
					h[2] <= bbox[0] && h[1] < bbox[1] && h[3] >= padded.y * 1000 / canvas.height)) {
					readingOrigins.set(padded, original);
				}
				crop = tables.some(candidate => pdfCropOverlap(padded, candidate.bounds) > 0) ? original : padded;
			} else if (overlappingTables.length === 1) {
				const { bounds } = table;
				const overlap = pdfCropOverlap(original, bounds);
				const inside = overlap === original.width * original.height;
				if (inside && overlap < bounds.width * bounds.height * 0.5) {
					if (rebuilt.has(table)) return [];
					if (vectorCrops.get(table)?.some(crop => pdfCropOverlap(original, crop) > 0)) return [];
					crop = table.cropCell(original);
				} else if (table.grid && overlap >= bounds.width * bounds.height * 0.65) {
					const above = bounds.y - original.y;
					const below = original.y + original.height - bounds.y - bounds.height;
					// Small protrusions are normally detector jitter around the table.
					const minFigureHeight = Math.max(12, canvas.height * 0.025);
					if (above >= minFigureHeight && below < minFigureHeight) {
						crop = { ...original, height: above };
					} else if (below >= minFigureHeight && above < minFigureHeight) {
						crop = { ...original, y: bounds.y + bounds.height, height: below };
					}
					if (crop) tableMember = undefined;
					else return [];
				}
			}
			if (!crop) {
				for (const candidate of overlappingTables) candidate.unsafe = true;
				return [];
			}
			if (crop.width <= 0 || crop.height <= 0) return [];
			if (options.rebuildPdfTextTables && !tableMember) {
				// The layout detector can return two nearly identical picture
				// boxes. Use their coverage once so caption order stays intact.
				const current = crop;
				const duplicate = independentFigures.find(figure => pdfCropOverlap(figure, current) >=
					0.8 * Math.max(figure.width * figure.height, current.width * current.height));
				if (duplicate) {
					const right = Math.max(duplicate.x + duplicate.width, crop.x + crop.width);
					const bottom = Math.max(duplicate.y + duplicate.height, crop.y + crop.height);
					duplicate.x = Math.min(duplicate.x, crop.x);
					duplicate.y = Math.min(duplicate.y, crop.y);
					duplicate.width = right - duplicate.x;
					duplicate.height = bottom - duplicate.y;
					return [];
				}
				independentFigures.push(crop);
			}
			figureIndex++;
			if (tableMember) {
				tableMember.figures.add(figureIndex);
				membership.set(figureIndex, tableMember);
			}
			return [crop];
		});
		// Resolve nested detections before masking or saving. Cell references
		// use 1-based figure IDs, so only compact independent local images.
		if (options.rebuildPdfTextTables && !membership.size) {
			const nested = independentFigures.filter(box => independentFigures.some(other =>
				other !== box && other.width * other.height > box.width * box.height &&
				pdfCropOverlap(box, other) >= box.width * box.height * 0.95));
			for (const box of nested) figures.splice(figures.indexOf(box), 1);
			figureIndex = figures.length;
		}
		for (const [table, crops] of vectorCrops) {
			for (const crop of crops) {
				figures.push(crop);
				table.figures.add(++figureIndex);
				membership.set(figureIndex, table);
			}
			if (crops.length) options.onOcrLog?.(`Located ${crops.length} graphic cells using PDF vector paths`);
		}

		for (const image of screenshots) {
			const x = Math.max(0, Math.floor(image.x)), y = Math.max(0, Math.floor(image.y));
			const width = Math.min(canvas.width, Math.ceil(image.x + image.width)) - x;
			const height = Math.min(canvas.height, Math.ceil(image.y + image.height)) - y;
			if (width > 0 && height > 0) figures.push({ x, y, width, height });
		}
		if (screenshots.size) options.onOcrLog?.(`Kept ${screenshots.size} embedded screenshot(s) as original images`);

		const formulas = new Set<PdfCrop>();
		if (options.rebuildPdfTextTables && options.image) {
			for (const region of layout ?? []) {
				if (region.category !== "Formula" || !("bbox" in region) || (region.confidence ?? 1) < 0.55) continue;
				const crop = exactPdfCrop(canvas, region.bbox);
				if (!crop.width || !crop.height || [...figures, ...tables.map(table => table.bounds)]
					.some(block => pdfCropOverlap(block, crop) > 0)) continue;
				if (headings.some(heading => pdfCropOverlap(exactPdfCrop(canvas, heading), crop) > 0)) continue;
				formulas.add(crop);
				figures.push(crop);
			}
		}
		const rebuiltBounds = [...rebuilt.keys()].map(table => table.bounds);
		const hiddenMargins = (layout ?? []).flatMap(region => {
			if (!("bbox" in region) || !shouldFilterPdfMargin(options, region.category)) return [];
			if (region.category === "Page-header" && options.rebuildPdfTextTables) {
				const header = exactPdfCrop(canvas, region.bbox);
				// A title aligned with a table and immediately above it can be
				// mislabeled as a running header by the layout model.
				const nearbyTableTitle = rebuiltBounds.some(table => {
					const gap = table.y - header.y - header.height;
					return gap >= -5 && gap <= canvas.height * 0.045 &&
						Math.abs(table.x - header.x) <= canvas.width * 0.035;
				});
				if (nearbyTableTitle) return [];
			}
			return [region.bbox];
		});
		if (figures.length) options.onOcrLog?.(`Masked ${figures.length} confirmed figure regions before text OCR`);
		const documentText = renderPdfTextInput(canvas, figures, hiddenMargins, rebuiltBounds, Boolean(options.rebuildPdfTextTables));
		let regions: PdfLayoutRegion[] | null;
		let position = (box: PdfCrop) => box.y * 1000 / canvas.height;
		try {
			if (options.rebuildPdfTextTables && layout) {
				const hints = layout.flatMap(region => "bbox" in region &&
					(region.category === "Text" || region.category === "Caption" || region.category === "Footnote" ||
						region.category === "Title" || region.category === "Section-header" || region.category === "List-item")
					? [exactPdfCrop(canvas, region.bbox)] : []);
				({ regions, position } = await recognizePositionedPdfText(documentText, options.ocr, options, hints,
					[...figures, ...rebuiltBounds]));
			} else {
				regions = await recognizePdfLayout(documentText.toDataURL("image/jpeg", 0.92), options.ocr, options,
					"text", options.rebuildPdfTextTables ? 0 : figures.length);
			}
		} finally {
			if (documentText !== canvas) {
				documentText.width = 0;
				documentText.height = 0;
			}
		}
		await options.waitIfPaused?.();
		if (!layout || !regions) {
			const recoveredText = regions?.flatMap(region => "text" in region ? [region.text] : []).join("\n\n")
				|| await readPdfText(page).catch(() => "");
			const text = [recoveredText, ...rebuilt.values()].filter(Boolean).join("\n\n");
			await options.waitIfPaused?.();
			if (!options.image) return text;
			options.onPdfExtractingImages?.();
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
			if (!blob) throw new Error("Could not preserve the original PDF page.");
			const bytes = await blob.arrayBuffer();
			await options.waitIfPaused?.();
			const image = `![PDF page](${await options.image(bytes, "image/png")})`;
			options.onOcrLog?.("OCR fallback: original page image saved");
			return text ? `${text}\n\n${image}` : image;
		}
		if (options.rebuildPdfTextTables && !figures.length && !tables.length) {
			const text = regions.flatMap(r => "text" in r ? [r.text] : []).join("\n");
			const label = pdfContentsLabel(text);
			if (label) {
				const lines = await readContentsRows(context, options);
				if (lines) {
					// Replace only the matched rows, retaining any surrounding prose.
					const entries = lines.map(line => {
						const top = position(line);
						const delta = Math.abs(position({ ...line, y: line.y + 1 }) - top);
						return { top, margin: delta * line.height, text: line.text };
					});
					regions = regions.filter(r => {
						if (!("text" in r) || !("top" in r) || r.top === undefined) return true;
						const y = r.top;
						return !entries.some(e => y >= e.top - e.margin * 0.45 && y <= e.top + e.margin);
					});
					for (const { top, text } of entries) regions.push({ category: "Text", top, text });
					const order = (r: PdfLayoutRegion) => "top" in r ? r.top ?? 0 : 0;
					regions.sort((a, b) => order(a) - order(b));
				}
			}
		}
		const blocks: string[] = [];
		const picture = createEl("canvas");
		try {
			const links: string[] = [];
			if (options.image && figures.length) options.onPdfExtractingImages?.();
			const saveCrop = async (region: PdfCrop): Promise<string> => {
				if (!options.image) return "";
				await options.waitIfPaused?.();
				const { x, y, width, height } = region;
				picture.width = width;
				picture.height = height;
				const crop = picture.getContext("2d");
				if (!crop) throw new Error("Could not crop a PDF picture.");
				crop.drawImage(canvas, x, y, width, height, 0, 0, width, height);
				const blob = await new Promise<Blob | null>(resolve => picture.toBlob(resolve, "image/png"));
				if (!blob) throw new Error("Could not encode a PDF picture.");
				const bytes = await blob.arrayBuffer();
				await options.waitIfPaused?.();
				return options.image(bytes, "image/png");
			};
			for (const region of figures) links.push(await saveCrop(region));
			const handledTables = new Set(rebuilt.keys());
			const recoverTable = async (table: typeof tables[number], reason: string): Promise<string> => {
				const { bounds } = table;
				if (vector) {
					try {
						const html = await renderVectorTable(canvas, bounds, vector, options, []);
						if (html) return html;
					} catch {
						options.signal?.throwIfAborted();
						reason += "; vector cell OCR failed";
					}
				}
				const src = await saveCrop(bounds);
				if (src) options.onOcrLog?.(`Table fallback: original table image saved · ${reason}`);
				return src ? `![PDF table](${src})` : "";
			};
			if (options.rebuildPdfTextTables) {
				const elements: PageElement[] = [];
				const add = (kind: PageElement["kind"], bounds: PdfCrop, markdown: string) =>
					elements.push({ kind, bounds, markdown, order: position(readingOrigins.get(bounds) ?? bounds) });
				for (const [table, html] of rebuilt) add("table", table.bounds, html);
				for (const table of tables) {
					if (rebuilt.has(table) || !(table.unsafe || table.figures.size || table.containsPictures)) continue;
					const md = await recoverTable(table, "unresolved local table");
					if (md) add("table", table.bounds, md);
				}
				for (const [index, link] of links.entries()) {
					if (!link || membership.has(index + 1)) continue;
					const image = figures[index];
					const formula = formulas.has(image);
					add(formula ? "formula" : "picture", image, `![${formula ? "PDF formula" : ""}](${link})`);
				}
				for (const region of regions) {
					if (!("text" in region)) continue;
					const bounds = "bounds" in region && region.bounds || { x: 0, y: 0, width: 0, height: 0 };
					elements.push({ kind: "text", bounds, order: "top" in region ? region.top ?? 0 : 0, markdown: region.text });
				}
				return renderPage(elements);
			}
			const placed = new Set<number>();
			const lines: string[] = [];
			const flushLines = () => {
				if (lines.length) blocks.push(lines.splice(0).join("\n"));
			};
			for (const region of regions) {
				if (region.category === "Text" && "text" in region && region.top !== undefined) {
					lines.push(region.text);
					continue;
				}
				flushLines();
				if (region.category === "TableContent") {
					const table = tables.find(candidate => !handledTables.has(candidate) &&
						boxContainsCenter(candidate.bbox, region.bbox) && boxContainsCenter(region.bbox, candidate.bbox));
					if (table) handledTables.add(table);
					const used = new Set<number>();
					const marker = /\bSEMLINK[\s_-]+FIGURE[\s:_-]+(\d+)\b/gi;
					let valid = true;
					const html = region.text.replace(/<(td|th)\b[^>]*>[\s\S]*?<\/\1>/gi, cell =>
						cell.replace(marker, (_, number: string) => {
							const id = Number(number);
							const src = links[id - 1];
							if (!table?.figures.has(id) || used.has(id) || !src) { valid = false; return ""; }
							used.add(id);
							const escaped = src.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
							return `<img src="${escaped}" alt="">`;
						}));
					const reason = table?.unsafe ? "graphic crosses or touches an uncertain cell boundary"
						: !valid || marker.test(html) ? "invalid or repeated graphic marker"
						: table && (used.size !== table.figures.size || (table.containsPictures && !used.size)) ? "missing graphic marker" : "";
					if (table && reason) {
						blocks.push(await recoverTable(table, reason) || region.text.replace(marker, ""));
					} else blocks.push(html.replace(marker, ""));
				} else if ("text" in region) blocks.push(region.text);
				if (region.category === "PictureReference" && !membership.has(region.index) && links[region.index - 1] && !placed.has(region.index)) {
					blocks.push(`![](${links[region.index - 1]})`);
					placed.add(region.index);
				}
			}
			flushLines();
			for (const table of tables) {
				if ((table.unsafe || table.figures.size || table.containsPictures) && !handledTables.has(table)) {
					blocks.push(await recoverTable(table, "could not match the OCR table to its layout region"));
				}
			}
			for (const [index, link] of links.entries()) {
				if (link && !membership.has(index + 1) && !placed.has(index + 1)) blocks.push(`![](${link})`);
			}
			return blocks.filter(Boolean).join("\n\n");
		} finally {
			picture.width = 0;
			picture.height = 0;
		}
	} finally { releasePdfLayout(prepared); }
}

async function extractPdfImages(page: PdfPage, ops: PdfJs["OPS"], options: DocumentConversionOptions): Promise<string[]> {
	if (!options.image) return [];
	const { fnArray, argsArray } = await page.getOperatorList();
	const seen = new Set<string>();
	const links: string[] = [];
	for (const [index, op] of fnArray.entries()) {
		const source = argsArray[index]?.[0];
		let image: PdfImage | null;
		if ((op === ops.paintImageXObject || op === ops.paintImageXObjectRepeat) && typeof source === "string") {
			if (seen.has(source)) continue;
			seen.add(source);
			const store = source.startsWith("g_") ? page.commonObjs : page.objs;
			image = await new Promise<PdfImage | null>(resolve => store.get(source, resolve));
		} else if (op === ops.paintInlineImageXObject && source && typeof source === "object") {
			image = source as PdfImage;
		} else continue;
		await options.waitIfPaused?.();
		const bytes = image && await encodePdfImage(image);
		if (bytes) links.push(`![](${await options.image(bytes, "image/png")})`);
	}
	return links;
}

function xml(source: string): Document {
	const doc = new DOMParser().parseFromString(source, "application/xml");
	if (doc.getElementsByTagName("parsererror").length) throw new Error("文档 XML 已损坏");
	return doc;
}

/** Legacy PowerPoint stores text in bounded, nested binary records. */
function legacyPpt(data: ArrayBuffer, onProgress: DocumentConversionOptions["onProgress"]): string {
	const compound = read(new Uint8Array(data), { type: "array" });
	const stream = find(compound, "/PowerPoint Document");
	if (!stream?.content) throw new Error("无法读取 PPT，文件可能已加密或损坏");
	const bytes = Uint8Array.from(stream.content as Uint8Array);
	const view = new DataView(bytes.buffer);
	const parts: string[] = [];
	let slideRecords = 0;
	let listedSlides = 0;
	const walk = (start: number, end: number, depth: number, slideList = false): void => {
		if (depth > 64) throw new Error("PPT 记录层级过深");
		for (let p = start; p + 8 <= end;) {
			const options = view.getUint16(p, true);
			const type = view.getUint16(p + 2, true);
			const length = view.getUint32(p + 4, true);
			const next = p + 8 + length;
			if (next > end) throw new Error("PPT 记录已损坏");
			// SlideListWithText instance 0 contains slides, other instances contain masters or notes.
			if (type === 1006) slideRecords++;
			if (slideList && type === 1011) listedSlides++;
			if ((options & 15) === 15) {
				const isSlideList = type === 4080 && (options >> 4) === 0;
				if (isSlideList) listedSlides = 0;
				walk(p + 8, next, depth + 1, isSlideList);
			}
			else if (type === 4000 || type === 4008) {
				const text = new TextDecoder(type === 4000 ? "utf-16le" : "windows-1252")
					.decode(bytes.subarray(p + 8, next)).replace(/\r/g, "\n").replace(/\0/g, "").trim();
				if (text) parts.push(text);
			}
			p = next;
		}
	};
	walk(0, bytes.length, 0);
	const total = listedSlides || slideRecords;
	if (total) onProgress?.(total, total);
	return parts.join("\n\n");
}

function characterCount(text: string): number {
	let count = 0;
	for (const char of text) if (!/\s/u.test(char)) count++;
	return count;
}

export async function convertDocument(name: string, data: ArrayBuffer, options: DocumentConversionOptions = {}): Promise<string> {
	const ext = name.split(".").pop()?.toLowerCase();
	let result = "";
	if (ext === "txt") {
		const bytes = new Uint8Array(data);
		if (bytes[0] === 0xff && bytes[1] === 0xfe) result = new TextDecoder("utf-16le").decode(bytes);
		else if (bytes[0] === 0xfe && bytes[1] === 0xff) result = new TextDecoder("utf-16be").decode(bytes);
		else {
			try { result = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
			catch { result = new TextDecoder("gb18030").decode(bytes); }
		}
		options.onCharacterCount?.(characterCount(result));
	} else if (ext === "docx") {
		const { convertToHtml, images } = await import("mammoth");
		const turndown = await import("turndown");
		const { default: TurndownService } = turndown as typeof turndown & { default: typeof turndown };
		// A Node Buffer also works when the file came from a different Obsidian window.
		const embedded: { data: ArrayBuffer; type: string }[] = [];
		let imageError: Error | undefined;
		const converted = await convertToHtml({ buffer: Buffer.from(new Uint8Array(data)) }, {
			externalFileAccess: false,
			convertImage: options.image && images.imgElement(async image => {
				try {
					const bytes = await image.readAsArrayBuffer();
					const id = embedded.push({ data: bytes, type: image.contentType }) - 1;
					return { src: `https://semlink.invalid/converter-image/${id}` };
				} catch (error) {
					imageError = error instanceof Error ? error : new Error(String(error));
					throw imageError;
				}
			}),
		});
		if (imageError) throw imageError;
		if (options.onCharacterCount) {
			const body = new DOMParser().parseFromString(converted.value, "text/html").body;
			options.onCharacterCount(characterCount(body.textContent ?? ""));
		}
		const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
		const sources = new Map<string, string>();
		service.addRule("tables", {
			filter: "table",
			replacement: (_content, node) => {
				const table = node as HTMLTableElement;
				const cells = Array.from(table.rows, row => Array.from(row.cells));
				if (cells.some(row => row.some(cell => cell.colSpan > 1 || cell.rowSpan !== 1))) {
					const sanitized = sanitizeHTMLToDom(table.outerHTML).querySelector("table");
					if (sanitized) {
						for (const image of Array.from(sanitized.querySelectorAll("img"))) {
							const source = sources.get(image.getAttribute("src") ?? "");
							if (source) image.setAttribute("src", source);
						}
						return `\n\n${sanitized.outerHTML.replace(/\r?\n/g, "&#10;")}\n\n`;
					}
				}
				const rows = cells.map(row => row.map(cell =>
					service.turndown(cell.innerHTML).replace(/\|/g, "\\|").replace(/\n/g, "<br>")));
				const width = Math.max(0, ...rows.map(row => row.length));
				if (!width) return "";
				const line = (row: string[]) => "| " + Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ") + " |";
				return "\n\n" + [line(rows[0]), line(Array.from({ length: width }, () => "---")), ...rows.slice(1).map(line)].join("\n") + "\n\n";
			},
		});
		if (options.image) {
			for (const [index, entry] of embedded.entries()) {
				sources.set(`https://semlink.invalid/converter-image/${index}`, await options.image(entry.data, entry.type));
			}
			service.addRule("converterImages", {
				filter: "img",
				replacement: (_content, node) => {
					const source = sources.get(node.getAttribute("src") ?? "");
					const alt = (node.getAttribute("alt") ?? "").replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ");
					return source ? `![${alt}](${source})` : "";
				},
			});
		}
		result = service.turndown(converted.value);
	} else if (ext === "pptx") {
		const { unzipSync, strFromU8 } = await import("fflate");
		const files = unzipSync(new Uint8Array(data));
		const presentation = xml(strFromU8(files["ppt/presentation.xml"]));
		const rels = xml(strFromU8(files["ppt/_rels/presentation.xml.rels"]));
		const targets = new Map(Array.from(rels.getElementsByTagNameNS("*", "Relationship")).map(rel => [rel.getAttribute("Id"), rel.getAttribute("Target")!]));
		const slides: string[] = [];
		// Section extensions repeat slide IDs without relationship IDs.
		const root = presentation.documentElement;
		const list = Array.from(root.getElementsByTagNameNS(root.namespaceURI, "sldIdLst")).find(n =>
			n.parentNode === root);
		const slideIds = Array.from(list?.getElementsByTagNameNS(root.namespaceURI, "sldId") ?? []).filter(n =>
			n.parentNode === list);
		if (!slideIds.length) throw new Error("PPTX 未找到幻灯片列表");
		await options.waitIfPaused?.();
		options.onProgress?.(0, slideIds.length);
		for (const slide of slideIds) {
			await options.waitIfPaused?.();
			const id = Array.from(slide.attributes).find(attr =>
				attr.localName === "id" && attr.namespaceURI?.endsWith("/relationships"))?.value;
			const target = targets.get(id ?? null);
			const path = target?.startsWith("/") ? target.slice(1) : posix.join("ppt", target ?? "");
			if (!files[path]) throw new Error(`PPTX 第 ${slides.length + 1} 页幻灯片缺失（${target || id || "无关联 ID"}）`);
			const doc = xml(strFromU8(files[path]));
			const slideDir = posix.dirname(path);
			const relations = files[posix.join(slideDir, "_rels", posix.basename(path) + ".rels")];
			const imageTargets = new Map((relations && options.image ? Array.from(xml(strFromU8(relations)).getElementsByTagNameNS("*", "Relationship")) : [])
					.filter(rel => rel.getAttribute("Type")?.endsWith("/image") && rel.getAttribute("TargetMode") !== "External")
					.map(rel => [rel.getAttribute("Id"), rel.getAttribute("Target")]));
			slides.push(await renderPresentationSlide(doc, slides.length + 1, async blip => {
					const reference = imageTargets.get(blip.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed"));
					if (!reference || !options.image) return;
					const imageBytes = files[reference.startsWith("/") ? reference.slice(1) : posix.join(slideDir, reference)];
					const ext = reference.split(".").pop()?.toLowerCase() ?? "";
					const type = ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", svg: "image/svg+xml", bmp: "image/bmp", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf" } as Record<string, string>)[ext];
					if (imageBytes && type) return `![](${await options.image(Uint8Array.from(imageBytes).buffer, type)})`;
			}));
			await options.waitIfPaused?.();
			options.onMarkdownChunk?.(slides[slides.length - 1]);
			options.onProgress?.(slides.length, slideIds.length);
		}
		result = slides.join("\n\n---\n\n");
	} else if (ext === "ppt") result = legacyPpt(data, options.onProgress);
	else if (ext === "pdf") {
		const pdfjs = await loadPdfJs() as PdfJs;
		const task = pdfjs.getDocument({ data: new Uint8Array(data) });
		try {
			const pdf = await task.promise;
			const pages: string[] = [];
			await options.waitIfPaused?.();
			if (pdf.numPages) options.onProgress?.(0, pdf.numPages);
			const concurrency = options.ocr ? options.ocrConcurrency ?? 5 : 1;
			const lookahead = Math.min(concurrency, 3);
			const prepared = new Map<number, Promise<PreparedPdfLayout>>();
			let preparation = Promise.resolve();
			let nextPreparation = 1;
			let failed = false;
			const queuePreparation = (through: number): void => {
				while (nextPreparation <= Math.min(through, pdf.numPages)) {
					const number = nextPreparation++;
					const entry = preparation.then(async () => {
						if (failed) throw new Error("PDF conversion stopped");
						options.signal?.throwIfAborted();
						const page = await pdf.getPage(number);
						try {
							const result = await preparePdfLayout(page, pdfjs.OPS, options.signal);
							options.onOcrLog?.(`[${number}/${pdf.numPages}] Local PDF preparation complete`);
							return result;
						} catch (error) {
							page.cleanup();
							throw error;
						}
					});
					prepared.set(number, entry);
					// Workers observe failures when they consume a page.
					preparation = entry.then(() => {}, () => {});
				}
			};
			let hasNativeText = false;
			const processPage = async (i: number): Promise<string> => {
				let body: string;
				if (options.ocr) {
					queuePreparation(i + lookahead);
					const entry = prepared.get(i);
					if (!entry) throw new Error("PDF preparation queue lost a page");
					prepared.delete(i);
					body = await convertPdfLayout(await entry, {
						...options,
						onOcrLog: message => options.onOcrLog?.(`[${i}/${pdf.numPages}] ${message}`),
					});
				} else {
					const page = await pdf.getPage(i);
					try {
						const text = await readPdfText(page);
						hasNativeText ||= Boolean(text.trim());
						if (text.trim() && options.image) {
							const layout = await preparePdfLayout(page, pdfjs.OPS, options.signal).catch(() => undefined);
							options.signal?.throwIfAborted();
							if (layout) {
								try {
									const native = await readNativeLayout(layout, options);
									if (native) return native;
								} finally { layout.canvas.width = layout.canvas.height = 0; }
							}
						}
						if (options.image) options.onPdfExtractingImages?.();
						const images = await extractPdfImages(page, pdfjs.OPS, options);
						body = [text, ...images].filter(Boolean).join("\n\n");
					} finally { page.cleanup(); }
				}
				return body;
			};
			const formatPdfPage = (body: string, pageNumber: number): string =>
				options.hidePdfPageNumbers ? body : `## ${pageNumber}\n\n${body}`;

			const ready = new Map<number, string>();
			let nextPage = 1;
			let nextOutput = 1;
			let completed = 0;
			const worker = async (): Promise<void> => {
				try {
					while (!failed && nextPage <= pdf.numPages) {
						await options.waitIfPaused?.();
						options.signal?.throwIfAborted();
						if (failed || nextPage > pdf.numPages) return;
						const pageNumber = nextPage++;
						const prefix = `[${pageNumber}/${pdf.numPages}] `;
						options.onOcrLog?.(prefix + "Page started");
						const markdown = await processPage(pageNumber).catch(error => {
							options.onOcrLog?.(prefix + (options.signal?.aborted ? "Page stopped" : "Page failed"));
							throw error;
						});
						await options.waitIfPaused?.();
						options.signal?.throwIfAborted();
						ready.set(pageNumber, markdown);
						options.onOcrLog?.(prefix + (markdown.trim() ? "Page complete" : "Page empty"));
						while (ready.has(nextOutput)) {
							const body = ready.get(nextOutput);
							const pageNumber = nextOutput++;
							ready.delete(pageNumber);
							if (body) {
								const chunk = formatPdfPage(body, pageNumber);
								pages.push(chunk);
								options.onMarkdownChunk?.(chunk);
							}
						}
						options.onProgress?.(++completed, pdf.numPages);
					}
				} catch (error) {
					failed = true;
					throw error;
				}
			};
			const outcomes = await Promise.allSettled(Array.from({ length: Math.min(concurrency, pdf.numPages) }, worker));
			const unused = await Promise.allSettled(prepared.values());
			for (const entry of unused) {
				if (entry.status === "fulfilled") releasePdfLayout(entry.value);
			}
			const failure = outcomes.find(outcome => outcome.status === "rejected");
			if (failure) throw failure.reason;
			if (!pages.length) throw new Error("PDF 没有可提取的文本，扫描件需要先进行 OCR");
			if (!options.ocr && !hasNativeText) options.onPdfImageOnly?.();
			result = pages.join(options.hidePdfPageNumbers ? "\n\n" : "\n\n---\n\n");
		} finally { await task.destroy(); }
	} else throw new Error("不支持的文件格式");
	if (!result.trim()) throw new Error("文档中没有可提取的文本");
	return result.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim() + "\n";
}
