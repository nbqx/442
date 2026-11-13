import { FixedMeasurer, JAPANESE_DESCENT_RATIO, type FontMeasurer, type StoneOptions } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/appearance";
import { LayoutStore } from "../src/layout-store";
import type { LatinPairing } from "../src/latin";
import { resolveLayout, type ResolvedLayout } from "../src/resolve-layout";
import { typeset } from "../src/typeset";

/** Three Latin faces whose ascent and descent differ, as Palatino's, Georgia's and Helvetica's do. */
const FACE_METRICS: Readonly<Record<string, { readonly ascent: number; readonly descent: number }>> = {
  "Tall Serif": { ascent: 0.83, descent: 0.27 },
  "Low Serif": { ascent: 0.92, descent: 0.22 },
  "Plain Sans": { ascent: 0.95, descent: 0.21 },
};

const fixed = new FixedMeasurer();
/** Measures like FixedMeasurer, with the metrics of whichever test face leads the family list. */
const faces: FontMeasurer = {
  advance: (font, size, char) => fixed.advance(font, size, char),
  metrics(font, size) {
    const lead = /^"([^"]+)"/.exec(font.family)?.[1] ?? "";
    const face = FACE_METRICS[lead];
    return face === undefined ? fixed.metrics(font, size) : { ascent: face.ascent * size, descent: face.descent * size };
  },
};

const TEXT = "東京Tokyoで2024年にAPIを公開した。macOSとWindowsで動く。";

function resolve(direction: Appearance["direction"], family: string, latinSizing: Appearance["latinSizing"]): ResolvedLayout {
  const pairing: LatinPairing = { family, match: family === "Tall Serif" ? 1.12 : family === "Low Serif" ? 0.97 : 1.05, source: "chosen", figures: null };
  const a: Appearance = { ...DEFAULT_APPEARANCE, direction, size: 28, latinSizing, maxColumnEm: 12, maxInlineEm: 12 };
  return resolveLayout(a, { width: 2000, height: 2000 }, 0, pairing);
}

describe.each(["Tall Serif", "Low Serif", "Plain Sans"])("rotated Latin in %s", (family) => {
  test.each(["modest", "match"] as const)("its baseline is the Japanese body's Latin baseline, 0.12 em from the column's left edge, under %s", (latinSizing) => {
    const resolved = resolve("tbRl", family, latinSizing);
    const { ctx } = new LayoutStore(faces).place(TEXT, resolved).paragraphs[0].layout;
    const rotated = ctx.runs.filter((run) => ctx.isClockwise(run));
    expect(rotated.length).toBeGreaterThan(10);
    for (const run of rotated) expect(run.position.x - run.frame.x).toBeCloseTo(JAPANESE_DESCENT_RATIO * resolved.em, 6);
  });
});

test("the faces differ, so a baseline from each face's own descent would land in three places", () => {
  const descents = Object.values(FACE_METRICS).map((m) => m.descent);
  expect(new Set(descents).size).toBe(3);
  expect(descents.every((d) => Math.abs(d - JAPANESE_DESCENT_RATIO) > 0.05)).toBe(true);
});

describe.each(["Tall Serif", "Low Serif", "Plain Sans"])("horizontal writing in %s", (family) => {
  test.each(["modest", "match"] as const)("the Latin descent changes no glyph position or frame by any amount under %s", (latinSizing) => {
    const { key } = resolve("lrTb", family, latinSizing);
    const fonts = key.options.fonts ?? {};
    const latin = fonts.latin;
    if (latin === undefined) throw new Error("resolveLayout passes a Latin face to stone");
    expect(latin.descent).toBeDefined();
    const { descent: _ignored, ...measuredLatin } = latin;
    const measured: StoneOptions = { ...key.options, fonts: { ...fonts, latin: measuredLatin } };
    const ours = typeset(TEXT, key.options, faces, { width: key.lineLength }, key.waouEm, key.figures);
    const stone = typeset(TEXT, measured, faces, { width: key.lineLength }, key.waouEm, key.figures);
    expect(ours.lineCount).toBeGreaterThan(1);
    expect(ours.runs.map((r) => [r.position, r.frame, r.line])).toEqual(stone.runs.map((r) => [r.position, r.frame, r.line]));
  });
});
