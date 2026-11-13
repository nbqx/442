import type { Direction } from "@memo/sheet";

export const MODES = ["yoko", "tate", "nankuri"] as const;
/** How the document is shown. The core knows only the direction a mode sets its text in. */
export type Mode = (typeof MODES)[number];

/** one: the text fills the window. two: the text takes `text` of the window's height and the notes the rest. */
export type Tiers = { readonly kind: "one" } | { readonly kind: "two"; readonly text: number };

export interface ModeSpec {
  readonly label: string;
  readonly direction: Direction;
  readonly tiers: Tiers;
  /** Whether the markers and the notes block are parsed out of the text and shown as notes. */
  readonly annotated: boolean;
}

/** Everything a mode asks of the layout. Nothing else branches on the mode's name. */
export const MODE_SPECS: Readonly<Record<Mode, ModeSpec>> = {
  yoko: { label: "横組", direction: "lrTb", tiers: { kind: "one" }, annotated: false },
  tate: { label: "縦組", direction: "tbRl", tiers: { kind: "one" }, annotated: false },
  nankuri: { label: "なんクリ", direction: "tbRl", tiers: { kind: "two", text: 0.7 }, annotated: true },
};

/** A note is set at this fraction of the text's size. */
export const NOTE_SCALE = 0.8;

/** The mode stored before modes existed was a direction. */
export function modeOfDirection(direction: unknown): Mode | null {
  return direction === "lrTb" ? "yoko" : direction === "tbRl" ? "tate" : null;
}

/**
 * The mode a preview shows. Entering or leaving an annotated mode can replace the text and its undo
 * history, which pointing at an option must never do, so such a preview shows the committed mode.
 */
export function previewMode(committed: Mode, asked: Mode): Mode {
  return MODE_SPECS[committed].annotated || MODE_SPECS[asked].annotated ? committed : asked;
}
