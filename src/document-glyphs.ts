import type { PdfBlockRect as Rect } from "./document-text-blocks";

type Cell = { cell: Rect; crop: Rect };

// The line detector may join isolated letters vertically across a batch.
// For dense character charts compare individual ink silhouettes with local
// font samples. Only accept a chart when most cells independently match.
export function recognizeGlyphChart(source: CanvasRenderingContext2D, items: Cell[]) {
	if (items.length < 12) return;
	const heights = items.map(item => item.crop.height - 4).sort((a, b) => a - b);
	const cap = heights[Math.floor(heights.length / 2)];
	if (cap < 13 || items.filter(({ crop }) => crop.width <= cap * 1.6 &&
		crop.height < cap * 1.8).length < items.length * 0.85) return;

	const offsets = items.filter(({ crop }) => Math.abs(crop.height - 4 - cap) <= 2)
		.map(({ cell, crop }) => crop.y + crop.height - 2 - cell.y - cell.height / 2).sort((a, b) => a - b);
	const baseline = offsets[Math.floor(offsets.length / 2)];
	const sample = createEl("canvas");
	sample.width = sample.height = 96;
	const ctx = sample.getContext("2d", { willReadFrequently: true });
	if (!ctx) return;
	const size = 24;
	const signature = (data: Uint8ClampedArray, width: number, height: number, unit: number) => {
		let left = width, right = -1, top = height, bottom = -1;
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			if (data[(y * width + x) * 4] >= 160) continue;
			left = Math.min(left, x);
			right = Math.max(right, x);
			top = Math.min(top, y);
			bottom = Math.max(bottom, y);
		}
		if (right < left) return;
		const w = right - left + 1, h = bottom - top + 1;
		const pixels = new Float32Array(size * size);
		for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
			const row = top + Math.floor((y + 0.5) * h / size);
			const col = left + Math.floor((x + 0.5) * w / size);
			pixels[y * size + x] = data[(row * width + col) * 4] / 255;
		}
		return { pixels, w: w / unit, h: h / unit };
	};
	const templates = [];
	for (const font of ["Arial", "Times New Roman", "sans-serif"]) {
		ctx.font = "48px " + font;
		const unit = ctx.measureText("H").actualBoundingBoxAscent || 34;
		for (let code = 33; code <= 126; code++) {
			const char = String.fromCharCode(code);
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, 96, 96);
			ctx.fillStyle = "black";
			ctx.fillText(char, 20, 65);
			const match = signature(ctx.getImageData(0, 0, 96, 96).data, 96, 96, unit);
			if (match) templates.push({ ...match, char });
		}
	}
	const matches = new Map<Rect, string>();
	for (const { cell, crop } of items) {
		const { x, y, width, height } = crop;
		const { data } = source.getImageData(x, y, width, height);
		const glyph = signature(data, width, height, cap);
		if (!glyph) continue;
		// Small punctuation loses its distinguishing baseline when scaled
		// to a full glyph. Count the dots and look for a descending tail.
		if (glyph.w <= 0.23 && glyph.h < 0.85) {
			const bands: number[] = [];
			let ink = false;
			for (let row = 0; row < height; row++) {
				let dark = false;
				for (let col = 0; col < width; col++) {
					if (data[4 * (row * width + col)] < 160) { dark = true; break; }
				}
				if (dark && !ink) bands.push(0);
				if (dark) bands[bands.length - 1]++;
				ink = dark;
			}
			const drop = (y + height - 2 - cell.y - cell.height / 2 - baseline) / cap;
			const tail = drop > 0.09 && bands[bands.length - 1] > cap * 0.22;
			if (drop >= -0.09 && drop < 0.33 && (bands.length === 1 || bands.length === 2) &&
				bands[0] <= cap * (tail && bands.length === 1 ? 0.4 : 0.22)) {
				matches.set(cell, bands.length === 2 ? (tail ? ";" : ":") : (tail ? "," : "."));
				continue;
			}
		}
		let best = 0.21, value = "";
		for (const t of templates) {
			const penalty = 0.4 * (Math.abs(t.w - glyph.w) + Math.abs(t.h - glyph.h));
			if (penalty >= best) continue;
			let error = 0;
			for (let i = 0; i < glyph.pixels.length; i++) error += Math.abs(t.pixels[i] - glyph.pixels[i]);
			const score = penalty + error / glyph.pixels.length;
			if (score < best) { best = score; value = t.char; }
		}
		if (value) matches.set(cell, value);
	}
	if (matches.size >= items.length * 0.75) return matches;
}
