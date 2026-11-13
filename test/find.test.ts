import { describe, expect, it } from "vitest";
import { applyReplaceAll, findAll, replaceAll, smartCase } from "../src/find/find";
import { stubSheet } from "./helpers";

const lit = (needle: string) => ({ needle, ignoreCase: false });

describe("findAll", () => {
  it("returns non-overlapping literal matches in document order", () => {
    expect(findAll("aaaa", lit("aa")).map((r) => [r.start, r.end])).toEqual([[0, 2], [2, 4]]);
    expect(findAll("猫と犬と猫", lit("猫")).map((r) => r.start)).toEqual([0, 4]);
  });

  it("treats regex characters literally", () => {
    expect(findAll("a.b a*b", lit("a.b"))).toHaveLength(1);
    expect(findAll("a(b", lit("("))).toHaveLength(1);
  });

  it("returns nothing for an empty needle", () => {
    expect(findAll("abc", lit(""))).toEqual([]);
  });

  it("ignores case only when asked, keeping offsets in the original text", () => {
    expect(findAll("Abc aBC", lit("abc"))).toEqual([]);
    expect(findAll("Abc aBC", { needle: "abc", ignoreCase: true }).map((r) => r.start)).toEqual([0, 4]);
    const text = "İx X";
    expect(findAll(text, { needle: "x", ignoreCase: true }).map((r) => text.slice(r.start, r.end))).toEqual(["x", "X"]);
  });

  it("counts astral characters in UTF-16 units", () => {
    expect(findAll("😀猫😀", lit("猫"))[0]?.start).toBe(2);
  });
});

describe("smartCase", () => {
  it("ignores case unless the needle has an uppercase letter", () => {
    expect(smartCase("abc")).toBe(true);
    expect(smartCase("Abc")).toBe(false);
  });
});

describe("replaceAll", () => {
  it("rebuilds the whole string in one pass", () => {
    expect(replaceAll("猫と犬と猫", lit("猫"), "鳥")).toBe("鳥と犬と鳥");
    expect(replaceAll("aaa", lit("a"), "aa")).toBe("aaaaaa");
    expect(replaceAll("abc", lit("x"), "y")).toBe("abc");
  });
});

describe("applyReplaceAll", () => {
  it("edits the full range exactly once", () => {
    const sheet = stubSheet("猫と犬と猫");
    expect(applyReplaceAll(sheet, lit("猫"), "鳥")).toBe(2);
    expect(sheet.edits).toEqual([{ start: 0, end: 5, replacement: "鳥と犬と鳥" }]);
    expect(sheet.text()).toBe("鳥と犬と鳥");
  });

  it("does not edit when nothing matches", () => {
    const sheet = stubSheet("abc");
    expect(applyReplaceAll(sheet, lit("z"), "y")).toBe(0);
    expect(sheet.edits).toEqual([]);
  });
});
