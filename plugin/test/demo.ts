// A library that looks used, for the preview and for screenshots. Dates are relative to today.
import { bounds, Recorder, type Category } from "../backend/activity";
import type { TaskData, Tx } from "../backend/state";
import * as tasks from "../backend/tasks";
import { day, dayText, isoNow, todayKey } from "../backend/time";
import { setLink } from "../backend/links";
import { addLog, beatTiming, startTiming } from "../backend/timing";
import type { Window } from "./host";

const category = (id: string, name: string, color: string, icon: string): Category => ({ id, name, color, icon });
export const categories = {
  write: category("write", "写作", "#f0a35e", "PenLine"), code: category("code", "编程", "#8b7bf0", "Code"),
  read: category("read", "资料", "#5aa9e6", "BookOpen"), chat: category("chat", "沟通", "#4fc1a6", "MessageCircle"),
  video: category("video", "视频", "#ef7a8d", "Play"), other: category("other", "其他", "#a7adba", "Tag"),
};
export const apps: Record<string, keyof typeof categories> = {
  WINWORD: "write", EXCEL: "write", Zotero: "read", chrome: "read", Code: "code", WindowsTerminal: "code", WeChat: "chat", bilibili: "video", explorer: "other",
};
/** Rough shape of a day at the computer: from, until, and the apps taking turns, the first most of the time. */
const shape: [string, string, string[]][] = [
  ["08:52", "09:36", ["chrome", "WeChat", "explorer"]], ["09:36", "11:34", ["WINWORD", "Zotero", "chrome"]], ["12:40", "13:15", ["bilibili", "WeChat"]],
  ["13:52", "16:04", ["Code", "WindowsTerminal", "chrome"]], ["16:20", "17:35", ["chrome", "Zotero", "WeChat"]], ["19:40", "21:25", ["Code", "chrome", "bilibili"]],
];
const SITE = "site:github.com";
/** Since when the two rules are there: they cannot know what was before. */
const RULES = -12;

const ENGLISH: Record<string, string> = {
  写作: "Writing", 编程: "Coding", 资料: "Reading", 沟通: "Chat", 视频: "Video", 其他: "Other",
  毕业论文: "Thesis", 插件开发: "Plugin", 搬家: "Moving",
  写完第三章方法部分: "Finish the methods chapter", 整理变量表: "Tidy the table of variables", 补统计方法引用: "Cite the statistics", 重画流程图: "Redraw the flow chart",
  "样本筛选流程图要重画。": "The chart of how samples were picked needs redrawing.",
  回复导师批注: "Answer the review notes", 跑一遍敏感性分析: "Run the sensitivity analysis", 整理参考文献格式: "Format the references", 提交初稿: "Hand in the first draft",
  修复导入时的编码问题: "Fix the encoding of imports", 写更新说明: "Write the release notes", 录一段演示视频: "Record a demo video", 给导入功能写说明: "Write a guide to imports",
  联系搬家公司: "Call the movers", 打包书架: "Pack the bookshelf", 买封箱胶带和纸箱: "Buy tape and boxes", 问老王借推车: "Borrow a cart from Sam", 比较三家宽带的价格: "Compare broadband prices",
  把旧书挂到闲鱼: "Sell the old books", 量新家的尺寸: "Measure the new flat", 退健身卡: "Cancel the gym", 交水电费: "Pay the utility bill", 每周例会: "Weekly meeting",
  确认实验数据口径: "Settle the data definitions", 取快递: "Pick up a parcel", 画系统结构图: "Draw the system diagram", 升级构建脚本: "Update the build script", 写第二章: "Write chapter 2",
  帮同学改简历: "Help a friend with a CV", 看三套房子: "See three flats", 退掉旧宽带: "Cancel the old broadband", 整理实验记录: "Sort the lab notes", 读完三篇综述: "Read three reviews",
  修复深色模式的对比度: "Fix the contrast in dark mode", 和导师讨论提纲: "Discuss the outline", 列搬家清单: "List what to move", 修复时区问题: "Fix time zones", 写第一章: "Write chapter 1",
  改插件图标: "Change the plugin icon", 预约体检: "Book a check-up", 补单元测试: "Add unit tests",
};

/** `lang`: en puts the names of everything in English. */
export async function seedDemo(window: Window, lang?: string, now = Date.now()) {
  const say = (text: string) => lang === "en" ? ENGLISH[text] : text, words = "title:" + say("搬家").toLowerCase();
  for (const c of Object.values(categories)) c.name = say(c.name);
  await window.run("bootstrap");
  await window.store.write(tx => fill(tx, say, words));
  // The same numbers every time
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const recorder = new Recorder(window.store), today = day(todayKey(now));
  for (let offset = -30; offset <= 0; offset++) {
    const date = dayText(today + offset), weekend = [0, 6].includes(new Date(date + "T12:00").getDay());
    for (const [from, until, used] of shape) {
      if (weekend && random() < .5) continue;
      const start = new Date(`${date}T${from}`).getTime() + (random() - .5) * 1_200_000, end = Math.min(new Date(`${date}T${until}`).getTime() + (random() - .5) * 1_800_000, now);
      for (let at = start; at < end;) {
        const app = used[random() < .68 ? 0 : 1 + Math.floor(random() * (used.length - 1))];
        // Beside the editor, the browser is mostly on one website
        const rule = offset < RULES ? null : app === "chrome" && used[0] === "Code" ? SITE : from === "16:20" && app === "chrome" && offset > -6 && offset < -1 ? words : null;
        recorder.see({ app, category: categories[apps[app]], rule }, at);
        at += 20_000 + random() * 420_000;
      }
      if (start < end) recorder.see(null, end);
    }
  }
  await recorder.flush(bounds(dayText(today - 40))[0] * 1000);
}

function fill(tx: Tx, say: (text: string) => string, words: string) {
  const today = day(todayKey());
  const date = (offset: number) => dayText(today + offset);
  const at = (offset: number, time: string) => isoNow(new Date(`${date(offset)}T${time}:00`).getTime());
  const project = (name: string, color: string) => tasks.editList(tx, tasks.createList(tx, say(name)).id, say(name), color, true)
    ?? tx.all("list").find(l => l.name === say(name))!.id;
  const task = (title: string, listId: string | undefined, patch: object = {}, more: Partial<TaskData> = {}, inToday = false) => {
    const { id } = tasks.createTask(tx, say(title), listId, inToday, patch);
    if (Object.keys(more).length) tx.put("task", { ...tx.get("task", id)!, ...more });
    return id;
  };
  const done = (title: string, listId: string | undefined, offset: number, time: string, patch: object = {}) =>
    task(title, listId, patch, { progress: 100, completedAt: at(offset, time), createdAt: at(offset - 2, time) }, offset === 0);

  const paper = project("毕业论文", "#4167d5"), plugin = project("插件开发", "#9060c8"), home = project("搬家", "#db8b2f");

  const method = task("写完第三章方法部分", paper, { planStart: date(-2), planEnd: date(1), dueDate: date(1), dueTime: "18:00", importance: 2, progress: 60, notes: say("样本筛选流程图要重画。"), estimate: 360 }, {}, true);
  for (const [title, progress] of [["整理变量表", 100], ["补统计方法引用", 40], ["重画流程图", 0]] as const) {
    tasks.addStep(tx, method, say(title));
    const step = tx.all("step").filter(s => s.taskId === method).at(-1)!;
    if (progress) tasks.editStep(tx, step.id, { progress });
  }
  task("回复导师批注", paper, { planStart: date(0), planEnd: date(0), planFrom: "10:00", planUntil: "11:00" }, {}, true);
  task("跑一遍敏感性分析", paper, { planStart: date(2), planEnd: date(4), estimate: 300 });
  task("整理参考文献格式", paper, { planStart: date(5), planEnd: date(7), dueDate: date(8), estimate: 90 });
  task("提交初稿", paper, { dueDate: date(12), importance: 2 });
  task("修复导入时的编码问题", plugin, { planStart: date(0), planEnd: date(0), planFrom: "14:00", planUntil: "16:00", importance: 2, estimate: 150 }, {}, true);
  task("写更新说明", plugin, { planStart: date(1), planEnd: date(1) });
  task("录一段演示视频", plugin, { planStart: date(3), planEnd: date(5), dueDate: date(6) });
  task("联系搬家公司", home, { dueDate: date(-1), remindAt: date(1) + "T09:30" });
  task("打包书架", home, { planStart: date(6), planEnd: date(8) });
  task("买封箱胶带和纸箱", undefined, {}, {}, true);
  task("问老王借推车", home, { cue: "app:WeChat" }, {}, true);
  task("比较三家宽带的价格", home, { estimate: 45 });
  task("给导入功能写说明", plugin, { estimate: 120 });
  // On yesterday's list, and still open
  const left = task("把旧书挂到闲鱼", home);
  for (const id of [left, task("量新家的尺寸", home, { estimate: 60 }), task("退健身卡", undefined)]) tx.put("today", { id: id + "|" + date(-1), taskId: id, date: date(-1), selected: true });
  task("交水电费", undefined, { dueDate: date(0), remindAt: date(0) + "T20:00", repeatRule: "monthly:" + Number(date(0).slice(8)) }, {}, true);
  task("每周例会", undefined, { dueDate: date(2), remindAt: date(2) + "T09:20", repeatRule: "weekly" });

  done("确认实验数据口径", paper, 0, "09:42");
  done("取快递", undefined, 0, "12:18");
  done("画系统结构图", paper, -1, "16:20", { planStart: date(-3), planEnd: date(-1) });
  done("升级构建脚本", plugin, -1, "21:05", { planStart: date(-1), planEnd: date(-1) });
  done("写第二章", paper, -3, "18:30", { planStart: date(-9), planEnd: date(-3) });
  done("帮同学改简历", undefined, -3, "21:40");
  done("看三套房子", home, -4, "15:10", { planStart: date(-4), planEnd: date(-4) });
  done("退掉旧宽带", home, -2, "11:05", { planStart: date(-9), planEnd: date(-9) });
  for (const [title, days] of [["整理实验记录", 8], ["读完三篇综述", 10], ["修复深色模式的对比度", 11], ["和导师讨论提纲", 13], ["列搬家清单", 14], ["修复时区问题", 16], ["写第一章", 18], ["改插件图标", 20], ["预约体检", 21]] as const)
    done(title, /章|实验|综述|导师/.test(title) ? paper : /修复|插件/.test(title) ? plugin : /搬家/.test(title) ? home : undefined, -days, "17:20", { planStart: date(-days), planEnd: date(-days) });
  done("补单元测试", plugin, -5, "22:14", { planStart: date(-6), planEnd: date(-5) });

  const moment = (offset: number, time: string) => new Date(`${date(offset)}T${time}`).getTime() / 1000, now = Date.now() / 1000;
  for (const [offset, from, until, title] of [
    [0, "09:18", "09:42", "确认实验数据口径"], [0, "10:02", "10:50", "回复导师批注"], [0, "10:55", "11:12", "回复导师批注"],
    [-1, "14:05", "15:40", "画系统结构图"], [-1, "19:50", "21:05", "升级构建脚本"], [-2, "09:40", "11:20", "写完第三章方法部分"],
    [-2, "14:10", "15:30", "修复导入时的编码问题"], [-3, "10:00", "11:30", "写第二章"], [-3, "16:20", "17:30", "写第二章"], [-4, "13:30", "15:10", "看三套房子"],
    [-5, "19:45", "21:10", "补单元测试"], [-8, "09:50", "11:25", "写第二章"], [-9, "14:00", "16:00", "写第二章"], [-12, "14:15", "15:50", "补单元测试"],
  ] as const) if (moment(offset, until) < now) addLog(tx, tx.all("task").find(t => t.title === say(title))!.id, moment(offset, from), moment(offset, until));
  for (const [source, listId, from, until] of [["app:WINWORD", paper], ["app:Zotero", paper], ["app:EXCEL", paper, null, date(-7)], ["app:EXCEL", home, date(-6)],
    ["category:code", plugin], [SITE, plugin, date(RULES)], [words, home, date(RULES)]] as const) setLink(tx, source, listId, { from, until });
  startTiming(tx, tx.all("task").find(t => t.title === say("修复导入时的编码问题"))!.id, Date.now() - 754_000);
  beatTiming(tx);
}
