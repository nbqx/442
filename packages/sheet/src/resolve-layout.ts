import {
  DEFAULT_FONTS,
  type Direction,
  type PunctuationMode,
  type StoneOptions,
  type TextAlign,
} from "@non-standardworld/stone-engine.js";
import type { Align, Appearance, FontClass, Punctuation, TypeChoice } from "./appearance";

/** Blank band on each side of the line, in em of Appearance.size. */
export const MARGIN_EM = 2;

/** Everything a paragraph layout depends on besides its text. */
export interface LayoutKey {
  readonly direction: Direction;
  /** Line length in px: the width in lrTb, the column height in tbRl. */
  readonly lineLength: number;
  readonly options: StoneOptions;
  readonly fontEpoch: number;
}

/** The inline position a character-less line gives its caret: where the first character would go. */
export function emptyLineInline(a: Pick<Appearance, "align">, lineLength: number): number {
  return EMPTY_LINE_ANCHOR[a.align] * lineLength;
}

export interface ResolvedLayout {
  readonly key: LayoutKey;
  /** Size of a line box along the block axis, in px. */
  readonly em: number;
  /** Inline position of the caret on a line with no character, in px. */
  readonly emptyInline: number;
  /** Distance between consecutive line boxes, in px. */
  readonly linePitch: number;
  /** The band resolveLayout kept free on each side of the line, in px. */
  readonly margin: number;
  /** Equal for two resolutions exactly when every field above is equal. */
  readonly hash: string;
}

const TEXT_ALIGN: Readonly<Record<Align, TextAlign>> = {
  justify: "justify",
  start: "leading",
  center: "center",
  end: "trailing",
};

const PUNCTUATION_MODE: Readonly<Record<Punctuation, PunctuationMode>> = {
  contextual: "stone",
  full: "whole",
  half: "half",
};

/** Where a line with no character puts its caret, as a fraction of the line length. */
const EMPTY_LINE_ANCHOR: Readonly<Record<Align, number>> = { justify: 0, start: 0, center: 0.5, end: 1 };

function quoted(family: string): string {
  return `"${family.replace(/["\\]/g, "\\$&")}"`;
}

/** Mincho faces that ship with Linux, Windows and Office, then the generic serif. */
const MINCHO_CHAIN = '"Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif';

const FALLBACK: Readonly<Record<FontClass, { readonly japanese: string; readonly latin: string }>> = {
  "sans-serif": { japanese: DEFAULT_FONTS.japanese.family, latin: DEFAULT_FONTS.latin.family },
  serif: { japanese: MINCHO_CHAIN, latin: MINCHO_CHAIN },
};

function chain(lead: string | null, fallback: string): string {
  return lead === null ? fallback : `${quoted(lead)}, ${fallback}`;
}

function fontsOf(type: TypeChoice): NonNullable<StoneOptions["fonts"]> {
  const fallback = FALLBACK[type.fallback];
  const latinLead = type.latin.kind === "family" ? type.latin.family : type.japanese;
  return {
    japanese: { family: chain(type.japanese, fallback.japanese) },
    latin: { family: chain(latinLead, fallback.latin) },
  };
}

/** The one derivation of stone's options. It trusts the Appearance: the app validates settings where they enter. */
export function resolveLayout(
  a: Appearance,
  viewport: { readonly width: number; readonly height: number },
  fontEpoch: number,
): ResolvedLayout {
  const em = a.size;
  const margin = MARGIN_EM * em;
  const available = (a.direction === "lrTb" ? viewport.width : viewport.height) - 2 * margin;
  const capEm = a.direction === "lrTb" ? a.maxInlineEm : a.maxColumnEm;
  const cap = capEm === null ? Infinity : capEm * em;
  const lineHeightScale = 1 + a.lineGap;
  // Whole em, so full lines end flush.
  const lineLength = Math.max(1, Math.floor(Math.min(available, cap) / em)) * em;
  const key: LayoutKey = {
    direction: a.direction,
    lineLength,
    options: {
      textAlign: TEXT_ALIGN[a.align],
      punctuationMode: PUNCTUATION_MODE[a.punctuation],
      fonts: fontsOf(a.type),
      direction: a.direction,
      fontSize: em,
      lineHeightScale,
      kinsoku: a.kinsoku,
    },
    fontEpoch,
  };
  const linePitch = em * lineHeightScale;
  const emptyInline = emptyLineInline(a, lineLength);
  return { key, em, emptyInline, linePitch, margin, hash: JSON.stringify([key, em, emptyInline, linePitch, margin]) };
}
