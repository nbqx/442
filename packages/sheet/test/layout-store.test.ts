import { describe, expect, test } from "vitest";
import { LayoutStore, offsetOfPos, posOfOffset } from "../src/layout-store";
import { offset } from "../src/text";
import { appearance, DIRECTIONS, place, real, resolve } from "./fixtures";
import { resolveLayout } from "../src/resolve-layout";

const FAMILY = "👨‍👩‍👧";
const TEXT = `a𠮷b${FAMILY}c\néx\n\nがき12`;

function graphemeBoundaries(text: string): Set<number> {
  const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });
  const boundaries = new Set<number>();
  let start = 0;
  for (const paragraph of text.split("\n")) {
    for (const { index } of segmenter.segment(paragraph)) boundaries.add(start + index);
    boundaries.add(start + paragraph.length);
    start += paragraph.length + 1;
  }
  return boundaries;
}

describe.each(DIRECTIONS)("offsets and run positions, %s", (direction) => {
  test("every grapheme boundary survives the round trip", () => {
    const doc = place(TEXT, direction);
    const boundaries = graphemeBoundaries(TEXT);
    expect(boundaries.size).toBeLessThan(TEXT.length + 1);

    let floor = 0;
    for (let at = 0; at <= TEXT.length; at++) {
      if (boundaries.has(at)) floor = at;
      expect(offsetOfPos(doc, posOfOffset(doc, offset(at)))).toBe(floor);
    }
  });

  test("an offset inside a surrogate pair floors to the start of the character", () => {
    const doc = place(TEXT, direction);
    expect(posOfOffset(doc, offset(2))).toEqual(posOfOffset(doc, offset(1)));
    expect(posOfOffset(doc, offset(3))).toEqual({ para: 0, boundary: 2 });
  });

  test("a ZWJ emoji and a combining sequence are one position each", () => {
    const doc = place(TEXT, direction);
    const afterB = 4;
    expect(posOfOffset(doc, offset(afterB)).boundary).toBe(3);
    expect(posOfOffset(doc, offset(afterB + FAMILY.length - 1)).boundary).toBe(3);
    expect(posOfOffset(doc, offset(afterB + FAMILY.length)).boundary).toBe(4);

    const secondParagraph = TEXT.indexOf("\n") + 1;
    expect(posOfOffset(doc, offset(secondParagraph + 1))).toEqual({ para: 1, boundary: 0 });
    expect(posOfOffset(doc, offset(secondParagraph + 2))).toEqual({ para: 1, boundary: 1 });
  });

  test("the offset of a newline is the end of its paragraph and the next offset starts the next one", () => {
    const doc = place("あい\n\nう", direction);
    expect(posOfOffset(doc, offset(2))).toEqual({ para: 0, boundary: 2 });
    expect(posOfOffset(doc, offset(3))).toEqual({ para: 1, boundary: 0 });
    expect(posOfOffset(doc, offset(4))).toEqual({ para: 2, boundary: 0 });
    expect(posOfOffset(doc, offset(5))).toEqual({ para: 2, boundary: 1 });
  });

  test("an offset past the end clamps to the end", () => {
    const doc = place("あい", direction);
    expect(offsetOfPos(doc, posOfOffset(doc, offset(99)))).toBe(2);
  });
});

describe.each(DIRECTIONS)("the paragraph cache, %s", (direction) => {
  const resolved = resolve(direction);

  test("an edit lays out only the paragraph it touched", () => {
    const store = new LayoutStore(real);
    const before = store.place("一段落\n二段落\n三段落", resolved);
    const after = store.place("一段落\n二段落！\n三段落", resolved);

    expect(after.paragraphs[0].layout).toBe(before.paragraphs[0].layout);
    expect(after.paragraphs[1].layout).not.toBe(before.paragraphs[1].layout);
    expect(after.paragraphs[2].layout).toBe(before.paragraphs[2].layout);
  });

  test("a different layout lays out every paragraph again", () => {
    const store = new LayoutStore(real);
    const before = store.place("一段落\n二段落", resolved);
    const larger = resolveLayout({ ...appearance(direction), size: 12 }, { width: 160, height: 160 }, 0);
    const after = store.place("一段落\n二段落", larger);

    expect(after.paragraphs[0].layout).not.toBe(before.paragraphs[0].layout);
    expect(after.paragraphs[0].layout.ctx.adjustFontSize).toBe(12);
  });

  test("paragraphs stack along the block axis by their line counts", () => {
    const long = "あ".repeat(30);
    const doc = place(`${long}\n\nい\n${long}`, direction);
    const { linePitch } = doc.resolved;

    expect(doc.paragraphs.map((p) => p.layout.lineCount)).toEqual([3, 1, 1, 3]);
    expect(doc.paragraphs.map((p) => p.blockStart)).toEqual([0, 3 * linePitch, 4 * linePitch, 5 * linePitch]);
    expect(doc.paragraphs.map((p) => p.start)).toEqual([0, 31, 32, 34]);
    expect(doc.blockTotal).toBe(8 * linePitch);
  });
});
