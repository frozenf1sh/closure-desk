import assert from "node:assert/strict";
import test from "node:test";
import { getSolarTermsForYear, latestUpdateInfo, upcomingSolarTerm } from "../src/domains/site/calendar-math.ts";

function iso(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

test("latestUpdateInfo 正确区分加载中、空态、当天更新与历史更新天数", () => {
  const today = new Date(2026, 10, 28, 14, 30);

  assert.deepEqual(latestUpdateInfo(today, undefined), {
    status: "loading",
    days: null,
    label: "正在同步更新…",
  });
  assert.deepEqual(latestUpdateInfo(today, null), {
    status: "empty",
    days: null,
    label: "暂无更新",
  });
  assert.deepEqual(latestUpdateInfo(today, "2026-11-28"), {
    status: "today",
    days: 0,
    label: "今日更新",
  });
  assert.deepEqual(latestUpdateInfo(today, "2026-11-29"), {
    status: "today",
    days: 0,
    label: "今日更新",
  });
  assert.deepEqual(latestUpdateInfo(today, "2026-11-27"), {
    status: "past",
    days: 1,
    label: "最近更新 1 天前",
  });
  assert.deepEqual(latestUpdateInfo(today, "2026-11-18"), {
    status: "past",
    days: 10,
    label: "最近更新 10 天前",
  });
});

test("getSolarTermsForYear 准确计算 2026-2027 二十四节气北京时间日期", () => {
  const t2026 = Object.fromEntries(getSolarTermsForYear(2026).map((t) => [t.name, iso(t.date)]));
  assert.equal(t2026["小寒"], "2026-01-05");
  assert.equal(t2026["立春"], "2026-02-04");
  assert.equal(t2026["春分"], "2026-03-20");
  assert.equal(t2026["清明"], "2026-04-05");
  assert.equal(t2026["夏至"], "2026-06-21");
  assert.equal(t2026["秋分"], "2026-09-23");
  assert.equal(t2026["大雪"], "2026-12-07");
  assert.equal(t2026["冬至"], "2026-12-22");

  const t2027 = Object.fromEntries(getSolarTermsForYear(2027).map((t) => [t.name, iso(t.date)]));
  assert.equal(t2027["小寒"], "2027-01-05");
  assert.equal(t2027["立春"], "2027-02-04");
  assert.equal(t2027["清明"], "2027-04-05");
  assert.equal(t2027["冬至"], "2027-12-22");
});

test("upcomingSolarTerm 仅在三天内及当天返回节气提示并支持跨年", () => {
  // 2026 大雪为 12-07
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 3), 3), null);
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 4), 3)?.label, "距大雪 3 天");
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 5), 3)?.label, "距大雪 2 天");
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 6), 3)?.label, "明日大雪");
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 7), 3)?.label, "今日大雪");
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 7), 3)?.season, "winter");
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 8), 3), null);

  // 跨年检查：2027 小寒为 01-05，2027-01-02 距小寒 3 天
  assert.equal(upcomingSolarTerm(new Date(2027, 0, 2), 3)?.label, "距小寒 3 天");
  assert.equal(upcomingSolarTerm(new Date(2026, 11, 31), 3), null);
});
