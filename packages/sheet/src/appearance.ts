import type { Direction } from "@non-standardworld/stone-engine.js";

/** The kind of face a type choice falls back to when its family is missing or lacks a glyph. */
export type FontClass = "serif" | "sans-serif";

/**
 * auto: the core pairs a Latin face with the Japanese typeface. family: the user's pick, which the
 * pairing replaces on a machine that lacks it.
 */
export type LatinChoice = { readonly kind: "auto" } | { readonly kind: "family"; readonly family: string };

/**
 * Family names only. The core appends the fallback chain for `fallback`: stone's Gothic chain for
 * sans-serif, a Mincho chain for serif. null family means that chain alone. Emoji always uses the
 * system emoji font.
 */
export interface TypeChoice {
  readonly japanese: string | null;
  readonly fallback: FontClass;
  readonly latin: LatinChoice;
}

export const LATIN_SIZINGS = ["modest", "match"] as const;
/** match: Latin capital and x heights equal the Japanese typeface's own Latin. modest: one tenth smaller than that. */
export type LatinSizing = (typeof LATIN_SIZINGS)[number];

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];

export const ALIGNS = ["justify", "start", "center", "end"] as const;
/** Applies to every line of the document. In tbRl start is the top of the column and end is the bottom. */
export type Align = (typeof ALIGNS)[number];

export const PUNCTUATIONS = ["contextual", "full", "half"] as const;
/** How wide a punctuation mark is set: by its neighbours (stone's squeezing), always one em, or always half. */
export type Punctuation = (typeof PUNCTUATIONS)[number];

export const WAOU_GAPS = ["none", "eighth", "quarter"] as const;
/** 和欧間: the fixed space between a kana or kanji and an adjacent Western character, none, an eighth or a quarter of the effective size. */
export type WaouGap = (typeof WAOU_GAPS)[number];

export interface Appearance {
  readonly direction: Direction;
  readonly type: TypeChoice;
  /** em in px. */
  readonly size: number;
  /** From the start of one line (lrTb) or column (tbRl) to the start of the next, in em. stone's lineHeightScale. */
  readonly linePitch: number;
  readonly align: Align;
  /** Line-start and line-end prohibition rules. */
  readonly kinsoku: boolean;
  readonly punctuation: Punctuation;
  /** Cap on line length in lrTb, in em. null fills the window between the margins. */
  readonly maxInlineEm: number | null;
  /** Cap on column length in tbRl, in em. null fills the window between the margins. */
  readonly maxColumnEm: number | null;
  /**
   * When the capped line does not fit the window: true keeps its characters and sets the type
   * smaller, down to MIN_EFFECTIVE_SIZE; false keeps the size and puts fewer characters on a line.
   */
  readonly preferLineLength: boolean;
  readonly latinSizing: LatinSizing;
  readonly waou: WaouGap;
}

/** The smallest size preferLineLength shrinks the type to. Below it the line gets fewer characters. */
export const MIN_EFFECTIVE_SIZE = 9;

export const SIZE_STEPS: readonly number[] = [12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40];

export const DEFAULT_APPEARANCE: Appearance = {
  direction: "lrTb",
  type: { japanese: null, fallback: "sans-serif", latin: { kind: "auto" } },
  size: 18,
  linePitch: 1.9,
  align: "justify",
  kinsoku: true,
  punctuation: "contextual",
  maxInlineEm: 40,
  maxColumnEm: 30,
  preferLineLength: false,
  latinSizing: "modest",
  waou: "quarter",
};
