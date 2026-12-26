// The few sentences written outside the page: notifications and the island.
import type { Tx } from "./state";

export type Language = "zh" | "en" | "ja";
export function languageOf(tx: Tx, system: string): Language {
  const chosen = tx.meta("prefs")?.language ?? "system";
  const code = (chosen === "system" ? system : chosen).slice(0, 2).toLowerCase();
  return code === "zh" || code === "ja" ? code : "en";
}
const pick = (lang: Language, zh: string, en: string, ja: string) => ({ zh, en, ja })[lang];

export const say = {
  hidden: (l: Language) => pick(l, "你有一条任务提醒，请打开知行查看。", "A task reminder is due. Open Zhixing to view it.",
    "タスクのリマインダーです。知行を開いてご確認ください。"),
  missed: (l: Language, n: number) => pick(l, `有 ${n} 条提醒待查看。`,
    n === 1 ? "You have one missed reminder." : `You have ${n} missed reminders.`, `未確認のリマインダーが ${n} 件あります。`),
  /** `title` is empty when notifications must not show titles. */
  reached: (l: Language, title: string, minutes: number) => title
    ? pick(l, `「${title}」这次已计时 ${minutes} 分钟。`, `“${title}”: ${minutes} minutes so far this time.`, `「${title}」の計測が ${minutes} 分になりました。`)
    : pick(l, `这次已计时 ${minutes} 分钟。`, `${minutes} minutes so far this time.`, `計測が ${minutes} 分になりました。`),
  /** As above, when these minutes are what the user expected. */
  estimated: (l: Language, title: string, minutes: number) => title
    ? pick(l, `「${title}」用到预计的 ${longTime(l, minutes)}了。`, `“${title}” has taken the ${longTime(l, minutes)} you expected.`, `「${title}」が見込みの ${longTime(l, minutes)}に達しました。`)
    : pick(l, `用到预计的 ${longTime(l, minutes)}了。`, `You have reached the ${longTime(l, minutes)} you expected.`, `見込みの ${longTime(l, minutes)}に達しました。`),
  task: (l: Language) => pick(l, "任务", "Task", "タスク"),
  reminder: (l: Language) => pick(l, "提醒", "Reminder", "通知"),
  planned: (l: Language) => pick(l, "计划", "Planned", "予定"),
  start: (l: Language) => pick(l, "开始计时", "Start timer", "計測を開始"),
  skip: (l: Language) => pick(l, "知道了", "Dismiss", "閉じる"),
  /** When the timer was started. `before`: what it had counted when it was paused. */
  since: (l: Language, time: string, before: string) => before
    ? pick(l, `${before} · ${time} 继续`, `${before} · since ${time}`, `${before} · ${time} 再開`)
    : pick(l, `${time} 开始`, `Since ${time}`, `${time} 開始`),
  timing: (l: Language) => pick(l, "计时中", "Timing", "計測中"),
  paused: (l: Language) => pick(l, "已暂停", "Paused", "一時停止中"),
  away: (l: Language) => pick(l, "离开中", "Away", "離席中"),
  later: (l: Language) => pick(l, "10 分钟后", "In 10 min", "10 分後"),
  complete: (l: Language) => pick(l, "完成", "Done", "完了"),
};

const longTime = (l: Language, minutes: number) => {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const parts = [h && pick(l, `${h} 小时`, `${h}h`, `${h} 時間`), m && pick(l, h ? `${m} 分` : `${m} 分钟`, h ? `${m}m` : `${m} min`, `${m} 分`)];
  return parts.filter(Boolean).join(" ");
};
/** Short enough for the closed island, which has room for six columns: 7 分, 1:05. */
export function shortTime(l: Language, seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? pick(l, `${minutes} 分`, `${minutes} min`, `${minutes} 分`)
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}
