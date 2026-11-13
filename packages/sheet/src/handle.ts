import type { Appearance } from "./appearance";
import type { LatinSource } from "./latin";
import { mountSheet } from "./editor";
import type { EditorSelection, Offset, TextRange } from "./text";

export interface MountOptions {
  readonly text: string;
  readonly appearance: Appearance;
}

/** What changed since the last notification. At most one call per animation frame. */
export interface SheetChange {
  readonly text: boolean;
  readonly selection: boolean;
  readonly appearance: boolean;
}

/**
 * Captured when another element takes focus. resume() focuses the sheet again and re-applies the
 * captured selection and scroll, unless the selection changed while suspended, in which case the
 * newer selection stands.
 */
export interface SuspendToken {
  readonly start: Offset;
  readonly end: Offset;
  resume(): void;
}

export interface SheetInfo {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly composing: boolean;
  /** The size the glyphs are set at, in px. Smaller than appearance().size when preferLineLength shrank it. */
  readonly effectiveSize: number;
  /** Characters on a full line as laid out. */
  readonly charsPerLine: number;
  /** Which chosen value the window forced down. */
  readonly reduced: { readonly size: boolean; readonly chars: boolean };
  /** The Latin face as laid out: null family is the Japanese typeface's own Latin. scale is stone's fonts.latin.scale. */
  readonly latin: { readonly family: string | null; readonly scale: number; readonly source: LatinSource };
}

export interface ViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SheetHandle {
  text(): string;
  /** Replaces the document, puts the caret at the start and clears the undo history. */
  setText(text: string): void;
  /**
   * The only programmatic mutation. One undo entry. Returns false and changes nothing while an IME
   * composition is in progress.
   */
  edit(range: TextRange, replacement: string): boolean;
  select(range: TextRange, opts?: { readonly backward?: boolean }): void;
  selection(): EditorSelection;
  /** The caret at the selection's head, in viewport (client) coordinates, as currently drawn. */
  caretRect(): ViewportRect;
  /**
   * The text position a primary click at this viewport (client) point would put the caret at. The
   * core does not act on secondary presses; a host that opens a context menu decides what they mean.
   */
  offsetAt(x: number, y: number): Offset;
  /** Painted under the text. The core does not search. `current` indexes the emphasised range. */
  setHighlights(ranges: readonly TextRange[], current?: number): void;
  appearance(): Appearance;
  /** Text, selection and undo history are untouched. An equal value is a no-op. Applied after a composition ends. */
  setAppearance(appearance: Appearance): void;
  /** Return false when there is nothing to undo or redo, or while composing. */
  undo(): boolean;
  redo(): boolean;
  suspend(): SuspendToken;
  info(): SheetInfo;
  onChange(listener: (change: SheetChange) => void): () => void;
  focus(): void;
  /** Removes all DOM and listeners. A second call is a no-op. */
  destroy(): void;
}

/** Throws when the environment has no 2D canvas to measure text with. */
export function mount(container: HTMLElement, options: MountOptions): SheetHandle {
  return mountSheet(container, options);
}
