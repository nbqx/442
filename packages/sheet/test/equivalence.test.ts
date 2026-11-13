import type { Rect, StoneContext } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import { DEFAULT_APPEARANCE } from "../src/appearance";
import { LayoutStore, lineOriginOf, type DocLayout } from "../src/layout-store";
import { OWN_LATIN } from "../src/latin";
import { resolveLayout } from "../src/resolve-layout";
import { withTabWidth } from "../src/tab";
import { typeset } from "../src/typeset";
import { COMPOSITIONS, DIRECTIONS, LATIN_SCALES, place, real } from "./fixtures";

const LONG =
  "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。「何でも薄暗い」じめじめした所で、" +
  "Hello world と泣いていた事だけは記憶している……。2024年12月3日、（そして）『終わり』。";

const TEXTS: readonly (readonly [string, string])[] = [
  ["the design's example", "ABC12漢字。\nAb漢"],
  ["an empty document", ""],
  ["only empty paragraphs", "\n\n"],
  ["a trailing newline", "あいう\n"],
  ["a leading empty paragraph", "\nあいう"],
  ["a long wrapped paragraph", LONG],
  ["wrapped paragraphs around an empty one", `${LONG}\n\n${LONG}\n`],
  ["paragraphs whose first lines differ in script", "Latin only\n😀で始まる\n漢字\n12\n1\n"],
  ["a paragraph of kinsoku pressure", "「これは、」「テスト」。。。、、、「「（（".repeat(4)],
  ["a line separator inside a paragraph", "あい\u2028うえ\u2028\nお"],
  ["tabs inside, at the start, in a row and at a wrap", "あ\tい\t\tabc\tdef\n\t字下げ\n" + "あいうえおかきくけ\t\tこ" + "\t".repeat(9) + "さ"],
  ["和欧間 at wraps, after kana and after Latin", `${"あ".repeat(10)}abcdef漢字\naaaaaaaaa aaaaaaaaaaa漢字\n${"東京Tokyoで2024年にAPIを公開した。".repeat(4)}`],
  ["trailing spaces at a wrap", "あいうえおかきくけこ   さしすせそ   \nabc def ghi jkl mno pqr stu"],
];

function wholeText(text: string, doc: DocLayout): StoneContext {
  const { key } = doc.resolved;
  const size = key.direction === "lrTb" ? { width: key.lineLength } : { height: key.lineLength };
  return typeset(text, key.options, withTabWidth(real), size, key.waouEm, key.figures);
}

/** A rect of a paragraph's own layout, moved to where the whole-text layout has that paragraph. */
function placed(rect: Rect, doc: DocLayout, para: number, whole: StoneContext): Rect {
  const { blockStart, layout } = doc.paragraphs[para];
  const wholeOrigin = lineOriginOf(whole);
  return doc.resolved.key.direction === "lrTb"
    ? { ...rect, y: rect.y - layout.lineOrigin + blockStart + wholeOrigin }
    : { ...rect, x: rect.x - layout.lineOrigin - blockStart + wholeOrigin };
}

function expectRectsClose(actual: Rect, expected: Rect): void {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
  expect(actual.width).toBeCloseTo(expected.width, 6);
  expect(actual.height).toBeCloseTo(expected.height, 6);
}

function expectSameAsWholeText(text: string, doc: DocLayout): void {
  const whole = wholeText(text, doc);
  const { linePitch } = doc.resolved;

  let next = 0;
  let firstLine = 0;
  doc.paragraphs.forEach((paragraph, para) => {
    const { ctx, lineCount } = paragraph.layout;
    expect(paragraph.blockStart).toBeCloseTo(firstLine * linePitch, 6);

    for (const run of ctx.runs) {
      const expected = whole.runs[next++];
      expect(run.char).toBe(expected.char);
      expect(run.line + firstLine).toBe(expected.line);
      expectRectsClose(placed(run.frame, doc, para, whole), expected.frame);
    }

    firstLine += lineCount;
    if (para < doc.paragraphs.length - 1) {
      const newline = whole.runs[next++];
      expect(newline.char).toBe("\n");
      expect(newline.line).toBe(firstLine - 1);
    }
  });

  expect(next).toBe(whole.runs.length);
  expect(firstLine).toBe(whole.lineCount);
  expect(doc.blockTotal).toBeCloseTo(whole.lineCount * linePitch, 6);
}

describe.each(DIRECTIONS)("paragraph layout equals whole-text layout, %s", (direction) => {
  describe.each(COMPOSITIONS)("%s", (_name, overrides) => {
    test.each(TEXTS)("%s", (_title, text) => {
      expectSameAsWholeText(text, place(text, direction, overrides));
    });
  });

  describe.each(LATIN_SCALES)("%s", (_name, overrides, latin) => {
    test.each(TEXTS)("%s", (_title, text) => {
      const doc = place(text, direction, overrides, latin);
      expect(doc.resolved.latin.scale).not.toBe(1);
      expectSameAsWholeText(text, doc);
    });
  });

  test("at the default size and line gap, where the line pitch is not a whole pixel", () => {
    const resolved = resolveLayout({ ...DEFAULT_APPEARANCE, direction }, { width: 520, height: 520 }, 0, OWN_LATIN);
    expect(Number.isInteger(resolved.linePitch)).toBe(false);
    for (const [, text] of TEXTS) expectSameAsWholeText(text, new LayoutStore(real).place(text, resolved));
  });

  test("at a fractional size, where preferring the line length shrinks the type to fit a narrow window", () => {
    const resolved = resolveLayout({ ...DEFAULT_APPEARANCE, direction, preferLineLength: true, maxInlineEm: 40, maxColumnEm: 40 }, { width: 520, height: 520 }, 0, OWN_LATIN);
    expect(resolved.reduced.size && !Number.isInteger(resolved.em)).toBe(true);
    for (const [, text] of TEXTS) expectSameAsWholeText(text, new LayoutStore(real).place(text, resolved));
  });
});

describe.each(DIRECTIONS)("glyph origins, %s", (direction) => {
  test.each(TEXTS)("%s", (_title, text) => {
    const doc = place(text, direction);
    const whole = wholeText(text, doc);
    const origins = doc.paragraphs.flatMap((paragraph, para) =>
      paragraph.layout.ctx.runs.map((run) => placed({ ...run.position, width: 0, height: 0 }, doc, para, whole)),
    );
    const expected = whole.runs.filter((run) => run.char !== "\n").map((run) => run.position);

    expect(origins.length).toBe(expected.length);
    origins.forEach((origin, i) => {
      expect(origin.x).toBeCloseTo(expected[i].x, 6);
      expect(origin.y).toBeCloseTo(expected[i].y, 6);
    });
  });
});

test("the fixtures wrap, so the comparison covers soft-wrapped lines", () => {
  for (const direction of DIRECTIONS) {
    expect(place(LONG, direction).paragraphs[0].layout.lineCount).toBeGreaterThan(5);
  }
});
