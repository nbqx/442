import { describe, expect, test } from "vitest";
import { caretRect, hitTest, move, selectionRects } from "../src/geometry";
import { offset, range, type EditorSelection, type MotionMemory } from "../src/text";
import { DIRECTIONS, place } from "./fixtures";

/* 10 px em, 15 px line pitch, 12 em (120 px) per line. The same logical numbers hold in both directions. */
const LINE = 120;
const EVERYWHERE = { from: -Infinity, to: Infinity };
const NO_MEMORY: MotionMemory = { goalInline: null, affinity: null };
const WRAPPED = "あ".repeat(14);

const caret = (at: number): EditorSelection => ({ anchor: offset(at), head: offset(at), affinity: "downstream" });

const CASES = [
  { align: "start", shortLineStart: (used: number) => 0 * used },
  { align: "justify", shortLineStart: (used: number) => 0 * used },
  { align: "center", shortLineStart: (used: number) => (LINE - used) / 2 },
  { align: "end", shortLineStart: (used: number) => LINE - used },
] as const;

describe.each(DIRECTIONS)("alignment, %s", (direction) => {
  describe.each(CASES)("$align", ({ align, shortLineStart }) => {
    test("the caret in an empty paragraph sits where the first character would go", () => {
      expect(caretRect(place("", direction, { align }), offset(0), "downstream").inline).toBe(shortLineStart(0));
      const between = place("あ\n\nい", direction, { align });
      expect(caretRect(between, offset(2), "downstream")).toMatchObject({ inline: shortLineStart(0), block: 15 });
    });

    test("the caret on an empty last line sits where the first character would go", () => {
      const doc = place("あ ", direction, { align });
      expect(caretRect(doc, offset(2), "downstream")).toMatchObject({ inline: shortLineStart(0), block: 15 });
    });

    test("a one-character line has its caret on both sides of the shifted character", () => {
      const doc = place("あ", direction, { align });
      expect(caretRect(doc, offset(0), "downstream").inline).toBe(shortLineStart(10));
      expect(caretRect(doc, offset(1), "downstream").inline).toBe(shortLineStart(10) + 10);
    });

    test("a wrapped paragraph keeps its full line and shifts its short last line", () => {
      const doc = place(WRAPPED, direction, { align });
      expect(caretRect(doc, offset(0), "downstream")).toMatchObject({ inline: 0, block: 0 });
      expect(caretRect(doc, offset(12), "upstream")).toMatchObject({ inline: LINE, block: 0 });
      expect(caretRect(doc, offset(12), "downstream")).toMatchObject({ inline: shortLineStart(20), block: 15 });
      expect(caretRect(doc, offset(14), "downstream")).toMatchObject({ inline: shortLineStart(20) + 20, block: 15 });
    });

    test("a point past either end of a short line picks that line's end", () => {
      const doc = place(WRAPPED, direction, { align });
      expect(hitTest(doc, { inline: LINE + 30, block: 20 }).offset).toBe(14);
      expect(hitTest(doc, { inline: -30, block: 20 }).offset).toBe(12);
      expect(hitTest(doc, { inline: shortLineStart(20) + 11, block: 20 }).offset).toBe(13);
    });

    test("a point on an empty paragraph picks it", () => {
      const doc = place("あ\n\nい", direction, { align });
      for (const inline of [0, LINE / 2, LINE]) expect(hitTest(doc, { inline, block: 20 }).offset).toBe(2);
    });

    test("selection rects follow the shifted characters", () => {
      const doc = place(WRAPPED, direction, { align });
      expect(selectionRects(doc, range(11, 14), EVERYWHERE)).toEqual([
        { inline: 110, block: 0, inlineSize: 10, blockSize: 10 },
        { inline: shortLineStart(20), block: 10, inlineSize: 20, blockSize: 15 },
      ]);
    });

    test("lineStart and lineEnd land on the visual ends of the short line", () => {
      const doc = place(WRAPPED, direction, { align });
      const start = move(doc, caret(13), NO_MEMORY, { kind: "lineStart" });
      const end = move(doc, caret(13), NO_MEMORY, { kind: "lineEnd" });
      expect(start).toMatchObject({ head: 12, affinity: "downstream" });
      expect(end).toMatchObject({ head: 14 });
      expect(caretRect(doc, start.head, start.affinity).inline).toBe(shortLineStart(20));
      expect(caretRect(doc, end.head, end.affinity).inline).toBe(shortLineStart(20) + 20);
    });

    test("a line motion from a short line keeps the visual column", () => {
      const doc = place(`${WRAPPED}\n${"い".repeat(12)}`, direction, { align });
      const from = caretRect(doc, offset(13), "downstream").inline;
      const down = move(doc, caret(13), NO_MEMORY, { kind: "lineNext" });
      expect(caretRect(doc, down.head, down.affinity).inline).toBe(Math.round(from / 10) * 10);
    });
  });
});
