import esbuild from "esbuild";
import process from "process";
import { builtinModules as builtins } from "module";

const prod = process.argv[2] === "production";

// Shared build options. We produce two bundles:
//   - main.js        : plugin entry, loaded by Obsidian on the main thread
//   - db-worker.js    : DB worker child, spawned via worker_threads from main.js
// Both sit next to each other in the plugin directory (same __dirname), and
// both inline sql-wasm.wasm as base64 so no extra files need to be shipped.
const buildOptions = {
	bundle: true,
	entryPoints: ["main.ts", "src/db-worker.ts"],
	outdir: ".",
	// Flatten entry paths so both bundles land in the plugin root alongside
	// each other: main.js + db-worker.js. (Without this, the src/db-worker.ts
	// entry would emit to src/db-worker.js, and worker loading by __dirname
	// would fail.)
	entryNames: "[name]",
	external: [
		"obsidian",
		"electron",
		"@codemirror/autocomplete",
		"@codemirror/collab",
		"@codemirror/commands",
		"@codemirror/language",
		"@codemirror/lint",
		"@codemirror/search",
		"@codemirror/state",
		"@codemirror/view",
		"@lezer/common",
		"@lezer/highlight",
		"@lezer/lr",
		...builtins,
	],
	format: "cjs",
	target: "es2022",
	logLevel: "info",
	sourcemap: prod ? false : "inline",
	treeShaking: true,
	platform: "node",
	define: {
		"process.env.NODE_ENV": prod ? '"production"' : '"development"',
		// esbuild 的 iife 构建会把 import.meta 替换成空对象——官方 sqlite3
		// glue 里 new URL(x, import.meta.url) 因此 Invalid URL（Blob Worker
		// 尤其如此）。给一个合法绝对 URL 兜底（wasmBinary 直供后不会 fetch）。
		"import.meta.url": '"file:///semlink-virtual/bundle.mjs"',
	},
	loader: {
		".wasm": "base64",
		".png": "dataurl",
		".svg": "text",
	},
};

const bundleLocalOcrWorker = {
	name: "local-ocr-worker",
	setup(build) {
		build.onResolve({ filter: /^semlink:local-ocr-worker$/ }, () => ({ path: "local-ocr", namespace: "semlink-worker" }));
		build.onLoad({ filter: /.*/, namespace: "semlink-worker" }, async () => {
			const worker = await esbuild.build({
				entryPoints: ["src/document-ocr-local.worker.ts"],
				bundle: true,
				platform: "browser",
				format: "iife",
				target: "es2022",
				minify: true,
				write: false,
				external: ["fs", "path"],
				alias: { "onnxruntime-web": "onnxruntime-web/wasm" },
				define: { "import.meta.url": '"file:///semlink-virtual/local-ocr.js"' },
				metafile: true,
			});
			return { contents: worker.outputFiles[0].text, loader: "text", watchFiles: Object.keys(worker.metafile.inputs) };
		});
	},
};

const desktopOptions = {
	...buildOptions,
	plugins: [bundleLocalOcrWorker],
	// JSZip can use Electron's native setImmediate. Its old browser fallback
	// creates script elements, as does the browser branch of the Promise shim.
	alias: { setimmediate: "node:timers" },
	define: { ...buildOptions.define, "process.browser": "false" },
};

// Browser Web Worker build: same engine, but "fs"/"path"/"buffer" resolve
// to OPFS-backed browser shims instead of Node builtins.
const browserWorkerOptions = {
	...buildOptions,
	entryPoints: ["src/db-worker.browser.ts"],
	platform: "browser",
	format: "iife",
	external: ["obsidian"],
	alias: {
		fs: "./src/browser-fs.ts",
		path: "./src/browser-polyfills.ts",
		buffer: "./src/browser-polyfills.ts",
	},
};

if (prod) {
	esbuild.build({ ...desktopOptions, minify: true });
	esbuild.build({ ...browserWorkerOptions, minify: true });
} else {
	const ctx = await esbuild.context(desktopOptions);
	await ctx.watch();
	const ctxB = await esbuild.context(browserWorkerOptions);
	await ctxB.watch();
	console.log("Watching for changes...");
}
