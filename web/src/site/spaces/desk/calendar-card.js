/**
 * 书桌紧凑克制机械翻页日历卡视图（纯算法委托给 domains/site/calendar-math.ts）。
 */
import {
  formatLunar,
  isoWeekNumber,
  latestUpdateInfo,
  pad2,
  upcomingSolarTerm,
  WEEKDAYS,
} from "../../../domains/site/calendar-math.ts";
import { escapeHtml } from "../../../shared/dom/html.ts";

/** 挂载紧凑克制的机械翻页日历卡（双位翻页板、星期农历、临近节气提示与最近文章更新）。 */
export function mountDeskCalendarCard(root, { latestPostDate, onOpenCalendar } = {}) {
  if (!root) return { setLatestPostDate() {} };
  let currentLatestDate = latestPostDate;

  function render() {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = now.getDate();
    const wd = WEEKDAYS[now.getDay()];
    const weekNum = isoWeekNumber(now);
    const lunar = formatLunar(now);
    const solarTerm = upcomingSolarTerm(now, 3);
    const update = latestUpdateInfo(now, currentLatestDate);
    const statusClass = update.status === "today"
      ? " is-today"
      : (update.status === "empty" || update.status === "loading" ? " is-empty" : "");

    root.innerHTML = `<button class="tear-cal-btn" type="button" aria-label="展开桌面月历">
      <div class="tear-cal-top">
        <span>${y}.${pad2(m + 1)}</span>
        <span class="tear-cal-wk">W${pad2(weekNum)}</span>
      </div>
      <div class="tear-cal-center">
        <strong class="tear-cal-day" aria-label="${d}日">${pad2(d)}</strong>
        <span class="tear-cal-wd">${escapeHtml(wd)}${lunar ? ` · ${escapeHtml(lunar)}` : ""}</span>
        ${solarTerm ? `<span class="tear-cal-term is-${solarTerm.season}" data-solar-term>${escapeHtml(solarTerm.label)}</span>` : ""}
      </div>
      <div class="tear-cal-status${statusClass}" data-latest-update>
        <i aria-hidden="true"></i>
        <span>${escapeHtml(update.label)}</span>
      </div>
    </button>`;
  }

  render();
  root.addEventListener("click", () => onOpenCalendar?.());

  return {
    setLatestPostDate(next) {
      currentLatestDate = next ?? null;
      render();
    },
  };
}
