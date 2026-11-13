import { DEFAULT_FONTS, type Direction, type StoneOptions } from "@non-standardworld/stone-engine.js";
import type { Appearance, TypeChoice } from "./appearance";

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

export interface ResolvedLayout {
  readonly key: LayoutKey;
  /** Size of a line box along the block axis, in px. */
  readonly em: number;
  /** Distance between consecutive line boxes, in px. */
  readonly linePitch: number;
  /** The band resolveLayout kept free on each side of the line, in px. */
  readonly margin: number;
  /** Equal for two resolutions exactly when every field above is equal. */
  readonly hash: string;
}

function quoted(family: string): string {
  return `"${family.replace(/["\\]/g, "\\$&")}"`;
}

function fontsOf(type: TypeChoice): NonNullable<StoneOptions["fonts"]> {
  const japanese =
    type.japanese === null
      ? DEFAULT_FONTS.japanese.family
      : `${quoted(type.japanese)}, ${DEFAULT_FONTS.japanese.family}`;
  const latinLead = type.latin.kind === "family" ? type.latin.family : type.japanese;
  const latin =
    latinLead === null ? DEFAULT_FONTS.latin.family : `${quoted(latinLead)}, ${DEFAULT_FONTS.latin.family}`;
  return { japanese: { family: japanese }, latin: { family: latin } };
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
  const cap = (a.direction === "lrTb" ? a.maxInlineEm : a.maxColumnEm) * em;
  const lineHeightScale = 1 + a.lineGap;
  const key: LayoutKey = {
    direction: a.direction,
    // Whole em, so full lines end flush.
    lineLength: Math.max(1, Math.floor(Math.min(available, cap) / em)) * em,
    options: {
      textAlign: "justify",
      punctuationMode: "stone",
      fonts: fontsOf(a.type),
      direction: a.direction,
      fontSize: em,
      lineHeightScale,
      kinsoku: true,
    },
    fontEpoch,
  };
  const linePitch = em * lineHeightScale;
  return { key, em, linePitch, margin, hash: JSON.stringify([key, em, linePitch, margin]) };
}
