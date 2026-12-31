import { escapeHtml } from "../../../shared/dom/html.ts";

/** 站主「Now / 近况」纸质便利贴（后端接入后直接读取 desk_note 单行表）。 */
export function mountStickyNote(root, note) {
  if (!root || !note) return;
  root.innerHTML = `<div class="sticky-head">
      <span class="sticky-label">${escapeHtml(note.label || "NOW // 近况")}</span>
      ${note.updatedAt ? `<time class="sticky-date">${escapeHtml(note.updatedAt)}</time>` : ""}
    </div>
    <ul class="sticky-list">${(note.items ?? []).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
    ${note.footer ? `<div class="sticky-foot">${escapeHtml(note.footer)}</div>` : ""}`;
}
