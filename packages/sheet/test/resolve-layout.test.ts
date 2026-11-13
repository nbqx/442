import { describe, expect, test } from "vitest";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/appearance";
import { resolveLayout } from "../src/resolve-layout";

const WIDE = { width: 2000, height: 2000 };

const plainLrTb: Appearance = { ...DEFAULT_APPEARANCE, direction: "lrTb" };
const plainTbRl: Appearance = { ...plainLrTb, direction: "tbRl" };

const hash = (a: Appearance, viewport = WIDE, fontEpoch = 0): string => resolveLayout(a, viewport, fontEpoch).hash;

describe("the layout hash", () => {
  test.each<[string, Appearance, Appearance]>([
    ["direction", plainLrTb, plainTbRl],
    ["line cap", plainLrTb, { ...plainLrTb, maxInlineEm: 39 }],
    ["column cap", plainTbRl, { ...plainTbRl, maxColumnEm: 29 }],
    ["Japanese family", plainLrTb, { ...plainLrTb, type: { ...plainLrTb.type, japanese: "Hiragino Mincho ProN" } }],
    ["Latin family", plainLrTb, { ...plainLrTb, type: { japanese: null, latin: { kind: "family", family: "Georgia" } } }],
    ["size", plainLrTb, { ...plainLrTb, size: 20 }],
    ["alignment", plainLrTb, { ...plainLrTb, align: "center" }],
    ["alignment in tbRl", plainTbRl, { ...plainTbRl, align: "end" }],
    ["line gap", plainLrTb, { ...plainLrTb, lineGap: 1 }],
  ])("changes with %s", (_field, before, after) => {
    expect(hash(after)).not.toBe(hash(before));
  });

  test("changes when the viewport changes the line length", () => {
    expect(hash(plainLrTb, { width: 400, height: 2000 })).not.toBe(hash(plainLrTb, { width: 440, height: 2000 }));
    expect(hash(plainTbRl, { width: 2000, height: 400 })).not.toBe(hash(plainTbRl, { width: 2000, height: 440 }));
  });

  test("changes with the font epoch", () => {
    expect(hash(plainLrTb, WIDE, 1)).not.toBe(hash(plainLrTb, WIDE, 0));
  });

  test("is equal for equal inputs built separately", () => {
    expect(hash({ ...plainLrTb, type: { ...plainLrTb.type } })).toBe(hash(plainLrTb));
  });

  test("survives a resize that leaves every line where it was", () => {
    const base = hash(plainLrTb, { width: 400, height: 600 });
    expect(hash(plainLrTb, { width: 400, height: 900 })).toBe(base);
    expect(hash(plainLrTb, { width: 403, height: 600 })).toBe(base);
  });
});

describe("the line", () => {
  test("the line is a whole number of em inside the margins", () => {
    const { key, margin, em } = resolveLayout({ ...plainLrTb, size: 18 }, { width: 400, height: 2000 }, 0);
    expect(margin).toBe(36);
    expect(em).toBe(18);
    expect(key.lineLength).toBe(18 * 18);
  });

  test("the line is capped by the appearance", () => {
    expect(resolveLayout({ ...plainLrTb, size: 18 }, WIDE, 0).key.lineLength).toBe(40 * 18);
    expect(resolveLayout({ ...plainTbRl, size: 18 }, WIDE, 0).key.lineLength).toBe(30 * 18);
  });

  test("the column length follows the viewport height in tbRl", () => {
    expect(resolveLayout({ ...plainTbRl, size: 18 }, { width: 2000, height: 400 }, 0).key.lineLength).toBe(18 * 18);
  });

  test("the line pitch is the em plus the gap", () => {
    expect(resolveLayout({ ...plainLrTb, size: 20, lineGap: 0.5 }, WIDE, 0).linePitch).toBe(30);
  });
});

describe("alignment", () => {
  test.each([
    ["justify", "justify"],
    ["start", "leading"],
    ["center", "center"],
    ["end", "trailing"],
  ] as const)("%s is stone's %s", (align, textAlign) => {
    expect(resolveLayout({ ...plainLrTb, align }, WIDE, 0).key.options.textAlign).toBe(textAlign);
    expect(resolveLayout({ ...plainTbRl, align }, WIDE, 0).key.options.textAlign).toBe(textAlign);
  });

  test("kinsoku and stone's punctuation squeezing stay on under every alignment", () => {
    for (const align of ["justify", "start", "center", "end"] as const) {
      const { options } = resolveLayout({ ...plainLrTb, align }, WIDE, 0).key;
      expect(options).toMatchObject({ kinsoku: true, punctuationMode: "stone" });
    }
  });
});
