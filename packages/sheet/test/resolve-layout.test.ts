import { describe, expect, test } from "vitest";
import { DEFAULT_APPEARANCE, MIN_EFFECTIVE_SIZE, type Appearance, type TypeChoice } from "../src/appearance";
import { OWN_LATIN, type LatinPairing } from "../src/latin";
import { japaneseFamily } from "../src/families";
import { resolveLayout } from "../src/resolve-layout";

const WIDE = { width: 2000, height: 2000 };

/** The size wins, so a narrow window puts fewer characters on a line. */
const plainLrTb: Appearance = { ...DEFAULT_APPEARANCE, direction: "lrTb", preferLineLength: false };
const plainTbRl: Appearance = { ...plainLrTb, direction: "tbRl" };

const hash = (a: Appearance, viewport = WIDE, fontEpoch = 0, latin: LatinPairing = OWN_LATIN): string => resolveLayout(a, viewport, fontEpoch, latin).hash;
const PALATINO: LatinPairing = { family: "Palatino", match: 1.1, source: "auto", figures: null };

describe("the layout hash", () => {
  test.each<[string, Appearance, Appearance]>([
    ["direction", plainLrTb, plainTbRl],
    ["line cap", plainLrTb, { ...plainLrTb, maxInlineEm: 39 }],
    ["column cap", plainTbRl, { ...plainTbRl, maxColumnEm: 29 }],
    ["Japanese family", plainLrTb, { ...plainLrTb, type: { ...plainLrTb.type, japanese: "Hiragino Mincho ProN" } }],
    ["Latin size policy", plainLrTb, { ...plainLrTb, latinSizing: "match" }],
    ["fallback class", plainLrTb, { ...plainLrTb, type: { ...plainLrTb.type, fallback: "serif" } }],
    ["size", plainLrTb, { ...plainLrTb, size: 20 }],
    ["alignment", plainLrTb, { ...plainLrTb, align: "center" }],
    ["alignment in tbRl", plainTbRl, { ...plainTbRl, align: "end" }],
    ["kinsoku", plainLrTb, { ...plainLrTb, kinsoku: false }],
    ["punctuation", plainLrTb, { ...plainLrTb, punctuation: "full" }],
    ["no line cap", plainLrTb, { ...plainLrTb, maxInlineEm: null }],
    ["line pitch", plainLrTb, { ...plainLrTb, linePitch: 2 }],
    ["preferring the line length", plainLrTb, { ...plainLrTb, preferLineLength: true }],
  ])("changes with %s", (_field, before, after) => {
    expect(hash(after)).not.toBe(hash(before));
  });

  test("changes when the viewport changes the line length", () => {
    expect(hash(plainLrTb, { width: 400, height: 2000 })).not.toBe(hash(plainLrTb, { width: 440, height: 2000 }));
    expect(hash(plainTbRl, { width: 2000, height: 400 })).not.toBe(hash(plainTbRl, { width: 2000, height: 440 }));
  });

  test.each<[string, LatinPairing]>([
    ["family", { ...PALATINO, family: "Georgia" }],
    ["height match", { ...PALATINO, match: 1.2 }],
    ["source, which the panel shows", { ...PALATINO, source: "missing" }],
  ])("changes with the paired Latin %s", (_field, other) => {
    expect(hash(plainLrTb, WIDE, 0, other)).not.toBe(hash(plainLrTb, WIDE, 0, PALATINO));
  });

  test("changes with the font epoch", () => {
    expect(hash(plainLrTb, WIDE, 1)).not.toBe(hash(plainLrTb, WIDE, 0));
  });

  test("is equal for equal inputs built separately", () => {
    expect(hash({ ...plainLrTb, type: { ...plainLrTb.type } })).toBe(hash(plainLrTb));
  });

  test("survives a resize that leaves every line where it was", () => {
    expect(hash(plainLrTb, WIDE)).toBe(hash(plainLrTb, { width: 2000, height: 900 }));
    const base = hash(plainLrTb, { width: 400, height: 600 });
    expect(hash(plainLrTb, { width: 400, height: 900 })).toBe(base);
    expect(hash(plainLrTb, { width: 403, height: 600 })).toBe(base);
  });
});

describe("the line", () => {
  test("the line is a whole number of em inside the margins", () => {
    const { key, margin, em } = resolveLayout({ ...plainLrTb, size: 18 }, { width: 400, height: 2000 }, 0, OWN_LATIN);
    expect(margin).toBe(36);
    expect(em).toBe(18);
    expect(key.lineLength).toBe(18 * 18);
  });

  test("the line is capped by the appearance", () => {
    expect(resolveLayout({ ...plainLrTb, size: 18 }, WIDE, 0, OWN_LATIN).key.lineLength).toBe(40 * 18);
    expect(resolveLayout({ ...plainTbRl, size: 18 }, WIDE, 0, OWN_LATIN).key.lineLength).toBe(30 * 18);
  });

  test("the column length follows the viewport height in tbRl", () => {
    expect(resolveLayout({ ...plainTbRl, size: 18 }, { width: 2000, height: 400 }, 0, OWN_LATIN).key.lineLength).toBe(18 * 18);
  });

  test("the line pitch is the em plus the gap", () => {
    expect(resolveLayout({ ...plainLrTb, size: 20, linePitch: 1.5 }, WIDE, 0, OWN_LATIN).linePitch).toBe(30);
  });
});

describe("alignment", () => {
  test.each([
    ["justify", "justify"],
    ["start", "leading"],
    ["center", "center"],
    ["end", "trailing"],
  ] as const)("%s is stone's %s", (align, textAlign) => {
    expect(resolveLayout({ ...plainLrTb, align }, WIDE, 0, OWN_LATIN).key.options.textAlign).toBe(textAlign);
    expect(resolveLayout({ ...plainTbRl, align }, WIDE, 0, OWN_LATIN).key.options.textAlign).toBe(textAlign);
  });

  test("kinsoku and contextual punctuation are the defaults under every alignment", () => {
    for (const align of ["justify", "start", "center", "end"] as const) {
      const { options } = resolveLayout({ ...plainLrTb, align }, WIDE, 0, OWN_LATIN).key;
      expect(options).toMatchObject({ kinsoku: true, punctuationMode: "stone" });
    }
  });
});

describe("kinsoku and punctuation settings", () => {
  test.each([
    ["contextual", "stone"],
    ["full", "whole"],
    ["half", "half"],
  ] as const)("%s punctuation is stone's %s", (punctuation, punctuationMode) => {
    expect(resolveLayout({ ...plainLrTb, punctuation }, WIDE, 0, OWN_LATIN).key.options.punctuationMode).toBe(punctuationMode);
  });

  test("kinsoku off reaches stone", () => {
    expect(resolveLayout({ ...plainLrTb, kinsoku: false }, WIDE, 0, OWN_LATIN).key.options.kinsoku).toBe(false);
  });

  test("word division stays on whatever the settings", () => {
    const { options } = resolveLayout({ ...plainLrTb, kinsoku: false, punctuation: "full" }, WIDE, 0, OWN_LATIN).key;
    expect(options.dividesByWords ?? true).toBe(true);
  });
});

describe("type", () => {
  const fonts = (type: Appearance["type"]) => resolveLayout({ ...plainLrTb, type }, WIDE, 0, OWN_LATIN).key.options.fonts;

  test("a serif choice names its family first and falls back through Mincho faces to the generic serif", () => {
    const families = fonts({ japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } });
    expect(families?.japanese?.family).toBe('"Hiragino Mincho ProN", "Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif');
    expect(families?.latin?.family).toBe(families?.japanese?.family);
  });

  test("a paired Latin family leads the Latin chain, then the Japanese family, then the fallback", () => {
    const { options } = resolveLayout({ ...plainLrTb, type: { japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } } }, WIDE, 0, PALATINO).key;
    expect(options.fonts?.latin?.family).toBe('"Palatino", "Hiragino Mincho ProN", "Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif');
    expect(options.fonts?.japanese?.family).toBe('"Hiragino Mincho ProN", "Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif');
  });

  test.each<[Appearance["latinSizing"], LatinPairing, number]>([
    ["match", PALATINO, 1.1],
    ["modest", PALATINO, 0.99],
    ["match", OWN_LATIN, 1],
    ["modest", OWN_LATIN, 0.9],
  ])("%s sets the Latin at the height match times the policy, as stone's fonts.latin.scale", (latinSizing, latin, scale) => {
    const r = resolveLayout({ ...plainLrTb, latinSizing }, WIDE, 0, latin);
    expect(r.key.options.fonts?.latin?.scale).toBeCloseTo(scale, 9);
    expect(r.latin.scale).toBeCloseTo(scale, 9);
    expect(r.key.options.fonts?.japanese?.scale ?? 1).toBe(1);
  });

  test("a sans-serif choice with no family is stone's own Gothic chain", () => {
    const families = fonts({ japanese: null, fallback: "sans-serif", latin: { kind: "auto" } });
    expect(families?.japanese?.family).toMatch(/^"Hiragino Sans", .*sans-serif$/);
    expect(families?.latin?.family).toMatch(/sans-serif$/);
  });
});

describe("line length", () => {
  test("a cap narrower than the window wins", () => {
    expect(resolveLayout({ ...plainLrTb, size: 10, maxInlineEm: 20 }, { width: 1000, height: 500 }, 0, OWN_LATIN).key.lineLength).toBe(200);
    expect(resolveLayout({ ...plainTbRl, size: 10, maxColumnEm: 20 }, { width: 1000, height: 500 }, 0, OWN_LATIN).key.lineLength).toBe(200);
  });

  test("a window narrower than the cap wins, floored to whole em", () => {
    expect(resolveLayout({ ...plainLrTb, size: 10, maxInlineEm: 40 }, { width: 295, height: 500 }, 0, OWN_LATIN).key.lineLength).toBe(250);
    expect(resolveLayout({ ...plainTbRl, size: 10, maxColumnEm: 30 }, { width: 500, height: 295 }, 0, OWN_LATIN).key.lineLength).toBe(250);
  });

  test("no cap fills the window between the margins", () => {
    expect(resolveLayout({ ...plainLrTb, size: 10, maxInlineEm: null }, { width: 1000, height: 500 }, 0, OWN_LATIN).key.lineLength).toBe(960);
    expect(resolveLayout({ ...plainTbRl, size: 10, maxColumnEm: null }, { width: 1000, height: 500 }, 0, OWN_LATIN).key.lineLength).toBe(460);
  });

  test("the line is at least one em in a window smaller than the margins", () => {
    expect(resolveLayout({ ...plainLrTb, size: 10 }, { width: 5, height: 5 }, 0, OWN_LATIN).key.lineLength).toBe(10);
  });
});

describe("preferring the line length", () => {
  const prefer = { ...plainLrTb, preferLineLength: true };
  const preferTbRl = { ...plainTbRl, preferLineLength: true };
  // 30 characters and two 2 em margins at 18 px.
  const fitsThirty = 34 * 18;

  test("a 40-character line in a window that fits 30 at 18 px shrinks the size so that 40 fit", () => {
    const r = resolveLayout({ ...prefer, size: 18, maxInlineEm: 40 }, { width: fitsThirty, height: 900 }, 0, OWN_LATIN);
    expect(r.em).toBeCloseTo(fitsThirty / 44, 9);
    expect(r.chars).toBe(40);
    expect(r.key.lineLength).toBeCloseTo(40 * r.em, 9);
    expect(r.margin).toBeCloseTo(2 * r.em, 9);
    expect(r.reduced).toEqual({ size: true, chars: false });
  });

  test("in tbRl the column shrinks the size against the window height", () => {
    const r = resolveLayout({ ...preferTbRl, size: 18, maxColumnEm: 40 }, { width: 2000, height: fitsThirty }, 0, OWN_LATIN);
    expect(r.em).toBeCloseTo(fitsThirty / 44, 9);
    expect(r.chars).toBe(40);
    expect(r.reduced).toEqual({ size: true, chars: false });
  });

  test("the size never goes below 9 px; below that the line gets fewer characters", () => {
    const r = resolveLayout({ ...prefer, size: 18, maxInlineEm: 100 }, { width: 400, height: 900 }, 0, OWN_LATIN);
    expect(r.em).toBe(MIN_EFFECTIVE_SIZE);
    expect(r.chars).toBe(Math.floor(400 / MIN_EFFECTIVE_SIZE - 4));
    expect(r.reduced).toEqual({ size: true, chars: true });
  });

  test("a line that fits keeps the chosen size", () => {
    const r = resolveLayout({ ...prefer, size: 18, maxInlineEm: 40 }, WIDE, 0, OWN_LATIN);
    expect(r).toMatchObject({ em: 18, chars: 40, reduced: { size: false, chars: false } });
  });

  test("no cap never shrinks", () => {
    for (const a of [{ ...prefer, maxInlineEm: null }, { ...preferTbRl, maxColumnEm: null }]) {
      const r = resolveLayout({ ...a, size: 18 }, { width: 300, height: 300 }, 0, OWN_LATIN);
      expect(r.em).toBe(18);
      expect(r.reduced).toEqual({ size: false, chars: false });
    }
  });

  test.each([
    ["lrTb", { width: fitsThirty, height: 900 }],
    ["tbRl", { width: 2000, height: fitsThirty }],
  ] as const)("with the size preferred in %s, the size stays and the line gets 30 characters", (direction, viewport) => {
    const r = resolveLayout({ ...plainLrTb, direction, size: 18, maxInlineEm: 40, maxColumnEm: 40 }, viewport, 0, OWN_LATIN);
    expect(r).toMatchObject({ em: 18, chars: 30, reduced: { size: false, chars: true } });
  });
});

test("japaneseFamily is the Japanese family list stone is given, so another surface can set its text in the sheet's typeface", () => {
  const types: readonly TypeChoice[] = [
    DEFAULT_APPEARANCE.type,
    { japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } },
    { japanese: null, fallback: "serif", latin: { kind: "auto" } },
  ];
  for (const type of types) {
    const r = resolveLayout({ ...DEFAULT_APPEARANCE, type }, { width: 800, height: 800 }, 0, OWN_LATIN);
    expect(r.key.options.fonts?.japanese?.family).toBe(japaneseFamily(type));
  }
});
