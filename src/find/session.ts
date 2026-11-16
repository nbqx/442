import { range, type TextRange } from "@memo/sheet";
import type { AppContext, Prompt, PromptSession, PromptStatus } from "../app/command-types";
import { applyReplaceAll, findAll, smartCase, type FindQuery } from "./find";

type Mode = "find" | "replace";

function queryOf(needle: string): FindQuery {
  return { needle, ignoreCase: smartCase(needle) };
}

function status(hits: readonly TextRange[], current: number, needle: string): PromptStatus {
  if (needle === "") return {};
  return { message: hits.length === 0 ? "見つかりません" : `${current + 1} / ${hits.length}` };
}

function createSession(app: AppContext, mode: Mode): PromptSession {
  const { sheet } = app;
  const before = sheet.selection();
  let hits: TextRange[] = [];
  let current = 0;

  const show = (): void => {
    sheet.setHighlights(hits, hits.length === 0 ? undefined : current);
    const hit = hits[current];
    if (hit !== undefined) sheet.select(hit);
  };
  const search = (needle: string, from: number): void => {
    hits = findAll(sheet.text(), queryOf(needle));
    const next = hits.findIndex((h) => h.start >= from);
    current = next === -1 ? 0 : next;
    show();
  };
  const clear = (): void => sheet.setHighlights([]);

  return {
    input(values) {
      const needle = values["needle"] ?? "";
      search(needle, Math.min(before.anchor, before.head));
      return status(hits, current, needle);
    },
    submit(values, { back, alt }) {
      const needle = values["needle"] ?? "";
      if (mode === "replace") {
        const replacement = values["with"] ?? "";
        if (alt) {
          const n = applyReplaceAll(sheet, queryOf(needle), replacement);
          search(needle, 0);
          return { message: n === 0 ? "見つかりません" : `${n} 件を置換しました` };
        }
        const hit = hits[current];
        if (hit === undefined) return { message: "見つかりません" };
        if (!sheet.edit(hit, replacement)) return { message: "変換中は置換できません" };
        search(needle, hit.start + replacement.length);
        return status(hits, current, needle);
      }
      if (hits.length === 0) {
        search(needle, 0);
      } else {
        current = (current + (back ? -1 : 1) + hits.length) % hits.length;
        show();
      }
      return status(hits, current, needle);
    },
    current: () => (hits.length === 0 ? null : (hits[current] ?? null)),
    cancel() {
      clear();
      sheet.select(range(before.anchor, before.head), { backward: before.head < before.anchor });
    },
    finish: clear,
  };
}

export const findPrompt: Prompt = {
  kind: "prompt",
  id: "find",
  label: "検索…",
  shortcut: "Mod+F",
  fields: [{ name: "needle", placeholder: "検索する文字" }],
  help: "Enter 次へ　Shift+Enter 前へ",
  start: (app) => createSession(app, "find"),
};

export const replacePrompt: Prompt = {
  kind: "prompt",
  id: "replace",
  label: "置換…",
  shortcut: "Mod+Alt+F",
  fields: [
    { name: "needle", placeholder: "検索する文字" },
    { name: "with", placeholder: "置換後" },
  ],
  help: "Enter 1件　Alt+Enter すべて",
  start: (app) => createSession(app, "replace"),
};
