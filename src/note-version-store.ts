import { createHash, randomUUID } from "crypto";
import { MarkdownView, TFile, type App } from "obsidian";
import * as Y from "yjs";
import { t } from "./i18n";

export interface NoteVersion {
	number: number;
	savedAt: number;
	name?: string;
	restoredFrom?: number;
}

interface StoredVersion extends NoteVersion {
	update: string;
	checkpoint?: string;
}

type NoteCatalog = Record<string, string>;

const AUTO_SAVE_DELAY_MS = 15_000;
const CHECKPOINT_INTERVAL = 32;
const CATALOG_FILE = "notes.json";

function decodeUpdate(value: string): Uint8Array {
	return Uint8Array.from(Buffer.from(value, "base64"));
}

function loadDocument(versions: StoredVersion[], count = versions.length): Y.Doc {
	const doc = new Y.Doc();
	try {
		// Rebuild the same document, using the closest checkpoint at or before the target.
		let index = count - 1;
		while (index >= 0 && !versions[index].checkpoint) index--;
		const checkpoint = versions[index]?.checkpoint;
		if (checkpoint) Y.applyUpdate(doc, decodeUpdate(checkpoint));
		for (index++; index < count; index++) {
			Y.applyUpdate(doc, decodeUpdate(versions[index].update));
		}
		return doc;
	} catch (error) {
		doc.destroy();
		throw error;
	}
}

/** Replace only the changed span, so unchanged text retains its Yjs identity. */
function updateText(doc: Y.Doc, next: string): Uint8Array | undefined {
	const text = doc.getText("markdown");
	const prev = text.toJSON();
	if (prev === next) return undefined;

	let start = 0;
	while (start < prev.length && start < next.length && prev[start] === next[start]) start++;
	let tail = 0;
	while (tail < prev.length - start && tail < next.length - start
		&& prev[prev.length - tail - 1] === next[next.length - tail - 1]) tail++;

	// Keep UTF-16 surrogate pairs together when two emoji share one code unit.
	if (start > 0 && /[\uD800-\uDBFF]/.test(prev[start - 1])) start--;
	if (tail > 0 && /[\uDC00-\uDFFF]/.test(prev[prev.length - tail])) tail--;

	let update: Uint8Array | undefined;
	doc.once("update", (bytes: Uint8Array) => { update = bytes; });
	doc.transact(() => {
		const remove = prev.length - start - tail;
		if (remove > 0) text.delete(start, remove);
		const insert = next.slice(start, next.length - tail);
		if (insert) text.insert(start, insert);
	});
	return update;
}

/** Local document history. Its OPFS directory and write lock are independent of the index. */
export class NoteVersionStore {
	private readonly namespace: string;
	private readonly pending = new Map<TFile, number>();
	private disposed = false;

	constructor(private readonly app: App, vaultPath: string) {
		const vaultId = createHash("sha256").update(vaultPath).digest("hex");
		this.namespace = `semlink-note-versions-v1-${vaultId}`;
	}

	private async access<T>(fn: (dir: FileSystemDirectoryHandle) => Promise<T>): Promise<T> {
		return navigator.locks.request(this.namespace, async () => {
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle(this.namespace, { create: true });
			return fn(dir);
		});
	}

	private async read<T>(dir: FileSystemDirectoryHandle, name: string, fallback: T): Promise<T> {
		let handle: FileSystemFileHandle;
		try {
			handle = await dir.getFileHandle(name);
		} catch (error) {
			if (error instanceof DOMException && error.name === "NotFoundError") return fallback;
			throw error;
		}
		return JSON.parse(await (await handle.getFile()).text()) as T;
	}

	private async write(dir: FileSystemDirectoryHandle, name: string, value: unknown): Promise<void> {
		const handle = await dir.getFileHandle(name, { create: true });
		const writer = await handle.createWritable();
		try {
			await writer.write(JSON.stringify(value));
			await writer.close();
		} catch (error) {
			await writer.abort().catch(() => {});
			throw error;
		}
	}

	private async append(
		dir: FileSystemDirectoryHandle,
		id: string,
		versions: StoredVersion[],
		doc: Y.Doc,
		markdown: string,
		details: Pick<NoteVersion, "name" | "restoredFrom"> = {},
	): Promise<boolean> {
		const update = updateText(doc, markdown);
		if (!update && versions.length > 0) return false;
		const number = versions.length + 1;
		const version: StoredVersion = {
			...details,
			number,
			savedAt: Date.now(),
			update: Buffer.from(update ?? Y.encodeStateAsUpdate(doc)).toString("base64"),
		};
		if (number % CHECKPOINT_INTERVAL === 0) {
			version.checkpoint = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
		}
		await this.write(dir, `${id}.json`, [...versions, version]);
		versions.push(version);
		return true;
	}

	async list(file: TFile): Promise<NoteVersion[]> {
		return this.access(async (dir) => {
			const catalog = await this.read<NoteCatalog>(dir, CATALOG_FILE, {});
			const id = Object.hasOwn(catalog, file.path) ? catalog[file.path] : undefined;
			if (!id) return [];
			const versions = await this.read<StoredVersion[]>(dir, `${id}.json`, []);
			return versions.map(({ number, savedAt, name, restoredFrom }) => ({ number, savedAt, name, restoredFrom })).reverse();
		});
	}

	async content(file: TFile, number: number): Promise<string> {
		return this.access(async (dir) => {
			const catalog = await this.read<NoteCatalog>(dir, CATALOG_FILE, {});
			const id = Object.hasOwn(catalog, file.path) ? catalog[file.path] : undefined;
			const versions = id ? await this.read<StoredVersion[]>(dir, `${id}.json`, []) : [];
			return this.versionContent(versions, number);
		});
	}

	private versionContent(versions: StoredVersion[], number: number): string {
		if (!Number.isInteger(number) || number < 1 || number > versions.length) {
			throw new Error(t("noteVersionMissing"));
		}
		const doc = loadDocument(versions, number);
		try {
			return doc.getText("markdown").toJSON();
		} finally {
			doc.destroy();
		}
	}

	async save(file: TFile, name?: string, trackedOnly = false): Promise<boolean> {
		return this.access(async (dir) => {
			if (this.disposed) return false;
			const path = file.path;
			const catalog = await this.read<NoteCatalog>(dir, CATALOG_FILE, {});
			const existingId = Object.hasOwn(catalog, path) ? catalog[path] : undefined;
			if (!existingId && trackedOnly) return false;
			const id = existingId ?? randomUUID();
			const versions = await this.read<StoredVersion[]>(dir, `${id}.json`, []);
			const markdown = await this.app.vault.read(file);
			const doc = loadDocument(versions);
			try {
				const saved = await this.append(dir, id, versions, doc, markdown, { name });
				if (!existingId) await this.write(dir, CATALOG_FILE, { ...catalog, [path]: id });
				return saved;
			} finally {
				doc.destroy();
			}
		});
	}

	async restore(file: TFile, number: number, expected: string): Promise<boolean> {
		return this.access(async (dir) => {
			const catalog = await this.read<NoteCatalog>(dir, CATALOG_FILE, {});
			const id = Object.hasOwn(catalog, file.path) ? catalog[file.path] : undefined;
			if (!id) throw new Error(t("noteVersionMissing"));
			const versions = await this.read<StoredVersion[]>(dir, `${id}.json`, []);
			const previous = this.versionContent(versions, number);
			const doc = loadDocument(versions);
			try {
				this.assertCurrent(file, expected, await this.app.vault.read(file));
				if (previous === expected) return false;

				// Keep the pre-restore content even if it hasn't been captured by autosave yet.
				await this.append(dir, id, versions, doc, expected);
				await this.app.vault.process(file, (current) => {
					this.assertCurrent(file, expected, current);
					return previous;
				});
				await this.append(dir, id, versions, doc, previous, { restoredFrom: number });
				return true;
			} finally {
				doc.destroy();
			}
		});
	}

	private assertCurrent(file: TFile, expected: string, current: string): void {
		const unsaved = this.app.workspace.getLeavesOfType("markdown").some(({ view }) =>
			view instanceof MarkdownView && view.file === file && view.editor.getValue() !== current,
		);
		if (current !== expected || unsaved) throw new Error(t("noteVersionChanged"));
	}

	schedule(file: TFile): void {
		const timer = this.pending.get(file);
		if (timer !== undefined) window.clearTimeout(timer);
		this.pending.set(file, window.setTimeout(() => {
			this.pending.delete(file);
			if (this.app.vault.getAbstractFileByPath(file.path) !== file) return;
			void this.save(file, undefined, true).catch((error) => console.warn("[Semlink] Version autosave failed", error));
		}, AUTO_SAVE_DELAY_MS));
	}

	async rename(oldPath: string, newPath: string): Promise<void> {
		await this.access(async (dir) => {
			const catalog = await this.read<NoteCatalog>(dir, CATALOG_FILE, {});
			const entries = Object.entries(catalog);
			const renamed = entries.filter(([path]) => path === oldPath || path.startsWith(`${oldPath}/`));
			if (renamed.length === 0) return;
			for (const [path, id] of renamed) {
				const destination = newPath + path.slice(oldPath.length);
				// A live rename takes precedence over history at a previously deleted path.
				catalog[destination] = id;
				delete catalog[path];
			}
			await this.write(dir, CATALOG_FILE, catalog);
		});
	}

	dispose(): void {
		this.disposed = true;
		for (const timer of this.pending.values()) window.clearTimeout(timer);
		this.pending.clear();
	}
}
