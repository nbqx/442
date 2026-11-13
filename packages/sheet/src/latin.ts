import type { LatinSizing, TypeChoice } from "./appearance";
import { japaneseFamily, latinChain, quoted } from "./families";

/** Heights of H and x above the baseline, as fractions of the font size. */
export interface GlyphHeights {
  readonly cap: number;
  readonly x: number;
}

/** A European numeral, the characters stone sets as tate-chu-yoko in a Latin face. */
export type Figure = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

export function isFigure(char: string): char is Figure {
  return /^[0-9]$/.test(char);
}

/** Where a glyph's ink starts and ends along the baseline, measured from its origin, as fractions of the font size. */
export interface InkSpan {
  readonly left: number;
  readonly right: number;
}

/** The ink of a face's ten numerals. */
export type FigureInk = Readonly<Record<Figure, InkSpan>>;

export function figureInk(of: (figure: Figure) => InkSpan): FigureInk {
  return { "0": of("0"), "1": of("1"), "2": of("2"), "3": of("3"), "4": of("4"), "5": of("5"), "6": of("6"), "7": of("7"), "8": of("8"), "9": of("9") };
}

/**
 * What pairing needs to know about the faces on this machine. `families` is a CSS font-family list,
 * so a measurement lands on whichever face the browser would draw the Latin with.
 */
export interface FaceProbe {
  /** Whether one family name resolves to an installed face. */
  installed(family: string): boolean;
  heights(families: string): GlyphHeights;
  /** Ink per unit area of a fixed Latin sample set at sizePx. */
  density(families: string, sizePx: number): number;
  /** The ink of each numeral as the browser draws it in this list. */
  figures(families: string): FigureInk;
}

export type LatinClass = "serif" | "sans";

export const LATIN_CANDIDATES: Readonly<Record<LatinClass, readonly string[]>> = {
  serif: ["Baskerville", "Palatino", "Georgia", "Times New Roman", "Didot", "Hoefler Text", "Iowan Old Style", "Charter", "Noto Serif", "Liberation Serif", "DejaVu Serif"],
  sans: ["Helvetica Neue", "Avenir Next", "Optima", "Futura", "Gill Sans", "Arial", "Noto Sans", "Liberation Sans", "DejaVu Sans"],
};

const CLASS_BY_NAME: readonly (readonly [RegExp, LatinClass])[] = [
  [/mincho|明朝|serif|song|宋/i, "serif"],
  [/gothic|ゴシック|sans|kaku|角|maru|丸|osaka/i, "sans"],
];

/** Read from the family name alone. A name of neither class keeps its own Latin. */
export function latinClassOf(family: string): LatinClass | null {
  return CLASS_BY_NAME.find(([pattern]) => pattern.test(family))?.[1] ?? null;
}

/**
 * auto: paired for the Japanese typeface. chosen: the family the user picked. missing: the user
 * picked a family this machine lacks, so the pairing stands in.
 */
export type LatinSource = "auto" | "chosen" | "missing";

/** The Latin face in effect. Derived from the fonts on this machine, never persisted. */
export interface LatinPairing {
  /** null: the Latin is set in the Japanese typeface's own Latin glyphs. */
  readonly family: string | null;
  /** The mean of the cap and x height ratios, own Latin over family, clamped to MATCH_RANGE. 1 when family is null. */
  readonly match: number;
  readonly source: LatinSource;
  /** The ink of the numerals in the Latin chain the sheet draws with. null: tate-chu-yoko digits are set by their advances. */
  readonly figures: FigureInk | null;
}

export const OWN_LATIN: LatinPairing = { family: null, match: 1, source: "auto", figures: null };

export const MATCH_RANGE = { min: 0.7, max: 1.3 } as const;
/** 控えめ: about what stone's 0.95 for Helvetica Neue against Hiragino Sans gives. */
const MODEST = 0.9;
/** Large enough that a density is a property of the face, not of pixel rounding. */
const DENSITY_SIZE_PX = 72;

export function latinScale(pairing: LatinPairing, sizing: LatinSizing): number {
  return sizing === "modest" ? pairing.match * MODEST : pairing.match;
}

function heightMatch(own: GlyphHeights, other: GlyphHeights): number {
  if (!(other.cap > 0 && other.x > 0)) return 1;
  const mean = (own.cap / other.cap + own.x / other.x) / 2;
  return Math.min(MATCH_RANGE.max, Math.max(MATCH_RANGE.min, mean));
}

export interface ScoredCandidate {
  readonly family: string;
  readonly match: number;
  readonly density: number;
}

/** The automatic choice and the measurements behind it. */
export interface AutoPairing {
  readonly family: string | null;
  readonly match: number;
  /** Ink density of the Japanese typeface's own Latin. null when nothing was measured. */
  readonly target: number | null;
  /** Installed candidates of the class, nearest density first. */
  readonly candidates: readonly ScoredCandidate[];
}

function ownLatin(type: TypeChoice): string {
  return japaneseFamily(type);
}

export function autoLatin(type: TypeChoice, probe: FaceProbe): AutoPairing {
  const kind = type.japanese === null ? null : latinClassOf(type.japanese);
  const installed = kind === null ? [] : LATIN_CANDIDATES[kind].filter((f) => probe.installed(f));
  if (installed.length === 0) return { family: null, match: 1, target: null, candidates: [] };
  const own = ownLatin(type);
  const ownHeights = probe.heights(own);
  const target = probe.density(own, DENSITY_SIZE_PX);
  const candidates = installed
    .map((family) => {
      const match = heightMatch(ownHeights, probe.heights(quoted(family)));
      return { family, match, density: probe.density(quoted(family), DENSITY_SIZE_PX * match) };
    })
    .sort((p, q) => Math.abs(p.density - target) - Math.abs(q.density - target));
  const best = candidates[0];
  return { family: best?.family ?? null, match: best?.match ?? 1, target, candidates };
}

export function pairLatin(type: TypeChoice, probe: FaceProbe): LatinPairing {
  if (type.latin.kind === "family" && probe.installed(type.latin.family)) {
    const match = heightMatch(probe.heights(ownLatin(type)), probe.heights(quoted(type.latin.family)));
    const family = type.latin.family;
    return { family, match, source: "chosen", figures: probe.figures(latinChain(type, family)) };
  }
  const auto = autoLatin(type, probe);
  const source = type.latin.kind === "family" ? "missing" : "auto";
  return { family: auto.family, match: auto.match, source, figures: probe.figures(latinChain(type, auto.family)) };
}

/** Pairings for one machine. A font epoch other than the last one asked for drops every entry, since faces may have loaded since. */
export interface LatinPairs {
  get(type: TypeChoice, fontEpoch: number): LatinPairing;
}

export function latinPairs(probe: FaceProbe): LatinPairs {
  let epoch: number | null = null;
  const cache = new Map<string, LatinPairing>();
  return {
    get(type, fontEpoch) {
      if (fontEpoch !== epoch) {
        cache.clear();
        epoch = fontEpoch;
      }
      const key = JSON.stringify([type.japanese, type.fallback, type.latin]);
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const pairing = pairLatin(type, probe);
      cache.set(key, pairing);
      return pairing;
    },
  };
}
