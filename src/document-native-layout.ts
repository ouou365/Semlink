interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}
type Geometry = { rules?: Box[]; strokes?: Box[]; cells: Box[]; embeddedImages: Box[]; graphics: Box[] };
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
const same = (a: Box, b: Box) =>
	Math.abs(a.x - b.x) < 0.8 &&
	Math.abs(a.y - b.y) < 0.8 &&
	Math.abs(right(a) - right(b)) < 0.8 &&
	Math.abs(bottom(a) - bottom(b)) < 0.8;
function connected(a: Box, b: Box) {
	const dx = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
	const dy = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
	return (Math.abs(dx) < 1.5 && dy > 2) || (Math.abs(dy) < 1.5 && dx > 2);
}

// Text exporters often paint grid lines as very thin filled rectangles.
// Trace closed faces from each top-left intersection rather than guessing
// columns from whitespace. A missing inner divider creates a larger face.
export function ruledCells(rules: Box[], closeLastRow = false) {
	if (rules.length > 5000) return [];
	type Rail = { at: number; start: number; end: number };
	function rails(horizontal: boolean) {
		const all: Rail[] = [];
		for (const r of rules) {
			if (r.width > r.height !== horizontal) continue;
			const at = horizontal ? r.y + r.height / 2 : r.x + r.width / 2;
			const start = horizontal ? r.x : r.y;
			const end = horizontal ? right(r) : bottom(r);
			const rail = { at, start, end };
			for (let j = all.length - 1; j >= 0; j--) {
				const other = all[j];
				if (Math.abs(other.at - at) > 2.6 || other.end < rail.start - 2.6 || other.start > rail.end + 2.6)
					continue;
				rail.start = Math.min(rail.start, other.start);
				rail.end = Math.max(rail.end, other.end);
				all.splice(j, 1);
			}
			all.push(rail);
		}
		return all.sort((a, b) => a.at - b.at);
	}
	const hs = rails(true),
		vs = rails(false);
	if (!hs.length || vs.length < 2 || hs.length * vs.length > 50000) return [];
	const crosses = (h: Rail, v: Rail) =>
		h.start <= v.at + 2.6 && h.end >= v.at - 2.6 && v.start <= h.at + 2.6 && v.end >= h.at - 2.6;
	// Open tables can have no outside stroke or row separators. Infer a
	// seam only when several independent vertical segments restart together.
	const verticals = rules.filter((r) => r.height > r.width);
	if (vs.length >= 3 && hs.length <= 5 && verticals.length >= vs.length * 2) {
		for (const h of [...hs]) {
			const posts = vs.filter((v) => crosses(h, v));
			if (posts.length < 3) continue;
			const top = Math.max(...posts.map((v) => v.start)),
				end = Math.min(...posts.map((v) => v.end));
			if (end - top < 20) continue;
			for (const at of [h.start, h.end])
				if (!vs.some((v) => Math.abs(v.at - at) < 3 && crosses(h, v))) vs.push({ at, start: top, end });
			if (!hs.some((l) => Math.abs(l.at - end) < 3) && posts.length >= 3 && end - top > 50)
				hs.push({ at: end, start: h.start, end: h.end });
			const offsets = verticals.filter(
				(r) => r.y >= top - 1 && r.y < end - 2 && r.x >= h.start - 1 && r.x < h.end + 1,
			);
			for (const r of offsets) {
				if (hs.some((l) => Math.abs(l.at - r.y) < 3)) continue;
				if (offsets.filter((v) => Math.abs(v.y - r.y) < 1).length >= Math.max(3, posts.length - 1))
					hs.push({ at: r.y, start: h.start, end: h.end });
			}
		}
		hs.sort((a, b) => a.at - b.at);
		vs.sort((a, b) => a.at - b.at);
	}
	const result: Box[] = [];
	for (const h of hs) {
		const edges = vs.filter((v) => crosses(h, v) && v.end > h.at + 3);
		for (let i = 1; i < edges.length; i++) {
			const left = edges[i - 1],
				right = edges[i];
			let base = hs.find((l) => l.at > h.at + 3 && crosses(l, left) && crosses(l, right));
			// A table continuing on the next page may have no bottom border.
			// Require at least two columns ending on the same baseline.
			if (!base && closeLastRow && edges.length >= 3 &&
				edges.every(edge => Math.abs(edge.end - left.end) <= 1)) {
				base = { at: left.end, start: h.start, end: h.end };
			}
			if (base && right.at - left.at > 3)
				result.push({ x: left.at, y: h.at, width: right.at - left.at, height: base.at - h.at });
		}
	}
	return result;
}

// Work in PDF points. A clip may be repeated for each text run or belong to an image.
export function nativeTables({ cells, embeddedImages }: Geometry) {
	const remaining = cells.filter(
		(b, i) => !embeddedImages.some((im) => same(im, b)) && cells.findIndex((c) => same(b, c)) === i,
	);
	const tables = [];
	while (remaining.length) {
		const group = [remaining.pop()!];
		for (const box of group) {
			for (let i = remaining.length - 1; i >= 0; i--)
				if (connected(box, remaining[i])) group.push(...remaining.splice(i, 1));
		}
		if (group.length < 2) continue;
		const axes = (values: number[]) => {
			const edges: number[] = [];
			for (const v of values.sort((a, b) => a - b))
				if (!edges.length || v - edges[edges.length - 1] > 1.5) edges.push(v);
			return edges;
		};
		const xs = axes(group.flatMap((b) => [b.x, right(b)]));
		const ys = axes(group.flatMap((b) => [b.y, bottom(b)]));
		const cols = xs.length - 1,
			rows = ys.length - 1;
		if (cols < 2 || rows < 1 || cols * rows > group.length * 3) continue;
		const index = (edges: number[], v: number) => edges.findIndex((n) => Math.abs(n - v) <= 1.5);
		const occupied = new Set<number>();
		const grid = group.map((b) => ({
			col: index(xs, b.x),
			row: index(ys, b.y),
			end: index(xs, right(b)),
			stop: index(ys, bottom(b)),
		}));
		for (const { col, row, end, stop } of grid) {
			if (end <= col || stop <= row) return;
			for (let y = row; y < stop; y++)
				for (let x = col; x < end; x++) {
					if (occupied.has(y * cols + x)) return;
					occupied.add(y * cols + x);
				}
		}
		// Empty cells and picture-only cells sometimes have no text clip.
		if (occupied.size < cols * rows * 0.65) return;
		for (let row = 0; row < rows; row++)
			for (let col = 0; col < cols; col++)
				if (!occupied.has(row * cols + col)) grid.push({ row, col, end: col + 1, stop: row + 1 });
		grid.sort((a, b) => a.row - b.row || a.col - b.col);
		tables.push({ xs, ys, grid, rows, cols });
	}
	return tables.sort((a, b) => a.ys[0] - b.ys[0] || a.xs[0] - b.xs[0]);
}

export interface TextRun {
	str: string;
	hasEOL?: boolean;
	transform?: number[];
	width?: number;
	height?: number;
}
interface Part extends Box {
	value: string;
	image?: boolean;
}
const escape = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function lines(parts: Part[], html = false, wrap = true) {
	const result: { y: number; x: number; value: string }[] = [];
	const groups: Part[][] = [];
	for (const p of parts.sort((a, b) => bottom(a) - bottom(b))) {
		const last = groups[groups.length - 1];
		if (
			last &&
			!(p.image && p.height > 24) &&
			!(last[0].image && last[0].height > 24) &&
			Math.abs(bottom(last[0]) - bottom(p)) < 2.5
		)
			last.push(p);
		else groups.push([p]);
	}
	for (const group of groups) {
		group.sort((a, b) => a.x - b.x);
		let value = "";
		for (const [i, p] of group.entries()) {
			const prev = group[i - 1];
			if (
				prev &&
				(p.image ||
					prev.image ||
					p.x - right(prev) > p.height * 0.13 ||
					/\s$/.test(prev.value) ||
					/^\s/.test(p.value))
			)
				value += " ";
			const text = p.value.trim();
			value += p.image ? text : html ? escape(text) : text.replace(/</g, "&lt;");
		}
		const first = group[0];
		const prev = result[result.length - 1];
		// A wrapped value starts under its value column. Keep adjacent lines together.
		if (
			wrap &&
			!html &&
			prev &&
			!first.image &&
			bottom(first) - prev.y < first.height * 1.4 &&
			!prev.value.includes("<img") &&
			!/\.{3,}/.test(prev.value + value) &&
			!/^[^:]{1,40}:/.test(value)
		) {
			prev.value += (Math.abs(first.x - prev.x) < 2 && !/^(?:[-•–]|\w\))\s/.test(value) ? " " : "  \n") + value;
			prev.y = bottom(first);
		} else result.push({ x: first.x, y: first.image && first.height > 24 ? first.y : bottom(first), value });
	}
	return result;
}

// Preserve the line structure of XML examples, including wrapped attributes.
// Only group runs of a consistent font size containing multiple markup lines.
function prose(parts: Part[]) {
	const sorted = parts.sort((a, b) => bottom(a) - bottom(b));
	const blocks: ReturnType<typeof lines> = [];
	let plain: Part[] = [];
	for (let i = 0; i < sorted.length;) {
		const start = sorted[i];
		let j = i + 1;
		while (
			j < sorted.length &&
			!start.image &&
			!sorted[j].image &&
			Math.abs(start.height - sorted[j].height) < 0.3 &&
			bottom(sorted[j]) - bottom(sorted[j - 1]) < start.height * 4
		)
			j++;
		const segment = sorted.slice(i, j);
		const rows = lines(segment, false, false);
		if (
			rows.filter((row) => /^&lt;[!?/A-Za-z]/.test(row.value)).length >= 2 &&
			!rows.some((row) => row.value.includes("```"))
		) {
			blocks.push(...lines(plain));
			plain = [];
			const left = Math.min(...rows.map((row) => row.x));
			const code = rows
				.map(
					(row) =>
						" ".repeat(Math.max(0, Math.min(100, Math.round((row.x - left) / (start.height * 0.6))))) +
						row.value.replace(/&lt;/g, "<"),
				)
				.join("\n");
			blocks.push({ x: left, y: bottom(start), value: "```xml\n" + code + "\n```" });
		} else plain.push(...segment);
		i = j;
	}
	return [...blocks, ...lines(plain)];
}

// Class compartments and chart graticules can also form closed rectangles.
// Reserve their bounds before building tables, even on a mixed-content page.
function diagramRegion(parts: Part[], strokes: Box[], rules: Box[], width: number, height: number) {
	if (strokes.length + rules.length > 5000 || parts.length > 5000) return;
	const ticks = parts.filter((p) => /^\s*\d{1,3}\s*°/.test(p.value) && p.value.length < 24);
	const axes = [...strokes, ...rules];
	const rows = axes.filter((b) => b.height <= 2 && b.width > width * 0.18);
	const cols = axes.filter((b) => b.width <= 2 && b.height > height * 0.1);
	const lon = ticks.find(
		(p) => ticks.filter((q) => Math.abs(bottom(q) - bottom(p)) < 3 && Math.abs(p.x - q.x) > 20).length >= 2,
	);
	const lat = ticks.find(
		(p) => ticks.filter((q) => Math.abs(q.x - p.x) < 4 && Math.abs(p.y - q.y) > 20).length >= 2,
	);
	if (lon && lat) {
		const horizontal = rows.filter(
			(r) => Math.abs(r.y - bottom(lat)) < 20 && lat.x >= r.x - 70 && lat.x <= right(r) + 25,
		);
		const vertical = cols.filter(
			(c) =>
				Math.min(Math.abs(bottom(c) - bottom(lon)), Math.abs(c.y - bottom(lon))) < 35 &&
				horizontal.some((r) => c.x >= r.x - 2 && c.x <= right(r) + 2 && r.y >= c.y - 2 && r.y <= bottom(c) + 2),
		);
		if (vertical.length >= 3) {
			const top = Math.max(0, Math.min(...vertical.map((c) => c.y), lon.y) - 8);
			const end = Math.min(height, Math.max(...vertical.map(bottom), bottom(lon)) + 8);
			const caption = parts.find((p) => p.y >= end && p.y - end < 35 && /^(?:Figure|Fig\.|图)\s*/i.test(p.value));
			return { kind: "graticule", box: { x: 0, y: top, width, height: (caption ? caption.y - 1 : end) - top } };
		}
	}
	const attributes = parts.filter((p) => /^\s*[+#~-]\s*[\w.]+(?:\[[^\]]*\])?\s*[:(]/.test(p.value));
	if (attributes.length < 3) return;
	const frames = strokes.filter((b) => b.width >= 30 && b.height >= 8);
	if (frames.length > 500) return;
	const bodies = frames.filter((b) =>
		attributes.some((a) => a.x >= b.x - 2 && a.x < right(b) && bottom(a) > b.y && bottom(a) <= bottom(b) + 1),
	);
	const headers = frames.filter((h) =>
		bodies.some(
			(b) => Math.abs(h.x - b.x) < 2 && Math.abs(right(h) - right(b)) < 2 && Math.abs(bottom(h) - b.y) < 2,
		),
	);
	const joins = strokes.filter(
		(s) =>
			frames.some(
				(f) =>
					s !== f &&
					((Math.abs(s.y - bottom(f)) < 2 && s.x >= f.x && s.x <= right(f)) ||
						(Math.abs(s.x - right(f)) < 2 && s.y >= f.y && s.y <= bottom(f))),
			) &&
			!headers.includes(s) &&
			!bodies.includes(s),
	);
	if (headers.length < 2 || !joins.length) return;
	const top = Math.max(0, Math.min(...frames.map((b) => b.y)) - 6);
	const end = Math.min(height, Math.max(...frames.map(bottom)) + 6);
	return { kind: "uml", box: { x: 0, y: top, width, height: end - top } };
}

export async function nativeLayout(
	items: (TextRun | { type: string })[],
	viewport: { width: number; height: number; transform: number[] },
	vector: Geometry,
	header: boolean,
	footer: boolean,
	save: (box: Box, checkInk: boolean) => Promise<string>,
	log?: (message: string) => void,
) {
	const [scale, b, c, d, tx, ty] = viewport.transform;
	if (scale <= 0 || b || c || d !== -scale || vector.cells.length > 2000) return;
	const pointBox = ({ x, y, width, height }: Box) => ({
		x: x / scale,
		y: y / scale,
		width: width / scale,
		height: height / scale,
	});
	const images = vector.embeddedImages.map(pointBox);
	const area = (viewport.width * viewport.height) / (scale * scale);
	// Decorative background on title pages underneath live text.
	const background = images.find(
		(im) =>
			im.width * im.height > area * 0.45 &&
			im.width * im.height < area * 0.65 &&
			(items.some((t) => "str" in t && (t.height ?? 0) > 20) ||
				(bottom(im) >= viewport.height / scale - 1 &&
					right(im) >= viewport.width / scale - 1 &&
					items.filter((t) => "str" in t && t.str.trim()).length >= 8 &&
					items.every((t) => !("str" in t) || !t.str.trim() || (t.width ?? 0) < (viewport.width / scale) * 0.3))),
	);
	if (background) images.splice(images.indexOf(background), 1);
	if (images.some((im) => im.width * im.height * scale * scale > viewport.width * viewport.height * 0.45)) return;
	const parts: Part[] = [];
	const pageLabel = (s: string) => /^[–—-]\s*\d+\s*[–—-]$/.test(s.trim());
	const runningHeaders = items.flatMap((item) =>
		"str" in item && item.transform && pageLabel(item.str) ? [item.transform[5]] : [],
	);
	for (const item of items) {
		if (!("str" in item) || !item.str.trim()) continue;
		const t = item.transform;
		if (t && Math.abs(t[1]) > 0.01 && t[4] < (viewport.width / scale) * 0.05 && header) continue;
		if (
			!t ||
			t[0] <= 0 ||
			Math.abs(t[1]) > 0.01 ||
			!item.height ||
			!item.width ||
			/[\uFFFD\uE000-\uF8FF]/.test(item.str)
		)
			return;
		const baseline = ty / scale - t[5];
		const ratio = (baseline * scale) / viewport.height;
		if (
			(header && ratio < 0.105 && runningHeaders.some((y) => Math.abs(y - t[5]) < 2)) ||
			(((header && ratio < 0.075) || (footer && ratio > 0.92 && (ratio > 0.96 || !runningHeaders.length))) &&
				(item.height <= 10 || /^(?:[0-9]+|[ivxlcdm]+)$/i.test(item.str.trim())))
		)
			continue;
		parts.push({
			x: t[4] + tx / scale,
			y: baseline - item.height,
			width: item.width,
			height: item.height,
			value: item.str,
		});
	}
	if (parts.reduce((n, p) => n + p.value.trim().length, 0) < 10) return;
	if (images.reduce((n, im) => n + im.width * im.height, 0) > area * 0.8) return;
	const strokes = (vector.strokes ?? []).map(pointBox);
	const rules = (vector.rules ?? []).map(pointBox);
	const diagram = diagramRegion(parts, strokes, rules, viewport.width / scale, viewport.height / scale);
	const outside = (b: Box) =>
		!diagram || b.y + b.height / 2 < diagram.box.y || b.y + b.height / 2 > bottom(diagram.box);
	if (diagram) {
		log?.("Preserved diagram: " + diagram.kind);
		for (const list of [parts, images])
			for (let i = list.length - 1; i >= 0; i--) if (!outside(list[i])) list.splice(i, 1);
		images.push(diagram.box);
	}
	// Some exporters clip only the header text and stroke each cell edge
	// separately. Keep strokes apart from fill operations (e.g. link underlines).
	const stroked = ruledCells(strokes.filter(b => outside(b) &&
		Math.min(b.width, b.height) < 0.5 && Math.max(b.width, b.height) >= 3), true);
	const ruled = stroked.length >= 2 ? stroked : ruledCells(rules.filter(outside));
	const clips = vector.cells.map(pointBox).filter((b) => b.width * b.height < area * 0.9 && outside(b));
	let tables = nativeTables({ cells: ruled.length >= 2 ? ruled : clips, embeddedImages: images, graphics: [] });
	if (!tables) return;
	// Require actual text in a candidate grid, not just coinciding diagram clips.
	tables = tables.filter((t) =>
		parts.some(
			(p) =>
				p.x + p.width / 2 >= t.xs[0] &&
				p.x + p.width / 2 < t.xs[t.cols] &&
				p.y + p.height / 2 >= t.ys[0] &&
				p.y + p.height / 2 < t.ys[t.rows],
		),
	);
	// A bare cross-reference such as “Figure 4-13” has no caption text.
	const captions = parts.filter((p) =>
		/^(?:Fig(?:ure)?\.?|图)\s*[A-Z]?\.?\d+(?:[.–—-]\d+)*\s*[–—:-]\s*[^\d\s]/i.test(p.value));
	const largeClip = clips.find(
		(b) => b.width * b.height > area * 0.15 && captions.some((p) => bottom(b) < p.y && p.y - bottom(b) < 45),
	);
	if (!diagram && (strokes.length > 10 || largeClip) && captions.length === 1) {
		const end = captions[0].y;
		const marks = strokes.filter((b) => bottom(b) < end + 2);
		if (marks.length > 10 || largeClip) {
			const top = largeClip?.y ?? Math.min(...marks.map((b) => b.y)) - 12;
			const bottomEdge = end - 1;
			const box = { x: 0, y: top, width: viewport.width / scale, height: bottomEdge - top };
			if (box.height > 35 && !ruled.some(r => r.y < end && bottom(r) > top)) {
				tables = tables.filter((t) => t.ys[0] < top || t.ys[0] > end);
				for (const list of [parts, images])
					for (let i = list.length - 1; i >= 0; i--) {
						const mid = list[i].y + list[i].height / 2;
						if (mid >= top && mid <= bottomEdge) list.splice(i, 1);
					}
				images.push(box);
			}
		}
	}
	// Labelled line diagrams may have no caption. Keep the leader lines
	// and the clipped labels together, leaving the surrounding prose editable.
	if (!captions.length && strokes.length >= 10 && clips.length >= 10 && !images.length) {
		const top = Math.min(...strokes.map((b) => b.y)),
			end = Math.max(...strokes.map(bottom));
		const labels = clips.filter((b) => b.height < 24 && b.y >= top - 22 && bottom(b) <= end + 22);
		if (labels.length >= 10 && end - top > 50 && !tables.some((t) => t.ys[0] < end && t.ys[t.rows] > top)) {
			const y = Math.min(top, ...labels.map((b) => b.y)) - 2;
			const limit = Math.max(end, ...labels.map(bottom)) + 2;
			images.push({ x: 0, y, width: viewport.width / scale, height: limit - y });
			for (let i = parts.length - 1; i >= 0; i--)
				if (bottom(parts[i]) >= y && bottom(parts[i]) <= limit) parts.splice(i, 1);
		}
	}
	// Connect the components of a diagram when a vector leader links multiple bitmaps.
	const standalone = new Set<Box>();
	for (const g of vector.graphics.map(pointBox).filter(outside)) {
		const hits = images.filter(
			(im) =>
				Math.min(right(im), right(g)) >= Math.max(im.x, g.x) - 2 &&
				Math.min(bottom(im), bottom(g)) >= Math.max(im.y, g.y) - 2,
		);
		const x = Math.min(g.x, ...hits.map((i) => i.x)),
			y = Math.min(g.y, ...hits.map((i) => i.y));
		const box = {
			x,
			y,
			width: Math.max(right(g), ...hits.map(right)) - x,
			height: Math.max(bottom(g), ...hits.map(bottom)) - y,
		};
		for (const hit of hits) images.splice(images.indexOf(hit), 1);
		if (!hits.length) standalone.add(box);
		images.push(box);
	}
	for (const im of images) {
		const x = Math.floor(im.x * scale),
			y = Math.floor(im.y * scale);
		const src = await save(
			{ x, y, width: Math.ceil(right(im) * scale) - x, height: Math.ceil(bottom(im) * scale) - y },
			standalone.has(im),
		);
		if (!src) continue;
		parts.push({
			...im,
			image: true,
			value:
				'<img class="semlink-pdf-image" src="' + escape(src) + '" width="' + Math.round((im.width * 4) / 3) + '">',
		});
	}
	const remaining = new Set(parts);
	const blocks: { x: number; y: number; value: string }[] = [];
	for (const { xs, ys, grid, rows } of tables) {
		const output = Array<string>(rows).fill("");
		for (const { row, col, stop, end } of grid) {
			const contents: Part[] = [];
			for (const p of remaining) {
				const x = p.x + p.width / 2,
					y = p.y + p.height * 0.6;
				if (x >= xs[col] && x < xs[end] && y >= ys[row] && y < ys[stop]) {
					contents.push(p);
					remaining.delete(p);
				}
			}
			const span =
				(stop > row + 1 ? ' rowspan="' + (stop - row) + '"' : "") +
				(end > col + 1 ? ' colspan="' + (end - col) + '"' : "");
			output[row] +=
				"<td" +
				span +
				">" +
				lines(contents, true)
					.map((l) => l.value)
					.join("<br>") +
				"</td>";
		}
		blocks.push({
			x: xs[0],
			y: ys[0],
			value: "<table>\n" + output.map((r) => "<tr>" + r + "</tr>").join("\n") + "\n</table>",
		});
	}
	// A sustained central gutter separates columns of prose.
	const middle = viewport.width / scale / 2;
	const body = [...remaining];
	const cross = body.filter((p) => p.x < middle && right(p) > middle);
	const start = Math.max(0, ...cross.map(bottom));
	const left = body.filter((p) => p.y >= start && right(p) < middle);
	const rightCol = body.filter((p) => p.y >= start && p.x > middle);
	if (
		!tables.length &&
		left.filter((p) => p.width > middle * 0.5).length >= 5 &&
		rightCol.filter((p) => p.width > middle * 0.5).length >= 5
	) {
		blocks.push(
			...lines(body.filter((p) => !left.includes(p) && !rightCol.includes(p))),
			...lines(left),
			...lines(rightCol).map((p) => ({ ...p, y: p.y + viewport.height / scale })),
		);
	} else blocks.push(...prose(body));
	return blocks
		.sort((a, b) => a.y - b.y || a.x - b.x)
		.map(({ value }) => (/^Symbol Name:\s+.+\s+RN:/.test(value) ? "### " + value : value))
		.join("\n\n");
}
