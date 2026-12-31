import { escapeHtml } from "../../../shared/dom/html.ts";

/** 生成 24 周空白贡献网格，用于在首次同步尚未完成时稳定占位。 */
function buildEmptyWeeks(weeksCount = 24) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const totalDays = weeksCount * 7;
  const start = new Date(today);
  start.setDate(today.getDate() - (totalDays - 1));
  const weeks = [];
  for (let w = 0; w < weeksCount; w++) {
    const days = [];
    for (let d = 0; d < 7; d++) {
      const cur = new Date(start);
      cur.setDate(start.getDate() + w * 7 + d);
      const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
      days.push({ date: dateStr, count: 0, level: 0 });
    }
    weeks.push({ days });
  }
  return weeks;
}

/**
 * 挂载可露希尔主题 GitHub 贡献热力图卡：
 * - 数据来自后端 ActivityService.GetGithubActivity 快照；
 * - 统一采用「贡献」单位（含提交、PR、议题等活动）；
 * - 首次无快照时展示空态占位，旧快照标明缓存状态。
 */
export function mountGithubCard(root, data, fallback = {}) {
  if (!root) return;
  const hasSnapshot = Boolean(data && Array.isArray(data.weeks) && data.weeks.length > 0);
  const username = data?.username || fallback.github || "github";
  const profileUrl = data?.profileUrl || fallback.githubUrl || (username ? `https://github.com/${username}` : "#");
  const weeksCount = hasSnapshot ? data.weeksCount : 24;
  const total = hasSnapshot ? data.totalContributions : 0;
  const streak = hasSnapshot ? (data.streakDays ?? 0) : 0;
  const weeks = hasSnapshot ? data.weeks : buildEmptyWeeks(weeksCount);

  const defaultMeta = hasSnapshot
    ? `近 ${weeksCount} 周 · ${total} 贡献${streak > 0 ? ` · 连续 ${streak} 天` : ""}`
    : (fallback.statusText || "暂未同步 GitHub 贡献快照");

  const gridHtml = weeks.map((week) => `<div class="gh-col">${week.days.map((day) => `
    <span class="gh-cell" data-level="${day.level}" data-date="${day.date}" data-count="${day.count}" tabindex="0"
      aria-label="${day.date} ${day.count} 次贡献"></span>`).join("")}</div>`).join("");

  root.innerHTML = `<div class="gh-head">
      <a class="gh-user" href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer">
        <span class="gh-dot" aria-hidden="true"></span>
        <span>GITHUB // @${escapeHtml(username)}</span>
        ${data?.stale ? `<span class="gh-stale-pill" title="最近一次同步失败或已超期，当前展示上次成功快照">缓存</span>` : ""}
        <span class="gh-ext">↗</span>
      </a>
      <span class="gh-total">${hasSnapshot ? total : "—"}</span>
    </div>
    <div class="gh-grid" id="gh-grid" style="--gh-weeks:${weeksCount}" role="img" aria-label="GitHub 近 ${weeksCount} 周贡献热力图，共 ${total} 次贡献">
      ${gridHtml}
    </div>
    <div class="gh-foot">
      <span class="gh-detail" id="gh-detail">${escapeHtml(defaultMeta)}</span>
      <span class="gh-legend" aria-hidden="true">
        <i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i>
      </span>
    </div>`;

  const grid = root.querySelector("#gh-grid");
  const detail = root.querySelector("#gh-detail");

  function showCell(cell) {
    if (!cell || !detail) return;
    detail.textContent = `${cell.dataset.date} · ${cell.dataset.count} 贡献`;
  }
  function resetDetail() {
    if (detail) detail.textContent = defaultMeta;
  }

  grid.addEventListener("pointerover", (event) => {
    const cell = event.target.closest(".gh-cell");
    if (cell) showCell(cell);
  });
  grid.addEventListener("pointerleave", resetDetail);
  grid.addEventListener("focusin", (event) => {
    const cell = event.target.closest(".gh-cell");
    if (cell) showCell(cell);
  });
  grid.addEventListener("focusout", resetDetail);
}
