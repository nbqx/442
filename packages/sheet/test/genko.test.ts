import type { Rect, Run } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import { caretRect, hitTest, selectionRects } from "../src/geometry";
import type { DocLayout } from "../src/layout-store";
import { offset, range } from "../src/text";
import { DIRECTIONS, GENKO, PLAIN, place, real } from "./fixtures";

/* Genkō paper, 20 cells of 10 px per line, 15 px between the cell rows of consecutive lines. */
const PITCH = 10;
const LINE_PITCH = 15;
const EVERYWHERE = { from: -Infinity, to: Infinity };

const MIXED =
  "漢字とかなカナ、。「」（）『』・…‥——ABCxyz012 3４５😀👨‍👩‍👧é\n" +
  "「「あ」」。。、、12月25日（火）！？\n" +
  `${"あ".repeat(19)}「い」${"う".repeat(25)}。`;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。「」（）『』・…‥—！？]/u;

function runsOf(doc: DocLayout): Run[] {
  return doc.paragraphs.flatMap((paragraph) => paragraph.layout.ctx.runs);
}

const alongLine = (doc: DocLayout, frame: Rect): { start: number; size: number } =>
  doc.resolved.key.direction === "lrTb"
    ? { start: frame.x, size: frame.width }
    : { start: frame.y, size: frame.height };

function expectOnLattice(value: number, pitch: number): void {
  expect(value / pitch).toBeCloseTo(Math.round(value / pitch), 9);
}

describe.each(DIRECTIONS)("genkō paper, %s", (direction) => {
  const doc = place(MIXED, direction, GENKO);

  test("every CJK run starts on a cell boundary along the line", () => {
    const cjk = runsOf(doc).filter((run) => CJK.test(run.char));
    expect(cjk.length).toBeGreaterThan(60);
    for (const run of cjk) expectOnLattice(alongLine(doc, run.frame).start, PITCH);
  });

  test("every grapheme takes exactly one cell, whatever its script", () => {
    for (const run of runsOf(doc)) expect(alongLine(doc, run.frame).size).toBeCloseTo(PITCH, 9);
  });

  test("punctuation is not squeezed, where plain paper squeezes it", () => {
    const text = "「あ」。「い」、（う）";
    const cellsUsed = (d: DocLayout): number => {
      const runs = runsOf(d);
      const last = alongLine(d, runs[runs.length - 1].frame);
      return (last.start + last.size) / PITCH;
    };
    expect(cellsUsed(place(text, direction, GENKO))).toBeCloseTo(text.length, 9);
    expect(cellsUsed(place(text, direction, PLAIN))).toBeLessThan(text.length - 1);
  });

  test("two digits take two cells along the line: tate-chu-yoko is off", () => {
    const { ctx } = place("あ12い", direction, GENKO).paragraphs[0].layout;
    expect(ctx.runs.map((run) => alongLine(doc, run.frame).start)).toEqual([0, 10, 20, 30]);
    expect(ctx.runs.filter((run) => ctx.isTateChuYoko(run))).toEqual([]);
  });

  test("the first line box starts at the same place whatever script starts the paragraph", () => {
    const origins = place("漢字\nLatin\n😀\n12", direction, GENKO).paragraphs.map((p) => p.layout.lineOrigin);
    for (const origin of origins) expect(origin).toBeCloseTo(origins[0], 9);
  });

  test("a line holds the format's cell count and kinsoku leaves cells empty instead of leaving the grid", () => {
    const { lineStarts, lineCount, ctx } = doc.paragraphs[2].layout;
    expect(lineCount).toBe(3);
    // 「 may not end a line, so the first line stops one cell short.
    expect(lineStarts[1]).toBe(19);
    expect(ctx.runs[19].char).toBe("「");
    expect(lineStarts[2] - lineStarts[1]).toBe(20);
  });

  test("caret rects sit on cell edges and fill one cell across the line", () => {
    for (let at = 0; at <= doc.length; at++) {
      for (const affinity of ["upstream", "downstream"] as const) {
        const caret = caretRect(doc, offset(at), affinity);
        expectOnLattice(caret.inline, PITCH);
        expectOnLattice(caret.block, LINE_PITCH);
        expect(caret.blockSize).toBe(PITCH);
      }
    }
  });

  test("the caret advances one cell per grapheme", () => {
    const line = place("漢A😀、1", direction, GENKO);
    const inlines = [0, 1, 2, 4, 5, 6].map((at) => caretRect(line, offset(at), "downstream").inline);
    expect(inlines).toEqual([0, 10, 20, 30, 40, 50]);
  });

  test("selection rects cover whole cells and leave the band between lines clear", () => {
    const wrapped = place(`${"あ".repeat(19)}「い」${"う".repeat(25)}。`, direction, GENKO);
    expect(selectionRects(wrapped, range(3, 45), EVERYWHERE)).toEqual([
      { inline: 30, block: 0, inlineSize: 160, blockSize: PITCH },
      { inline: 0, block: LINE_PITCH, inlineSize: 200, blockSize: PITCH },
      { inline: 0, block: 2 * LINE_PITCH, inlineSize: 60, blockSize: PITCH },
    ]);
  });

  test("a selected newline is one more cell", () => {
    const two = place("あい\nう", direction, GENKO);
    expect(selectionRects(two, range(1, 3), EVERYWHERE)).toEqual([
      { inline: 10, block: 0, inlineSize: 20, blockSize: PITCH },
    ]);
  });

  test("a point in a cell picks the nearer edge of that cell", () => {
    const line = place("漢A😀、1", direction, GENKO);
    expect(hitTest(line, { inline: 14, block: 5 }).offset).toBe(1);
    expect(hitTest(line, { inline: 16, block: 5 }).offset).toBe(2);
    expect(hitTest(line, { inline: 26, block: 5 }).offset).toBe(4);
  });
});

describe("glyphs are centred in their cells", () => {
  const TEXT = "漢A😀";

  test("lrTb: along the line", () => {
    const { ctx } = place(TEXT, "lrTb", GENKO).paragraphs[0].layout;
    for (const run of ctx.runs) {
      const font = ctx.fontManager.font(run.fontId);
      const advance = real.advance(font, ctx.fontManager.scaledSize(run.fontId, PITCH), run.char);
      expect(run.position.x + advance / 2).toBeCloseTo(run.frame.x + PITCH / 2, 9);
    }
  });

  test("lrTb: the Japanese body is centred across the line box the caret uses", () => {
    const doc = place(TEXT, "lrTb", GENKO);
    const { ctx, lineOrigin } = doc.paragraphs[0].layout;
    const kanji = ctx.runs[0];
    const bodyTop = kanji.position.y - 0.88 * 8.2;
    const bodyMiddle = bodyTop + 8.2 / 2 - lineOrigin;
    const caret = caretRect(doc, offset(0), "downstream");
    expect(bodyMiddle).toBeCloseTo(caret.block + caret.blockSize / 2, 9);
  });

  test("tbRl: upright glyphs on both axes, rotated Latin across the column", () => {
    const { ctx } = place(TEXT, "tbRl", GENKO).paragraphs[0].layout;
    const [kanji, latin, emoji] = ctx.runs;
    const middleOf = (run: Run) => ({ x: run.frame.x + PITCH / 2, y: run.frame.y + PITCH / 2 });

    for (const upright of [kanji, emoji]) {
      const size = 8.2;
      expect(upright.position.x + size / 2).toBeCloseTo(middleOf(upright).x, 9);
      expect(upright.position.y + 0.12 * size - size / 2).toBeCloseTo(middleOf(upright).y, 9);
    }

    const font = ctx.fontManager.font(latin.fontId);
    const { ascent, descent } = real.metrics(font, PITCH);
    expect(latin.position.x + (ascent - descent) / 2).toBeCloseTo(middleOf(latin).x, 9);
    expect(latin.position.y + real.advance(font, PITCH, "A") / 2).toBeCloseTo(middleOf(latin).y, 9);
  });
});
