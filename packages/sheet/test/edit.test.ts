import { describe, expect, test } from "vitest";
import { applyEdit, caretAt, deriveEdit, normalizeNewlines, type SinkSelection, type Snapshot } from "../src/edit";

const selected = (start: number, end: number): SinkSelection => ({ start, end, direction: "forward" });
const at = (text: string, selection: SinkSelection | number): Snapshot => ({
  text,
  selection: typeof selection === "number" ? caretAt(selection) : selection,
});

const FLAG = "🇯🇵";
const E_ACUTE = "é";

describe("the edit between two readings of the sink", () => {
  test("no text change is no edit", () => {
    expect(deriveEdit(at("あい", 1), at("あい", 2))).toBeNull();
  });

  test("typing inserts at the caret", () => {
    expect(deriveEdit(at("あう", 1), at("あいう", 2))).toEqual({ start: 1, removed: "", inserted: "い" });
  });

  test.each([
    ["at the start", 0],
    ["in the middle", 2],
    ["at the end", 4],
  ])("typing a repeated character %s is placed at the caret, not where a diff would slide it", (_where, caret) => {
    expect(deriveEdit(at("aaaa", caret), at("aaaaa", caret + 1))).toEqual({ start: caret, removed: "", inserted: "a" });
  });

  test("backward delete among repeated characters removes the one before the caret", () => {
    expect(deriveEdit(at("aaaa", 2), at("aaa", 1))).toEqual({ start: 1, removed: "a", inserted: "" });
  });

  test("forward delete among repeated characters removes the one after the caret", () => {
    expect(deriveEdit(at("aaaa", 2), at("aaa", 2))).toEqual({ start: 2, removed: "a", inserted: "" });
  });

  test("typing over a selection replaces exactly the selection", () => {
    expect(deriveEdit(at("あいうえ", selected(1, 3)), at("あかえ", 2))).toEqual({ start: 1, removed: "いう", inserted: "か" });
  });

  test("replacing a selection with text that repeats its neighbours stays on the selection", () => {
    expect(deriveEdit(at("aXXa", selected(1, 3)), at("aaaa", 3))).toEqual({ start: 1, removed: "XX", inserted: "aa" });
  });

  test("deleting a selection among repeated characters removes the selection", () => {
    expect(deriveEdit(at("aaaaa", selected(1, 3)), at("aaa", 1))).toEqual({ start: 1, removed: "aa", inserted: "" });
  });

  test("backspace at a line start joins the lines", () => {
    expect(deriveEdit(at("あい\nうえ", 3), at("あいうえ", 2))).toEqual({ start: 2, removed: "\n", inserted: "" });
  });

  test("forward delete at a line end joins the lines", () => {
    expect(deriveEdit(at("あい\n\nうえ", 2), at("あい\nうえ", 2))).toEqual({ start: 2, removed: "\n", inserted: "" });
  });

  test("Enter between repeated newlines inserts at the caret", () => {
    expect(deriveEdit(at("あ\n\nい", 2), at("あ\n\n\nい", 3))).toEqual({ start: 2, removed: "", inserted: "\n" });
  });

  test("a surrogate pair is inserted and removed whole", () => {
    expect(deriveEdit(at("𠮷𠮷", 2), at("𠮷𠮷𠮷", 4))).toEqual({ start: 2, removed: "", inserted: "𠮷" });
    expect(deriveEdit(at("𠮷𠮷𠮷", 4), at("𠮷𠮷", 2))).toEqual({ start: 2, removed: "𠮷", inserted: "" });
  });

  test("replacing an emoji by one that shares its high surrogate does not split either", () => {
    expect(deriveEdit(at("a😀b", 3), at("a😁b", 3))).toEqual({ start: 1, removed: "😀", inserted: "😁" });
  });

  test("a flag emoji is removed as its four code units", () => {
    expect(FLAG.length).toBe(4);
    expect(deriveEdit(at(`a${FLAG}${FLAG}`, 9), at(`a${FLAG}`, 5))).toEqual({ start: 5, removed: FLAG, inserted: "" });
  });

  test("backspace after a combining mark removes only the mark, as the browser did", () => {
    expect(deriveEdit(at(`${E_ACUTE}${E_ACUTE}`, 4), at(`${E_ACUTE}e`, 3))).toEqual({
      start: 3,
      removed: "́",
      inserted: "",
    });
  });

  test("an edit away from the selection is still a correct edit", () => {
    const before = at("あいうえお", 4);
    const after = at("あXうえお", 4);
    const edit = deriveEdit(before, after);
    expect(edit).not.toBeNull();
    if (edit !== null) expect(applyEdit(before.text, edit)).toBe(after.text);
  });

  test("applying the derived edit to the old text gives the new text, and inverting it gives the old", () => {
    const cases: readonly (readonly [Snapshot, Snapshot])[] = [
      [at("", 0), at("あ", 1)],
      [at("abcabc", selected(0, 6)), at("", 0)],
      [at("abcabc", selected(2, 4)), at("abXYZbc", 5)],
      [at(`${FLAG}あ${FLAG}`, 5), at(`${FLAG}${FLAG}`, 4)],
    ];
    for (const [before, after] of cases) {
      const edit = deriveEdit(before, after);
      expect(edit).not.toBeNull();
      if (edit === null) continue;
      expect(applyEdit(before.text, edit)).toBe(after.text);
      const inverse = { start: edit.start, removed: edit.inserted, inserted: edit.removed };
      expect(applyEdit(after.text, inverse)).toBe(before.text);
    }
  });
});

test("CRLF and lone CR become LF, the only newline a textarea holds", () => {
  expect(normalizeNewlines("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
});
