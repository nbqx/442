import { layoutText, type Rect, type Run } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import type { Appearance } from "../src/appearance";
import { caretRect, hitTest, selectionRects } from "../src/geometry";
import type { DocLayout } from "../src/layout-store";
import { withTabWidth } from "../src/tab";
import { offset, range } from "../src/text";
import { typeset } from "../src/typeset";
import { ALIGNS, DIRECTIONS, place as placeWith, real, resolve } from "./fixtures";

/*
 * 10 px em, 12 em (120 px) per line. Latin is set at scale 1 (高さをそろえる with the Japanese
 * typeface's own Latin), so a Latin letter is 5.5 px and a space 3 px. A quarter-em 和欧間 is 2.5 px.
 */
const LATIN = 5.5;
const EVERYWHERE = { from: -Infinity, to: Infinity };
const GAP: Readonly<Record<Appearance["waou"], number>> = { none: 0, eighth: 1.25, quarter: 2.5 };

const place = (text: string, direction: Appearance["direction"], overrides: Partial<Appearance> = {}): DocLayout =>
  placeWith(text, direction, { latinSizing: "match", align: "start", ...overrides });

const runsOf = (doc: DocLayout): Run[] => doc.paragraphs.flatMap((p) => p.layout.ctx.runs);

const along = (doc: DocLayout, frame: Rect): { start: number; end: number } =>
  doc.resolved.key.direction === "lrTb"
    ? { start: frame.x, end: frame.x + frame.width }
    : { start: frame.y, end: frame.y + frame.height };

const starts = (doc: DocLayout): number[] => runsOf(doc).map((run) => along(doc, run.frame).start);

describe.each(DIRECTIONS)("和欧間, %s", (direction) => {
  describe.each(["none", "eighth", "quarter"] as const)("%s", (waou) => {
    const gap = GAP[waou];

    test("a kanji followed by a Latin letter is followed by the gap", () => {
      expect(starts(place("漢a", direction, { waou }))).toEqual([0, 10 + gap]);
    });

    test("a Latin letter followed by a kana is followed by the gap", () => {
      expect(starts(place("aか", direction, { waou }))).toEqual([0, LATIN + gap]);
    });

    test("a numeral between kanji has the gap on both sides across the line, and none as tate-chu-yoko down a column", () => {
      const third = starts(place("第7章", direction, { waou }))[2];
      expect(third).toBeCloseTo(direction === "lrTb" ? 10 + gap + LATIN + gap : 20, 6);
    });
  });

  const EXCLUDED: readonly (readonly [string, string])[] = [
    ["after 、", "漢、a"],
    ["before 。", "a。漢"],
    ["inside 「」", "「a」"],
    ["inside （）", "（a）"],
    ["next to ー", "データーaー"],
    ["next to a dash", "——a——"],
    ["next to ・", "・a・"],
    ["next to a typed space", "漢 a b 漢"],
    ["next to an ideographic space", "漢　a　漢"],
    ["next to a tab", "漢\ta\t漢"],
    ["next to a newline", "漢\na\n漢"],
    ["next to full-width letters", "Ａ漢Ｂ"],
    ["next to emoji", "😀a😀"],
  ];

  test.each(EXCLUDED)("no gap %s", (_name, text) => {
    expect(starts(place(text, direction, { waou: "quarter" }))).toEqual(starts(place(text, direction, { waou: "none" })));
  });

  test("Western punctuation is Western text: the gap sits outside a Latin parenthesis and after a percent sign", () => {
    const withGap = starts(place("東(a)京100%の", direction, { waou: "quarter" }));
    const without = starts(place("東(a)京100%の", direction, { waou: "none" }));
    const added = withGap.map((at, i) => at - without[i]);
    if (direction === "lrTb") expect(added).toEqual([0, 2.5, 2.5, 2.5, 5, 7.5, 7.5, 7.5, 7.5, 10]);
    else expect(added[1]).toBe(2.5);
  });
});

test("two digits stand upright as tate-chu-yoko in vertical writing and take no gap, as a kanji would not", () => {
  const text = "第12章";
  expect(starts(place(text, "tbRl", { waou: "quarter" }))).toEqual(starts(place(text, "tbRl", { waou: "none" })));
  expect(starts(place(text, "lrTb", { waou: "quarter" }))).toEqual([0, 12.5, 18, 26]);
});

test("with no 和欧間 and no numeral ink the layout is stone's layoutText exactly", () => {
  for (const direction of DIRECTIONS) {
    const { key } = resolve(direction, { waou: "none" });
    const size = direction === "lrTb" ? { width: key.lineLength } : { height: key.lineLength };
    const text = "東京Tokyoで2024年にAPIを公開した。macOSとWindowsで動く。".repeat(3);
    const ours = typeset(text, key.options, withTabWidth(real), size, 0, null);
    const stone = layoutText(text, key.options, withTabWidth(real), size);
    expect(ours.runs.map((r) => [r.frame, r.position, r.line])).toEqual(stone.runs.map((r) => [r.frame, r.position, r.line]));
  }
});

describe.each(DIRECTIONS)("a line never ends with a 和欧間, %s", (direction) => {
  /** Ten kana (100 px), then a Latin word too long to follow them with the gap in front of it. */
  const JAPANESE_THEN_LATIN = `${"あ".repeat(10)}abcdef`;
  /** A Latin line ending 115.5 px in with its gap, then a kanji that does not fit after it. */
  const LATIN_THEN_JAPANESE = `aaaaaaaaa aaaaaaaaaaa漢`;

  describe.each(ALIGNS)("aligned %s", (align) => {
    test.each([
      ["kana before Latin", JAPANESE_THEN_LATIN, 100],
      ["Latin before a kanji", LATIN_THEN_JAPANESE, 49.5 + 3 + 11 * LATIN],
    ] as const)("the break between %s leaves no blank at the line's end", (_name, text, content) => {
      const doc = place(text, direction, { align, waou: "quarter" });
      const { layout } = doc.paragraphs[0];
      expect(layout.lineCount).toBe(2);
      const runs = layout.ctx.runs;
      const lastOfFirst = runs[layout.lineStarts[1] - 1];
      const firstOfSecond = runs[layout.lineStarts[1]];
      const last = along(doc, lastOfFirst.frame);
      const natural = lastOfFirst.char === "あ" ? 10 : LATIN;
      expect(last.end - last.start).toBeCloseTo(natural, 6);
      const slack = 120 - content;
      const expectedEnd = { justify: 120, start: content, center: content + slack / 2, end: 120 }[align];
      expect(last.end).toBeCloseTo(expectedEnd, 6);
      const line2Start = along(doc, firstOfSecond.frame).start;
      const line2Size = runs.slice(layout.lineStarts[1]).reduce((sum, run) => sum + along(doc, run.frame).end - along(doc, run.frame).start, 0);
      const expectedStart = { justify: 0, start: 0, center: (120 - line2Size) / 2, end: 120 - line2Size }[align];
      expect(line2Start).toBeCloseTo(expectedStart, 6);
    });
  });

  test("justification spreads the trimmed blank over the line as it spreads any other slack", () => {
    const doc = place(JAPANESE_THEN_LATIN, direction, { align: "justify", waou: "quarter" });
    const runs = doc.paragraphs[0].layout.ctx.runs;
    runs.slice(0, 10).forEach((run, i) => expect(along(doc, run.frame).start).toBeCloseTo(i * (10 + 20 / 9), 6));
  });

  test("the caret at the end of the first line sits against the last glyph", () => {
    const doc = place(JAPANESE_THEN_LATIN, direction, { waou: "quarter" });
    expect(caretRect(doc, offset(10), "upstream").inline).toBe(100);
    expect(caretRect(doc, offset(10), "downstream").inline).toBe(0);
  });
});

describe.each(DIRECTIONS)("caret, selection and hit testing around a 和欧間, %s", (direction) => {
  const doc = place("漢ab字", direction, { waou: "quarter" });

  test("the caret between a kanji and a Latin letter sits after the gap, against the letter", () => {
    expect([0, 1, 2, 3, 4].map((at) => caretRect(doc, offset(at), "downstream").inline)).toEqual([0, 12.5, 18, 26, 36]);
  });

  test("selecting the kanji covers the kanji and the gap after it, and the selections tile without a hole", () => {
    const rect = (start: number, end: number) => selectionRects(doc, range(start, end), EVERYWHERE)[0];
    expect([rect(0, 1).inline, rect(0, 1).inlineSize]).toEqual([0, 12.5]);
    expect([rect(1, 3).inline, rect(1, 3).inlineSize]).toEqual([12.5, 13.5]);
    expect([rect(3, 4).inline, rect(3, 4).inlineSize]).toEqual([26, 10]);
  });

  test("a click inside a gap puts the caret where caretRect draws it for the nearer side", () => {
    expect(hitTest(doc, { inline: 11.5, block: 3 }).offset).toBe(1);
    expect(hitTest(doc, { inline: 5, block: 3 }).offset).toBe(0);
    expect(hitTest(doc, { inline: 23.5, block: 3 }).offset).toBe(3);
  });
});
