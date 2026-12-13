export interface PdfBlockRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface TextBlock {
	area: PdfBlockRect;
	ink: PdfBlockRect | undefined;
}

function overlap(start: number, end: number, first: number, last: number): number {
	return Math.max(0, Math.min(end, last) - Math.max(start, first));
}

export function planPdfTextBlocks(
	context: CanvasRenderingContext2D, page: PdfBlockRect, hints: PdfBlockRect[], anchors: PdfBlockRect[],
): TextBlock[] {
	const { width, height } = page;
	const { data } = context.getImageData(0, 0, width, height);
	const step = 2;
	const columns = Math.ceil(width / step), rows = Math.ceil(height / step);
	const ink = new Uint8Array(columns * rows);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const p = (y * width + x) * 4;
			if (data[p + 3] > 127 && Math.min(data[p], data[p + 1], data[p + 2]) < 215) {
				ink[Math.floor(y / step) * columns + Math.floor(x / step)] = 1;
			}
		}
	}
	const touches = (a: PdfBlockRect, b: PdfBlockRect) =>
		overlap(a.x, a.x + a.width, b.x, b.x + b.width) > 0 &&
		overlap(a.y, a.y + a.height, b.y, b.y + b.height) > 0;
	const minimumBand = Math.max(42, Math.round(height * 0.029));
	const blank = Math.max(6, Math.round(height * 0.003));
	const tolerance = Math.max(12, Math.round(height * 0.019));

	const slice = (area: PdfBlockRect) => {
		const l = Math.floor(area.x / step), t = Math.floor(area.y / step);
		const r = Math.ceil((area.x + area.width) / step), b = Math.ceil((area.y + area.height) / step);
		const horizontal = new Uint16Array(b - t);
		const vertical = new Uint16Array(r - l);
		for (let y = t; y < b; y++) {
			for (let x = l; x < r; x++) {
				if (!ink[y * columns + x]) continue;
				horizontal[y - t]++;
				vertical[x - l]++;
			}
		}
		const lastOccupied = (projection: Uint16Array) => {
			let index = projection.length - 1;
			while (index >= 0 && !projection[index]) index--;
			return index;
		};
		const firstX = vertical.findIndex(value => value > 0), lastX = lastOccupied(vertical);
		const firstY = horizontal.findIndex(value => value > 0), lastY = lastOccupied(horizontal);
		const bounds = firstX < 0 ? undefined : {
			x: (l + firstX) * step, y: (t + firstY) * step,
			width: (lastX + 1 - firstX) * step, height: (lastY + 1 - firstY) * step,
		};
		return { horizontal, vertical, l, t, bounds };
	};

	const blankCuts = (projection: Uint16Array, origin: number, minSize: number, targets: number[] = []): number[] => {
		const cuts = new Set<number>();
		let run = -1;
		for (let i = 0; i <= projection.length; i++) {
			if (i < projection.length && !projection[i]) {
				if (run === -1) run = i;
			} else if (run !== -1) {
				if ((i - run) * step >= minSize) {
					const center = (origin + Math.floor((run + i) / 2)) * step;
					if (!targets.length) cuts.add(center);
					const first = (origin + run) * step + 2;
					const last = (origin + i) * step - 2;
					for (const target of targets) {
						const cut = Math.max(first, Math.min(last, target));
						if (Math.abs(cut - target) <= tolerance) cuts.add(Math.round(cut / step) * step);
					}
				}
				run = -1;
			}
		}
		return [...cuts];
	};

	let remainingCuts = 11;
	const partition = (area: PdfBlockRect): TextBlock[] => {
		const { horizontal, vertical, l, t, bounds } = slice(area);
		if (!bounds || remainingCuts === 0) return [{ area, ink: bounds }];
		const localHints = hints.filter(hint => touches(area, hint));
		const localAnchors = anchors.filter(anchor => touches(area, anchor));
		// A true column break has ink and overlapping layout regions on both
		// sides. A white gutter alone can belong to a single indented paragraph.
		const columnCandidates = blankCuts(vertical, l, Math.max(16, width * 0.018));
		const column = columnCandidates.find(x => {
			if (x <= bounds.x + width * 0.15 || x >= bounds.x + bounds.width - width * 0.15 ||
				localAnchors.some(a => a.x < x && x < a.x + a.width)) return false;
			const left = localHints.filter(h => h.x + h.width <= x + 4);
			const right = localHints.filter(h => h.x >= x - 4);
			return left.some(a => right.some(b => overlap(a.y, a.y + a.height, b.y, b.y + b.height) >=
				Math.min(a.height, b.height, height * 0.075) * 0.65));
		});
		if (column !== undefined) {
			remainingCuts--;
			return [
				...partition({ ...area, width: column - area.x }),
				...partition({ ...area, x: column, width: area.x + area.width - column }),
			];
		}

		const pairs = localHints.flatMap(left => localHints.flatMap(right => {
			if (left.x + left.width + width * 0.018 > right.x ||
				Math.min(left.width, right.width) < width * 0.12 ||
				overlap(left.y, left.y + left.height, right.y, right.y + right.height) <
					Math.min(left.height, right.height) * 0.65) return [];
			return [{ top: Math.min(left.y, right.y), bottom: Math.max(left.y + left.height, right.y + right.height) }];
		}));
		const columnTop = pairs.length ? Math.min(...pairs.map(pair => pair.top)) : Infinity;
		const columnBottom = pairs.length ? Math.max(...pairs.map(pair => pair.bottom)) : -Infinity;
		const edges = [...localHints, ...localAnchors].flatMap(box => [box.y, box.y + box.height]);
		const candidates = blankCuts(horizontal, t, blank, edges).filter(y =>
			y >= area.y + minimumBand && y <= area.y + area.height - minimumBand &&
			y > bounds.y && y < bounds.y + bounds.height &&
			!localAnchors.some(anchor => anchor.y < y && y < anchor.y + anchor.height));
		if (!candidates.length) return [{ area, ink: bounds }];
		const preferred = candidates.filter(y => y <= columnTop && columnTop - y <= tolerance ||
			y >= columnBottom && y - columnBottom <= tolerance);
		const center = area.y + area.height / 2;
		const choices = preferred.length ? preferred : candidates;
		const row = choices.reduce((best, next) => Math.abs(next - center) < Math.abs(best - center) ? next : best);

		remainingCuts--;
		return [
			...partition({ ...area, height: row - area.y }),
			...partition({ ...area, y: row, height: area.y + area.height - row }),
		];
	};

	return partition(page);
}
