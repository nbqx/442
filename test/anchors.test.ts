import { describe, expect, it } from "vitest";
import { createAnchorTracker, mapSpan, noteAt, noteHead, numbered, type Note, type TextChange } from "../src/app/anchors";

const span = (start: number, end: number): { start: number; end: number } => ({ start, end });
const edit = (start: number, removed: number, inserted: number): { start: number; removed: number; inserted: number } => ({ start, removed, inserted });

describe("mapSpan", () => {
  const STRING = span(5, 10);

  it("moves with text inserted before it", () => expect(mapSpan(STRING, edit(2, 0, 3))).toEqual(span(8, 13)));
  it("ignores text inserted after it", () => expect(mapSpan(STRING, edit(12, 0, 3))).toEqual(STRING));
  it("grows with text inserted inside it", () => expect(mapSpan(STRING, edit(7, 0, 3))).toEqual(span(5, 13)));
  it("stays clear of text inserted at its start", () => expect(mapSpan(STRING, edit(5, 0, 3))).toEqual(span(8, 13)));
  it("stays clear of text inserted at its end", () => expect(mapSpan(STRING, edit(10, 0, 3))).toEqual(STRING));
  it("moves with a deletion before it", () => expect(mapSpan(STRING, edit(1, 2, 0))).toEqual(span(3, 8)));
  it("shrinks with a deletion inside it", () => expect(mapSpan(STRING, edit(6, 2, 0))).toEqual(span(5, 8)));
  it("loses its head to a deletion across its start", () => expect(mapSpan(STRING, edit(3, 4, 0))).toEqual(span(3, 6)));
  it("loses its tail to a deletion across its end", () => expect(mapSpan(STRING, edit(8, 4, 0))).toEqual(span(5, 8)));
  it("keeps a replacement across its start outside", () => expect(mapSpan(STRING, edit(3, 4, 2))).toEqual(span(5, 8)));
  it("is empty at the place of a deletion that took all of it", () => expect(mapSpan(STRING, edit(5, 5, 0))).toEqual(span(5, 5)));
  it("is empty at the place of a wider deletion", () => expect(mapSpan(STRING, edit(2, 12, 0))).toEqual(span(2, 2)));
  it("is empty after the text that replaced all of it", () => expect(mapSpan(STRING, edit(5, 5, 2))).toEqual(span(7, 7)));
  it("is empty after the text that replaced the whole document", () => expect(mapSpan(STRING, edit(0, 20, 4))).toEqual(span(4, 4)));

  describe("once empty", () => {
    const GONE = span(5, 5);
    it("stays after text typed at its place", () => expect(mapSpan(GONE, edit(5, 0, 2))).toEqual(span(7, 7)));
    it("stays put when the text after it is deleted", () => expect(mapSpan(GONE, edit(5, 3, 0))).toEqual(GONE));
    it("moves back with a deletion that ends at it", () => expect(mapSpan(GONE, edit(3, 2, 0))).toEqual(span(3, 3)));
  });

  it("never returns a span that ends before it starts", () => {
    for (let start = 0; start <= 6; start++)
      for (let end = start; end <= 6; end++)
        for (let s = 0; s <= 6; s++)
          for (let removed = 0; s + removed <= 6; removed++)
            for (const inserted of [0, 1, 3]) {
              const mapped = mapSpan(span(start, end), edit(s, removed, inserted));
              expect(mapped.start, JSON.stringify({ start, end, s, removed, inserted })).toBeLessThanOrEqual(mapped.end);
              expect(mapped.start).toBeGreaterThanOrEqual(0);
              expect(mapped.end).toBeLessThanOrEqual(6 - removed + inserted);
            }
  });
});

const NOTES: readonly Note[] = [
  { id: 1, range: span(3, 4), note: "猫" },
  { id: 2, range: span(13, 15), note: "無い" },
];
const change = (start: number, removed: string, inserted: string, cause: TextChange["cause"], entry: number): TextChange => ({ start, removed, inserted, cause, entry });
const ranges = (notes: readonly Note[]): [number, number][] => notes.map((n) => [n.range.start, n.range.end]);

describe("anchors through the undo history", () => {
  it("puts back the anchors a deletion collapsed when the deletion is undone", () => {
    const tracker = createAnchorTracker();
    const text = "吾輩は猫である。名前はまだ無い。";
    const cleared = tracker.apply(NOTES, change(0, text, "", "edit", 1));
    expect(ranges(cleared)).toEqual([[0, 0], [0, 0]]);
    const undone = tracker.apply(cleared, change(0, "", text, "undo", 1));
    expect(ranges(undone)).toEqual(ranges(NOTES));
  });

  it("puts the anchors back where the entry left them on redo", () => {
    const tracker = createAnchorTracker();
    const cut = tracker.apply(NOTES, change(2, "は猫で", "", "edit", 1));
    expect(ranges(cut)).toEqual([[2, 2], [10, 12]]);
    const undone = tracker.apply(cut, change(2, "", "は猫で", "undo", 1));
    expect(ranges(undone)).toEqual(ranges(NOTES));
    const redone = tracker.apply(undone, change(2, "は猫で", "", "redo", 1));
    expect(ranges(redone)).toEqual(ranges(cut));
  });

  it("restores across keystrokes the sheet merged into one entry, each seen as its own change", () => {
    const tracker = createAnchorTracker();
    let notes = tracker.apply(NOTES, change(4, "で", "", "edit", 7));
    notes = tracker.apply(notes, change(3, "猫", "", "edit", 7));
    notes = tracker.apply(notes, change(2, "は", "", "edit", 7));
    expect(ranges(notes)).toEqual([[2, 2], [10, 12]]);
    const undone = tracker.apply(notes, change(2, "", "は猫で", "undo", 7));
    expect(ranges(undone)).toEqual(ranges(NOTES));
  });

  it("maps a note made after the entry through the undo instead", () => {
    const tracker = createAnchorTracker();
    const typed = tracker.apply(NOTES, change(0, "", "さて、", "edit", 1));
    const withNew: readonly Note[] = [...typed, { id: 3, range: span(1, 2), note: "て" }];
    const undone = tracker.apply(withNew, change(0, "さて、", "", "undo", 1));
    expect(ranges(undone)).toEqual([[3, 4], [13, 15], [0, 0]]);
  });

  it("leaves out a note that was deleted since", () => {
    const tracker = createAnchorTracker();
    const cut = tracker.apply(NOTES, change(3, "猫", "", "edit", 1));
    const undone = tracker.apply(cut.filter((n) => n.id !== 1), change(3, "", "猫", "undo", 1));
    expect(undone.map((n) => n.id)).toEqual([2]);
    expect(ranges(undone)).toEqual([[13, 15]]);
  });

  it("forgets what could be redone once a new edit is made", () => {
    const tracker = createAnchorTracker();
    const cut = tracker.apply(NOTES, change(3, "猫", "", "edit", 1));
    const undone = tracker.apply(cut, change(3, "", "猫", "undo", 1));
    const typed = tracker.apply(undone, change(0, "", "x", "edit", 2));
    const redoneByMapping = tracker.apply(typed, change(4, "猫", "", "redo", 1));
    expect(ranges(redoneByMapping)).toEqual([[4, 4], [13, 15]]);
  });

  it("keeps each note's text and id", () => {
    const moved = createAnchorTracker().apply(NOTES, change(0, "", "x", "edit", 1));
    expect(moved.map((n) => [n.id, n.note])).toEqual([[1, "猫"], [2, "無い"]]);
  });
});

describe("numbering", () => {
  it("follows the order of the strings in the text", () => {
    const notes: Note[] = [
      { id: 1, range: span(20, 22), note: "c" },
      { id: 2, range: span(3, 4), note: "a" },
      { id: 3, range: span(9, 12), note: "b" },
    ];
    expect(numbered(notes).map((n) => n.note)).toEqual(["a", "b", "c"]);
  });

  it("closes the gap when a note goes and makes room when one comes", () => {
    const notes: Note[] = [
      { id: 1, range: span(3, 4), note: "a" },
      { id: 2, range: span(9, 12), note: "b" },
      { id: 3, range: span(20, 22), note: "c" },
    ];
    expect(numbered(notes.filter((n) => n.id !== 2)).map((n) => n.id)).toEqual([1, 3]);
    expect(numbered([...notes, { id: 4, range: span(5, 6), note: "new" }]).map((n) => n.id)).toEqual([1, 4, 2, 3]);
  });

  it("keeps the given order for notes on the same string", () => {
    const notes: Note[] = [
      { id: 5, range: span(3, 4), note: "first" },
      { id: 2, range: span(3, 4), note: "second" },
    ];
    expect(numbered(notes).map((n) => n.id)).toEqual([5, 2]);
  });
});

describe("noteAt", () => {
  it("finds the note whose string holds the caret, ends included", () => {
    expect(noteAt(NOTES, 3)?.id).toBe(1);
    expect(noteAt(NOTES, 4)?.id).toBe(1);
    expect(noteAt(NOTES, 14)?.id).toBe(2);
    expect(noteAt(NOTES, 5)).toBeNull();
  });

  it("prefers the inner string when strings nest", () => {
    const nested: Note[] = [
      { id: 1, range: span(0, 10), note: "outer" },
      { id: 2, range: span(3, 5), note: "inner" },
    ];
    expect(noteAt(nested, 4)?.id).toBe(2);
    expect(noteAt(nested, 8)?.id).toBe(1);
  });
});

describe("noteHead", () => {
  it("wraps the string in 【】", () => expect(noteHead("夢の状況")).toBe("【夢の状況】"));
  it("is empty once the string is gone", () => expect(noteHead("")).toBe(""));
  it("drops the newlines of a string that spans paragraphs", () => expect(noteHead("前\n後")).toBe("【前後】"));
});
