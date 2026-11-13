import { expect, test } from "vitest";
import { paragraphRangeAt, spanOfUnits, unitRangeAt, wordRangeAt } from "../src/units";
import { range } from "../src/text";

const TEXT = "今日は晴れ。\n\nhello world";

test("a paragraph range stops before its newline", () => {
  expect(paragraphRangeAt(TEXT, 0)).toEqual(range(0, 6));
  expect(paragraphRangeAt(TEXT, 6)).toEqual(range(0, 6));
  expect(paragraphRangeAt(TEXT, 7)).toEqual(range(7, 7));
  expect(paragraphRangeAt(TEXT, 10)).toEqual(range(8, 19));
});

test("a word range is the segment under the offset, within its paragraph", () => {
  expect(wordRangeAt(TEXT, 9)).toEqual(range(8, 13));
  expect(wordRangeAt(TEXT, 14)).toEqual(range(14, 19));
  expect(wordRangeAt(TEXT, 19)).toEqual(range(14, 19));
  const japanese = wordRangeAt(TEXT, 0);
  expect(japanese.start).toBe(0);
  expect(japanese.end).toBeGreaterThan(0);
  expect(japanese.end).toBeLessThanOrEqual(5);
});

test("a word in an empty paragraph is empty", () => {
  expect(wordRangeAt(TEXT, 7)).toEqual(range(7, 7));
  expect(unitRangeAt("", 0, "word")).toEqual(range(0, 0));
});

test("dragging across units selects from the far end of the first to the far end of the last", () => {
  expect(spanOfUnits(range(8, 13), range(14, 19))).toEqual({ anchor: 8, head: 19 });
  expect(spanOfUnits(range(14, 19), range(8, 13))).toEqual({ anchor: 19, head: 8 });
  expect(spanOfUnits(range(3, 3), range(3, 3))).toEqual({ anchor: 3, head: 3 });
});
