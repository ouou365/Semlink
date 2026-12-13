// Run with node scripts-dev/check-document-layout.mjs. No model or vault required.
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
	entryPoints: ["src/document-page-layout.ts"], bundle: true, write: false, format: "esm",
});
const { renderPage, uncoveredLines } = await import("data:text/javascript;base64," +
	Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const width = 300, height = 160;
const data = new Uint8ClampedArray(width * height * 4).fill(255);
const ctx = { canvas: { height: 1000 }, getImageData: () => ({ data }) };
function ink(x, y, w, h) {
	for (let row = y; row < y + h; row++) {
		for (let col = x; col < x + w; col++) data[(row * width + col) * 4] = 0;
	}
}
for (const y of [15, 60, 105]) {
	for (let x = 25; x < 185; x += 10) ink(x, y, 4, 20);
}
ink(0, 42, 300, 2);
ink(10, 142, 1, 2);
const area = { x: 50, y: 40, width, height };
const line = y => ({ x: 75, y, width: 154, height: 20 });
assert.deepEqual(uncoveredLines(ctx, area, [line(55), line(145)]), [line(100)]);
assert.deepEqual(uncoveredLines(ctx, area, [line(55), line(100), line(145)]), []);

const element = (order, kind, markdown, y) => ({ order, kind, markdown, bounds: line(y) });
const entries = [
	element(4, "table", "<table></table>", 190),
	element(2, "picture", "![](a.png)", 100),
	element(3, "text", "caption", 145),
	element(1, "text", "caption", 55),
	element(1, "text", "caption", 56),
	element(5, "formula", "![PDF formula](b.png)", 240),
	element(6, "text", "after", 300),
];
assert.equal(renderPage(entries), "caption\n\n![](a.png)\n\ncaption\n\n<table></table>\n\n![PDF formula](b.png)\n\nafter");
const labels = [3, 1, 2].map((n, i) => ({
	...element(30 + i, "text", String(n), 75 + i), bounds: { x: n * 45, y: 75 + i, width: 18, height: 20 },
}));
assert.equal(renderPage(labels), "1　2　3");
console.log("Document layout checks passed");

// Digital PDF with two adjacent tables, a missing image-only clip, and a merged heading.
const nativeBundle = await build({
	entryPoints: ["src/document-native-layout.ts"], bundle: true, write: false, format: "esm",
});
const { nativeLayout } = await import("data:text/javascript;base64," +
	Buffer.from(nativeBundle.outputFiles[0].contents).toString("base64"));
const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
const run = (str, x, y, width) => ({ str, width, height: 10, transform: [10, 0, 0, 10, x, 800-y] });
const rect = (x, y, width=60, height=20) => ({x,y,width,height});
const picture = rect(90, 145, 12, 10);
const clips = [rect(20,100,120),rect(20,120),rect(80,120),rect(20,140),picture,
	rect(200,100),rect(260,100),rect(200,120),rect(260,120)];
const geometry = { cells:[...clips,...clips], embeddedImages:[picture], graphics:[] };
const runs = [run("Symbol Name:",20,80,70),run("SY(",100,80,15),run("AB01)",115,80,25),
	run("RN: 2",200,80,25),run("A & B",30,115,30),run("Right",210,115,30),run("Footer",20,790,30)];
const nativeResult = await nativeLayout(runs, viewport, geometry, true, true, async box => {
	assert.deepEqual(box,picture);
	return "sample.png";
});
assert.equal(nativeResult.match(/<table>/g).length,2);
assert.match(nativeResult,/SY\(AB01\) RN: 2/);
assert.match(nativeResult,/<td colspan="2">A &amp; B<\/td>/);
assert.match(nativeResult,/<tr><td><\/td><td><img [^>]*sample.png[^>]*><\/td><\/tr>/);
assert.ok(nativeResult.indexOf("sample.png")<nativeResult.indexOf("Right"));
assert.ok(!nativeResult.includes("Footer"));
assert.equal(await nativeLayout([],viewport,geometry,true,true,assert.fail),undefined);
assert.equal(await nativeLayout(runs,viewport,{...geometry,embeddedImages:[rect(0,0,600,800)]},true,true,assert.fail),undefined);
console.log("Native PDF layout passed");

// Thin paint operations define a grid even without cell clipping paths.
const { ruledCells } = await import("data:text/javascript;base64," +
	Buffer.from(nativeBundle.outputFiles[0].contents).toString("base64"));
const railGrid = ruledCells([
	...[10,30,50].map(y=>rect(10,y,120,0.5)),
	rect(10,10,0.5,40),rect(130,10,0.5,40),rect(70,30,0.5,20),
]);
assert.equal(railGrid.length,3);
assert.equal(railGrid[0].width,120);
const openGrid = ruledCells([rect(10,30,160,0.5),
	...[10,30,50].flatMap(y=>[50,90,130].map(x=>rect(x,y,0.5,20)))]);
assert.equal(openGrid.length,12);
const longPage = [run("– 24 –",260,66,30),run("Standard",50,66,60),
	...Array.from({length:40},(_,i)=>run("Readable line "+i,20,100+i*14,85)),
	run("Final paragraph",20,752,85)];
const proseResult=await nativeLayout(longPage,viewport,{cells:[],graphics:[],embeddedImages:[]},true,true,assert.fail);
assert.ok(!proseResult.includes("Standard"));
assert.ok(proseResult.includes("Final paragraph"));
assert.equal(proseResult.match(/Readable line/g).length,40);
console.log("Native text and painted grid checks passed");

// A coordinate list is editable. A graticule with perpendicular axis ticks is a picture.
const gridLines = [...[300,350,400].map(y=>rect(30,y,280,1)),...[100,180,260].map(x=>rect(x,270,1,150))];
const coordinates = [...[300,350,400].map((y,i)=>run(i+"° N",35,y-4,25)),
	...[100,180,260].map((x,i)=>run(i+"° E",x,430,25))];
const mixed=await nativeLayout([...runs,...coordinates],viewport,{...geometry,strokes:gridLines},true,true,async()=>"figure.png");
assert.equal(mixed.match(/<table>/g).length,2);
assert.equal(mixed.match(/<img /g).length,2);
assert.ok(!mixed.includes("° N"));
const uml=await nativeLayout([run("Alpha",40,110,30),run("+name : String",40,126,65),run("+id : Int",40,140,40),
	run("Beta",40,210,30),run("+value : Real",40,230,60),run("Figure 2 – Example",80,300,100)],
	viewport,{cells:[],embeddedImages:[],graphics:[],strokes:[rect(30,100,100,15),rect(30,115,100,35),
	rect(80,150,1,50),rect(30,200,100,15),rect(30,215,100,35)]},true,true,async()=>"uml.png");
assert.match(uml,/uml.png/);
assert.match(uml,/Figure 2/);
assert.ok(!uml.includes("+name"));
console.log("Diagram checks passed");

// A hyphen in a figure number is not a caption separator. The table above
// that cross-reference uses stroked paths and continues without a bottom rule.
const strokedRows = [100,120,140].flatMap(y => [
	rect(20,y,120,0),rect(20,y,0,20),rect(80,y,0,20),rect(140,y,0,20),
]);
const linkedTable = await nativeLayout([
	run("Table 7-2 — Values",20,90,80),run("Type",25,113,20),run("Value",85,113,25),
	run("First",25,133,20),run("50",85,133,10),run("Last",25,153,20),run("90",85,153,10),
	run("Figure 4-13",20,205,60),run("shows the result.",85,205,70),
],viewport,{cells:[rect(20,100),rect(80,100)],graphics:[],embeddedImages:[],strokes:strokedRows},true,true,assert.fail);
assert.equal(linkedTable.match(/<tr>/g).length,3);
assert.match(linkedTable,/<td>Last<\/td><td>90<\/td>/);
assert.match(linkedTable,/Figure 4-13 shows the result/);
console.log("Stroked table checks passed");
