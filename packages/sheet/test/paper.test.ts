import { describe, expect, test } from "vitest";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/appearance";
import { resolveLayout } from "../src/paper";
import { GENKO, PLAIN } from "./fixtures";

const WIDE = { width: 2000, height: 2000 };

const plainLrTb: Appearance = { ...DEFAULT_APPEARANCE, direction: "lrTb", paper: PLAIN };
const plainTbRl: Appearance = { ...plainLrTb, direction: "tbRl" };
const genko: Appearance = { ...plainLrTb, paper: GENKO };

const hash = (a: Appearance, viewport = WIDE, fontEpoch = 0): string => resolveLayout(a, viewport, fontEpoch).hash;

describe("the layout hash", () => {
  test.each<[string, Appearance, Appearance]>([
    ["direction", plainLrTb, plainTbRl],
    ["paper kind", plainLrTb, genko],
    ["plain line cap", plainLrTb, { ...plainLrTb, paper: { ...PLAIN, maxInlineEm: 39 } }],
    ["plain column cap", plainTbRl, { ...plainTbRl, paper: { ...PLAIN, maxColumnEm: 29 } }],
    ["genkō cells per line", genko, { ...genko, paper: { ...GENKO, cellsPerLine: 24 } }],
    ["genkō lines per sheet", genko, { ...genko, paper: { ...GENKO, linesPerSheet: 10 } }],
    ["Japanese family", plainLrTb, { ...plainLrTb, type: { ...plainLrTb.type, japanese: "Hiragino Mincho ProN" } }],
    ["Latin family", plainLrTb, { ...plainLrTb, type: { japanese: null, latin: { kind: "family", family: "Georgia" } } }],
    ["size", plainLrTb, { ...plainLrTb, size: 20 }],
    ["size on genkō", genko, { ...genko, size: 20 }],
    ["line gap", plainLrTb, { ...plainLrTb, lineGap: 1 }],
    ["line gap on genkō", genko, { ...genko, lineGap: 1 }],
  ])("changes with %s", (_field, before, after) => {
    expect(hash(after)).not.toBe(hash(before));
  });

  test("changes when the viewport changes the line length", () => {
    expect(hash(plainLrTb, { width: 400, height: 2000 })).not.toBe(hash(plainLrTb, { width: 440, height: 2000 }));
    expect(hash(plainTbRl, { width: 2000, height: 400 })).not.toBe(hash(plainTbRl, { width: 2000, height: 440 }));
    expect(hash(genko, { width: 300, height: 2000 })).not.toBe(hash(genko, { width: 340, height: 2000 }));
  });

  test("changes with the font epoch", () => {
    expect(hash(plainLrTb, WIDE, 1)).not.toBe(hash(plainLrTb, WIDE, 0));
  });

  test("is equal for equal inputs built separately", () => {
    expect(hash({ ...plainLrTb, paper: { ...PLAIN } })).toBe(hash(plainLrTb));
  });

  test("survives a resize that leaves every line where it was", () => {
    const base = hash(plainLrTb, { width: 400, height: 600 });
    expect(hash(plainLrTb, { width: 400, height: 900 })).toBe(base);
    expect(hash(plainLrTb, { width: 403, height: 600 })).toBe(base);
  });
});

describe("plain paper", () => {
  test("the line is a whole number of em inside the margins", () => {
    const { key, margin, em } = resolveLayout({ ...plainLrTb, size: 18 }, { width: 400, height: 2000 }, 0);
    expect(margin).toBe(36);
    expect(em).toBe(18);
    expect(key.lineLength).toBe(18 * 18);
  });

  test("the line is capped by the paper", () => {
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

describe("genkō paper", () => {
  test("the cell is the chosen size when the format fits", () => {
    const { grid, em, linePitch } = resolveLayout({ ...genko, size: 20, lineGap: 0.5 }, WIDE, 0);
    expect(grid).toMatchObject({ pitch: 20, shrunk: false, cellsPerLine: 20, linesPerSheet: 20, linePitch: 30 });
    expect(em).toBe(20);
    expect(linePitch).toBe(30);
  });

  test("the cells shrink in a small window and the format keeps its cell count", () => {
    const { grid, key } = resolveLayout({ ...genko, size: 20 }, { width: 380, height: 2000 }, 0);
    expect(grid).toMatchObject({ pitch: 15, shrunk: true, cellsPerLine: 20 });
    expect(Math.floor(key.lineLength / 15)).toBe(20);
  });

  test("the column of cells follows the viewport height in tbRl", () => {
    const { grid } = resolveLayout({ ...genko, direction: "tbRl", size: 20 }, { width: 2000, height: 380 }, 0);
    expect(grid).toMatchObject({ pitch: 15, shrunk: true });
  });
});
