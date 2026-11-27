const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const LUNAR_DAYS = [
  "", "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
  "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
  "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function isoWeekNumber(date) {
  const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  return Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
}

function formatLunar(date) {
  try {
    const parts = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { month: "long", day: "numeric" }).formatToParts(date);
    const monthPart = parts.find((p) => p.type === "month")?.value ?? "";
    const dayNum = Number(parts.find((p) => p.type === "day")?.value);
    if (monthPart && dayNum >= 1 && dayNum <= 30) return `${monthPart}${LUNAR_DAYS[dayNum]}`;
    return monthPart || "";
  } catch {
    return "";
  }
}

function parseLocalDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** 按后端下发的有序假期区间计算距离下一次假期的天数，空清单时兜底到次年元旦。 */
function nextHolidayInfo(now, holidays) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (const h of holidays) {
    if (!h?.start || !h?.end) continue;
    const start = parseLocalDate(h.start);
    const end = parseLocalDate(h.end);
    if (today >= start && today <= end) {
      return { name: h.name, days: 0, label: `${h.name}假期中` };
    }
    if (start > today) {
      const days = Math.round((start - today) / 86400000);
      return { name: h.name, days, label: `距${h.name} ${days} 天` };
    }
  }
  const nextYearNewYear = new Date(now.getFullYear() + 1, 0, 1);
  const days = Math.max(1, Math.round((nextYearNewYear - today) / 86400000));
  return { name: "元旦", days, label: `距元旦 ${days} 天` };
}

/** 挂载紧凑克制的机械翻页日历卡（双位翻页板、星期农历与距离下一次假期倒数）。 */
export function mountDeskCalendarCard(root, { holidays: initialHolidays = [], onOpenCalendar } = {}) {
  if (!root) return { setHolidays() {} };
  let holidays = Array.isArray(initialHolidays) ? [...initialHolidays] : [];

  function render() {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = now.getDate();
    const wd = WEEKDAYS[now.getDay()];
    const weekNum = isoWeekNumber(now);
    const lunar = formatLunar(now);
    const holiday = nextHolidayInfo(now, holidays);

    root.innerHTML = `<button class="tear-cal-btn" type="button" aria-label="展开桌面月历">
      <div class="tear-cal-top">
        <span>${y}.${pad2(m + 1)}</span>
        <span class="tear-cal-wk">W${pad2(weekNum)}</span>
      </div>
      <div class="tear-cal-center">
        <strong class="tear-cal-day" aria-label="${d}日">${pad2(d)}</strong>
        <span class="tear-cal-wd">${wd}${lunar ? ` · ${lunar}` : ""}</span>
      </div>
      <div class="tear-cal-holiday" data-holiday-countdown>
        <i aria-hidden="true"></i>
        <span>${holiday.label}</span>
      </div>
    </button>`;
  }

  render();
  root.addEventListener("click", () => onOpenCalendar?.());

  return {
    setHolidays(next) {
      holidays = Array.isArray(next) ? [...next] : [];
      render();
    },
  };
}
