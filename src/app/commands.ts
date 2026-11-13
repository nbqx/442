import { findPrompt, replacePrompt } from "../find/session";
import { range } from "@memo/sheet";
import { DEFAULT_APPEARANCE, nextSize, type Appearance } from "./appearance";
import type { AppContext, Branch, CommandNode, Leaf, Rule } from "./command-types";

function plain(id: string, label: string, run: Leaf["run"], extra: Partial<Omit<Leaf, "kind" | "id" | "label" | "run">> = {}): Leaf {
  return { kind: "leaf", id, label, run, ...extra };
}

const rule = (id: string): Rule => ({ kind: "rule", id });

function selectedRange(app: AppContext): { start: number; end: number } {
  const sel = app.sheet.selection();
  return { start: Math.min(sel.anchor, sel.head), end: Math.max(sel.anchor, sel.head) };
}

const hasSelection = (app: AppContext): boolean => {
  const { start, end } = selectedRange(app);
  return start !== end;
};

async function copy(app: AppContext): Promise<boolean> {
  const { start, end } = selectedRange(app);
  if (start === end) return false;
  await navigator.clipboard.writeText(app.sheet.text().slice(start, end));
  return true;
}

const overUnsaved =
  (question: string) =>
  (app: AppContext): string | null =>
    app.doc.isDirty() ? question : null;

function sized(id: string, label: string, shortcut: string, change: (a: Appearance) => Appearance): Leaf {
  return plain(id, label, (app) => app.settings.update((s) => ({ ...s, appearance: change(s.appearance) })), { shortcut, hidden: true });
}

export const FILE: Branch = {
  kind: "branch",
  id: "file",
  label: "ファイル",
  children: [
    plain("file.new", "新規", (app) => app.doc.newDoc(), { shortcut: "Mod+N", confirm: overUnsaved("新しく開きますか？") }),
    plain("file.open", "開く…", (app) => app.doc.open(), { shortcut: "Mod+O", confirm: overUnsaved("別のファイルを開きますか？") }),
    plain("file.save", "保存", (app) => app.doc.save(), { shortcut: "Mod+S" }),
    plain("file.saveAs", "別名で保存…", (app) => app.doc.saveAs(), { shortcut: "Mod+Shift+S" }),
  ],
};

const fullscreenCommand: Leaf = plain(
  "view.fullscreen",
  "全画面表示",
  (app) => app.host.fullscreen.set(!app.host.fullscreen.isOn()),
  { shortcut: { mac: "Mod+Ctrl+F", other: "F11" }, checked: (app) => app.host.fullscreen.isOn() },
);

export const SETTINGS_COMMAND: Leaf = plain("settings", "設定…", (app) => app.ui.openSettings(), { shortcut: "Mod+K" });

/** The context menu, top to bottom, plus the leaves reached by their shortcut alone. */
/** Listed by contextMenu() when a string can be annotated; in the tree only so that its shortcut is registered. */
export const CREATE_NOTE: Leaf = plain("note.create", "注釈", (app) => app.notes.create(), { shortcut: "Mod+J", hidden: true, onSelection: true, enabled: (app) => app.notes.canCreate() });

export const COMMANDS: Branch = {
  kind: "branch",
  id: "root",
  label: "メニュー",
  children: [
    FILE,
    plain("edit.copy", "コピー", async (app) => void (await copy(app)), { hint: { mac: "Mod+C", other: "Mod+C" }, enabled: hasSelection, onSelection: true }),
    plain(
      "edit.paste",
      "貼り付け",
      async (app) => {
        const text = (await navigator.clipboard.readText()).replace(/\r\n?/g, "\n");
        const { start, end } = selectedRange(app);
        app.sheet.edit(range(start, end), text);
      },
      { hint: { mac: "Mod+V", other: "Mod+V" }, onSelection: true },
    ),
    plain(
      "edit.cut",
      "切り取り",
      async (app) => {
        const { start, end } = selectedRange(app);
        if (await copy(app)) app.sheet.edit(range(start, end), "");
      },
      { hint: { mac: "Mod+X", other: "Mod+X" }, enabled: hasSelection, onSelection: true },
    ),
    rule("rule.edit"),
    plain("edit.selectAll", "すべて選択", (app) => app.sheet.select(range(0, app.sheet.text().length)), { hint: { mac: "Mod+A", other: "Mod+Shift+A" } }),
    findPrompt,
    replacePrompt,
    rule("rule.find"),
    fullscreenCommand,
    SETTINGS_COMMAND,
    CREATE_NOTE,
    sized("size.larger", "大きく", "Mod+=", (a) => ({ ...a, size: nextSize(a.size, 1) })),
    sized("size.smaller", "小さく", "Mod+-", (a) => ({ ...a, size: nextSize(a.size, -1) })),
    sized("size.reset", "標準の大きさ", "Mod+0", (a) => ({ ...a, size: DEFAULT_APPEARANCE.size })),
  ],
};

export const DELETE_NOTE: Leaf = plain("note.delete", "注釈を削除", (app) => app.notes.delete(), { onSelection: true });

/** The note rows the editor state calls for. They follow the clipboard rows. */
function noteRows(app: AppContext): readonly Leaf[] {
  return [...(app.notes.canCreate() ? [CREATE_NOTE] : []), ...(app.notes.canDelete() ? [DELETE_NOTE] : [])];
}

/** What a right click lists: the clipboard rows over a selection, everything else otherwise, and the note rows in either. */
export function contextMenu(app: AppContext): readonly CommandNode[] {
  const listed = COMMANDS.children.filter((n) => n.kind === "rule" || n.hidden !== true);
  const lastClipboard = listed.reduce((last, n, i) => (n.kind !== "rule" && n.onSelection === true ? i : last), -1);
  const rows = [...listed.slice(0, lastClipboard + 1), ...noteRows(app), ...listed.slice(lastClipboard + 1)];
  return hasSelection(app) ? rows.filter((n) => n.kind !== "rule" && n.onSelection === true) : rows;
}

/** A secondary press keeps a non-empty selection when it lands inside it, ends included. */
export function pressKeepsSelection(selection: { readonly anchor: number; readonly head: number }, offset: number): boolean {
  const { anchor, head } = selection;
  return anchor !== head && offset >= Math.min(anchor, head) && offset <= Math.max(anchor, head);
}
