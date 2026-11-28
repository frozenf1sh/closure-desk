import { escapeHtml } from "../blog/markup.js";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const LUNAR_DAYS = [
  "", "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
  "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
  "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];

// 按公历年内顺序排列的二十四节气、太阳黄经及季节配色分组。
const SOLAR_TERMS = [
  { name: "小寒", lon: 285, season: "winter" },
  { name: "大寒", lon: 300, season: "winter" },
  { name: "立春", lon: 315, season: "spring" },
  { name: "雨水", lon: 330, season: "spring" },
  { name: "惊蛰", lon: 345, season: "spring" },
  { name: "春分", lon: 0, season: "spring" },
  { name: "清明", lon: 15, season: "spring" },
  { name: "谷雨", lon: 30, season: "spring" },
  { name: "立夏", lon: 45, season: "summer" },
  { name: "小满", lon: 60, season: "summer" },
  { name: "芒种", lon: 75, season: "summer" },
  { name: "夏至", lon: 90, season: "summer" },
  { name: "小暑", lon: 105, season: "summer" },
  { name: "大暑", lon: 120, season: "summer" },
  { name: "立秋", lon: 135, season: "autumn" },
  { name: "处暑", lon: 150, season: "autumn" },
  { name: "白露", lon: 165, season: "autumn" },
  { name: "秋分", lon: 180, season: "autumn" },
  { name: "寒露", lon: 195, season: "autumn" },
  { name: "霜降", lon: 210, season: "autumn" },
  { name: "立冬", lon: 225, season: "winter" },
  { name: "小雪", lon: 240, season: "winter" },
  { name: "大雪", lon: 255, season: "winter" },
  { name: "冬至", lon: 270, season: "winter" },
];

const DEG = Math.PI / 180;
const DAY_MS = 86400000;
const solarTermYearCache = new Map();

function pad2(n) {
  return String(n).padStart(2, "0");
}

function isoWeekNumber(date) {
  const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  return Math.ceil((((tmp - yearStart) / DAY_MS) + 1) / 7);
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
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const parsed = new Date(y, m - 1, d);
  if (parsed.getFullYear() !== y || parsed.getMonth() !== m - 1 || parsed.getDate() !== d) return null;
  return parsed;
}

/** 按 Jean Meeus 太阳视黄经算法计算给定儒略历书日（JDE）对应的太阳黄经（度）。 */
function sunApparentLongitude(jde) {
  const t = (jde - 2451545.0) / 36525.0;
  const l0 = 280.46646 + 36000.76983 * t + 0.0003032 * t * t;
  const m = (357.52911 + 35999.05029 * t - 0.0001537 * t * t) * DEG;
  const c = (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(m)
    + (0.019993 - 0.000101 * t) * Math.sin(2 * m)
    + 0.000289 * Math.sin(3 * m);
  const omega = (125.04 - 1934.136 * t) * DEG;
  const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(omega);
  return ((lambda % 360) + 360) % 360;
}

/** 计算指定公历年全部 24 节气对应的北京时间（UTC+8）日期并缓存。 */
export function getSolarTermsForYear(year) {
  const cached = solarTermYearCache.get(year);
  if (cached) return cached;

  const jan1Jd = Date.UTC(year, 0, 1) / DAY_MS + 2440587.5;
  const terms = SOLAR_TERMS.map((term, index) => {
    let jde = jan1Jd + index * 15.2184 + 4.5;
    for (let i = 0; i < 6; i++) {
      let diff = sunApparentLongitude(jde) - term.lon;
      if (diff > 180) diff -= 360;
      if (diff < -180) diff += 360;
      jde -= diff * (365.2422 / 360);
    }
    // 扣除近代 ΔT（约 69 秒）后换算为北京时间（UTC+8）自然日。
    const utcMs = (jde - 2440587.5) * DAY_MS - 69000;
    const cst = new Date(utcMs + 8 * 3600000);
    const date = new Date(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate());
    return { name: term.name, season: term.season, date };
  });

  solarTermYearCache.set(year, terms);
  return terms;
}

/** 若当天或未来 maxDays（默认 3）天内有节气，返回对应展示信息，否则返回 null。 */
export function upcomingSolarTerm(now, maxDays = 3) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const candidates = [
    ...getSolarTermsForYear(now.getFullYear()),
    ...getSolarTermsForYear(now.getFullYear() + 1),
  ];
  for (const term of candidates) {
    const days = Math.round((term.date - today) / DAY_MS);
    if (days < 0) continue;
    if (days > maxDays) return null;
    if (days === 0) return { ...term, days: 0, label: `今日${term.name}` };
    if (days === 1) return { ...term, days: 1, label: `明日${term.name}` };
    return { ...term, days, label: `距${term.name} ${days} 天` };
  }
  return null;
}

/** 根据最新文章发布日期（YYYY-MM-DD）生成底部胶囊文案；妥善处理加载中、空态与当天更新。 */
export function latestUpdateInfo(now, latestPostDate) {
  if (latestPostDate === undefined) {
    return { status: "loading", days: null, label: "正在同步更新…" };
  }
  const postDay = parseLocalDate(latestPostDate);
  if (!postDay) {
    return { status: "empty", days: null, label: "暂无更新" };
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today - postDay) / DAY_MS);
  if (days <= 0) {
    return { status: "today", days: 0, label: "今日更新" };
  }
  return { status: "past", days, label: `最近更新 ${days} 天前` };
}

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
