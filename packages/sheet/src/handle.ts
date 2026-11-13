import type { Appearance } from "./appearance";
import type { LatinSource } from "./latin";
import { mountSheet } from "./editor";
import type { Fit } from "./frame";
import type { Lead } from "./layout-store";
import type { SideMark } from "./marks";
import type { EditorSelection, Offset, TextRange } from "./text";

export interface MountOptions {
  readonly text: string;
  readonly appearance: Appearance;
  /** How the sheet sits in its container. Default "window". */
  readonly fit?: Fit;
  /**
   * one: the text is a single paragraph. A newline cannot be typed, pasted or set, and the core does
   * nothing on Enter, which is the host's key. Default "many".
   */
  readonly paragraphs?: "many" | "one";
  /** Display-only text in front of the first paragraph. Default none. See setLead. */
  readonly lead?: Lead | null;
}

/**
 * One change of the text: `removed` at `start` became `inserted`. A composition reports each of its
 * steps as it happens. An undo or a redo reports the entry's change as one, reversed for an undo.
 */
export interface SheetEdit {
  readonly start: Offset;
  readonly removed: string;
  readonly inserted: string;
  readonly cause: "edit" | "undo" | "redo";
  /**
   * The undo entry the change belongs to. Typing merged into one entry, and every step of one
   * composition, carry the same number, so a host can keep its own data per entry.
   */
  readonly entry: number;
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
  /** The blank band the sheet keeps at each end of a line, in px. A full line is the container's size along it less two of these. */
  readonly margin: number;
  /** The text's size across its lines, with the margins the fit keeps, in px: the height in lrTb, the width in tbRl. */
  readonly blockExtent: number;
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
  /** Lines and labels drawn beside ranges, in the gap between lines. They take no space in the text. */
  setMarks(marks: readonly SideMark[]): void;
  /**
   * Sets text in front of the first paragraph, laid out and wrapped with it, as a heading run into the
   * text. It is not part of text(): offsets, the caret, selection, edits, undo and the sink never reach
   * it, and offset 0 sits right after it. Newlines in it are dropped. null, or no text, is none. An
   * equal value is a no-op.
   */
  setLead(lead: Lead | null): void;
  /**
   * The line boxes of a range in viewport (client) coordinates, one per visual line, as the sheet
   * last drew them: it reads no layout, so many ranges cost little. An empty range gives one box of
   * no length at its position. Read it from onPaint to keep something beside the text.
   */
  rangeRects(range: TextRange): ViewportRect[];
  /** Scrolls across the lines by `delta` px toward the end of the text: down in lrTb, left in tbRl. */
  scrollBy(delta: number): void;
  appearance(): Appearance;
  /** Text, selection and undo history are untouched. An equal value is a no-op. Applied after a composition ends. */
  setAppearance(appearance: Appearance): void;
  /** Return false when there is nothing to undo or redo, or while composing. */
  undo(): boolean;
  redo(): boolean;
  suspend(): SuspendToken;
  info(): SheetInfo;
  onChange(listener: (change: SheetChange) => void): () => void;
  /**
   * Every change of the text, in order, before the sheet draws it. A listener may call setMarks and
   * setHighlights, which are then drawn with the change. setText() replaces the text without a report.
   */
  onEdit(listener: (edit: SheetEdit) => void): () => void;
  /** After the sheet has drawn: on an edit, a scroll, a change of layout or of size. */
  onPaint(listener: () => void): () => void;
  focus(): void;
  /** Removes all DOM and listeners. A second call is a no-op. */
  destroy(): void;
}

/** Throws when the environment has no 2D canvas to measure text with. */
export function mount(container: HTMLElement, options: MountOptions): SheetHandle {
  return mountSheet(container, options);
}
