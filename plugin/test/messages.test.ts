import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import shared from "../../src/messages.json";
import own from "../page/messages.json";

const all: Record<string, string[]> = { ...shared, ...own };
/** Text that is the same in every language, or takes part in no sentence. */
const fixed = new Set(["简体中文", "日本語", " · © 2026 杨天羿 (YANG TIANYI) · MIT"]);
const cjk = /[\u3040-\u30ff\u4e00-\u9fff]/;

function texts(path: string): string[] {
  const found: string[] = [], source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node) || ts.isTemplateHead(node)) && cjk.test(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
const files = (dir: string) => readdirSync(dir).filter(name => /\.tsx?$/.test(name)).map(name => dir + "/" + name);
const used = [...files("plugin/page"), ...files("plugin/backend").filter(f => !f.endsWith("messages.ts")), "plugin/shim/core.ts"].flatMap(texts);

describe("texts", () => {
  it("exist in English and Japanese", () => {
    const missing = [...new Set(used)].filter(text => !fixed.has(text.trim()) && !fixed.has(text) && !all[text]);
    expect(missing).toEqual([]);
  });
  it("keep their placeholders, and are not left in Chinese", () => {
    const names = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [zh, [en, ja]] of Object.entries(own)) {
      expect([zh, names(en), names(ja)]).toEqual([zh, names(zh), names(zh)]);
      expect(en, zh).not.toMatch(cjk);
      expect(ja.trim(), zh).not.toBe("");
    }
  });
  it("are all in use", () => {
    const upstream = [...files("src"), ...files("src/lib")].filter(f => !f.includes(".test.")).flatMap(texts), known = new Set([...used, ...upstream]);
    expect(Object.keys(own).filter(text => !known.has(text))).toEqual([]);
    expect(Object.keys(own).filter(text => text in shared)).toEqual([]);
  });
});
