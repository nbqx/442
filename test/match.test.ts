import { describe, expect, it } from "vitest";
import { matchesFilter } from "../src/app/match";

const vertical = { label: "縦書き", keywords: ["tategaki", "vertical"] };

describe("matchesFilter", () => {
  it("matches everything for an empty filter", () => {
    expect(matchesFilter(vertical, "")).toBe(true);
    expect(matchesFilter(vertical, "  ")).toBe(true);
  });

  it("matches label substrings and ASCII keywords case-insensitively", () => {
    expect(matchesFilter(vertical, "縦")).toBe(true);
    expect(matchesFilter(vertical, "Vert")).toBe(true);
    expect(matchesFilter(vertical, "横")).toBe(false);
  });

  it("folds full-width forms (NFKC)", () => {
    expect(matchesFilter({ label: "18 px" }, "１８")).toBe(true);
    expect(matchesFilter(vertical, "ＴＡＴＥ")).toBe(true);
  });

  it("folds katakana to hiragana both ways", () => {
    expect(matchesFilter({ label: "コピー" }, "こぴー")).toBe(true);
    expect(matchesFilter({ label: "すべて選択" }, "スベテ")).toBe(true);
    expect(matchesFilter({ label: "やり直す" }, "ヤリ")).toBe(true);
    expect(matchesFilter({ label: "ﾋﾟ" }, "ぴ")).toBe(true);
  });

  it("requires every whitespace-separated term", () => {
    expect(matchesFilter(vertical, "縦 vertical")).toBe(true);
    expect(matchesFilter(vertical, "縦 horizontal")).toBe(false);
  });
});
