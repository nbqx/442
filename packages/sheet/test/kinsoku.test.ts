import type { Run } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import { caretRect, selectionRects } from "../src/geometry";
import type { DocLayout } from "../src/layout-store";
import { offset, range } from "../src/text";
import { ALIGNS, DIRECTIONS, LATIN_SCALES, place } from "./fixtures";

/* 10 px em, 12 em per line. What the user sees on the sheet, pinned against the engine. */
const EVERYWHERE = { from: -Infinity, to: Infinity };
const NOT_STARTING = ["、", "。", "」", "）", "っ", "ゃ", "ァ", "ー"];
const NOT_ENDING = ["「", "（"];
const FILL_LENGTHS = [8, 9, 10, 11, 12, 13, 14, 23, 24, 25];

function lines(doc: DocLayout): Run[][] {
  return doc.paragraphs.flatMap(({ layout }) =>
    Array.from({ length: layout.lineCount }, (_, k) =>
      layout.ctx.runs.slice(layout.lineStarts[k], layout.lineStarts[k + 1]),
    ),
  );
}

const along = (doc: DocLayout, run: Run): { start: number; size: number } =>
  doc.resolved.key.direction === "lrTb"
    ? { start: run.frame.x, size: run.frame.width }
    : { start: run.frame.y, size: run.frame.height };

describe.each(DIRECTIONS)("kinsoku, %s", (direction) => {
  describe.each(ALIGNS)("aligned %s", (align) => {
    test.each(NOT_STARTING)("a line never starts with %s", (char) => {
      for (const fill of FILL_LENGTHS) {
        const doc = place(`${"あ".repeat(fill)}${char}いいい`, direction, { align });
        for (const line of lines(doc)) expect(line[0].char).not.toBe(char);
      }
    });

    test.each(NOT_ENDING)("a line never ends with %s", (char) => {
      for (const fill of FILL_LENGTHS) {
        const doc = place(`${"あ".repeat(fill)}${char}いいい`, direction, { align });
        for (const line of lines(doc).slice(0, -1)) expect(line[line.length - 1].char).not.toBe(char);
      }
      expect(lines(place(`${"あ".repeat(11)}${char}いいい`, direction, { align })).length).toBe(2);
    });

    test.each(["……", "——"])("%s is not split across lines", (pair) => {
      for (const fill of FILL_LENGTHS) {
        const doc = place(`${"あ".repeat(fill)}${pair}いいい`, direction, { align });
        const holding = lines(doc).filter((line) => line.some((run) => run.char === pair[0]));
        expect(holding.length).toBe(1);
        expect(holding[0].filter((run) => run.char === pair[0]).length).toBe(2);
      }
    });
  });
});

describe.each(DIRECTIONS)("kinsoku after Latin set at a scale other than 1, %s", (direction) => {
  describe.each(LATIN_SCALES)("%s", (_name, overrides, latin) => {
    /** Japanese and Latin in turn after a run of kana, enough of them that the mark falls on each side of the wrap in some case, with 和欧間 or without. */
    const texts = (char: string): string[] =>
      Array.from({ length: 16 * 4 }, (_, i) => `${"う".repeat(i % 4)}${"あa".repeat(Math.floor(i / 4) + 2)}${char}いいいいいいいいいいいい`);

    test.each(NOT_STARTING)("a line never starts with %s, which it would without kinsoku", (char) => {
      for (const text of texts(char)) {
        for (const line of lines(place(text, direction, overrides, latin))) expect(line[0].char).not.toBe(char);
      }
      const unruled = texts(char).some((text) => lines(place(text, direction, { ...overrides, kinsoku: false }, latin)).some((line) => line[0].char === char));
      expect(unruled).toBe(true);
    });

    test.each(NOT_ENDING)("a line never ends with %s", (char) => {
      for (const text of texts(char)) {
        for (const line of lines(place(text, direction, overrides, latin)).slice(0, -1)) expect(line[line.length - 1].char).not.toBe(char);
      }
    });
  });
});

describe.each(DIRECTIONS)("punctuation squeezing, %s", (direction) => {
  const doc = place("あ。」「い」、（う）", direction, { align: "start" });
  const runs = doc.paragraphs[0].layout.ctx.runs;

  test("consecutive punctuation is set half-width where two blanks would meet", () => {
    expect(runs.map((run) => along(doc, run).size)).toEqual([10, 5, 10, 5, 10, 5, 10, 5, 10, 10]);
    expect(runs.map((run) => along(doc, run).start)).toEqual([0, 10, 15, 25, 30, 40, 45, 55, 60, 70]);
  });

  test("the caret between 。 and 」 sits between the glyphs as drawn", () => {
    expect(caretRect(doc, offset(2), "downstream").inline).toBe(15);
    expect(caretRect(doc, offset(3), "downstream").inline).toBe(25);
    expect(caretRect(doc, offset(4), "downstream").inline).toBe(30);
  });

  test("a selection of 。」 covers the squeezed frames only", () => {
    expect(selectionRects(doc, range(1, 3), EVERYWHERE)).toEqual([
      { inline: 10, block: 0, inlineSize: 15, blockSize: 10 },
    ]);
  });

  test("an opening bracket at a line start is half-width and flush with the line start", () => {
    const wrapped = place(`${"あ".repeat(11)}「いい`, direction, { align: "start" });
    const second = lines(wrapped)[1];
    expect(second[0].char).toBe("「");
    expect(along(wrapped, second[0])).toEqual({ start: 0, size: 5 });
    expect(caretRect(wrapped, offset(12), "downstream").inline).toBe(5);
  });

  test("punctuation at the end of a wrapped line is half-width, so the line ends flush", () => {
    const wrapped = place(`${"あ".repeat(11)}、${"い".repeat(5)}`, direction, { align: "start" });
    const first = lines(wrapped)[0];
    const last = first[first.length - 1];
    expect(last.char).toBe("、");
    expect(along(wrapped, last).size).toBe(5);
    expect(caretRect(wrapped, offset(12), "upstream").inline).toBe(along(wrapped, last).start + 5);
  });
});

describe.each(DIRECTIONS)("kinsoku and punctuation settings, %s", (direction) => {
  const MARKS = "あ。」「い」、（う）";
  const sizes = (doc: DocLayout): number[] => doc.paragraphs[0].layout.ctx.runs.map((run) => along(doc, run).size);

  test("with kinsoku off 。 may start a line", () => {
    const text = `${"あ".repeat(12)}。いいい`;
    expect(lines(place(text, direction, { kinsoku: false }))[1][0].char).toBe("。");
    expect(lines(place(text, direction))[1][0].char).not.toBe("。");
  });

  test("full gives every punctuation mark one em", () => {
    expect(sizes(place(MARKS, direction, { punctuation: "full", align: "start" }))).toEqual(Array(10).fill(10));
  });

  test("half squeezes every punctuation mark", () => {
    expect(sizes(place(MARKS, direction, { punctuation: "half", align: "start" }))).toEqual([
      10, 5, 5, 5, 10, 5, 5, 5, 10, 5,
    ]);
  });

  test.each(["full", "half"] as const)("the caret follows the frames under %s punctuation", (punctuation) => {
    const doc = place(MARKS, direction, { punctuation, align: "start" });
    const runs = doc.paragraphs[0].layout.ctx.runs;
    runs.forEach((run, i) => expect(caretRect(doc, offset(i), "downstream").inline).toBe(along(doc, run).start));
  });
});
