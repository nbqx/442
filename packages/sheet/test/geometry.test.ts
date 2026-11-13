import { describe, expect, test } from "vitest";
import { caretRect, hitTest, move, selectionRects, toLogical, toPhysical, type Motion, type MotionResult } from "../src/geometry";
import type { DocLayout } from "../src/layout-store";
import { offset, range, stamp, type Affinity, type EditorSelection, type MotionMemory } from "../src/text";
import type { Direction } from "@non-standardworld/stone-engine.js";
import type { Appearance } from "../src/appearance";
import { DIRECTIONS, LATIN_SCALES, place as placeWith } from "./fixtures";

/*
 * 10 px em, 15 px line pitch, 12 em per line. Full-width text without punctuation fills
 * a line exactly, so every edge is a multiple of 10 along the line and of 15 across lines. The same
 * logical numbers hold in both directions.
 */
const THREE_LINES = "あ".repeat(30);
const EVERYWHERE = { from: -Infinity, to: Infinity };
const NO_MEMORY: MotionMemory = { goalInline: null, affinity: null };

function caretAt(at: number, affinity: Affinity = "downstream"): EditorSelection {
  return { anchor: offset(at), head: offset(at), affinity };
}

/** Plays motions the way the editor will: each result becomes the selection, and its goal is stamped with it. */
function play(doc: DocLayout, from: EditorSelection, motions: readonly Motion["kind"][]): MotionResult[] {
  const results: MotionResult[] = [];
  let sel = from;
  let memory = NO_MEMORY;
  for (const kind of motions) {
    const result = move(doc, sel, memory, { kind });
    sel = { anchor: result.head, head: result.head, affinity: result.affinity };
    memory = {
      goalInline: result.goalInline === null ? null : stamp(result.goalInline, sel, doc.resolved.hash),
      affinity: stamp(result.affinity, sel, doc.resolved.hash),
    };
    results.push(result);
  }
  return results;
}

const heads = (results: readonly MotionResult[]): number[] => results.map((r) => r.head);

const PUNCTUATION_AND_KINSOKU: readonly (readonly [string, Partial<Appearance>])[] = [
  ["the defaults", {}],
  ["full-width punctuation", { punctuation: "full" }],
  ["half-width punctuation", { punctuation: "half" }],
  ["kinsoku off", { kinsoku: false }],
];

describe.each(PUNCTUATION_AND_KINSOKU)("geometry with %s", (_name, overrides) => {
  const place = (text: string, direction: Direction): DocLayout => placeWith(text, direction, overrides);

  describe.each(DIRECTIONS)("caret rects, %s", (direction) => {
    const doc = place(THREE_LINES, direction);

    test("the caret is a thin bar across the line box at the character's leading edge", () => {
      expect(caretRect(doc, offset(0), "downstream")).toEqual({ inline: 0, block: 0, inlineSize: 2, blockSize: 10 });
      expect(caretRect(doc, offset(3), "downstream")).toEqual({ inline: 30, block: 0, inlineSize: 2, blockSize: 10 });
      expect(caretRect(doc, offset(15), "downstream")).toEqual({ inline: 30, block: 15, inlineSize: 2, blockSize: 10 });
    });

    test("at a soft wrap the affinity picks the end of one line or the start of the next", () => {
      expect(caretRect(doc, offset(12), "upstream")).toMatchObject({ inline: 120, block: 0 });
      expect(caretRect(doc, offset(12), "downstream")).toMatchObject({ inline: 0, block: 15 });
      expect(caretRect(doc, offset(24), "upstream")).toMatchObject({ inline: 120, block: 15 });
      expect(caretRect(doc, offset(24), "downstream")).toMatchObject({ inline: 0, block: 30 });
    });

    test("affinity changes nothing away from a soft wrap", () => {
      for (const at of [0, 5, 30]) {
        expect(caretRect(doc, offset(at), "upstream")).toEqual(caretRect(doc, offset(at), "downstream"));
      }
      expect(caretRect(doc, offset(30), "upstream")).toMatchObject({ inline: 60, block: 30 });
    });

    test("the caret after a newline starts the next paragraph, whatever the affinity", () => {
      const paragraphs = place("あい\n\nう", direction);
      expect(caretRect(paragraphs, offset(2), "downstream")).toMatchObject({ inline: 20, block: 0 });
      expect(caretRect(paragraphs, offset(3), "upstream")).toMatchObject({ inline: 0, block: 15 });
      expect(caretRect(paragraphs, offset(4), "upstream")).toMatchObject({ inline: 0, block: 30 });
      expect(caretRect(paragraphs, offset(5), "downstream")).toMatchObject({ inline: 10, block: 30 });
    });

    test("line boxes do not depend on the scripts in a paragraph's first line", () => {
      const mixed = place("😀\nabc\n漢字\n12", direction);
      const blocks = [0, 3, 7, 10].map((at) => caretRect(mixed, offset(at), "downstream").block);
      expect(blocks).toEqual([0, 15, 30, 45]);
    });
  });

  describe("caret shape on screen", () => {
    test("lrTb: a vertical bar", () => {
      const doc = place(THREE_LINES, "lrTb");
      const surface = { direction: "lrTb", blockSize: 300 } as const;
      expect(toPhysical(surface, caretRect(doc, offset(12), "downstream"))).toEqual({ x: 0, y: 15, width: 2, height: 10 });
      expect(toPhysical(surface, caretRect(doc, offset(12), "upstream"))).toEqual({ x: 120, y: 0, width: 2, height: 10 });
    });

    test("tbRl: a horizontal bar, in columns that run from the right edge to the left", () => {
      const doc = place(THREE_LINES, "tbRl");
      const surface = { direction: "tbRl", blockSize: 300 } as const;
      expect(toPhysical(surface, caretRect(doc, offset(0), "downstream"))).toEqual({ x: 290, y: 0, width: 10, height: 2 });
      expect(toPhysical(surface, caretRect(doc, offset(12), "downstream"))).toEqual({ x: 275, y: 0, width: 10, height: 2 });
      expect(toPhysical(surface, caretRect(doc, offset(12), "upstream"))).toEqual({ x: 290, y: 120, width: 10, height: 2 });
    });

    test.each(DIRECTIONS)("a point converts to logical coordinates and back, %s", (direction) => {
      const surface = { direction, blockSize: 300 };
      const logical = toLogical(surface, { x: 40, y: 70 });
      const back = toPhysical(surface, { ...logical, inlineSize: 0, blockSize: 0 });
      expect({ x: back.x, y: back.y }).toEqual({ x: 40, y: 70 });
    });

    test("tbRl: the two digits of a tate-chu-yoko have distinct caret positions", () => {
      const doc = place("あ12い", "tbRl");
      const inlines = [1, 2, 3].map((at) => caretRect(doc, offset(at), "downstream").inline);
      expect(inlines).toEqual([10, 15, 20]);
    });
  });

  describe.each(DIRECTIONS)("selection rects, %s", (direction) => {
    test("one rect per visual line, joined across the line gap", () => {
      const doc = place(THREE_LINES, direction);
      expect(selectionRects(doc, range(6, 28), EVERYWHERE)).toEqual([
        { inline: 60, block: 0, inlineSize: 60, blockSize: 10 },
        { inline: 0, block: 10, inlineSize: 120, blockSize: 15 },
        { inline: 0, block: 25, inlineSize: 40, blockSize: 15 },
      ]);
    });

    test("a selection that ends at a soft wrap does not spill onto the next line", () => {
      const doc = place(THREE_LINES, direction);
      expect(selectionRects(doc, range(6, 12), EVERYWHERE)).toEqual([
        { inline: 60, block: 0, inlineSize: 60, blockSize: 10 },
      ]);
      expect(selectionRects(doc, range(12, 14), EVERYWHERE)).toEqual([
        { inline: 0, block: 10, inlineSize: 20, blockSize: 15 },
      ]);
    });

    test("a selected newline shows as half an em after its line, also on an empty line", () => {
      const doc = place("あい\n\nう", direction);
      expect(selectionRects(doc, range(1, 5), EVERYWHERE)).toEqual([
        { inline: 10, block: 0, inlineSize: 15, blockSize: 10 },
        { inline: 0, block: 10, inlineSize: 5, blockSize: 15 },
        { inline: 0, block: 25, inlineSize: 10, blockSize: 15 },
      ]);
    });

    test("an empty range has no rects", () => {
      expect(selectionRects(place(THREE_LINES, direction), range(7, 7), EVERYWHERE)).toEqual([]);
    });

    test("paragraphs outside the visible band are skipped", () => {
      const doc = place("あ\nい\nう\nえ", direction);
      const visible = selectionRects(doc, range(0, 7), { from: 15, to: 44 });
      expect(visible.map((r) => r.block + r.blockSize)).toEqual([25, 40]);
    });
  });

  describe.each(DIRECTIONS)("hit testing, %s", (direction) => {
    const doc = place(`${THREE_LINES}\nか`, direction);

    test("the nearer edge of the character under the point wins", () => {
      expect(hitTest(doc, { inline: 34, block: 3 })).toEqual({ offset: 3, affinity: "downstream" });
      expect(hitTest(doc, { inline: 36, block: 3 })).toEqual({ offset: 4, affinity: "downstream" });
      expect(hitTest(doc, { inline: 36, block: 20 })).toEqual({ offset: 16, affinity: "downstream" });
    });

    test("past the end of a wrapped line the caret stays on that line", () => {
      const hit = hitTest(doc, { inline: 500, block: 3 });
      expect(hit).toEqual({ offset: 12, affinity: "upstream" });
      expect(caretRect(doc, hit.offset, hit.affinity)).toMatchObject({ inline: 120, block: 0 });
    });

    test("past the end of a paragraph's last line the caret is at the paragraph end", () => {
      expect(hitTest(doc, { inline: 500, block: 33 })).toEqual({ offset: 30, affinity: "downstream" });
      expect(hitTest(doc, { inline: 500, block: 48 })).toEqual({ offset: 32, affinity: "downstream" });
    });

    test("the gap between two lines is split between them", () => {
      expect(hitTest(doc, { inline: 0, block: 12 }).offset).toBe(0);
      expect(hitTest(doc, { inline: 0, block: 13 }).offset).toBe(12);
      expect(hitTest(doc, { inline: 0, block: 42 }).offset).toBe(24);
      expect(hitTest(doc, { inline: 0, block: 43 }).offset).toBe(31);
    });

    test("a point outside the text clamps to the first or last line", () => {
      expect(hitTest(doc, { inline: -50, block: -50 }).offset).toBe(0);
      expect(hitTest(doc, { inline: 500, block: 5000 }).offset).toBe(32);
    });

    test("the middle of every caret hits that caret back", () => {
      const affinities: Affinity[] = ["upstream", "downstream"];
      for (let at = 0; at <= doc.length; at++) {
        for (const affinity of affinities) {
          const caret = caretRect(doc, offset(at), affinity);
          const hit = hitTest(doc, { inline: caret.inline, block: caret.block + caret.blockSize / 2 });
          expect(hit.offset).toBe(at);
          expect(caretRect(doc, hit.offset, hit.affinity)).toEqual(caret);
        }
      }
    });
  });

  describe.each(DIRECTIONS)("line motions, %s", (direction) => {
    test("lineStart and lineEnd stay on the caret's visual line", () => {
      const doc = place(THREE_LINES, direction);
      const start = (sel: EditorSelection) => move(doc, sel, NO_MEMORY, { kind: "lineStart" });
      const end = (sel: EditorSelection) => move(doc, sel, NO_MEMORY, { kind: "lineEnd" });

      expect(start(caretAt(15))).toMatchObject({ head: 12, affinity: "downstream" });
      expect(end(caretAt(15))).toMatchObject({ head: 24, affinity: "upstream" });
      expect(caretRect(doc, offset(24), "upstream").block).toBe(15);

      expect(start(caretAt(12, "upstream"))).toMatchObject({ head: 0 });
      expect(end(caretAt(12, "upstream"))).toMatchObject({ head: 12, affinity: "upstream" });
      expect(start(caretAt(12, "downstream"))).toMatchObject({ head: 12, affinity: "downstream" });
      expect(end(caretAt(12, "downstream"))).toMatchObject({ head: 24, affinity: "upstream" });

      expect(end(caretAt(26))).toMatchObject({ head: 30, affinity: "downstream" });
    });

    test("lineStart and lineEnd are idempotent", () => {
      const doc = place(THREE_LINES, direction);
      expect(heads(play(doc, caretAt(15), ["lineEnd", "lineEnd", "lineStart", "lineStart"]))).toEqual([24, 24, 12, 12]);
    });

    test("lineNext keeps the goal column across a short line", () => {
      const doc = place("あいうえおかきくけこ\nあい\nあいうえおかきくけこ", direction);
      const results = play(doc, caretAt(8), ["lineNext", "lineNext", "linePrev", "linePrev"]);
      expect(heads(results)).toEqual([13, 22, 13, 8]);
      expect(results.map((r) => r.goalInline)).toEqual([80, 80, 80, 80]);
    });

    test("lineNext and linePrev keep the goal column across soft wraps and a paragraph boundary", () => {
      const doc = place(`${THREE_LINES}\nかきくけこ`, direction);
      const results = play(doc, caretAt(8), ["lineNext", "lineNext", "lineNext", "linePrev", "linePrev", "linePrev"]);
      expect(heads(results)).toEqual([20, 30, 36, 30, 20, 8]);
    });

    test("a goal that was stamped for another selection or another layout is ignored", () => {
      const doc = place("あいうえおかきくけこ\nあい\nあいうえおかきくけこ", direction);
      const stale: MotionMemory = { goalInline: stamp(80, caretAt(5), doc.resolved.hash), affinity: null };
      const otherLayout: MotionMemory = { goalInline: stamp(80, caretAt(13), "another layout"), affinity: null };
      const fresh: MotionMemory = { goalInline: stamp(80, caretAt(13), doc.resolved.hash), affinity: null };

      expect(move(doc, caretAt(13), stale, { kind: "lineNext" }).head).toBe(16);
      expect(move(doc, caretAt(13), otherLayout, { kind: "lineNext" }).head).toBe(16);
      expect(move(doc, caretAt(13), fresh, { kind: "lineNext" }).head).toBe(22);
    });

    test("a goal at the end of a wrapped line lands at the end of the next wrapped line", () => {
      const doc = place(THREE_LINES, direction);
      const [down] = play(doc, caretAt(12, "upstream"), ["lineNext"]);
      expect(down).toMatchObject({ head: 24, affinity: "upstream" });
      expect(caretRect(doc, down.head, down.affinity)).toMatchObject({ inline: 120, block: 15 });
    });

    test("linePrev on the first line goes to the document start, lineNext on the last line to its end", () => {
      const doc = place(`${THREE_LINES}\nかきくけこ`, direction);
      expect(move(doc, caretAt(5), NO_MEMORY, { kind: "linePrev" }).head).toBe(0);
      expect(move(doc, caretAt(33), NO_MEMORY, { kind: "lineNext" }).head).toBe(36);
    });

    test("an empty paragraph is one line to cross", () => {
      const doc = place("あいう\n\nあいう", direction);
      expect(heads(play(doc, caretAt(2), ["lineNext", "lineNext", "linePrev", "linePrev"]))).toEqual([4, 7, 4, 2]);
    });
  });

  describe.each(DIRECTIONS)("a line separator inside a paragraph, %s", (direction) => {
    const doc = place("あい\u2028うえ\u2028", direction);

    test("it ends its line like a newline, and the caret after it starts the next line", () => {
      expect(doc.paragraphs).toHaveLength(1);
      expect(caretRect(doc, offset(2), "downstream")).toMatchObject({ inline: 20, block: 0 });
      expect(caretRect(doc, offset(3), "upstream")).toMatchObject({ inline: 0, block: 15 });
      expect(caretRect(doc, offset(6), "downstream")).toMatchObject({ inline: 0, block: 30 });
    });

    test("lineEnd stops before it and line motions cross it", () => {
      expect(move(doc, caretAt(0), NO_MEMORY, { kind: "lineEnd" })).toMatchObject({ head: 2, affinity: "downstream" });
      expect(heads(play(doc, caretAt(1), ["lineNext", "lineNext", "linePrev"]))).toEqual([4, 6, 4]);
      expect(hitTest(doc, { inline: 500, block: 3 })).toEqual({ offset: 2, affinity: "downstream" });
    });
  });

  describe.each(DIRECTIONS)("character motions, %s", (direction) => {
    const FAMILY = "👨‍👩‍👧";

    test("charNext and charPrev step over whole graphemes", () => {
      const text = `a𠮷${FAMILY}éb`;
      const doc = place(text, direction);
      const forward = heads(play(doc, caretAt(0), ["charNext", "charNext", "charNext", "charNext", "charNext"]));
      expect(forward).toEqual([1, 3, 3 + FAMILY.length, 5 + FAMILY.length, 6 + FAMILY.length]);
      const back = heads(play(doc, caretAt(text.length), ["charPrev", "charPrev", "charPrev", "charPrev", "charPrev"]));
      expect(back).toEqual([5 + FAMILY.length, 3 + FAMILY.length, 3, 1, 0]);
    });

    test("they cross a newline as one step and stop at the document's ends", () => {
      const doc = place("あ\n\nい", direction);
      expect(heads(play(doc, caretAt(0), ["charNext", "charNext", "charNext", "charNext", "charNext"]))).toEqual([1, 2, 3, 4, 4]);
      expect(heads(play(doc, caretAt(4), ["charPrev", "charPrev", "charPrev", "charPrev", "charPrev"]))).toEqual([3, 2, 1, 0, 0]);
    });

    test("charPrev from inside a grapheme goes to its start", () => {
      const doc = place(`a${FAMILY}`, direction);
      expect(move(doc, caretAt(4), NO_MEMORY, { kind: "charPrev" }).head).toBe(1);
    });

    test("a character motion lands at the start of the next line at a soft wrap and drops the goal column", () => {
      const doc = place(THREE_LINES, direction);
      expect(move(doc, caretAt(11), NO_MEMORY, { kind: "charNext" })).toEqual({ head: 12, affinity: "downstream", goalInline: null });
      expect(move(doc, caretAt(13), NO_MEMORY, { kind: "charPrev" })).toEqual({ head: 12, affinity: "downstream", goalInline: null });
    });
  });
});

describe.each(DIRECTIONS)("Latin set at a scale other than 1, %s", (direction) => {
  describe.each(LATIN_SCALES)("%s", (_name, overrides, latin) => {
    const text = "あab cdい";
    const doc = placeWith(text, direction, { align: "start", waou: "none", ...overrides }, latin);
    const runs = doc.paragraphs[0]?.layout.ctx.runs ?? [];
    const along = (frame: { x: number; y: number; width: number; height: number }): { start: number; size: number } =>
      direction === "lrTb" ? { start: frame.x, size: frame.width } : { start: frame.y, size: frame.height };

    test("the Latin advances follow the scale while the Japanese stay one em", () => {
      const size = (i: number): number => along(runs[i]?.frame ?? { x: 0, y: 0, width: 0, height: 0 }).size;
      expect(size(0)).toBe(10);
      expect(size(6)).toBe(10);
      expect(size(1)).toBeCloseTo(10 * 0.55 * doc.resolved.latin.scale, 6);
    });

    test("the caret before each character sits where that glyph is drawn", () => {
      runs.forEach((run, i) => {
        expect(caretRect(doc, offset(i), "downstream").inline).toBeCloseTo(along(run.frame).start, 6);
      });
    });

    test("a point inside a glyph's first half hits the offset before it", () => {
      runs.forEach((run, i) => {
        const { start, size } = along(run.frame);
        expect(hitTest(doc, { inline: start + size * 0.25, block: 3 }).offset).toBe(i);
      });
    });

    test("line boxes keep the line pitch", () => {
      const mixed = placeWith("abc\n漢字\nxyz", direction, overrides, latin);
      expect([0, 4, 7].map((at) => caretRect(mixed, offset(at), "downstream").block)).toEqual([0, 15, 30]);
    });
  });
});

describe.each(DIRECTIONS)("a tab, %s", (direction) => {
  test.each([["at scale 1", {}, undefined] as const, ...LATIN_SCALES])("is a blank two em long, %s", (_name, overrides, latin) => {
    const doc = placeWith("あ\tい", direction, { align: "start", ...overrides }, latin);
    expect(caretRect(doc, offset(1), "downstream").inline).toBe(10);
    expect(caretRect(doc, offset(2), "downstream").inline).toBe(30);
    expect(caretRect(doc, offset(3), "upstream").inline).toBe(40);
  });

  test("its selection rect covers exactly its two em", () => {
    const doc = placeWith("あ\tい", direction, { align: "start" });
    expect(selectionRects(doc, range(1, 2), EVERYWHERE)).toEqual([{ inline: 10, block: 0, inlineSize: 20, blockSize: 10 }]);
  });

  test("a point in its first half hits the offset before it, in its second half the offset after", () => {
    const doc = placeWith("あ\tい", direction, { align: "start" });
    expect(hitTest(doc, { inline: 14, block: 3 }).offset).toBe(1);
    expect(hitTest(doc, { inline: 26, block: 3 }).offset).toBe(2);
  });

  test("at the end of a justified line it collapses to nothing, as a trailing space does, and the line ends flush", () => {
    for (const blank of [" ", "\t"]) {
      const runs = placeWith(`${"あ".repeat(10)}${blank}いう`, direction).paragraphs[0]?.layout.ctx.runs ?? [];
      const trailing = runs[10];
      const last = runs[9];
      const size = (frame: { width: number; height: number }): number => (direction === "lrTb" ? frame.width : frame.height);
      const end = (frame: { x: number; y: number; width: number; height: number }): number => (direction === "lrTb" ? frame.x + frame.width : frame.y + frame.height);
      expect(trailing?.line).toBe(0);
      expect(size(trailing?.frame ?? { width: 1, height: 1 })).toBe(0);
      expect(end(last?.frame ?? { x: 0, y: 0, width: 0, height: 0 })).toBeCloseTo(120, 6);
    }
  });

  test("one that does not fit at a line end starts the next line and keeps its two em", () => {
    const runs = placeWith(`${"あ".repeat(11)}\tいう`, direction).paragraphs[0]?.layout.ctx.runs ?? [];
    expect(runs[11]?.line).toBe(1);
    expect(caretRect(placeWith(`${"あ".repeat(11)}\tいう`, direction), offset(12), "downstream").inline).toBe(20);
  });
});
