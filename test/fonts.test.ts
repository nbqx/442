import { describe, expect, it } from "vitest";
import { matchesFilter } from "../src/app/match";
import { CURATED_JAPANESE, createBrowserFonts, labelFamilies, orderForJapaneseReader, probeFamily } from "../src/host/fonts";

describe("probeFamily", () => {
  const installed = new Set(["Hiragino Mincho ProN"]);
  const measure = (font: string, text: string): number => {
    const m = /^72px "([^"]+)", /.exec(font);
    const found = m?.[1] !== undefined && installed.has(m[1]);
    return text.length * (found ? 70 : 60);
  };

  it("finds a family whose width differs from every fallback", () => {
    expect(probeFamily(measure, "Hiragino Mincho ProN")).toBe(true);
  });

  it("rejects a family that renders as the fallback", () => {
    expect(probeFamily(measure, "No Such Font")).toBe(false);
  });
});

describe("labelFamilies", () => {
  it("drops dot-prefixed and empty names and duplicates, and labels the families it knows", () => {
    expect(labelFamilies([".SF NS", "Zapfino", "", "Zapfino", "YuMincho"], CURATED_JAPANESE)).toEqual([
      { family: "YuMincho", displayName: "游明朝体" },
      { family: "Zapfino", displayName: "Zapfino" },
    ]);
  });
});

describe("orderForJapaneseReader", () => {
  it("puts Japanese labels first in Japanese collation, then the rest alphabetically", () => {
    const f = (displayName: string) => ({ family: displayName, displayName });
    const ordered = orderForJapaneseReader([f("Zapfino"), f("游明朝体"), f("avenir"), f("ヒラギノ明朝 ProN"), f("クレー"), f("Baskerville")]);
    expect(ordered.map((x) => x.displayName)).toEqual(["クレー", "ヒラギノ明朝 ProN", "游明朝体", "avenir", "Baskerville", "Zapfino"]);
  });
});

describe("a typeface's two names", () => {
  it("are both found by the filter, with kana and width folded", () => {
    const hiragino = { label: "ヒラギノ明朝 ProN", keywords: ["Hiragino Mincho ProN"] };
    for (const typed of ["ヒラギノ", "ひらぎの", "hiragino", "ＨＩＲＡＧＩＮＯ", "明朝 pron"]) expect(matchesFilter(hiragino, typed)).toBe(true);
    expect(matchesFilter(hiragino, "游")).toBe(false);
  });

  it("show a curated family's Japanese name in the browser build, and any other family as itself", () => {
    const fonts = createBrowserFonts(() => 0);
    expect(fonts.labelOf("Hiragino Mincho ProN")).toBe("ヒラギノ明朝 ProN");
    expect(fonts.labelOf("Futura")).toBe("Futura");
  });
});
