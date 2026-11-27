import { escapeHtml } from "../blog/markup.js";

/**
 * 生成确定性 18 周 GitHub 贡献热力图快照（对齐后端 integrations.github_activity 契约）。
 * 接入 Go 后端的 GitHub GraphQL 定时缓存后，直接传入后端返回的数据即可无缝替换。
 */
export function buildGithubSnapshot({ username = "frozenf1sh", profileUrl = "https://github.com/frozenf1sh", weeksCount = 18 } = {}) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const totalDays = weeksCount * 7;
  const start = new Date(today);
  start.setDate(today.getDate() - (totalDays - 1));

  const weeks = [];
  let totalContributions = 0;
  let streak = 0;
  let countingStreak = true;

  const allDays = [];
  for (let i = 0; i < totalDays; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    // 确定性伪随机节奏：工作日偏活跃、近两周项目冲刺较密，无闪烁抖动。
    const seed = Math.sin((i + 13) * 12.9898 + d.getDay() * 78.233) * 43758.5453;
    const rand = seed - Math.floor(seed);
    const isRecent = i > totalDays - 16;
    const isWeekend = d.getDay() === 0 || d.getDay() === 6;
    let count = 0;
    if (isRecent && rand > 0.22) count = Math.ceil(rand * 9);
    else if (!isWeekend && rand > 0.34) count = Math.ceil(rand * 7);
    else if (rand > 0.58) count = Math.ceil(rand * 4);

    const level = count === 0 ? 0 : count <= 2 ? 1 : count <= 4 ? 2 : count <= 6 ? 3 : 4;
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    totalContributions += count;
    allDays.push({ date: dateStr, count, level });
  }

  for (let i = allDays.length - 1; i >= 0; i--) {
    if (allDays[i].count > 0 && countingStreak) streak += 1;
    else if (i < allDays.length - 1) countingStreak = false;
  }

  for (let w = 0; w < weeksCount; w++) {
    weeks.push({ days: allDays.slice(w * 7, (w + 1) * 7) });
  }

  return { username, profileUrl, weeksCount, totalContributions, streakDays: streak, weeks };
}

/** 挂载可露希尔主题 GitHub 提交热力图卡（替换原重复功能的 CLOSURE // PASS）。 */
export function mountGithubCard(root, data) {
  if (!root || !data) return;
  const defaultMeta = `近 ${data.weeksCount} 周 · ${data.totalContributions} commits`;

  const gridHtml = data.weeks.map((week) => `<div class="gh-col">${week.days.map((day) => `
    <span class="gh-cell" data-level="${day.level}" data-date="${day.date}" data-count="${day.count}" tabindex="0"
      aria-label="${day.date} ${day.count} 次提交"></span>`).join("")}</div>`).join("");

  root.innerHTML = `<div class="gh-head">
      <a class="gh-user" href="${escapeHtml(data.profileUrl)}" target="_blank" rel="noopener noreferrer">
        <span class="gh-dot" aria-hidden="true"></span>
        <span>GITHUB // @${escapeHtml(data.username)}</span>
        <span class="gh-ext">↗</span>
      </a>
      <span class="gh-total">${data.totalContributions}</span>
    </div>
    <div class="gh-grid" id="gh-grid" style="--gh-weeks:${data.weeksCount}" role="img" aria-label="GitHub 近 ${data.weeksCount} 周提交热力图，共 ${data.totalContributions} 次提交">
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
    detail.textContent = `${cell.dataset.date} · ${cell.dataset.count} commits`;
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
