import { moment, setIcon } from "obsidian";
import type SmartVaultPlugin from "../main";
import { t } from "./i18n";
import { ShareQrModal } from "./share-modal";

export function renderShareScreen(containerEl: HTMLElement, plugin: SmartVaultPlugin): void {
	containerEl.empty();
	const server = plugin.shareServer;
	// 按共享时间倒序（最新的在最上面）。
	const shares = [...server.listShares()].sort((a, b) => b.sharedAt - a.sharedAt);
	// moment 的 obsidian 重导出在类型层为 any（仓库未装 moment 类型包）——
	// 收窄到本处用到的两个方法。纯类型层修复，运行时是同一实例。
	const fmtMoment = moment as unknown as (t: number) => { format(fmt: string): string; fromNow(): string };

	if (shares.length === 0) {
		// 空状态（契约 §3.6）：图标 + 一句话，纵向居中于卡内。
		const empty = containerEl.createDiv({ cls: "semlink-card semlink-share-empty" });
		const icon = empty.createDiv({ cls: "semlink-share-empty-icon" });
		setIcon(icon, "share-2");
		empty.createDiv({ cls: "semlink-share-empty-text", text: t("shareEmpty") });
		return;
	}

	containerEl.createDiv({
		cls: "semlink-card-title",
		text: t("shareGroupTitle"),
	});
	const list = containerEl.createDiv({ cls: "semlink-card semlink-share-list" });
	void (async () => {
		const sessions = await plugin.historyStore.load();
		if (!list.isConnected) return;
		const titleOf = (sessionId: string): string => {
			// Note shares (`note:<path>` keys) title by the note's file name.
			if (sessionId.startsWith("note:")) {
				const p = sessionId.slice("note:".length);
				const f = plugin.app.vault.getAbstractFileByPath(p);
				return f ? f.name : p.split("/").pop() || p;
			}
			const st = sessions.find((x) => x.id === sessionId);
			return st?.title || st?.messages.find((m) => m.role === "user")?.content || t("shareUntitled");
		};
		list.empty();
		for (const entry of shares) {
			const title = titleOf(entry.sessionId);
			const url = server.urls(entry.token)[0];
			const item = list.createDiv({
				cls: "semlink-row is-clickable semlink-share-row",
				attr: { role: "button", tabindex: "0" },
			});

			// Revoke + drop the row; both the trash button and the detail
			// dialog's "Stop sharing" go through here. The list re-renders
			// to the empty card once the last row is gone.
			const removeRow = (): void => {
				server.revokeToken(entry.token);
				item.remove();
				if (list.children.length === 0) renderShareScreen(containerEl, plugin);
			};
			const openDetail = (): void => {
				// 与聊天分享按钮同一个详情弹窗：二维码 + 复制 + 浏览器打开
				// + 停止共享（那里的停止会同步移除本行）。
				new ShareQrModal(plugin.app, {
					url,
					name: title,
					onRevoke: removeRow,
				}).open();
			};
			item.addEventListener("click", openDetail);
			item.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					openDetail();
				}
			});

			// 图标槽 28px：笔记共享 = file-text，对话共享 = message-square
			// （用户拍板"图标改成对话图标"——原 share-2 网络图标语义含混）
			const icon = item.createSpan({ cls: "semlink-share-icon" });
			setIcon(icon, entry.sessionId.startsWith("note:") ? "file-text" : "message-square");

			// main 列：标题 + 时间（用户拍板"日期移到链接的位置"：次行不再
			// 显示 URL，改显相对时间/日期）
			const main = item.createDiv({ cls: "semlink-share-main" });
			const line1 = main.createDiv({ cls: "semlink-share-line1" });
			line1.createSpan({ cls: "semlink-share-title", text: title });
			main.createSpan({
				cls: "semlink-share-url",
				text: Date.now() - entry.sharedAt > 30 * 24 * 60 * 60 * 1000
					? fmtMoment(entry.sharedAt).format("YYYY-MM-DD")
					: fmtMoment(entry.sharedAt).fromNow(),
			});

			// 行尾不再放按钮（用户拍板"去掉这个图标"）：行尾转发钮与整行
			// 点击打开的是同一个详情弹窗（二维码/URL 复制/浏览器打开/停止
			// 共享），纯冗余——删掉后行点击即达，键盘路径不变。
		}
	})();
}
