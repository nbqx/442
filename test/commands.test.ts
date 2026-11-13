import { describe, expect, it } from "vitest";
import type { Branch, CommandNode, Leaf } from "../src/app/command-types";
import { range } from "@memo/sheet";
import { COMMANDS, contextMenu, pressKeepsSelection } from "../src/app/commands";
import { BROWSER_RESERVED_CHORDS, canonicalChord, chordOf, deriveShortcuts, formatChord } from "../src/app/shortcuts";
import { stubApp, stubFullscreen } from "./helpers";

function leaf(id: string, shortcut?: string): Leaf {
  return { kind: "leaf", id, label: id, run: () => undefined, ...(shortcut === undefined ? {} : { shortcut }) };
}
function branch(id: string, children: Branch["children"], shortcut?: string): Branch {
  return { kind: "branch", id, label: id, children, ...(shortcut === undefined ? {} : { shortcut }) };
}

const rootChildren = (): readonly CommandNode[] => {
  return COMMANDS.children;
};
const all = (nodes: readonly CommandNode[]): CommandNode[] => nodes.flatMap((n) => (n.kind === "branch" ? [n, ...all(n.children)] : [n]));
const find = (id: string): CommandNode => {
  const n = all(rootChildren()).find((c) => c.id === id);
  if (n === undefined) throw new Error(`missing ${id}`);
  return n;
};

describe("deriveShortcuts", () => {
  const MAC_CHORDS = {
    "Mod+K": "settings",
    "Mod+Ctrl+F": "view.fullscreen",
    "Mod+N": "file.new",
    "Mod+O": "file.open",
    "Mod+S": "file.save",
    "Mod+Shift+S": "file.saveAs",
    "Mod+F": "find",
    "Mod+Alt+F": "replace",
    "Mod+=": "size.larger",
    "Mod+-": "size.smaller",
    "Mod+0": "size.reset",
    "Mod+J": "note.create",
  };
  const derived = (isMac: boolean, reserved: readonly string[] = []) => Object.fromEntries(deriveShortcuts(COMMANDS, isMac, reserved).map((s) => [s.chord, s.node.id]));
  const without = (chord: string, isMac = true) =>
    Object.fromEntries(Object.entries(MAC_CHORDS).filter(([c]) => c !== chord).map(([c, id]) => [isMac || c !== "Mod+Ctrl+F" ? c : "F11", id]));

  it("derives every chord from the tree on macOS when the host reserves none, as in the desktop build", () => {
    expect(derived(true)).toEqual(MAC_CHORDS);
  });

  it("drops only Mod+N, which a browser keeps for a new window, from the browser build on either platform", () => {
    expect(BROWSER_RESERVED_CHORDS).toEqual(["Mod+N"]);
    expect(derived(true, BROWSER_RESERVED_CHORDS)).toEqual(without("Mod+N"));
    expect(derived(false, BROWSER_RESERVED_CHORDS)).toEqual(without("Mod+N", false));
  });

  it("binds 全画面表示 to Ctrl+Cmd+F on macOS and F11 elsewhere, where F11 is no sheet key and Ctrl+F stays the caret's", () => {
    expect(derived(true)["Mod+Ctrl+F"]).toBe("view.fullscreen");
    expect(derived(false)["F11"]).toBe("view.fullscreen");
    expect(derived(false)["Mod+Ctrl+F"]).toBeUndefined();
    expect(derived(true)["F11"]).toBeUndefined();
    expect(derived(true)["Ctrl+F"]).toBeUndefined();
    expect(derived(true, BROWSER_RESERVED_CHORDS)["Mod+Ctrl+F"]).toBe("view.fullscreen");
  });

  it("matches a reserved chord written in another modifier order", () => {
    expect(derived(true, ["Shift+Mod+S"])).toEqual(without("Mod+Shift+S"));
  });

  it("leaves Ctrl+N to the sheet's next-line motion off macOS, so 新規 is reached through the menu there", () => {
    expect(derived(false)).toEqual(without("Mod+N", false));
  });

  it("throws on a duplicate chord, naming both nodes", () => {
    const tree = branch("root", [leaf("a", "Mod+S"), leaf("b", "Mod+S")]);
    expect(() => deriveShortcuts(tree, true, [])).toThrow(/duplicate shortcut Mod\+S: a and b/);
  });

  it("treats chords that differ only in modifier order as duplicates", () => {
    const tree = branch("root", [leaf("a", "Mod+Shift+S"), leaf("b", "Shift+Mod+S")]);
    expect(() => deriveShortcuts(tree, true, [])).toThrow(/duplicate/);
  });

  it("finds chords inside a branch", () => {
    const tree = branch("root", [branch("file", [leaf("a", "Mod+S")])]);
    expect(deriveShortcuts(tree, true, []).map((s) => s.node.id)).toEqual(["a"]);
  });
});

describe("chords", () => {
  const ev = (o: Partial<Parameters<typeof chordOf>[0]>) => ({ key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

  it("maps Mod to meta on macOS and ctrl elsewhere", () => {
    expect(chordOf(ev({ key: "s", metaKey: true }), true)).toBe("Mod+S");
    expect(chordOf(ev({ key: "s", ctrlKey: true }), false)).toBe("Mod+S");
    expect(chordOf(ev({ key: "k", ctrlKey: true }), true)).toBe("Ctrl+K");
  });

  it("orders modifiers canonically and uppercases letters", () => {
    expect(chordOf(ev({ key: "S", metaKey: true, shiftKey: true }), true)).toBe("Mod+Shift+S");
    expect(canonicalChord("Shift+Mod+S")).toBe("Mod+Shift+S");
  });

  it("reads the physical letter when Alt rewrites the key (macOS)", () => {
    expect(chordOf(ev({ key: "ƒ", code: "KeyF", metaKey: true, altKey: true }), true)).toBe("Mod+Alt+F");
  });

  it("matches = and + for zoom in, including the JIS Shift+; form", () => {
    expect(chordOf(ev({ key: "=", ctrlKey: true }), false)).toBe("Mod+=");
    expect(chordOf(ev({ key: "+", ctrlKey: true, shiftKey: true }), false)).toBe("Mod+=");
    expect(chordOf(ev({ key: "-", ctrlKey: true }), false)).toBe("Mod+-");
  });

  it("formats hints for each platform", () => {
    expect(formatChord("Mod+Shift+S", true)).toBe("⇧⌘S");
    expect(formatChord("Mod+Alt+F", true)).toBe("⌥⌘F");
    expect(formatChord("Mod+Shift+S", false)).toBe("Ctrl+Shift+S");
    expect(formatChord("Mod+=", false)).toBe("Ctrl+=");
  });
});

describe("the command tree", () => {
  const labelOf = (n: CommandNode): string => (n.kind === "rule" ? "—" : n.label);
  const listed = (nodes: readonly CommandNode[]): string[] => nodes.filter((n) => n.kind === "rule" || n.hidden !== true).map(labelOf);

  it("lists the context menu's rows in order, with rules between the groups", () => {
    expect(listed(rootChildren())).toEqual(["ファイル", "コピー", "貼り付け", "切り取り", "—", "すべて選択", "検索…", "置換…", "—", "全画面表示", "設定…"]);
  });

  it("puts the file commands in the ファイル branch", () => {
    const file = find("file");
    if (file.kind !== "branch") throw new Error("branch expected");
    expect(listed(file.children)).toEqual(["新規", "開く…", "保存", "別名で保存…"]);
  });

  it("lists only コピー, 貼り付け and 切り取り over a selection, and everything without one", () => {
    const { app } = stubApp();
    const selected = { ...app, sheet: { ...app.sheet, selection: () => ({ anchor: range(0, 2).start, head: range(0, 2).end, affinity: "downstream" as const }) } };
    expect(contextMenu(selected).map(labelOf)).toEqual(["コピー", "貼り付け", "切り取り"]);
    expect(contextMenu(app).map(labelOf)).toEqual(listed(rootChildren()));
  });

  it("adds 注釈 after the clipboard rows when a string can be annotated, and 注釈を削除 on a note or an annotated string", () => {
    const { app, notes } = stubApp();
    const selected = { ...app, sheet: { ...app.sheet, selection: () => ({ anchor: range(0, 2).start, head: range(0, 2).end, affinity: "downstream" as const }) } };
    notes.creatable = true;
    expect(contextMenu(selected).map(labelOf)).toEqual(["コピー", "貼り付け", "切り取り", "注釈"]);
    notes.deletable = true;
    expect(contextMenu(selected).map(labelOf)).toEqual(["コピー", "貼り付け", "切り取り", "注釈", "注釈を削除"]);
    notes.creatable = false;
    expect(contextMenu(app).map(labelOf)).toEqual(["ファイル", "コピー", "貼り付け", "切り取り", "注釈を削除", "—", "すべて選択", "検索…", "置換…", "—", "全画面表示", "設定…"]);
    notes.deletable = false;
    expect(contextMenu(app).map(labelOf)).toEqual(listed(rootChildren()));
  });

  it("runs the note rows through the app's note commands, and keeps 注釈 in the tree only as a hidden leaf for its shortcut", async () => {
    const { app, notes } = stubApp();
    notes.creatable = true;
    notes.deletable = true;
    for (const row of contextMenu(app)) if (row.kind === "leaf" && row.id.startsWith("note.")) await row.run(app);
    expect(notes.calls).toEqual(["create", "delete"]);
    expect(all(rootChildren()).filter((n) => n.id.startsWith("note.")).map((n) => [n.id, n.kind === "rule" ? null : n.hidden])).toEqual([["note.create", true]]);
  });

  it("disables cut and copy without a selection", () => {
    const { app } = stubApp();
    for (const id of ["edit.cut", "edit.copy"]) {
      const n = find(id);
      if (n.kind !== "leaf") throw new Error("leaf expected");
      expect(n.enabled?.(app)).toBe(false);
    }
  });

  it("puts 全画面表示 last but one, in the group above 設定…", () => {
    const labels = listed(rootChildren());
    expect(labels.slice(-3)).toEqual(["—", "全画面表示", "設定…"]);
  });

  it("shows ✓ on 全画面表示 as the host reports it and toggles to the opposite", async () => {
    const fullscreen = stubFullscreen(false);
    const { app } = stubApp({ fullscreen });
    const n = find("view.fullscreen");
    if (n.kind !== "leaf") throw new Error("leaf expected");
    expect(n.checked?.(app)).toBe(false);
    await n.run(app);
    expect(fullscreen.calls).toEqual([true]);
    fullscreen.report(true);
    expect(n.checked?.(app)).toBe(true);
    await n.run(app);
    expect(fullscreen.calls).toEqual([true, false]);
    fullscreen.report(false);
    expect(n.checked?.(app)).toBe(false);
  });

  it("asks before 新規 and 開く discard unsaved text, and not when the text is saved", () => {
    const file = find("file");
    if (file.kind !== "branch") throw new Error("branch expected");
    const leaves = file.children.filter((n): n is Leaf => n.kind === "leaf");
    const saved = stubApp().app;
    const dirty = stubApp();
    const unsaved = { ...dirty.app, doc: { ...dirty.app.doc, isDirty: () => true } };
    const asks = (app: typeof saved) => leaves.map((leaf) => leaf.confirm?.(app) ?? null);
    expect(asks(saved)).toEqual([null, null, null, null]);
    expect(asks(unsaved)).toEqual(["新しく開きますか？", "別のファイルを開きますか？", null, null]);
  });

  it("words no label with 破棄", () => {
    const labels = (nodes: readonly CommandNode[]): string[] =>
      nodes.flatMap((n) => (n.kind === "rule" ? [] : n.kind === "branch" ? [n.label, ...labels(n.children)] : [n.label]));
    const unsaved = stubApp();
    const app = { ...unsaved.app, doc: { ...unsaved.app.doc, isDirty: () => true } };
    const questions = all(rootChildren()).flatMap((n) => (n.kind === "leaf" ? [n.confirm?.(app) ?? ""] : []));
    expect([...labels(rootChildren()), ...questions].filter((s) => s.includes("破棄"))).toEqual([]);
  });

  it("steps the size from the hidden zoom leaves", async () => {
    const { app, target: sheet } = stubApp();
    const run = async (id: string) => {
      const n = find(id);
      if (n.kind === "leaf") await n.run(app);
    };
    await run("size.larger");
    expect(sheet.appearance().size).toBe(20);
    await run("size.smaller");
    await run("size.smaller");
    expect(sheet.appearance().size).toBe(16);
    await run("size.reset");
    expect(sheet.appearance().size).toBe(18);
  });
});

describe("a secondary press", () => {
  it.each([
    ["inside a forward selection", true, { anchor: 2, head: 6 }, 4],
    ["on its start", true, { anchor: 2, head: 6 }, 2],
    ["on its end", true, { anchor: 2, head: 6 }, 6],
    ["inside a backward selection", true, { anchor: 6, head: 2 }, 3],
    ["before the selection", false, { anchor: 2, head: 6 }, 1],
    ["after the selection", false, { anchor: 2, head: 6 }, 7],
    ["at a caret with no selection", false, { anchor: 4, head: 4 }, 4],
  ])("%s keeps the selection: %s", (_where, keeps, selection, offset) => {
    expect(pressKeepsSelection(selection, offset)).toBe(keeps);
  });
});
