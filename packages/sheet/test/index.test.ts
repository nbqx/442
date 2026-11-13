import { expect, test } from "vitest";
import * as sheet from "../src/index";

test("the entry file exports only the public values", () => {
  expect(Object.keys(sheet).sort()).toEqual(["ALIGNS", "DEFAULT_APPEARANCE", "DEFAULT_INK", "DIRECTIONS", "INK_PROPERTY", "LATIN_CANDIDATES", "LATIN_SIZINGS", "MIN_EFFECTIVE_SIZE", "PUNCTUATIONS", "SIZE_STEPS", "WAOU_GAPS", "autoLatin", "canvasFaceProbe", "isSheetKey", "japaneseFamily", "latinClassOf", "mount", "pairLatin", "range"]);
});

test("range orders its ends, so a TextRange never runs backwards", () => {
  expect(sheet.range(5, 2)).toEqual({ start: 2, end: 5 });
  expect(() => sheet.range(-1, 2)).toThrow(RangeError);
  expect(() => sheet.range(0, 1.5)).toThrow(RangeError);
});

test("the default appearance is horizontal writing capped at 40 em per line and 30 em per column", () => {
  expect(sheet.DEFAULT_APPEARANCE).toMatchObject({
    direction: "lrTb",
    size: 18,
    linePitch: 1.9,
    maxInlineEm: 40,
    maxColumnEm: 30,
  });
});
