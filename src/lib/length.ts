// How long a task should take: read from its text ("写报告 2 小时"), and written for people.
// Only the plugin uses it (see platform.ts).
import { language, tr } from "../locale";

const digit = (c: string) => "零一二三四五六七八九".indexOf(c === "两" ? "二" : c);
function count(text: string): number {
  if (/^\d/.test(text)) return Number(text);
  const [tens, ones] = text.split("十");
  return ones === undefined ? digit(tens) : (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}
const CN = "一二两三四五六七八九";
const N = `\\d{1,3}(?:\\.\\d{1,2})?|[${CN}]?十[${CN}]?|[${CN}]`;
// What may stand before a length and says no more than that it is one
const LEAD = "(?:(?:(?:预计|估计)(?:用时|需要)?|大约|大概|(?<!不)需要|用时|耗时|(?<=^|[\\s,，(（])[约需]|\\b(?:about|around|for)\\b|約|およそ|目安|(?<!\\d\\s*)[~～≈])\\s*)*";
// Before a number, these make it something else: 第 3 小时, 每 2 小时, 提前 1 小时, 10-20 分钟, 练满 10 小时
const OTHER = `(?<!(?:[${CN}零〇十百\\d.:/至到点第每隔前后近过够满了超加减推延迟早长短-]|(?<![用耗])时|\\d\\s*[~～–—]|过去|至少|最多|不到|少于|多于|持续|\\b(?:in|every|after|before|within|first|last|next|past|per|over|under))\\s*)`;
const lengthRE = new RegExp(`([(（]\\s*)?${LEAD}${OTHER}(?:` + [
  "(?<half>半)\\s*(?:个\\s*)?(?:小时|钟头)", `(?<whole>${N})\\s*个\\s*半\\s*(?:小时|钟头)`,
  `(?<hours>${N})\\s*(?:(?:个\\s*)?(?:小时|钟头)|時間|(?:hours?|hrs?|h)(?![a-z]))(?:\\s*(?<and>半)|\\s*(?:and\\s+)?(?:(?<rest>\\d{1,2}|[${CN}]?十[${CN}]?)\\s*(?:分钟?|(?:minutes?|mins?|m)(?![a-z]))|(?<two>\\d{2})))?`,
  `(?<minutes>${N})\\s*(?:分钟|(?:minutes?|mins?)(?![a-z]))`,
  // On its own, 分 is as likely a score
  `(?<bare>\\d{1,3})\\s*分`,
].join("|") + ")(\\s*[)）])?\\s*$", "iu");

/** The length at the end of a text, in minutes, and where it stands. */
export function findLength(text: string): { minutes: number; hit: RegExpMatchArray } | undefined {
  const hit = lengthRE.exec(text), g = hit?.groups;
  if (!hit || !g || !!hit[1] !== !!hit[hit.length - 1] || (g.bare && language() !== "ja")) return;
  const minutes = Math.round(g.half ? 30 : g.whole ? count(g.whole) * 60 + 30
    : g.hours ? count(g.hours) * 60 + (g.and ? 30 : count(g.rest ?? g.two ?? "0")) : count(g.minutes ?? g.bare));
  return minutes > 0 ? { minutes, hit } : undefined;
}

/** 45 分钟, 2 小时, 1 小时 30 分 */
export function lengthText(minutes: number): string {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return tr(!hours ? "{m} 分钟" : rest ? "{h} 小时 {m} 分" : "{n} 小时").replace(/\{[hn]\}/, String(hours)).replace("{m}", String(rest));
}
export const estimateText = (minutes: number) => tr("预计 {time}").replace("{time}", lengthText(minutes));
