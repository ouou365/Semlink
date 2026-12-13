// Split printed contents rows at long dotted leaders. Keep the two crops paired
// by source row, even when the text detector skips a title or a page number.
export function contentsRows(ctx: CanvasRenderingContext2D) {
	const { width, height } = ctx.canvas;
	const pixels = ctx.getImageData(0, 0, width, height).data;
	const ink = (x: number, y: number) => pixels[(y * width + x) * 4] < 190;
	const bands: { top: number; bottom: number }[] = [];
	for (let y = 0; y < height; y++) {
		let count = 0;
		for (let x = 0; x < width && count < 3; x++) if (ink(x, y)) count++;
		if (count < 3) continue;
		const last = bands[bands.length - 1];
		if (last && y <= last.bottom + 3) last.bottom = y;
		else bands.push({ top: y, bottom: y });
	}
	return bands.flatMap(({ top, bottom }) => {
		const h = bottom - top + 1;
		if (h < 10 || h > height / 20) return [];
		const runs: { left: number; right: number; depth: number }[] = [];
		for (let x = 0; x < width; x++) {
			let depth = 0;
			for (let y = top; y <= bottom; y++) if (ink(x, y)) depth++;
			if (!depth) continue;
			const last = runs[runs.length - 1];
			if (last && x === last.right + 1) {
				last.right = x;
				last.depth = Math.max(last.depth, depth);
			} else runs.push({ left: x, right: x, depth });
		}
		let start = 0;
		for (const [i, run] of runs.entries()) {
			if (run.depth < h * 0.3 && run.right - run.left < h * 0.35) continue;
			if (start && i - start >= 12 && run.left - runs[start].left > width * 0.22) {
				const crop = (left: number, right: number) => ({ x: left, y: top, width: right - left + 1, height: h });
				return [{ title: crop(runs[0].left, runs[start - 1].right), page: crop(run.left, runs[runs.length - 1].right) }];
			}
			start = i + 1;
		}
		return [];
	});
}
