import {
  JAPANESE_DESCENT_RATIO,
  type Direction,
  type PunctuationMode,
  type StoneOptions,
  type TextAlign,
} from "@non-standardworld/stone-engine.js";
import { MIN_EFFECTIVE_SIZE, type Align, type Appearance, type Punctuation } from "./appearance";
import { japaneseFamily, latinChain } from "./families";
import { latinScale, type FigureInk, type LatinPairing } from "./latin";
import { WAOU_EM } from "./typeset";

/** Blank band on each side of the line, in em of the effective size. */
export const MARGIN_EM = 2;

/** Everything a paragraph layout depends on besides its text. */
export interface LayoutKey {
  readonly direction: Direction;
  /** Line length in px: the width in lrTb, the column height in tbRl. */
  readonly lineLength: number;
  readonly options: StoneOptions;
  /** 和欧間 in em of the effective size. */
  readonly waouEm: number;
  /** The ink of the Latin face's numerals, which sets tate-chu-yoko. null: set by advance. */
  readonly figures: FigureInk | null;
  readonly fontEpoch: number;
}

/** The inline position a character-less line gives its caret: where the first character would go. */
export function emptyLineInline(a: Pick<Appearance, "align">, lineLength: number): number {
  return EMPTY_LINE_ANCHOR[a.align] * lineLength;
}

export interface ResolvedLayout {
  readonly key: LayoutKey;
  /** The effective size: Appearance.size, or smaller when preferLineLength shrinks it. The line box's size along the block axis, in px. */
  readonly em: number;
  /** Characters on a full line at the effective size. */
  readonly chars: number;
  /** Which chosen value the window forced down. */
  readonly reduced: { readonly size: boolean; readonly chars: boolean };
  /** Inline position of the caret on a line with no character, in px. */
  readonly emptyInline: number;
  /** Distance between consecutive line boxes, in px. */
  readonly linePitch: number;
  /** The band resolveLayout kept free on each side of the line, in px. */
  readonly margin: number;
  /** The Latin face and the scale stone sets it at. */
  readonly latin: { readonly pairing: LatinPairing; readonly scale: number };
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

/**
 * The Latin descent, as a ratio of the Latin size, that stone is told to use. stone sets a rotated
 * Latin glyph's baseline this far right of the column's left edge (layout.ts layoutRunTbRl), and by
 * default it uses the face's own descent, so the Latin drifts across the column with each face. This
 * puts the baseline where the Japanese typeface's own Latin baseline is, JAPANESE_DESCENT_RATIO of the
 * Japanese body from its edge, as in horizontal writing. Horizontal layout reads only the ascent.
 */
function latinDescent(latinScale: number): number {
  return JAPANESE_DESCENT_RATIO / latinScale;
}

function fontsOf(a: Appearance, latin: ResolvedLayout["latin"]): NonNullable<StoneOptions["fonts"]> {
  return {
    japanese: { family: japaneseFamily(a.type) },
    latin: {
      family: latinChain(a.type, latin.pairing.family),
      scale: latin.scale,
      descent: latinDescent(latin.scale),
    },
  };
}

/**
 * The one derivation of stone's options. It trusts the Appearance: the app validates settings where
 * they enter. `latin` is the face the pairing found for a.type on this machine at fontEpoch.
 */
export function resolveLayout(
  a: Appearance,
  viewport: { readonly width: number; readonly height: number },
  fontEpoch: number,
  latin: LatinPairing,
): ResolvedLayout {
  const extent = a.direction === "lrTb" ? viewport.width : viewport.height;
  const capEm = a.direction === "lrTb" ? a.maxInlineEm : a.maxColumnEm;
  // The size at which capEm characters and the two margins exactly fill the extent.
  const fitting = capEm === null ? Infinity : extent / (capEm + 2 * MARGIN_EM);
  const em = a.preferLineLength && fitting < a.size ? Math.max(MIN_EFFECTIVE_SIZE, fitting) : a.size;
  const margin = MARGIN_EM * em;
  const availableEm = (extent - 2 * margin) / em;
  // Whole characters, so full lines end flush. The epsilon keeps an exact fit from flooring one short.
  const chars = Math.max(1, Math.floor(Math.min(availableEm, capEm ?? Infinity) + 1e-9));
  const lineHeightScale = a.linePitch;
  const lineLength = chars * em;
  const resolvedLatin = { pairing: latin, scale: latinScale(latin, a.latinSizing) };
  const key: LayoutKey = {
    direction: a.direction,
    lineLength,
    options: {
      textAlign: TEXT_ALIGN[a.align],
      punctuationMode: PUNCTUATION_MODE[a.punctuation],
      fonts: fontsOf(a, resolvedLatin),
      direction: a.direction,
      fontSize: em,
      lineHeightScale,
      kinsoku: a.kinsoku,
    },
    waouEm: WAOU_EM[a.waou],
    figures: latin.figures,
    fontEpoch,
  };
  const linePitch = em * lineHeightScale;
  const emptyInline = emptyLineInline(a, lineLength);
  const reduced = { size: em < a.size, chars: capEm !== null && chars < capEm };
  return {
    key,
    em,
    chars,
    reduced,
    emptyInline,
    linePitch,
    margin,
    latin: resolvedLatin,
    hash: JSON.stringify([key, em, emptyInline, linePitch, margin, a.preferLineLength, resolvedLatin]),
  };
}
