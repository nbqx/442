import { FixedMeasurer, type Direction } from "@non-standardworld/stone-engine.js";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/appearance";
export { ALIGNS, DIRECTIONS } from "../src/appearance";
import { LayoutStore, type DocLayout } from "../src/layout-store";
import { OWN_LATIN, figureInk, type FigureInk, type LatinPairing } from "../src/latin";
import { resolveLayout, type ResolvedLayout } from "../src/resolve-layout";


/** Every setting that changes how a line is composed, one at a time away from the defaults. */
export const COMPOSITIONS: readonly (readonly [string, Partial<Appearance>])[] = [
  ["the defaults", {}],
  ["aligned start", { align: "start" }],
  ["aligned center", { align: "center" }],
  ["aligned end", { align: "end" }],
  ["full-width punctuation", { punctuation: "full" }],
  ["half-width punctuation", { punctuation: "half" }],
  ["kinsoku off", { kinsoku: false }],
];

/**
 * Tabular figures, as Palatino's and Helvetica's are: every numeral advances 0.55 em under
 * FixedMeasurer, and the ink sits in it with side bearings that differ by numeral. The narrow 1 has
 * wide bearings on both sides, 7 leans right, 2 and 0 nearly fill the advance.
 */
export const TABULAR_INK: FigureInk = figureInk((figure) => {
  switch (figure) {
    case "1":
      return { left: 0.17, right: 0.36 };
    case "7":
      return { left: 0.1, right: 0.5 };
    case "2":
      return { left: 0.04, right: 0.5 };
    default:
      return { left: 0.05, right: 0.49 };
  }
});

/** A Latin face set larger and one set smaller than the Japanese, through stone's fonts.latin.scale, with tate-chu-yoko set by ink. */
export const LATIN_SCALES: readonly (readonly [string, Partial<Appearance>, LatinPairing])[] = [
  ["Latin scaled up to 1.3", { latinSizing: "match" }, { family: "Test Serif", match: 1.3, source: "auto", figures: TABULAR_INK }],
  ["Latin scaled down to 0.63", { latinSizing: "modest" }, { family: "Test Sans", match: 0.7, source: "chosen", figures: TABULAR_INK }],
];

export const real = new FixedMeasurer();

/** 10 px em with a 1.5 em line pitch, so line boxes are 15 px apart. The size wins over the line cap, so the line is what the viewport leaves. */
export function appearance(direction: Direction, overrides: Partial<Appearance> = {}): Appearance {
  return { ...DEFAULT_APPEARANCE, direction, size: 10, linePitch: 1.5, preferLineLength: false, ...overrides };
}

/** The viewport leaves 12 em per line. */
export function resolve(direction: Direction, overrides: Partial<Appearance> = {}, latin: LatinPairing = OWN_LATIN): ResolvedLayout {
  return resolveLayout(appearance(direction, overrides), { width: 160, height: 160 }, 0, latin);
}

export function place(text: string, direction: Direction, overrides: Partial<Appearance> = {}, latin: LatinPairing = OWN_LATIN): DocLayout {
  return new LayoutStore(real).place(text, resolve(direction, overrides, latin));
}
