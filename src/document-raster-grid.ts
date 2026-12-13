interface CellRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

type Segment = [start: number, end: number];
interface Rule {
	position: number;
	segments: Segment[];
}

function mergeSegments(segments: Segment[]): Segment[] {
	const merged: Segment[] = [];
	for (const [start, end] of segments.sort((a, b) => a[0] - b[0])) {
		const previous = merged.at(-1);
		if (previous && start <= previous[1] + 3) previous[1] = Math.max(previous[1], end);
		else merged.push([start, end]);
	}
	return merged;
}

function findSegments(length: number, minimum: number, ink: (pixel: number) => boolean): Segment[] {
	const segments: Segment[] = [];
	let start = -1;
	let last = -1;
	for (let pixel = 0; pixel <= length; pixel++) {
		if (pixel < length && ink(pixel)) {
			if (start < 0) start = pixel;
			last = pixel;
		} else if (start >= 0 && (pixel === length || pixel - last > 2)) {
			if (last - start + 1 >= minimum) segments.push([start, last]);
			start = -1;
		}
	}
	return segments;
}

function findRules(length: number, across: number, ink: (along: number, cross: number) => boolean): Rule[] {
	const minimum = Math.max(12, Math.ceil(across * 0.045));
	const rules: Rule[] = [];
	let run: { first: number; last: number; segments: Segment[] } | undefined;
	const finish = () => {
		if (run && run.last - run.first <= 5) {
			rules.push({ position: Math.round((run.first + run.last) / 2), segments: mergeSegments(run.segments) });
		}
		run = undefined;
	};
	for (let line = 0; line < length; line++) {
		const segments = findSegments(across, minimum, pixel => ink(line, pixel));
		if (!segments.length) continue;
		if (run && line - run.last > 2) finish();
		run ??= { first: line, last: line, segments: [] };
		run.last = line;
		run.segments.push(...segments);
	}
	finish();
	return rules;
}

function crosses(rule: Rule, position: number): boolean {
	return rule.segments.some(([start, end]) => start - 3 <= position && position <= end + 3);
}

function coverage(rule: Rule, start: number, end: number): number {
	return rule.segments.reduce((sum, [left, right]) =>
		sum + Math.max(0, Math.min(end, right + 2) - Math.max(start, left - 2)), 0) / (end - start);
}

/** Read a closed, axis-aligned ruled table. Missing inner rules join adjacent slots. */
export function readRasterTableCells(context: CanvasRenderingContext2D, crop: CellRect): CellRect[] {
	const { x, y, width, height } = crop;
	if (width < 24 || height < 24) return [];
	const { data } = context.getImageData(x, y, width, height);
	const ink = (column: number, row: number): boolean => {
		const index = (row * width + column) * 4;
		return data[index + 3] > 127 && Math.max(data[index], data[index + 1], data[index + 2]) < 180;
	};
	// Inverted terminal screenshots contain long solid dark runs, but no grid.
	let lightSamples = 0;
	for (let row = 0; row < height; row += 8) {
		for (let column = 0; column < width; column += 8) if (!ink(column, row)) lightSamples++;
	}
	if (lightSamples < Math.ceil(width / 8) * Math.ceil(height / 8) * 0.65) return [];
	const horizontal = findRules(height, width, (row, column) => ink(column, row));
	const vertical = findRules(width, height, ink);
	const intersects = (row: Rule, column: Rule) => crosses(row, column.position) && crosses(column, row.position);
	const rows = horizontal.filter(row => vertical.filter(column => intersects(row, column)).length >= 2);
	const columns = vertical.filter(column => rows.filter(row => intersects(row, column)).length >= 2);
	if (rows.length < 3 || columns.length < 3 || rows.length > 100 || columns.length > 40) return [];
	const edgesTooClose = (rules: Rule[]) => rules.some((rule, index) => index > 0 && rule.position - rules[index - 1].position < 7);
	if (edgesTooClose(rows) || edgesTooClose(columns)) return [];
	const widthSlots = columns.length - 1;
	const heightSlots = rows.length - 1;
	const groups = Array.from({ length: widthSlots * heightSlots }, (_, index) => index);
	const groupOf = (slot: number): number => {
		while (groups[slot] !== slot) {
			groups[slot] = groups[groups[slot]];
			slot = groups[slot];
		}
		return slot;
	};
	const join = (a: number, b: number) => { groups[groupOf(a)] = groupOf(b); };
	const divider = (rule: Rule, first: Rule, last: Rule, horizontalRule: boolean) => {
		const observed = coverage(rule, first.position, last.position);
		const start = first.position + 3;
		const length = last.position - start - 3;
		if (observed >= 0.8 || length < 12) return observed;
		// A short but continuous divider can be shorter than the runs used to
		// establish the axis. Ignore intersection pixels at either end.
		const minimum = Math.ceil(length * 0.85);
		for (let offset = -1; offset <= 1; offset++) {
			const line = rule.position + offset;
			if (line < 0 || line >= (horizontalRule ? height : width)) continue;
			const segments = findSegments(length, minimum, pixel =>
				horizontalRule ? ink(start + pixel, line) : ink(line, start + pixel));
			if (segments.length) return 1;
		}
		return observed;
	};
	for (let row = 0; row < heightSlots; row++) {
		for (let column = 0; column < widthSlots; column++) {
			const slot = row * widthSlots + column;
			const top = divider(rows[row], columns[column], columns[column + 1], true);
			const left = divider(columns[column], rows[row], rows[row + 1], false);
			if ((row === 0 && top < 0.8) || (column === 0 && left < 0.8) ||
				(row === heightSlots - 1 && divider(rows[row + 1], columns[column], columns[column + 1], true) < 0.8) ||
				(column === widthSlots - 1 && divider(columns[column + 1], rows[row], rows[row + 1], false) < 0.8)) return [];
			if ((top > 0.2 && top < 0.8) || (left > 0.2 && left < 0.8)) return [];
			if (row > 0 && top <= 0.2) join(slot, slot - widthSlots);
			if (column > 0 && left <= 0.2) join(slot, slot - 1);
		}
	}
	const spans = new Map<number, { row: number; column: number; bottom: number; right: number; count: number }>();
	for (let row = 0; row < heightSlots; row++) {
		for (let column = 0; column < widthSlots; column++) {
			const id = groupOf(row * widthSlots + column);
			const span = spans.get(id);
			if (!span) spans.set(id, { row, column, bottom: row + 1, right: column + 1, count: 1 });
			else {
				span.column = Math.min(span.column, column);
				span.bottom = Math.max(span.bottom, row + 1);
				span.right = Math.max(span.right, column + 1);
				span.count++;
			}
		}
	}
	const cells: CellRect[] = [];
	for (const { row, column, bottom, right, count } of spans.values()) {
		if (count !== (bottom - row) * (right - column)) return [];
		// A missing border cannot merge a rectangle through a surviving seam.
		for (let inner = row + 1; inner < bottom; inner++) {
			if (divider(rows[inner], columns[column], columns[right], true) > 0.2) return [];
		}
		for (let inner = column + 1; inner < right; inner++) {
			if (divider(columns[inner], rows[row], rows[bottom], false) > 0.2) return [];
		}
		cells.push({
			x: x + columns[column].position, y: y + rows[row].position,
			width: columns[right].position - columns[column].position,
			height: rows[bottom].position - rows[row].position,
		});
	}
	return cells.length >= 3 ? cells : [];
}
