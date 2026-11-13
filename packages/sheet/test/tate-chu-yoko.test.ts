import type { Direction, Run, StoneContext } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import type { Appearance } from "../src/appearance";
import { caretRect, hitTest, selectionRects } from "../src/geometry";
import { LayoutStore, lineOriginOf, type DocLayout } from "../src/layout-store";
import { isFigure, type LatinPairing } from "../src/latin";
import { withTabWidth } from "../src/tab";
import { offset, range } from "../src/text";
import { FIGURE_GAP_EM, typeset } from "../src/typeset";
import { TABULAR_INK, real, resolve } from "./fixtures";

const WITH_INK: LatinPairing = { family: "Test Serif", match: 1.1, source: "auto", figures: TABULAR_INK };
const WITHOUT_INK: LatinPairing = { ...WITH_INK, figures: null };
const EVERYWHERE = { from: -Infinity, to: Infinity };

const SIZINGS = ["match", "modest"] as const;

function layout(text: string, direction: Direction, latin: LatinPairing, overrides: Partial<Appearance> = {}): StoneContext {
  const { key } = resolve(direction, overrides, latin);
  const size = direction === "lrTb" ? { width: key.lineLength } : { height: key.lineLength };
  return typeset(text, key.options, withTabWidth(real), size, key.waouEm, key.figures);
}

const place = (text: string, latin: LatinPairing): DocLayout => new LayoutStore(real).place(text, resolve("tbRl", {}, latin));

/** The ink of each digit across the column, and the column's 1 em box from the kana that opens it. */
function inkAcross(ctx: StoneContext): { inks: { left: number; right: number }[]; column: { left: number; right: number } } {
  const digits = ctx.runs.filter((run) => ctx.isTateChuYoko(run));
  const kana = ctx.runs[0];
  const latinSize = ctx.fontManager.scaledSize(digits[0].fontId, ctx.adjustFontSize);
  const inks = digits.map((run) => {
    if (!isFigure(run.char)) throw new Error(`a tate-chu-yoko run is a numeral, got ${run.char}`);
    const ink = TABULAR_INK[run.char];
    return { left: run.position.x + ink.left * latinSize, right: run.position.x + ink.right * latinSize };
  });
  return { inks, column: { left: kana.frame.x, right: kana.frame.x + ctx.adjustFontSize } };
}

describe.each(SIZINGS)("tate-chu-yoko set by ink, Latin sizing %s", (latinSizing) => {
  test.each(["11", "12", "17", "71", "20"])("the ink of %s is FIGURE_GAP_EM of the Latin size apart and centred across the column", (digits) => {
    const ctx = layout(`あ${digits}い`, "tbRl", WITH_INK, { latinSizing });
    const latinSize = ctx.fontManager.scaledSize(ctx.runs[1].fontId, ctx.adjustFontSize);
    const { inks, column } = inkAcross(ctx);
    expect(inks).toHaveLength(2);
    expect(inks[1].left - inks[0].right).toBeCloseTo(FIGURE_GAP_EM * latinSize, 9);
    expect(inks[0].left - column.left).toBeCloseTo(column.right - inks[1].right, 9);
  });

  test.each(["1", "7", "0"])("the ink of a single %s is centred across the column", (digit) => {
    const ctx = layout(`あ${digit}い`, "tbRl", WITH_INK, { latinSizing });
    const { inks, column } = inkAcross(ctx);
    expect(inks).toHaveLength(1);
    expect(inks[0].left - column.left).toBeCloseTo(column.right - inks[0].right, 9);
  });
});

test("set by advance, as stone sets them, the gaps of 12 and 11 differ by the bearings, which is what the ink setting removes", () => {
  const gapOf = (digits: string): number => {
    const { inks } = inkAcross(layout(`あ${digits}い`, "tbRl", WITHOUT_INK));
    return inks[1].left - inks[0].right;
  };
  expect(gapOf("11") - gapOf("12")).toBeGreaterThan(1);
});

const MIXED = "東京Tokyoで2024年12月3日、全11話。10年と7日、macOSとWindowsで動く。第1章の12。".repeat(2);

/**
 * A run where a paragraph is placed: across the line, from the line origin, which is where the
 * painter puts the paragraph. stone moves a whole tbRl paragraph by any digits that overhang its
 * leftmost column (layout.ts shiftPositionTbRl), and lineOriginOf takes that move back out.
 */
function placed(ctx: StoneContext, run: Run): number[] {
  const origin = ctx.direction === "lrTb" ? 0 : lineOriginOf(ctx);
  return [run.position.x - origin, run.position.y, run.frame.x - origin, run.frame.y, run.frame.width, run.frame.height, run.line];
}

function expectSamePlaces(ours: StoneContext, stone: StoneContext, runs: (ctx: StoneContext) => Run[]): void {
  const a = runs(ours).map((run) => placed(ours, run));
  const b = runs(stone).map((run) => placed(stone, run));
  expect(a.length).toBe(b.length);
  a.forEach((values, i) => values.forEach((value, k) => expect(value).toBeCloseTo(b[i][k], 9)));
}

test("horizontal writing is identical with and without numeral ink, by every run's position and frame", () => {
  const ours = layout(MIXED, "lrTb", WITH_INK);
  const stone = layout(MIXED, "lrTb", WITHOUT_INK);
  expect(ours.lineCount).toBeGreaterThan(1);
  expect(ours.runs.map((run) => [run.position, run.frame, run.line])).toEqual(stone.runs.map((run) => [run.position, run.frame, run.line]));
});

test("in vertical writing every rotated Latin run and upright Japanese run is placed where it was without numeral ink", () => {
  const ours = layout(MIXED, "tbRl", WITH_INK);
  const stone = layout(MIXED, "tbRl", WITHOUT_INK);
  expect(ours.lineCount).toBeGreaterThan(1);
  expect(ours.runs.filter((run) => ours.isTateChuYoko(run)).length).toBeGreaterThan(8);
  expect(ours.runs.filter((run) => ours.isClockwise(run)).length).toBeGreaterThan(8);
  expectSamePlaces(ours, stone, (ctx) => ctx.runs.filter((run) => !ctx.isTateChuYoko(run)));
});

test("a tate-chu-yoko keeps its place along the column, its height and its column's centre", () => {
  const ours = layout(MIXED, "tbRl", WITH_INK);
  const stone = layout(MIXED, "tbRl", WITHOUT_INK);
  const along = (ctx: StoneContext): number[][] => ctx.runs.map((run) => [run.frame.y, run.frame.height, run.position.y, run.line]);
  expect(along(ours)).toEqual(along(stone));
  const centres = (ctx: StoneContext): number[] =>
    ctx.tokens.filter((token) => ctx.isTateChuYokoToken(token)).map((token) => {
      const first = ctx.runs[token.start].frame;
      const last = ctx.runs[token.end - 1].frame;
      return (first.x + last.x + last.width) / 2 - lineOriginOf(ctx);
    });
  const expected = centres(stone);
  centres(ours).forEach((centre, i) => expect(centre).toBeCloseTo(expected[i], 9));
});

describe("caret, selection and hit testing around a pair", () => {
  const ours = place("あ12い", WITH_INK);
  const stone = place("あ12い", WITHOUT_INK);

  test("the caret before, between and after the digits sits where it did with stone's advances: the cell's top, its middle, its bottom", () => {
    const carets = (doc: DocLayout) => [0, 1, 2, 3, 4].map((at) => caretRect(doc, offset(at), "downstream"));
    expect(carets(ours)).toEqual(carets(stone));
    expect(carets(ours).map((rect) => rect.inline)).toEqual([0, 10, 15, 20, 30]);
  });

  test("selecting one digit covers its half of the cell", () => {
    expect(selectionRects(ours, range(1, 2), EVERYWHERE)).toEqual(selectionRects(stone, range(1, 2), EVERYWHERE));
    expect(selectionRects(ours, range(2, 3), EVERYWHERE)[0]).toMatchObject({ inline: 15, inlineSize: 5 });
  });

  test("a click goes to the nearest of the boundaries the caret is drawn at", () => {
    expect([11, 12, 13, 17, 18].map((inline) => hitTest(ours, { inline, block: 5 }).offset)).toEqual([1, 1, 2, 2, 3]);
  });
});

test("the layout hash changes with the numeral ink, so a paragraph laid out with ink from a stand-in face is laid out again", () => {
  expect(resolve("tbRl", {}, WITH_INK).hash).not.toBe(resolve("tbRl", {}, WITHOUT_INK).hash);
});
