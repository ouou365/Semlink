import { Modal, Notice, type App, type TFile } from "obsidian";
import { diffLines } from "diff";
import { ConfirmModal } from "./confirm-modal";
import { t } from "./i18n";
import type { NoteVersion, NoteVersionStore } from "./note-version-store";

export class NoteVersionModal extends Modal {
	private renderId = 0;
	private busy = false;

	constructor(app: App, private readonly file: TFile, private readonly store: NoteVersionStore) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(t("noteVersionHistory"));
		this.modalEl.addClass("semlink-note-version-modal");
		void this.render();
	}

	onClose(): void {
		this.renderId++;
		this.contentEl.empty();
	}

	private async render(): Promise<void> {
		const renderId = ++this.renderId;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createDiv({ cls: "semlink-note-version-path", text: this.file.path });
		const save = contentEl.createDiv({ cls: "semlink-note-version-actions" });
		const name = save.createEl("input", {
			type: "text",
			placeholder: t("noteVersionName"),
			attr: { "aria-label": t("noteVersionName"), maxlength: "120" },
		});
		const saveButton = save.createEl("button", { cls: "mod-cta", text: t("noteVersionSave") });
		saveButton.addEventListener("click", () => {
			void this.run(saveButton, async () => {
				const saved = await this.store.save(this.file, name.value.trim() || undefined);
				new Notice(t(saved ? "noteVersionSaved" : "noteVersionNoChanges"));
			});
		});

		try {
			const versions = await this.store.list(this.file);
			if (renderId !== this.renderId) return;
			if (!versions.length) {
				contentEl.createEl("p", { text: t("noteVersionEmpty") });
				return;
			}
			const actions = contentEl.createDiv({ cls: "semlink-note-version-actions" });
			const select = actions.createEl("select", { attr: { "aria-label": t("noteVersionHistory") } });
			for (const version of versions) {
				select.createEl("option", { value: String(version.number), text: this.versionLabel(version) });
			}
			const restore = actions.createEl("button", { text: t("noteVersionRestore") });
			const caption = contentEl.createEl("p", { cls: "semlink-note-version-caption" });
			const preview = contentEl.createEl("pre", { cls: "semlink-note-version-preview" });
			let selected = 0;
			let expected = "";
			let previewId = 0;
			const showPreview = async (): Promise<void> => {
				const request = ++previewId;
				const number = Number(select.value);
				restore.disabled = true;
				preview.empty();
				caption.setText("");
				try {
					const [current, saved] = await Promise.all([
						this.app.vault.read(this.file),
						this.store.content(this.file, number),
					]);
					if (renderId !== this.renderId || request !== previewId) return;
					selected = number;
					expected = current;
					restore.disabled = current === saved;
					if (current === saved) {
						caption.setText(t("noteVersionNoChanges"));
						preview.setText(saved);
						return;
					}
					const changes = diffLines(current, saved, { timeout: 200 });
					if (!changes) {
						caption.setText(t("noteVersionPreview"));
						preview.setText(saved);
						return;
					}
					caption.setText(t("noteVersionDiff"));
					for (const [index, part] of changes.entries()) {
						const prefix = part.added ? "+ " : part.removed ? "− " : "  ";
						const lines = part.value.replace(/^(?=[\s\S])/gm, prefix);
						preview.createSpan({
							cls: part.added ? "is-added" : part.removed ? "is-removed" : "",
							text: index < changes.length - 1 && !lines.endsWith("\n") ? lines + "\n" : lines,
						});
					}
				} catch (error) {
					if (renderId === this.renderId && request === previewId) this.showError(error);
				}
			};
			select.addEventListener("change", () => void showPreview());
			restore.addEventListener("click", () => {
				const number = selected;
				const current = expected;
				new ConfirmModal(this.app, t("noteVersionRestore"), t("noteVersionRestoreConfirm"), () => {
					void this.run(restore, async () => {
						const restored = await this.store.restore(this.file, number, current);
						new Notice(t(restored ? "noteVersionRestored" : "noteVersionNoChanges"));
					});
				}, t("noteVersionRestore")).open();
			});
			await showPreview();
		} catch (error) {
			if (renderId === this.renderId) this.showError(error);
		}
	}

	private versionLabel(version: NoteVersion): string {
		const date = new Date(version.savedAt).toLocaleString();
		const detail = version.restoredFrom !== undefined
			? t("noteVersionFrom").replace("{n}", String(version.restoredFrom))
			: version.name;
		return [`#${version.number}`, date, detail].filter(Boolean).join(" · ");
	}

	private async run(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		const renderId = this.renderId;
		button.disabled = true;
		try {
			await action();
		} catch (error) {
			this.showError(error);
		} finally {
			this.busy = false;
			if (renderId === this.renderId) await this.render();
		}
	}

	private showError(error: unknown): void {
		new Notice(`${t("noteVersionError")} · ${error instanceof Error ? error.message : String(error)}`);
	}
}
