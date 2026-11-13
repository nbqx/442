import { describe, expect, test } from "vitest";
import { actionForKey, isSheetKey, type KeyAction, type KeyContext, type KeyInput } from "../src/keys";

type Modifier = "ctrlKey" | "altKey" | "shiftKey" | "metaKey";

function key(name: string, ...modifiers: Modifier[]): KeyInput {
  return {
    key: name,
    ctrlKey: modifiers.includes("ctrlKey"),
    altKey: modifiers.includes("altKey"),
    shiftKey: modifiers.includes("shiftKey"),
    metaKey: modifiers.includes("metaKey"),
    isComposing: false,
    keyCode: 0,
  };
}

const MAC_LR: KeyContext = { direction: "lrTb", platform: "mac", selectionIsEmpty: true };
const MAC_TB: KeyContext = { ...MAC_LR, direction: "tbRl" };
const OTHER_LR: KeyContext = { ...MAC_LR, platform: "other" };
const selecting = (context: KeyContext): KeyContext => ({ ...context, selectionIsEmpty: false });

const move = (motion: string, extend = false): KeyAction =>
  ({ kind: "move", motion: { kind: motion }, extend }) as KeyAction;

describe("caret keys", () => {
  test("lrTb arrows move by character along the line and by visual line across it", () => {
    expect(actionForKey(key("ArrowLeft"), MAC_LR)).toEqual(move("charPrev"));
    expect(actionForKey(key("ArrowRight"), MAC_LR)).toEqual(move("charNext"));
    expect(actionForKey(key("ArrowUp"), MAC_LR)).toEqual(move("linePrev"));
    expect(actionForKey(key("ArrowDown"), MAC_LR)).toEqual(move("lineNext"));
  });

  test("tbRl arrows move by character down the column, and left is the next column", () => {
    expect(actionForKey(key("ArrowUp"), MAC_TB)).toEqual(move("charPrev"));
    expect(actionForKey(key("ArrowDown"), MAC_TB)).toEqual(move("charNext"));
    expect(actionForKey(key("ArrowLeft"), MAC_TB)).toEqual(move("lineNext"));
    expect(actionForKey(key("ArrowRight"), MAC_TB)).toEqual(move("linePrev"));
  });

  test("Shift extends the selection", () => {
    expect(actionForKey(key("ArrowRight", "shiftKey"), MAC_LR)).toEqual(move("charNext", true));
    expect(actionForKey(key("ArrowLeft", "shiftKey"), MAC_TB)).toEqual(move("lineNext", true));
  });

  test("Ctrl+A and Ctrl+E go to the visual line or column ends on every platform", () => {
    for (const context of [MAC_LR, MAC_TB, OTHER_LR]) {
      expect(actionForKey(key("a", "ctrlKey"), context)).toEqual(move("lineStart"));
      expect(actionForKey(key("e", "ctrlKey"), context)).toEqual(move("lineEnd"));
    }
  });

  test("a plain step along the line with a selection collapses to that edge", () => {
    expect(actionForKey(key("ArrowLeft"), selecting(MAC_LR))).toEqual({ kind: "collapse", edge: "start" });
    expect(actionForKey(key("ArrowRight"), selecting(MAC_LR))).toEqual({ kind: "collapse", edge: "end" });
    expect(actionForKey(key("ArrowUp"), selecting(MAC_TB))).toEqual({ kind: "collapse", edge: "start" });
    expect(actionForKey(key("ArrowDown"), selecting(MAC_TB))).toEqual({ kind: "collapse", edge: "end" });
  });

  test("with a selection, Shift still extends and line motions still move", () => {
    expect(actionForKey(key("ArrowLeft", "shiftKey"), selecting(MAC_LR))).toEqual(move("charPrev", true));
    expect(actionForKey(key("ArrowDown"), selecting(MAC_LR))).toEqual(move("lineNext"));
    expect(actionForKey(key("ArrowLeft"), selecting(MAC_TB))).toEqual(move("lineNext"));
  });
});

describe("undo, redo and select all", () => {
  test("macOS uses Cmd", () => {
    expect(actionForKey(key("z", "metaKey"), MAC_LR)).toEqual({ kind: "undo" });
    expect(actionForKey(key("z", "metaKey", "shiftKey"), MAC_LR)).toEqual({ kind: "redo" });
    expect(actionForKey(key("Z", "metaKey", "shiftKey"), MAC_LR)).toEqual({ kind: "redo" });
    expect(actionForKey(key("a", "metaKey"), MAC_LR)).toEqual({ kind: "selectAll" });
  });

  test("other platforms use Ctrl, with Ctrl+Y for redo and Ctrl+Shift+A for select all", () => {
    expect(actionForKey(key("z", "ctrlKey"), OTHER_LR)).toEqual({ kind: "undo" });
    expect(actionForKey(key("Z", "ctrlKey", "shiftKey"), OTHER_LR)).toEqual({ kind: "redo" });
    expect(actionForKey(key("y", "ctrlKey"), OTHER_LR)).toEqual({ kind: "redo" });
    expect(actionForKey(key("A", "ctrlKey", "shiftKey"), OTHER_LR)).toEqual({ kind: "selectAll" });
  });

  test("on macOS Ctrl+Z and Ctrl+Y are not the editor's, and Ctrl+Shift+A extends to the line start", () => {
    expect(actionForKey(key("z", "ctrlKey"), MAC_LR)).toEqual({ kind: "native" });
    expect(actionForKey(key("y", "ctrlKey"), MAC_LR)).toEqual({ kind: "native" });
    expect(actionForKey(key("A", "ctrlKey", "shiftKey"), MAC_LR)).toEqual(move("lineStart", true));
  });
});

describe("keys the editor leaves to the sink", () => {
  test.each(["a", "あ", "Enter", "Backspace", "Delete"])("%s", (name) => {
    expect(actionForKey(key(name), MAC_LR)).toEqual({ kind: "native" });
  });

  test("copy, cut and paste chords", () => {
    for (const name of ["c", "x", "v"]) {
      expect(actionForKey(key(name, "metaKey"), MAC_LR)).toEqual({ kind: "native" });
      expect(actionForKey(key(name, "ctrlKey"), OTHER_LR)).toEqual({ kind: "native" });
    }
  });

  test("no key is handled while composing", () => {
    for (const input of [key("ArrowLeft"), key("z", "metaKey"), key("a", "ctrlKey"), key("Enter")]) {
      expect(actionForKey({ ...input, isComposing: true }, MAC_LR)).toEqual({ kind: "native" });
    }
  });

  test("a key the IME reports as 229 is not handled, which covers the Enter that commits in WebKit", () => {
    expect(actionForKey({ ...key("Enter"), keyCode: 229 }, MAC_LR)).toEqual({ kind: "native" });
    expect(actionForKey({ ...key("ArrowDown"), keyCode: 229 }, MAC_LR)).toEqual({ kind: "native" });
  });
});

describe("Tab", () => {
  test.each([MAC_LR, MAC_TB, OTHER_LR, selecting(MAC_LR)])("inserts a tab and Shift+Tab is kept from the browser, %o", (context) => {
    expect(actionForKey(key("Tab"), context)).toEqual({ kind: "insert", text: "\t" });
    expect(actionForKey(key("Tab", "shiftKey"), context)).toEqual({ kind: "inert" });
  });

  test("belongs to the IME during a composition", () => {
    expect(actionForKey({ ...key("Tab"), isComposing: true }, MAC_LR)).toEqual({ kind: "native" });
    expect(actionForKey({ ...key("Tab"), keyCode: 229 }, OTHER_LR)).toEqual({ kind: "native" });
  });

  test("with Ctrl, Alt or Meta stays the browser's", () => {
    for (const modifier of ["ctrlKey", "altKey", "metaKey"] as const) {
      expect(actionForKey(key("Tab", modifier), MAC_LR)).toEqual({ kind: "native" });
      expect(actionForKey(key("Tab", modifier), OTHER_LR)).toEqual({ kind: "native" });
    }
  });
});

describe("isSheetKey", () => {
  const stroke = (key: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) => ({
    key,
    ctrlKey: mods.ctrl === true,
    altKey: mods.alt === true,
    shiftKey: mods.shift === true,
    metaKey: mods.meta === true,
  });

  test.each([
    ["mac", stroke("z", { meta: true })],
    ["mac", stroke("z", { meta: true, shift: true })],
    ["mac", stroke("a", { meta: true })],
    ["mac", stroke("n", { ctrl: true })],
    ["other", stroke("z", { ctrl: true })],
    ["other", stroke("y", { ctrl: true })],
    ["other", stroke("a", { ctrl: true, shift: true })],
    ["other", stroke("n", { ctrl: true })],
    ["other", stroke("p", { ctrl: true })],
    ["other", stroke("e", { ctrl: true })],
    ["other", stroke("ArrowUp", { meta: true })],
  ] as const)("on %s the sheet owns %o", (platform, keys) => {
    expect(isSheetKey(keys, platform)).toBe(true);
  });

  test.each([
    ["mac", stroke("k", { meta: true })],
    ["mac", stroke("f", { meta: true })],
    ["mac", stroke("n", { meta: true })],
    ["other", stroke("k", { ctrl: true })],
    ["other", stroke("s", { ctrl: true })],
    ["other", stroke("a")],
  ] as const)("on %s the sheet leaves %o to the host or the textarea", (platform, keys) => {
    expect(isSheetKey(keys, platform)).toBe(false);
  });
});
