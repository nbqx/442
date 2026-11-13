import { describe, expect, test } from "vitest";
import type { TypeChoice } from "../src/appearance";
import { autoLatin, figureInk, latinClassOf, latinPairs, latinScale, pairLatin, type FaceProbe, type FigureInk, type GlyphHeights } from "../src/latin";

interface FakeFace {
  readonly heights: GlyphHeights;
  readonly density: number;
  readonly figures?: FigureInk;
}

/** Numerals whose ink fills their advance, for a face whose figures a test does not look at. */
const PLAIN_FIGURES = figureInk(() => ({ left: 0, right: 0.5 }));
const PALATINO_FIGURES = figureInk((figure) => (figure === "1" ? { left: 0.15, right: 0.35 } : { left: 0.05, right: 0.45 }));

/** Faces by family name. A CSS list is measured in its first family, as a browser would for a face that has Latin. */
function fakeProbe(faces: Readonly<Record<string, FakeFace>>): FaceProbe & { calls: number } {
  const lead = (families: string): string => /^"([^"]+)"/.exec(families)?.[1] ?? families;
  const face = (families: string): FakeFace => {
    const found = faces[lead(families)];
    if (found === undefined) throw new Error(`measured a face the fake does not have: ${families}`);
    return found;
  };
  const probe = {
    calls: 0,
    installed(family: string) {
      probe.calls++;
      return family in faces;
    },
    heights(families: string) {
      probe.calls++;
      return face(families).heights;
    },
    density(families: string) {
      probe.calls++;
      return face(families).density;
    },
    figures(families: string) {
      probe.calls++;
      return faces[lead(families)]?.figures ?? PLAIN_FIGURES;
    },
  };
  return probe;
}

const H = (cap: number, x: number): GlyphHeights => ({ cap, x });
const MINCHO: TypeChoice = { japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } };
const GOTHIC: TypeChoice = { japanese: "Hiragino Sans", fallback: "sans-serif", latin: { kind: "auto" } };

const MACHINE = {
  "Hiragino Mincho ProN": { heights: H(0.7, 0.5), density: 0.1 },
  "Hiragino Sans": { heights: H(0.72, 0.54), density: 0.16 },
  Klee: { heights: H(0.7, 0.5), density: 0.1 },
  Palatino: { heights: H(0.7, 0.5), density: 0.105, figures: PALATINO_FIGURES },
  Georgia: { heights: H(0.7, 0.5), density: 0.13 },
  Baskerville: { heights: H(0.7, 0.5), density: 0.08 },
  "Helvetica Neue": { heights: H(0.72, 0.54), density: 0.15 },
  Futura: { heights: H(0.72, 0.54), density: 0.2 },
};

describe("the class read from a Japanese family name", () => {
  test.each([
    ["Hiragino Mincho ProN", "serif"],
    ["ヒラギノ明朝 ProN", "serif"],
    ["Noto Serif CJK JP", "serif"],
    ["Songti SC", "serif"],
    ["宋体", "serif"],
    ["Hiragino Sans", "sans"],
    ["游ゴシック", "sans"],
    ["Hiragino Kaku Gothic ProN", "sans"],
    ["ヒラギノ角ゴシック", "sans"],
    ["Hiragino Maru Gothic ProN", "sans"],
    ["筑紫A丸ゴシック", "sans"],
    ["Osaka", "sans"],
    ["Klee", null],
    ["YuKyokasho", null],
  ])("%s is %s", (family, kind) => {
    expect(latinClassOf(family)).toBe(kind);
  });
});

describe("the automatic Latin face", () => {
  test("is the installed candidate of the class whose ink density is nearest the Japanese typeface's own Latin", () => {
    expect(pairLatin(MINCHO, fakeProbe(MACHINE))).toEqual({ family: "Palatino", match: 1, source: "auto", figures: PALATINO_FIGURES });
    expect(pairLatin(GOTHIC, fakeProbe(MACHINE))).toEqual({ family: "Helvetica Neue", match: 1, source: "auto", figures: PLAIN_FIGURES });
  });

  test("ranks every installed candidate and no candidate of the other class", () => {
    const auto = autoLatin(MINCHO, fakeProbe(MACHINE));
    expect(auto.target).toBe(0.1);
    expect(auto.candidates.map((c) => c.family)).toEqual(["Palatino", "Baskerville", "Georgia"]);
  });

  test("is the Japanese typeface's own Latin when no candidate of its class is installed", () => {
    const probe = fakeProbe({ "Hiragino Mincho ProN": MACHINE["Hiragino Mincho ProN"], Futura: MACHINE.Futura });
    expect(pairLatin(MINCHO, probe)).toEqual({ family: null, match: 1, source: "auto", figures: PLAIN_FIGURES });
  });

  test("is the Japanese typeface's own Latin, with only its numerals measured, when its name is of neither class", () => {
    const probe = fakeProbe(MACHINE);
    expect(pairLatin({ ...MINCHO, japanese: "Klee" }, probe)).toEqual({ family: null, match: 1, source: "auto", figures: PLAIN_FIGURES });
    expect(pairLatin({ ...MINCHO, japanese: null }, probe)).toEqual({ family: null, match: 1, source: "auto", figures: PLAIN_FIGURES });
    expect(probe.calls).toBe(2);
  });
});

describe("a Latin family the user chose", () => {
  test("is used when installed, height-matched against the Japanese typeface", () => {
    const probe = fakeProbe({ ...MACHINE, Georgia: { heights: H(0.6, 0.45), density: 0.13 } });
    const pairing = pairLatin({ ...MINCHO, latin: { kind: "family", family: "Georgia" } }, probe);
    expect(pairing.family).toBe("Georgia");
    expect(pairing.source).toBe("chosen");
    expect(pairing.match).toBeCloseTo((0.7 / 0.6 + 0.5 / 0.45) / 2, 9);
  });

  test("falls back to the automatic face when it is not installed, and says so", () => {
    expect(pairLatin({ ...MINCHO, latin: { kind: "family", family: "Not Here" } }, fakeProbe(MACHINE))).toEqual({ family: "Palatino", match: 1, source: "missing", figures: PALATINO_FIGURES });
  });
});

describe("the Latin scale", () => {
  const withPalatino = (heights: GlyphHeights): FaceProbe => fakeProbe({ ...MACHINE, Palatino: { heights, density: 0.1 } });

  test("match is the mean of the cap and x height ratios, own Latin over the paired face", () => {
    const pairing = pairLatin(MINCHO, withPalatino(H(0.6, 0.45)));
    expect(latinScale(pairing, "match")).toBeCloseTo((0.7 / 0.6 + 0.5 / 0.45) / 2, 9);
  });

  test("modest is nine tenths of match", () => {
    const pairing = pairLatin(MINCHO, withPalatino(H(0.6, 0.45)));
    expect(latinScale(pairing, "modest")).toBeCloseTo(latinScale(pairing, "match") * 0.9, 9);
  });

  test("the height match is clamped to 0.7 and 1.3 before the policy applies", () => {
    expect(latinScale(pairLatin(MINCHO, withPalatino(H(0.35, 0.25))), "match")).toBe(1.3);
    expect(latinScale(pairLatin(MINCHO, withPalatino(H(0.35, 0.25))), "modest")).toBeCloseTo(1.17, 9);
    expect(latinScale(pairLatin(MINCHO, withPalatino(H(1.4, 1))), "match")).toBe(0.7);
  });

  test("the Japanese typeface's own Latin matches itself: 1, or 0.9 when modest", () => {
    const own = pairLatin({ ...MINCHO, japanese: "Klee" }, fakeProbe(MACHINE));
    expect(latinScale(own, "match")).toBe(1);
    expect(latinScale(own, "modest")).toBeCloseTo(0.9, 9);
  });
});

describe("the pairing cache", () => {
  test("measures a type once per font epoch", () => {
    const probe = fakeProbe(MACHINE);
    const pairs = latinPairs(probe);
    pairs.get(MINCHO, 0);
    const once = probe.calls;
    expect(once).toBeGreaterThan(0);
    pairs.get({ ...MINCHO }, 0);
    expect(probe.calls).toBe(once);
    pairs.get(MINCHO, 1);
    expect(probe.calls).toBe(2 * once);
  });

  test("keeps no result measured before the faces loaded once the font epoch moves", () => {
    const loaded: Record<string, FakeFace> = { "Hiragino Mincho ProN": MACHINE["Hiragino Mincho ProN"] };
    const probe = fakeProbe(loaded);
    const pairs = latinPairs(probe);
    expect(pairs.get(MINCHO, 0).family).toBeNull();
    loaded["Palatino"] = MACHINE.Palatino;
    expect(pairs.get(MINCHO, 0).family).toBeNull();
    expect(pairs.get(MINCHO, 1).family).toBe("Palatino");
  });

  test("keeps no numeral ink measured on a stand-in face once the font epoch moves", () => {
    const loaded: Record<string, FakeFace> = { ...MACHINE, Palatino: { ...MACHINE.Palatino, figures: undefined } };
    const pairs = latinPairs(fakeProbe(loaded));
    expect(pairs.get(MINCHO, 0).figures).toEqual(PLAIN_FIGURES);
    loaded["Palatino"] = MACHINE.Palatino;
    expect(pairs.get(MINCHO, 0).figures).toEqual(PLAIN_FIGURES);
    expect(pairs.get(MINCHO, 1).figures).toEqual(PALATINO_FIGURES);
  });

  test("measures numerals in the chain the sheet draws Latin with: the paired face, then the Japanese typeface", () => {
    const measured: string[] = [];
    const probe = fakeProbe(MACHINE);
    const recording: FaceProbe = { ...probe, figures: (families) => (measured.push(families), probe.figures(families)) };
    pairLatin(MINCHO, recording);
    expect(measured).toEqual(['"Palatino", "Hiragino Mincho ProN", "Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif']);
  });
});
