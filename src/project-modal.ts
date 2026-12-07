// ========================================
// Semlink - Project create/edit modal
// ========================================
// Project（检索范围限定）的创建/编辑弹窗。2026-11-22 参考 ZCode 新建项目
// 弹窗重构：标签在上、输入框通栏；知识范围通过独立弹窗选择。
// 内联新建文件夹行移除（用户拍板）；主按钮用标准 accent 色（用户拍板
// 「参考自定义供应商的创建按钮」，2026-11-23 从深色改回）。
// 保存回调交还宿主（search-view）：落 settings.projects + 推送视图。

import { App, Modal, setIcon, TFolder } from "obsidian";
import type { ProjectDef } from "./types";
import { t } from "./i18n";

export class ProjectModal extends Modal {
	private project: ProjectDef | undefined;
	private onSave: (p: ProjectDef) => void;
	private name = "";
	private folders = new Set<string>();

	constructor(app: App, project: ProjectDef | undefined, onSave: (p: ProjectDef) => void) {
		super(app);
		this.project = project;
		this.onSave = onSave;
		this.name = project?.name ?? "";
		for (const f of project?.folders ?? []) this.folders.add(f);
	}

	onOpen(): void {
		this.modalEl.addClass("smart-vault-settings");
		this.modalEl.addClass("semlink-project-modal");
		const { contentEl } = this;
		this.setTitle(this.project ? t("projectEditTitle") : t("projectModalTitle"));

		// ── 名称：标签在上、输入框通栏 ──
		const nameField = contentEl.createDiv({ cls: "semlink-project-field" });
		nameField.createDiv({ cls: "semlink-project-field-label", text: t("projectNameLabel") });
		const nameInput = nameField.createEl("input", {
			cls: "semlink-project-name-input",
			attr: { type: "text", placeholder: t("projectNamePlaceholder") },
		});
		nameInput.value = this.name;
		nameInput.addEventListener("input", () => (this.name = nameInput.value.trim()));

		// ── 知识范围 ──
		const folderWrap = contentEl.createDiv({ cls: "semlink-project-folders" });
		folderWrap.createDiv({ cls: "semlink-project-folders-label", text: t("projectSourceFolders") });
		const scope = folderWrap.createDiv({ cls: "semlink-project-scope" });
		const empty = scope.createDiv({ cls: "semlink-project-scope-value", text: t("projectAllFolders") });
		const selected = scope.createEl("ul", { cls: "semlink-project-selected-folders" });
		const trigger = scope.createEl("button", {
			cls: "semlink-project-folder-trigger",
			attr: { type: "button" },
		});
		setIcon(trigger.createSpan({ attr: { "aria-hidden": "true" } }), "folder-plus");
		const triggerLabel = trigger.createSpan();
		const renderScope = (): void => {
			const paths = [...this.folders].sort((a, b) => a.localeCompare(b));
			const hasSelection = paths.length > 0;
			scope.toggleClass("has-selected-folders", hasSelection);
			empty.hidden = hasSelection;
			selected.hidden = !hasSelection;
			triggerLabel.setText(t(hasSelection ? "projectAddFolders" : "projectChooseFolders"));
			selected.empty();
			paths.forEach((path, index) => {
				const name = path.replace(/\/+$/, "");
				const row = selected.createEl("li", { cls: "semlink-project-selected-folder" });
				setIcon(row.createSpan({ cls: "semlink-project-selected-folder-icon", attr: { "aria-hidden": "true" } }), "folder-closed");
				row.createSpan({ cls: "semlink-project-folder-name", text: name, attr: { title: name } });
				const remove = row.createEl("button", {
					cls: "semlink-project-folder-remove clickable-icon",
					attr: { type: "button", "aria-label": `${t("remove")}: ${name}` },
				});
				setIcon(remove, "x");
				remove.addEventListener("click", () => {
					this.folders.delete(path);
					renderScope();
					const remaining = selected.querySelectorAll<HTMLButtonElement>("button");
					(remaining[Math.min(index, remaining.length - 1)] ?? trigger).focus();
				});
			});
		};
		trigger.addEventListener("click", () => {
			new ProjectFolderPickerModal(this.app, this.folders, folders => {
				this.folders = folders;
				renderScope();
			}).open();
		});
		renderScope();

		// ── 底部：取消 / 创建 ──
		const footer = contentEl.createDiv({ cls: "semlink-editor-footer is-simple" });
		const cancelBtn = footer.createEl("button", { cls: "semlink-btn-ghost", text: t("projectCancel") });
		cancelBtn.addEventListener("click", () => this.close());
		const saveBtn = footer.createEl("button", { cls: "semlink-btn-primary", text: this.project ? t("projectSave") : t("projectCreate") });
		saveBtn.addEventListener("click", () => {
			const name = this.name;
			if (!name) return;
			this.onSave({
				id: this.project?.id ?? `p-${Date.now()}`,
				name,
				folders: [...this.folders].sort(),
			});
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ProjectFolderPickerModal extends Modal {
	private readonly folders: Set<string>;
	/** 面板全量文件夹清单（含尾 /，排序）。 */
	private all: string[] = [];
	/** 当前浏览的层级（"" = 根，含尾 /）。 */
	private at = "";
	private listEl: HTMLElement | null = null;
	private crumbEl: HTMLElement | null = null;

	constructor(app: App, folders: ReadonlySet<string>, private readonly onSelect: (folders: Set<string>) => void) {
		super(app);
		this.folders = new Set(folders);
	}

	onOpen(): void {
		this.modalEl.addClass("smart-vault-settings", "semlink-project-folder-modal");
		this.setTitle(t("projectChooseFolders"));
		// vault 文件夹清单：递归 TFolder，剪 .obsidian 等点目录，按路径排序
		this.all = [];
		this.at = "";
		const walk = (f: TFolder, prefix: string): void => {
			for (const child of f.children) {
				if (!(child instanceof TFolder)) continue;
				const path = prefix + child.name;
				if (!path.startsWith(".")) {
					this.all.push(path + "/");
					walk(child, path + "/");
				}
			}
		};
		walk(this.app.vault.getRoot(), "");
		this.all.sort((a, b) => a.localeCompare(b));

		const panel = this.contentEl.createDiv({ cls: "semlink-project-folder-panel" });
		this.crumbEl = panel.createDiv({ cls: "semlink-project-crumb" });
		this.listEl = panel.createDiv({ cls: "semlink-project-folder-list" });
		this.renderLevel();

		const footer = this.contentEl.createDiv({ cls: "semlink-editor-footer is-simple" });
		footer.createEl("button", { cls: "semlink-btn-ghost", text: t("projectCancel") })
			.addEventListener("click", () => this.close());
		footer.createEl("button", { cls: "semlink-btn-primary", text: t("confirmOk") })
			.addEventListener("click", () => {
				this.close();
				this.onSelect(this.folders);
			});
	}

	/** 某层的直接子文件夹。 */
	private childrenOf(prefix: string): string[] {
		return this.all.filter((f) => f.startsWith(prefix) && f.slice(prefix.length) !== "" &&
			!f.slice(prefix.length).slice(0, -1).includes("/"));
	}

	/** 渲染当前层级（at）：面包屑 + 行（复选 + 名称 + 下级入口）。 */
	private renderLevel(): void {
		const list = this.listEl;
		const crumb = this.crumbEl;
		if (!list || !crumb) return;
		list.empty();
		crumb.empty();

		// 面包屑（2026-11-23 用户拍板「只高亮这个区域而不是整行」）：
		// < 返回 + 路径段包进 crumb-main chip，悬停灰底只盖这个小块；
		// 点击 chip 任意位置=返回上一级（点路径段=跳对应层级）。
		if (this.at !== "") {
			const main = crumb.createSpan({ cls: "semlink-project-crumb-main" });
			main.addEventListener("click", () => {
				const parent = this.at.slice(0, -1).split("/").slice(0, -1).join("/");
				this.at = parent ? parent + "/" : "";
				this.renderLevel();
			});
			const back = main.createSpan({ cls: "semlink-project-crumb-back" });
			setIcon(back, "chevron-left");
			// 路径段（前缀可点返回任意层级）+ 当前级灰显
			const segs = this.at.slice(0, -1).split("/").filter(Boolean);
			segs.forEach((seg, i) => {
				if (i > 0) main.createSpan({ cls: "semlink-project-crumb-sep", text: " / " });
				const prefix = segs.slice(0, i + 1).join("/") + "/";
				const isLast = i === segs.length - 1;
				const segEl = main.createSpan({ cls: "semlink-project-crumb-seg" + (isLast ? " is-current" : ""), text: seg });
				if (!isLast) {
					segEl.addEventListener("click", (e) => {
						e.stopPropagation();
						this.at = prefix;
						this.renderLevel();
					});
				}
			});
		}
		if (this.at === "") {
			const all = crumb.createEl("button", {
				cls: "semlink-btn-ghost semlink-project-all-folders",
				text: t("projectAllFolders"),
				attr: { type: "button", "aria-pressed": String(this.folders.size === 0) },
			});
			all.addEventListener("click", () => {
				this.folders.clear();
				list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(checkbox => { checkbox.checked = false; });
				all.setAttr("aria-pressed", "true");
			});
		}

		for (const path of this.childrenOf(this.at)) {
			const row = list.createDiv({ cls: "semlink-project-folder-row" });
			row.dataset.path = path;
			// chip（2026-11-23 用户拍板「只高亮这个区域而不是整行」）：
			// 复选框 + 名称包进 main chip，悬停灰底只盖这个小块。
			const main = row.createSpan({ cls: "semlink-project-folder-main" });
			const cb = main.createEl("input", { type: "checkbox" });
			cb.checked = this.folders.has(path);
			cb.addEventListener("change", () => {
				if (cb.checked) this.folders.add(path);
				else this.folders.delete(path);
				crumb.querySelector(".semlink-project-all-folders")?.setAttr("aria-pressed", String(this.folders.size === 0));
			});
			cb.setAttr("aria-label", path.replace(/\/+$/, ""));
			main.createSpan({
				cls: "semlink-project-folder-name",
				text: path.slice(0, -1).split("/").pop() || path,
			});
			const kids = this.childrenOf(path);
			let down: HTMLElement | null = null;
			if (kids.length > 0) {
				// 「下级」入口（钉钉式）：network 图标 + 文字，悬停整块灰底；
				// 点进下一级；行其余部分点击=勾选。
				down = row.createEl("button", { cls: "semlink-btn-ghost semlink-project-folder-down", attr: { type: "button" } });
				setIcon(down, "network");
				down.createSpan({ text: t("projectDrillDown") });
				down.addEventListener("click", (e) => {
					e.stopPropagation();
					this.at = path;
					this.renderLevel();
				});
			}
			row.addEventListener("click", (e) => {
				const t = e.target as HTMLElement;
				if (t === cb || down?.contains(t)) return;
				cb.click();
			});
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
