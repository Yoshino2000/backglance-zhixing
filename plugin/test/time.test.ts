import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { hex, sha256, successor } from "../backend/hash";
import { day, dayText, nextDay, nextInterval, relativeReminder, resolveWall, stamp, stampText, weekStart } from "../backend/time";

const next = (date: string, rule: string) => dayText(nextDay(day(date), rule));

describe("repeat rules", () => {
  it("skips Japanese holidays, and only weekends outside the known years", () => {
    expect(next("2026-05-01", "workdays-jp")).toBe("2026-05-07");
    expect(next("2030-01-04", "workdays-jp")).toBe("2030-01-07");
  });
  it("skips Chinese breaks and includes the weekends worked instead", () => {
    expect(next("2026-02-13", "workdays-cn")).toBe("2026-02-14");
    expect(next("2026-02-14", "workdays-cn")).toBe("2026-02-24");
    expect(next("2027-02-04", "workdays-cn")).toBe("2027-02-14");
    expect(next("2028-01-07", "workdays-cn")).toBe("2028-01-10");
    expect(next("2026-02-13", "weekdays")).toBe("2026-02-16");
  });
  it("handles month ends and leap years", () => {
    expect(next("2028-01-31", "monthly:31")).toBe("2028-02-29");
    expect(next("2028-02-29", "monthly:31")).toBe("2028-03-31");
    expect(next("2028-12-31", "monthly:31")).toBe("2029-01-31");
    for (const rule of ["monthly:0", "monthly:32", "yearly", ""]) expect(() => next("2028-01-01", rule)).toThrow();
  });
  it("schedules only the next future alert after a late completion", () => {
    for (const [rule, current, now, expected] of [
      ["daily", "2026-12-11", "2026-12-18T08:59", "2026-12-18"],
      ["weekdays", "2026-12-11", "2026-12-18T09:00", "2026-12-21"],
      ["weekly", "2026-12-11", "2026-12-19T15:30", "2026-12-25"],
      ["monthly:31", "2028-01-31", "2028-02-29T12:00", "2028-03-31"],
    ]) expect(dayText(day(current) + nextInterval(day(current), rule, current + "T09:00", now))).toBe(expected);
  });
});

describe("times", () => {
  it("rejects dates that do not exist", () => {
    for (const bad of ["2030-02-30", "2030-13-01", "2030-1-1", "", "abcd-ef-gh"]) expect(() => day(bad)).toThrow();
    for (const bad of ["2030-01-01T24:00", "2030-01-01 09:00", "2030-01-01T9:00"]) expect(() => stamp(bad)).toThrow();
  });
  it("lets a reminder fall on the day before", () => {
    expect(relativeReminder("2027-01-01", "00:15", 30)).toBe("2026-12-31T23:45");
    expect(() => relativeReminder("2027-01-01", null, 30)).toThrow("提前提醒需要先设置截止日期和时刻。");
  });
  it("takes the first valid minute after a gap in the clock", () => {
    const start = stamp("2026-03-08T02:15"), valid = stamp("2026-03-08T03:00");
    expect(stampText(resolveWall(start, v => (v >= valid ? v : undefined)))).toBe("2026-03-08T03:00");
  });
  it("starts the week on Monday", () => {
    expect(dayText(weekStart(day("2026-12-27")))).toBe("2026-12-21");
    expect(dayText(weekStart(day("2026-12-28")))).toBe("2026-12-28");
  });
});

describe("hash", () => {
  it("matches the platform's SHA-256", () => {
    for (const text of ["", "abc", "知行".repeat(100), "a".repeat(55), "a".repeat(56), "a".repeat(64)])
      expect(hex(sha256(text))).toBe(createHash("sha256").update(text).digest("hex"));
  });
  it("gives the next occurrence a stable version 4 id", () => {
    expect(successor("x")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(successor("x")).toBe(successor("x"));
    expect(successor("x")).not.toBe(successor("y"));
  });
});
