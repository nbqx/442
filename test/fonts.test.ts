import { describe, expect, it } from "vitest";
import { dedupeFamilies, probeFamily } from "../src/host/fonts";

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

describe("dedupeFamilies", () => {
  it("drops dot-prefixed and empty names and duplicates", () => {
    expect(dedupeFamilies([".SF NS", "A", "", "A", "B"]).map((f) => f.family)).toEqual(["A", "B"]);
  });
});
