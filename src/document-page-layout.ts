import type { PdfBlockRect as Rect } from "./document-text-blocks";

export interface PageElement {
	kind: "text" | "picture" | "formula" | "table";
	bounds: Rect;
	order: number;
	markdown: string;
}

export function intersection(a: Rect, b: Rect): number {
	return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
		Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}

// Small vertical jitter must not reorder a row of diagram labels.
// Require at least three separate labels in the same reading-order block.
function* readingOrder(elements: PageElement[]) {
	const sorted = [...elements].sort((a, b) => a.order - b.order || a.bounds.x - b.bounds.x);
	const label = (item: PageElement) => item.kind === "text" && item.bounds.height > 0 &&
		/^[A-Za-z0-9]{1,3}$/.test(item.markdown);
	for (let i = 0; i < sorted.length; i++) {
		const first = sorted[i];
		if (label(first)) {
			let end = i + 1;
			const a = first.bounds;
			while (end < sorted.length && label(sorted[end])) {
				const b = sorted[end].bounds;
				if (Math.floor(first.order / 1000) !== Math.floor(sorted[end].order / 1000) ||
					Math.abs(a.y - b.y) > Math.min(a.height, b.height) * 0.3) break;
				end++;
			}
			const group = sorted.slice(i, end).sort((l, r) => l.bounds.x - r.bounds.x);
			if (group.length >= 3 && group.every(({ bounds }, j) => !j ||
				bounds.x >= group[j - 1].bounds.x + group[j - 1].bounds.width)) {
				yield { ...first, markdown: group.map(item => item.markdown).join("　") };
				i = end - 1;
				continue;
			}
		}
		yield first;
	}
}

// Keep identical labels in different locations. Suppress only detections of
// the same line at the same page location, including supplemental OCR.
export function renderPage(elements: PageElement[]): string {
	const blocks: string[] = [], lines: string[] = [];
	const seen = new Map<string, Rect[]>();
	const flush = () => { if (lines.length) blocks.push(lines.splice(0).join("\n")); };
	for (const item of readingOrder(elements)) {
		if (!item.markdown) continue;
		if (item.kind !== "text") {
			flush();
			blocks.push(item.markdown);
			continue;
		}
		const key = item.markdown.normalize("NFKC").replace(/\s+/g, "");
		const boxes = seen.get(key) ?? [];
		const box = item.bounds;
		if (box.width && boxes.some(b => intersection(b, box) > 0.75 * Math.min(b.width * b.height, box.width * box.height))) continue;
		boxes.push(box);
		seen.set(key, boxes);
		lines.push(item.markdown);
	}
	flush();
	return blocks.join("\n\n");
}

// Inspect the masked page, not the source artwork. Only retry text-sized ink
// bands with substantial uncovered content, never a rule or a lone speck.
export function uncoveredLines(ctx: CanvasRenderingContext2D, area: Rect, covered: Rect[]): Rect[] {
	const { x, y, width, height } = area;
	const data = ctx.getImageData(x, y, width, height).data;
	const bands: { left: number; right: number; top: number; bottom: number; count: number }[] = [];
	for (let row = 0; row < height; row++) {
		let left = width, right = -1, count = 0;
		for (let col = 0; col < width; col++) {
			const i = (row * width + col) * 4;
			if (data[i + 3] < 128 || data[i] > 175) continue;
			left = Math.min(left, col);
			right = col;
			count++;
		}
		if (count < 3) continue;
		const prev = bands[bands.length - 1];
		if (!prev || row > prev.bottom + 3) bands.push({ left, right, top: row, bottom: row, count });
		else {
			prev.left = Math.min(left, prev.left);
			prev.right = Math.max(right, prev.right);
			prev.bottom = row;
			prev.count += count;
		}
	}
	return bands.flatMap(b => {
		const line = { x: x + b.left, y: y + b.top, width: b.right - b.left + 1, height: b.bottom - b.top + 1 };
		const density = b.count / (line.width * line.height);
		if (line.height < 10 || line.height > ctx.canvas.height * 0.045 || line.width < line.height * 1.3 ||
			density < 0.035 || density > 0.68 || covered.some(box => intersection(box, line) >
				Math.min(line.width, box.width) * line.height * 0.25)) return [];
		return [line];
	});
}
