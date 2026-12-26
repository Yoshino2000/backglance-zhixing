// Expected lengths, written into the text of a task.
import { afterEach, describe, expect, it } from "vitest";
import { parseInput } from "../../src/lib/dates";
import { findLength, lengthText } from "../../src/lib/length";
import { addMessages, setLocale } from "../../src/locale";
import own from "../page/messages.json";

addMessages(own);
const now = new Date(2027, 2, 15, 10);
const parse = (text: string) => parseInput(text, [], now);
afterEach(() => setLocale("zh"));

describe("a length at the end", () => {
  it.each([
    ["写报告 2 小时", "写报告", 120], ["写报告2小时", "写报告", 120], ["写报告 半小时", "写报告", 30], ["写报告半个小时", "写报告", 30],
    ["写报告 1.5 小时", "写报告", 90], ["写报告 一个半小时", "写报告", 90], ["写报告 两个半小时", "写报告", 150], ["写报告 两个小时", "写报告", 120],
    ["写报告 1 小时 30 分", "写报告", 90], ["写报告 1小时30分钟", "写报告", 90], ["写报告 1 小时半", "写报告", 90], ["写报告 90 分钟", "写报告", 90],
    ["写报告 二十五分钟", "写报告", 25], ["写报告 十分钟", "写报告", 10], ["写报告 三个钟头", "写报告", 180], ["写报告，预计 2 小时", "写报告", 120],
    ["写报告 大约2小时", "写报告", 120], ["写报告 约 2 小时", "写报告", 120], ["写报告（2 小时）", "写报告", 120], ["写报告(预计用时 45 分钟)", "写报告", 45],
    ["修电脑需要 2 小时", "修电脑", 120], ["预约牙医 30 分钟", "预约牙医", 30], ["买花 20 分钟", "买花", 20], ["写报告 2h", "写报告", 120], ["写报告 1h30m", "写报告", 90],
    ["写报告 1h30", "写报告", 90], ["写报告 90min", "写报告", 90], ["写报告 １.５ 小时", "写报告", 90],
    ["Write report 2 hours", "Write report", 120], ["Write report for about 45 minutes", "Write report", 45], ["Write report 1 hour and 15 min", "Write report", 75],
    ["レポート 2時間", "レポート", 120], ["レポート 約1時間半", "レポート", 90],
  ])("%s", (text, title, estimate) => {
    const parsed = parse(text);
    expect(parsed.warning).toBeUndefined();
    expect(parsed).toMatchObject({ title, patch: { estimate } });
    expect(parsed.tags).toEqual(["预计 " + lengthText(estimate)]);
  });

  it.each([
    "看 2 小时视频", "2 小时写完报告", "2小时后开会", "第 3 小时", "每 2 小时", "提前 1 小时", "会前 30 分钟", "练满 10 小时", "推迟 2 小时", "休息 10-20 分钟", "休息 10～20 分钟",
    "考了 90 分", "投篮 30 分", "跑 5 m", "版本 2.5h2", "超过 2 小时", "不到半小时", "过去 24 小时", "两小时内", "2 小时", "30分钟", "预计 2 小时",
    "写报告 2 小时，改图 1 小时", "写报告 0 分钟", "report within 2 hours", "Every 2 hours", "the last 24 hours", "3h的会", "Lunch (2 hours", "一百二十分钟", "4th", "写报告 1000 小时",
  ])("%s has none", text => expect(parse(text)).toEqual({ title: text, patch: {}, tags: [] }));

  it("goes with dates, projects and repetition in any order", () => {
    expect(parse("明天下午3点写报告 2 小时")).toMatchObject({ title: "写报告", patch: { planStart: "2027-03-16", planFrom: "15:00", planUntil: "17:00", estimate: 120 } });
    expect(parse("写报告 2 小时 明天")).toMatchObject({ title: "写报告", patch: { planStart: "2027-03-16", planFrom: "", estimate: 120 } });
    expect(parse("写报告 明天 2 小时 !重要")).toMatchObject({ title: "写报告", patch: { planStart: "2027-03-16", importance: 2, estimate: 120 } });
    expect(parse("明天15:00到16:00写报告 2 小时")).toMatchObject({ patch: { planFrom: "15:00", planUntil: "16:00", estimate: 120 } });
    expect(parse("明天23点写报告 2 小时")).toMatchObject({ patch: { planFrom: "23:00", planUntil: "", estimate: 120 } });
    expect(parse("每天跑步 30 分钟")).toMatchObject({ title: "跑步", patch: { repeatRule: "daily", estimate: 30 } });
    expect(parse("每周五下午3点开会 1 小时")).toMatchObject({ title: "开会", patch: { repeatRule: "weekly", remindAt: "2027-03-19T15:00", estimate: 60 } });
    expect(parse("写报告，改图 2 小时")).toMatchObject({ title: "写报告，改图", patch: { estimate: 120 } });
    expect(parse("写报告 2 小时，周五截止")).toMatchObject({ title: "写报告", patch: { dueDate: "2027-03-19", estimate: 120 } });
    const lists = [{ id: "a", name: "论文" }] as Parameters<typeof parseInput>[1];
    expect(parseInput("写报告 2 小时 #论文", lists, now)).toMatchObject({ title: "写报告", listId: "a", patch: { estimate: 120 } });
    // Reminders keep their own lengths
    expect(parse("开会 30 分钟后提醒我")).toMatchObject({ title: "开会", patch: { remindAt: "2027-03-15T10:30" } });
    expect(parse("开会 30 分钟后提醒我").patch.estimate).toBeUndefined();
    expect(parse("明天下午3点开会提前1小时提醒 2 小时")).toMatchObject({ title: "开会", patch: { remindAt: "2027-03-16T14:00", planUntil: "17:00", estimate: 120 } });
  });

  it("reads 分 as minutes only in Japanese", () => {
    expect(findLength("レポート 30分")).toBeUndefined();
    setLocale("ja");
    expect(findLength("レポート 30分")).toMatchObject({ minutes: 30 });
    expect(parse("レポート 1時間30分")).toMatchObject({ title: "レポート", patch: { estimate: 90 } });
    expect(parse("30分後")).toMatchObject({ title: "30分後", patch: {} });
  });

  it("is written in every language", () => {
    const all = () => [45, 60, 90, 600].map(lengthText);
    expect(all()).toEqual(["45 分钟", "1 小时", "1 小时 30 分", "10 小时"]);
    setLocale("en");
    expect(all()).toEqual(["45 min", "1h", "1h 30m", "10h"]);
    setLocale("ja");
    expect(all()).toEqual(["45 分", "1 時間", "1 時間 30 分", "10 時間"]);
  });
});
