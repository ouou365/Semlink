import { providerLabel, providerGroupRank } from "./provider-display";
import { Modal, Setting } from "obsidian";
import { collectedModels } from "./collected-models";
import { t } from "./i18n";

export class CatalogBrowser extends Modal {
	onOpen(): void {
		this.titleEl.setText(t("catalogTitle") + " · " + collectedModels.length);
		const query = this.contentEl.createEl("input", { type: "search", placeholder: t("searchButton") });
		const list = this.contentEl.createDiv();
		const ordered = [...collectedModels].sort((a, b) => providerGroupRank(a.provider) - providerGroupRank(b.provider));
		const render = () => {
			list.empty();
			const terms = query.value.toLowerCase().trim().split(/\s+/);
			const rows = ordered.filter(m => {
				const text = [providerLabel(m.provider), m.provider, m.name, m.id, m.endpoint].join(" ").toLowerCase();
				return terms.every(word => text.includes(word));
			});
			if (!rows.length) list.createEl("p", { text: t("mtSearchNone").replace("{q}", query.value) });
			let offset = 0;
			const more = () => {
				for (const m of rows.slice(offset, offset + 30)) {
					const item = new Setting(list).setName(providerLabel(m.provider) + " · " + (m.name || m.id));
					item.descEl.createEl("code", { text: m.id });
					item.descEl.createDiv({ text: m.endpoint || "—" });
				}
				offset += 30;
				if (offset < rows.length) {
					const next = list.createEl("button", { text: "+ " + Math.min(rows.length - offset, 30) });
					next.onclick = () => { next.remove(); more(); };
				}
			};
			more();
		};
		query.oninput = render;
		render();
		query.focus();
	}
	onClose(): void { this.contentEl.empty(); }
}
