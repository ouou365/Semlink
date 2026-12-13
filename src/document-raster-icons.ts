interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface InkBounds {
	left: number;
	top: number;
	right: number;
	bottom: number;
}
interface InkComponent { width: number; height: number; pixels: number }

function include(bounds: InkBounds, x: number, y: number): void {
	bounds.left = Math.min(bounds.left, x);
	bounds.top = Math.min(bounds.top, y);
	bounds.right = Math.max(bounds.right, x);
	bounds.bottom = Math.max(bounds.bottom, y);
}

function measureCell(context: CanvasRenderingContext2D, cell: Rect) {
	// Keep the grid strokes out of the source crop, even where rules are thick.
	const x = Math.ceil(cell.x) + 3, y = Math.ceil(cell.y) + 3;
	const width = Math.floor(cell.x + cell.width) - x - 3;
	const height = Math.floor(cell.y + cell.height) - y - 3;
	if (width <= 0 || height <= 0) return;
	const { data } = context.getImageData(x, y, width, height);
	const strong: InkBounds = { left: width, top: height, right: -1, bottom: -1 };
	const soft = { ...strong };
	const mask = new Uint8Array(width * height);
	let ink = 0;
	for (let pixel = 0; pixel < mask.length; pixel++) {
		const offset = pixel * 4;
		if (data[offset + 3] < 128) continue;
		const light = Math.min(data[offset], data[offset + 1], data[offset + 2]);
		if (light >= 235) continue;
		const column = pixel % width;
		const row = Math.floor(pixel / width);
		include(soft, column, row);
		if (light >= 170) continue;
		include(strong, column, row);
		mask[pixel] = 1;
		ink++;
	}
	if (ink < 8) return;
	let largest: InkComponent = { width: 0, height: 0, pixels: 0 };
	let outline: InkComponent = largest;
	for (let start = 0; start < mask.length; start++) {
		if (!mask[start]) continue;
		const queue = [start];
		mask[start] = 0;
		const bounds: InkBounds = { left: width, top: height, right: -1, bottom: -1 };
		for (let head = 0; head < queue.length; head++) {
			const pixel = queue[head], column = pixel % width, row = Math.floor(pixel / width);
			include(bounds, column, row);
			for (let v = Math.max(0, row - 1); v <= Math.min(height - 1, row + 1); v++) {
				for (let u = Math.max(0, column - 1); u <= Math.min(width - 1, column + 1); u++) {
					const neighbor = v * width + u;
					if (!mask[neighbor]) continue;
					mask[neighbor] = 0;
					queue.push(neighbor);
				}
			}
		}
		const component = { width: bounds.right - bounds.left + 1, height: bounds.bottom - bounds.top + 1, pixels: queue.length };
		if (component.pixels > largest.pixels) largest = component;
		const side = Math.min(component.width, component.height);
		if (side > Math.min(outline.width, outline.height) &&
			side >= 0.6 * Math.max(component.width, component.height) &&
			component.pixels <= 0.26 * component.width * component.height) outline = component;
	}
	const left = Math.max(0, soft.left - 2), top = Math.max(0, soft.top - 2);
	const right = Math.min(width, soft.right + 3), bottom = Math.min(height, soft.bottom + 3);
	return {
		cell,
		crop: { x: x + left, y: y + top, width: right - left, height: bottom - top },
		ink,
		inkWidth: strong.right - strong.left + 1,
		inkHeight: strong.bottom - strong.top + 1,
		inkCenter: x + (strong.left + strong.right) / 2,
		largest,
		outline,
	};
}

function median(values: number[]): number {
	values.sort((a, b) => a - b);
	return values[Math.floor(values.length / 2)] ?? 0;
}

/** Locate symbol-only raster cells without relying on OCR's character labels. */
export function cropRasterTableIcons(context: CanvasRenderingContext2D, cells: Rect[]): Map<Rect, Rect> {
	const samples = cells.flatMap(cell => {
		const sample = measureCell(context, cell);
		return sample ? [sample] : [];
	});
	const textHeights = samples.flatMap(({ inkWidth, largest }) => {
		const { width, height, pixels } = largest;
		return height >= 6 && inkWidth >= 2 * width && width >= 0.55 * height && width <= 1.45 * height &&
			pixels >= 0.18 * width * height ? [height] : [];
	});
	const textHeight = median(textHeights) || Math.max(7, median(cells.map(cell => cell.height)) * 0.28);
	const columnKey = (cell: Rect) => `${cell.x}:${cell.width}`;
	const narrow = new Map<string, { populated: number; graphics: number }>();
	const isCompactSymbol = (sample: typeof samples[number]) => {
		const { cell, inkWidth, inkHeight, inkCenter, ink } = sample;
		return inkWidth >= 1.2 * textHeight && inkHeight >= 1.35 * textHeight &&
			inkWidth >= 0.5 * inkHeight && inkWidth <= 1.55 * inkHeight &&
			ink <= 0.26 * inkWidth * inkHeight &&
			Math.abs(inkCenter - cell.x - cell.width / 2) <= cell.width * 0.24;
	};
	for (const sample of samples) {
		if (sample.cell.width > 4.8 * textHeight) continue;
		const key = columnKey(sample.cell);
		const column = narrow.get(key) ?? { populated: 0, graphics: 0 };
		column.populated++;
		if (isCompactSymbol(sample)) column.graphics++;
		narrow.set(key, column);
	}

	const icons = new Map<Rect, Rect>();
	for (const sample of samples) {
		const { cell, crop, outline, inkWidth, inkHeight } = sample;
		const column = narrow.get(columnKey(cell));
		const repeated = column && column.graphics >= 3 && column.graphics >= column.populated * 0.7 &&
			isCompactSymbol(sample);
		// A large outlined symbol may have a small label alongside it. Keep
		// that label with the image, while leaving independently laid-out text
		// to OCR when the overall ink extends well beyond the symbol's band.
		const hasOutline = Math.min(outline.width, outline.height) >= 1.65 * textHeight &&
			inkHeight <= outline.height * 1.35 && inkWidth <= outline.width * 3;
		if (repeated || hasOutline) icons.set(cell, crop);
	}
	return icons;
}
