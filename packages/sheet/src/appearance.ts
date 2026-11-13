import type { Direction } from "@non-standardworld/stone-engine.js";

export type Paper =
  | {
      readonly kind: "plain";
      /** Cap on line length in lrTb, in em. */
      readonly maxInlineEm: number;
      /** Cap on column length in tbRl, in em. */
      readonly maxColumnEm: number;
    }
  | {
      readonly kind: "genko";
      /** Cells per line (lrTb) or per column (tbRl). This is the manuscript format, so it wins over size in a small window. */
      readonly cellsPerLine: number;
      /** Lines per sheet. The grid draws a heavier rule every this many lines. */
      readonly linesPerSheet: number;
    };

/** null family means stone's default chain. Emoji always uses the system emoji font. */
export interface TypeChoice {
  readonly japanese: string | null;
  readonly latin: { readonly kind: "followJapanese" } | { readonly kind: "family"; readonly family: string };
}

export interface Appearance {
  readonly direction: Direction;
  readonly paper: Paper;
  readonly type: TypeChoice;
  /** em in px. On genkō paper this is the cell size. */
  readonly size: number;
  /** The empty band between consecutive lines (lrTb) or columns (tbRl), in em. */
  readonly lineGap: number;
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
  paper: { kind: "plain", maxInlineEm: 40, maxColumnEm: 30 },
  type: { japanese: null, latin: { kind: "followJapanese" } },
  size: 18,
  lineGap: 0.9,
};
