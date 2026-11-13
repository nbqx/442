import type { Direction } from "@non-standardworld/stone-engine.js";

/** null family means stone's default chain. Emoji always uses the system emoji font. */
export interface TypeChoice {
  readonly japanese: string | null;
  readonly latin: { readonly kind: "followJapanese" } | { readonly kind: "family"; readonly family: string };
}

/** Applies to every line of the document. In tbRl start is the top of the column and end is the bottom. */
export type Align = "justify" | "start" | "center" | "end";

/** How wide a punctuation mark is set: by its neighbours (stone's squeezing), always one em, or always half. */
export type Punctuation = "contextual" | "full" | "half";

export interface Appearance {
  readonly direction: Direction;
  readonly type: TypeChoice;
  /** em in px. */
  readonly size: number;
  /** The empty band between consecutive lines (lrTb) or columns (tbRl), in em. */
  readonly lineGap: number;
  readonly align: Align;
  /** Line-start and line-end prohibition rules. */
  readonly kinsoku: boolean;
  readonly punctuation: Punctuation;
  /** Cap on line length in lrTb, in em. null fills the window between the margins. */
  readonly maxInlineEm: number | null;
  /** Cap on column length in tbRl, in em. null fills the window between the margins. */
  readonly maxColumnEm: number | null;
}

export const SIZE_STEPS: readonly number[] = [12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40];

export const GAP_STEPS: readonly { readonly em: number; readonly label: string }[] = [
  { em: 0.25, label: "詰める" },
  { em: 0.5, label: "やや狭い" },
  { em: 0.75, label: "標準" },
  { em: 1.0, label: "やや広い" },
  { em: 1.5, label: "広い" },
];

export const DEFAULT_APPEARANCE: Appearance = {
  direction: "lrTb",
  type: { japanese: null, latin: { kind: "followJapanese" } },
  size: 18,
  lineGap: 0.9,
  align: "justify",
  kinsoku: true,
  punctuation: "contextual",
  maxInlineEm: 40,
  maxColumnEm: 30,
};
