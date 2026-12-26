// Which project time belongs to, and since when.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupInfo } from "../../src/api";
import { blocks, bounds, readDays, Recorder, tally, workSince, type DayRecord } from "../backend/activity";
import type { Days } from "../backend/commands";
import { lay, linksOn, projectFor, ruleFor, sourceFor, type Links } from "../backend/links";
import type { LinkRow, Period } from "../backend/state";
import { Host, type Window } from "./host";

let host: Host, w: Window;
const at = (date: string, time = "10:00") => vi.useFakeTimers({ now: new Date(`${date}T${time}`), toFake: ["Date"] });
beforeEach(async () => { host = new Host(); w = host.open(); at("2026-12-27"); await w.run("bootstrap"); });
afterEach(() => { vi.useRealTimers(); host.remove(); });

const list = async (name: string) => (await w.run<{ id: string }>("create_list", { name })).id;
const set = (source: string, listId: string | null, more: object = {}) => w.run<LinkRow>("set_link", { source, listId, ...more });
const links = async () => (await w.run<Links>("links"));
const on = async (date: string) => linksOn(await links(), date);
const p = (listId: string, from: string | null = null, until: string | null = null): Period => ({ listId, from, until });

describe("periods", () => {
  it("give way to a later decision, and keep what was before", () => {
    expect(lay([p("a")], p("b", "2026-12-20"))).toEqual([p("a", null, "2026-12-19"), p("b", "2026-12-20")]);
    expect(lay([p("a")], p("b", "2026-12-10", "2026-12-12"))).toEqual([p("a", null, "2026-12-09"), p("b", "2026-12-10", "2026-12-12"), p("a", "2026-12-13")]);
    expect(lay([p("a", null, "2026-12-09"), p("b", "2026-12-10")], p("c"))).toEqual([p("c")]);
    expect(lay([p("a", null, "2026-12-09"), p("b", "2026-12-10")], { listId: null, from: "2026-12-05", until: null })).toEqual([p("a", null, "2026-12-04")]);
    expect(lay([p("a", "2026-12-01", "2026-12-05"), p("b", "2026-12-20")], p("c", "2026-12-08", "2026-12-10")))
      .toEqual([p("a", "2026-12-01", "2026-12-05"), p("c", "2026-12-08", "2026-12-10"), p("b", "2026-12-20")]);
  });
  it("join when they follow each other in the same project", () => {
    expect(lay([p("a", "2026-12-01", "2026-12-31")], p("a", "2027-01-01"))).toEqual([p("a", "2026-12-01")]);
    expect(lay([p("a", null, "2026-12-26")], p("a", "2026-12-27"))).toEqual([p("a")]);
    expect(lay([p("a")], p("a", "2026-12-10", "2026-12-12"))).toEqual([p("a")]);
    expect(lay([p("a", null, "2026-12-09")], p("a", "2026-12-11"))).toHaveLength(2);
  });
  it("never overlap, whatever is laid over them", () => {
    let seed = 3, periods: Period[] = [];
    const random = (n: number) => (seed = seed * 16807 % 2147483647) % n, day = () => `2026-12-${String(1 + random(28)).padStart(2, "0")}`;
    for (let i = 0; i < 400; i++) {
      const [a, b] = [day(), day()].sort(), next = { listId: random(5) ? "abc"[random(3)] : null, from: random(6) ? a : null, until: random(4) ? b : null };
      const before = periods;
      periods = lay(before, next);
      for (let n = 1; n <= 28; n++) {
        const date = `2026-12-${String(n).padStart(2, "0")}`, inside = (!next.from || next.from <= date) && (!next.until || date <= next.until);
        const hits = periods.filter(x => (!x.from || x.from <= date) && (!x.until || date <= x.until));
        expect(hits.length).toBeLessThanOrEqual(1);
        expect(hits[0]?.listId ?? null).toBe(inside ? next.listId : linksOn({ x: before }, date).x ?? null);
      }
    }
  });
});

describe("links", () => {
  it("leave the past alone when an app goes to another project", async () => {
    const [paper, home] = [await list("论文"), await list("搬家")];
    await set("app:Word", paper);
    const undo = await set("app:Word", home, { from: "2026-12-21" });
    expect([await on("2026-12-20"), await on("2026-12-21"), await on("2026-12-27")]).toEqual([{ "app:Word": paper }, { "app:Word": home }, { "app:Word": home }]);
    await w.run("restore_link", { link: undo });
    expect(await links()).toEqual({ "app:Word": [p(paper)] });
    await set("app:Word", null, { from: "2026-12-27" });
    expect(await links()).toEqual({ "app:Word": [p(paper, null, "2026-12-26")] });
    await set("app:Word", null);
    expect(await links()).toEqual({});
    expect(w.store.tables.link.size).toBe(0);
  });

  it("can have their days corrected", async () => {
    const [paper, home] = [await list("论文"), await list("搬家")];
    await set("app:Word", paper);
    await set("app:Word", home, { from: "2026-12-27" });
    // It should have been a week earlier, and only until yesterday
    await set("app:Word", home, { from: "2026-12-20", until: "2026-12-26", instead: { from: "2026-12-27", until: null } });
    expect(await links()).toEqual({ "app:Word": [p(paper, null, "2026-12-19"), p(home, "2026-12-20", "2026-12-26")] });
    await expect(set("app:Word", home, { from: "2026-12-22", instead: { from: "2026-12-27", until: null } })).rejects.toThrow("归属已变化");
  });

  it("are checked", async () => {
    const paper = await list("论文");
    for (const source of ["Code", "app:", "url:x"]) await expect(set(source, null)).rejects.toThrow("请检查应用或分类");
    await expect(set("app:Code", "nope")).rejects.toThrow("请重新选择");
    for (const days of [{ from: "2026-12-28" }, { from: "2026-12-20", until: "2026-12-19" }]) await expect(set("app:Code", paper, days)).rejects.toThrow("起止日期");
    await expect(set("app:Code", paper, { from: "2026-13-01" })).rejects.toThrow();
    // The same words in another case are the same rule
    await set("title:Garden", paper);
    await set("title:garden", null);
    expect(await links()).toEqual({});
  });

  it("stop with the archive, and go on after it without the time between", async () => {
    const [paper, home] = [await list("论文"), await list("搬家")];
    await set("app:Word", paper);
    await set("app:Excel", paper);
    await w.run("archive_list", { listId: paper, archived: true });
    expect(await links()).toMatchObject({ "app:Word": [p(paper, null, "2026-12-27")] });
    // Archived and brought back at once: nothing has changed
    await w.run("archive_list", { listId: paper, archived: false });
    expect(await links()).toMatchObject({ "app:Word": [p(paper)] });
    await w.run("archive_list", { listId: paper, archived: true });
    at("2027-01-05");
    await expect(set("app:Word", paper)).rejects.toThrow("请重新选择");
    await set("app:Excel", home, { from: "2027-01-03" });
    expect(await on("2027-01-02")).toEqual({});
    at("2027-01-10");
    await w.run("archive_list", { listId: paper, archived: false });
    expect(await links()).toEqual({
      "app:Word": [p(paper, null, "2026-12-27"), p(paper, "2027-01-10")], "app:Excel": [p(paper, null, "2026-12-27"), p(home, "2027-01-03")],
    });
  });

  it("of version 0.2.0 count for all days, in the library and in old backups", async () => {
    const paper = await list("论文"), id = (await w.run<{ id: string }>("create_task", { title: "旧任务" })).id;
    await w.store.write(tx => {
      tx.put("link", { id: "app:Word", listId: paper } as unknown as LinkRow);
      const { estimate: _, cue: __, ...old } = tx.get("task", id)!;
      tx.put("task", old as never);
    });
    w = host.open();
    expect(await links()).toEqual({ "app:Word": [p(paper)] });
    expect(await w.run("get_task", { taskId: id })).toMatchObject({ estimate: null, cue: null });
    const data = JSON.parse(await w.run<string>("export_data"));
    expect(data).toMatchObject({ version: 2, tables: { link: [{ id: "app:Word", periods: [p(paper)] }] } });
    data.version = 1;
    data.tables.link = [{ id: "app:Word", listId: paper }];
    for (const task of data.tables.task) { delete task.estimate; delete task.cue; }
    const { path } = await w.run<BackupInfo>("import_data", { text: JSON.stringify(data) });
    await set("app:Word", null);
    const { token } = await w.run<{ token: string }>("restore_backup_isolated", { backupPath: path });
    await w.run("restore_backup", { backupPath: path, token });
    expect(await links()).toEqual({ "app:Word": [p(paper)] });
    data.tables.link = [{ id: "app:Word", periods: [p("nope")] }];
    await expect(w.run("import_data", { text: JSON.stringify(data) })).rejects.toThrow("文件已损坏");
  });

  it("of a purged project go, and those of others stay", async () => {
    const [paper, home] = [await list("论文"), await list("搬家")];
    await set("app:Word", paper);
    await set("app:Word", home, { from: "2026-12-21" });
    await set("app:Code", paper);
    await w.run("remove_list", { listId: paper, trash: true, expected: 0 });
    expect(await links()).toEqual({ "app:Word": [p(home, "2026-12-21")] });
    await w.run("empty_trash", { token: (await w.run<{ token: string }>("trash_preview")).token });
    expect([...w.store.tables.link.values()]).toEqual([{ id: "app:Word", periods: [p(home, "2026-12-21")] }]);
  });
});

describe("rules for websites and titles", () => {
  it("take what the user types", () => {
    for (const text of ["https://www.GitHub.com/Yang/x?tab=1", " github.com ", "github.com:443", "www.github.com."]) expect(sourceFor("site", text)).toBe("site:github.com");
    expect(sourceFor("title", "  毕业论文 v2 ")).toBe("title:毕业论文 v2");
  });
  it("find the longest words in a title, then the closest website", () => {
    const rules = { "title:论文": "a", "title:论文 附录": "b", "title:Garden": "c", "site:github.com": "d", "site:docs.github.com": "e", "app:Word": "f" };
    expect(ruleFor(rules, "毕业论文 附录 - Word")).toBe("title:论文 附录");
    expect(ruleFor(rules, "毕业论文.docx - Word")).toBe("title:论文");
    expect(ruleFor(rules, "hindsight-garden — Visual Studio Code")).toBe("title:Garden");
    expect(ruleFor(rules, "Pull requests", "github.com")).toBe("site:github.com");
    expect(ruleFor(rules, "Pull requests", "docs.github.com")).toBe("site:docs.github.com");
    expect(ruleFor(rules, "Gist", "gist.github.com")).toBe("site:github.com");
    expect(ruleFor(rules, "Fake", "notgithub.com")).toBeNull();
    // Without the permission, and for windows with a privacy keyword
    expect(ruleFor(rules, null, null)).toBeNull();
    expect(ruleFor(rules)).toBeNull();
  });
  it("come before the app and the category", () => {
    const today = { "site:github.com": "a", "app:chrome": "b", "category:web": "c" };
    expect(projectFor(today, "chrome", { id: "web" }, "site:github.com")).toBe("a");
    expect(projectFor(today, "chrome", { id: "web" })).toBe("b");
    expect(projectFor(today, "edge", { id: "web" }, "title:gone")).toBe("c");
    expect(projectFor(today, "Word", null)).toBeUndefined();
  });

  const DATE = "2026-12-26", [START] = bounds(DATE), ms = (time: string) => new Date(`${DATE}T${time}`).getTime();
  const web = { id: "web", name: "资料", color: "#112233", icon: "Tag" };
  /** Half an hour on one website, half an hour on another, in the same app. */
  async function recorded(): Promise<DayRecord> {
    const recorder = new Recorder(w.store);
    recorder.see({ app: "chrome", category: web, rule: "site:github.com" }, ms("09:00"));
    recorder.see({ app: "chrome", category: web, rule: "title:论文" }, ms("09:30"));
    recorder.see({ app: "chrome", category: web }, ms("10:00"));
    recorder.see(null, ms("10:10"));
    await recorder.flush(ms("12:00"));
    return (await readDays(w.store, DATE, DATE))[DATE];
  }

  it("keep only themselves of a window", async () => {
    const record = await recorded();
    expect(record).toEqual({
      apps: ["chrome"], categories: [web], rules: ["site:github.com", "title:论文"],
      uses: [[START + 32400, START + 34200, 0, 0, 0], [START + 34200, START + 36000, 0, 0, 1], [START + 36000, START + 36600, 0, 0]],
    });
  });
  it("split one app between projects", async () => {
    const record = await recorded(), today = { "site:github.com": "甲", "title:论文": "乙", "app:chrome": "丙" };
    expect(tally(DATE, record, [], today, undefined).projects).toEqual({
      甲: { timed: 0, linked: 1800, apps: { chrome: 1800 } }, 乙: { timed: 0, linked: 1800, apps: { chrome: 1800 } }, 丙: { timed: 0, linked: 600, apps: { chrome: 600 } },
    });
    expect(blocks(record, today).map(b => [b.project, b.rule, b.until - b.from])).toEqual([["甲", "site:github.com", 1800], ["乙", "title:论文", 1800], ["丙", undefined, 600]]);
    // A rule that is gone leaves the time to the app, as one piece
    const without = tally(DATE, record, [], {}, undefined);
    expect(without.loose).toEqual([{ app: "chrome", category: web, seconds: 4200 }]);
    expect(blocks(record).map(b => [b.project, b.until - b.from])).toEqual([[undefined, 4200]]);
  });
  it("tell since when the same work has been going on", async () => {
    const record = await recorded(), now = START + 36660;
    expect(workSince(record, {}, now)).toBe(START + 32400);
    expect(workSince(record, { "site:github.com": "甲", "title:论文": "乙" }, now)).toBe(START + 36000);
    expect(workSince(record, {}, now + 3600)).toBeNull();
    expect(workSince(undefined, {}, now)).toBeNull();
    // Looking at Backglance is not work of its own
    const own: DayRecord = { ...record, apps: ["chrome", "hindsight"], uses: [...record.uses, [START + 36600, START + 37000, 1, -1]] };
    expect(workSince(own, {}, START + 37000)).toBe(START + 32400);
  });
  it("count by the links of the day", async () => {
    const [a, b] = [await list("甲"), await list("乙")];
    await recorded();
    await set("app:chrome", a);
    await set("app:chrome", b, { from: "2026-12-27" });
    const { records, links } = await w.run<Days>("days", { from: DATE, until: DATE });
    expect(tally(DATE, records[DATE], [], linksOn(links, DATE), undefined).projects).toMatchObject({ [a]: { linked: 4200 } });
  });
});
