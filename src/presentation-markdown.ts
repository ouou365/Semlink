// DrawingML paragraphs mix text runs, fields and explicit line breaks.
function children(element: Element): Element[] {
	return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
}

function paragraphText(paragraph: Element): string {
	return Array.from(paragraph.getElementsByTagNameNS("*", "*"))
		.map(node => node.localName === "t" ? node.textContent : node.localName === "br" ? "\n" : "")
		.join("").trim();
}

function renderTable(table: Element): string {
	const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	const rows = children(table).filter(node => node.localName === "tr").map(row => {
		const cells = children(row).filter(node => node.localName === "tc").flatMap(cell => {
			if (["hMerge", "vMerge"].some(key => ["1", "true"].includes(cell.getAttribute(key) ?? ""))) return [];
			let attrs = "";
			for (const [source, target] of [["gridSpan", "colspan"], ["rowSpan", "rowspan"]]) {
				const span = Number(cell.getAttribute(source));
				if (Number.isSafeInteger(span) && span > 1) attrs += ` ${target}="${span}"`;
			}
			const text = Array.from(cell.getElementsByTagNameNS("*", "p"))
				.map(p => escape(paragraphText(p)).replace(/\n/g, "<br>")).join("<br>");
			return [`<td${attrs}>${text}</td>`];
		});
		return "<tr>" + cells.join("") + "</tr>";
	});
	return "<table>\n" + rows.join("\n") + "\n</table>";
}

// Coordinates are relative to the containing shape tree (including nested groups).
function positionedShape(node: Element) {
	const props = children(node).find(el => el.localName === "spPr" || el.localName === "grpSpPr");
	const transform = children(props ?? node).find(el => el.localName === "xfrm");
	if (!transform) return;
	const off = children(transform).find(el => el.localName === "off");
	const ext = children(transform).find(el => el.localName === "ext");
	if (!off || !ext) return;
	const x = Number(off.getAttribute("x")), y = Number(off.getAttribute("y"));
	const w = Number(ext.getAttribute("cx")), h = Number(ext.getAttribute("cy"));
	if (!(w > 0 && h > 0)) return;
	return { node, x, y, w, h, caption: undefined as Element | undefined };
}

function slideReadingOrder(tree: Element): Element[] {
	const original = children(tree);
	const shapes = original.map(positionedShape).filter(shape => shape !== undefined);
	const pictures = shapes.filter(s => s.node.localName === "pic");
	const captions = new Set<Element>();
	const candidates = pictures.flatMap(pic => shapes.flatMap(text => {
		if (text.node.localName !== "sp" || text.w > 2.2 * pic.w || text.h > 0.65 * pic.h) return [];
		const paras = Array.from(text.node.getElementsByTagNameNS("*", "p")).map(paragraphText).filter(Boolean);
		if (!paras.length || paras.length > 3 || paras.join("").length > 100) return [];
		const dx = Math.abs((text.x + text.w / 2) - (pic.x + pic.w / 2)) / pic.w;
		const gap = (text.y - pic.y - pic.h) / pic.h;
		if (dx > 0.35 || gap < -0.22 || gap > 0.35) return [];
		return [{ pic, text, score: dx + Math.abs(gap) }];
	}));
	for (const { pic, text } of candidates.sort((a, b) => a.score - b.score)) {
		if (pic.caption || captions.has(text.node)) continue;
		pic.caption = text.node;
		captions.add(text.node);
	}

	const remaining = shapes.filter(s => !captions.has(s.node)).sort((a, b) => a.y - b.y);
	const ordered: Element[] = [];
	while (remaining.length) {
		const first = remaining.shift()!;
		const row = [first];
		for (let i = 0; i < remaining.length;) {
			const next = remaining[i];
			const tolerance = 0.3 * Math.min(first.h, next.h);
			const centerOffset = Math.abs(next.y + next.h / 2 - first.y - first.h / 2);
			if (next.y - first.y <= tolerance || centerOffset <= tolerance) row.push(...remaining.splice(i, 1));
			else i++;
		}
		for (const s of row.sort((a, b) => a.x - b.x)) {
			ordered.push(s.node);
			if (s.caption) ordered.push(s.caption);
		}
	}
	// Inherited placeholders may have no explicit coordinates; retain their slots.
	const positioned = new Set(shapes.map(s => s.node));
	let index = 0;
	return original.map(node => positioned.has(node) ? ordered[index++] : node);
}

export async function renderPresentationSlide(doc: Document, page: number, image: (blip: Element) => Promise<string | undefined>): Promise<string> {
	const nodes = Array.from(doc.getElementsByTagNameNS("*", "*"));
	const paragraphs = nodes.filter(node => node.localName === "sp").map(shape => ({
		ph: shape.getElementsByTagNameNS("*", "ph")[0]?.getAttribute("type"),
		p: Array.from(shape.getElementsByTagNameNS("*", "p")).find(p => paragraphText(p)),
	})).filter(item => item.p);
	const first = paragraphs[0];
	const explicit = paragraphs.find(item => item.ph === "title" || item.ph === "ctrTitle");
	const heading = explicit?.p ?? (first?.ph === "body" && first.p && paragraphText(first.p).length <= 48 ? first.p : undefined);
	const blocks: string[] = [];
	let list: string[] = [];
	const flush = () => { if (list.length) blocks.push(list.join("\n")); list = []; };
	async function visit(node: Element): Promise<void> {
		if (node === heading) return;
		if (node.localName === "tbl") {
			flush();
			blocks.push(renderTable(node));
			for (const blip of Array.from(node.getElementsByTagNameNS("*", "blip"))) {
				const link = await image(blip);
				if (link) blocks.push(link);
			}
			return;
		}
		if (node.localName === "blip") {
			const link = await image(node);
			if (link) { flush(); blocks.push(link); }
			return;
		}
		if (node.localName === "p") {
			const text = paragraphText(node);
			if (!text) return;
			const props = children(node).find(el => el.localName === "pPr");
			const bullet = props && children(props).find(el => ["buChar", "buAutoNum"].includes(el.localName));
			if (bullet) {
				const indent = "    ".repeat(Math.max(0, Math.min(8, Number(props?.getAttribute("lvl")) || 0)));
				list.push(indent + (bullet.localName === "buChar" ? "- " : "1. ") + text.replace(/\n/g, "  \n" + indent + "    "));
			} else { flush(); blocks.push(text.replace(/\n/g, "  \n")); }
			return;
		}
		const contents = node.localName === "spTree" || node.localName === "grpSp" ? slideReadingOrder(node) : children(node);
		for (const child of contents) await visit(child);
		if (node.localName === "txBody") flush();
	}
	await visit(doc.documentElement);
	flush();
	const title = heading ? paragraphText(heading).replace(/\s+/g, " ") : String(page);
	return ["## " + title, ...blocks].join("\n\n");
}
