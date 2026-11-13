import type { Direction, Point, Rect } from "@non-standardworld/stone-engine.js";
import type { SinkSelection, Snapshot } from "./edit";
import { CLASS } from "./style";

/**
 * The hidden textarea that owns text, selection, IME composition and the clipboard. Nothing outside
 * this module touches the element, so it can later hold only a window of the document.
 */
export interface Sink {
  read(): Snapshot;
  /** Replaces [start, end) without an input event. The selection shifts with the text around it. */
  write(start: number, end: number, text: string): void;
  select(selection: SinkSelection): void;
  /** Replaces the whole text and puts the caret at the start. */
  reset(text: string): void;
  focus(): void;
  hasFocus(): boolean;
  /** Puts the 1 em box where the IME should anchor its candidate window. */
  moveTo(at: Point, em: number): void;
  on<K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void): void;
  onSelectionChange(listener: () => void): void;
}

/**
 * How many columns before the caret's column, in reading order, the sink sits in vertical writing.
 * The OS opens the candidate window under the sink's box and lets it run to the right from the box's
 * left edge. From the caret, or from any column to its left, the window lies across the composing
 * string, which runs down the caret's column. From the column to the right it covers only text that
 * is already written. The user chose one and a half columns in the desktop app.
 */
export const IME_COLUMN_OFFSET = 1.5;

/**
 * Where the sink's box goes on the surface for a drawn caret. In lrTb it is the caret. In tbRl it is
 * IME_COLUMN_OFFSET columns to the right at the same height, and never right of the last column
 * pitch of `visible`, the part of the surface the window shows: a focused textarea outside the
 * window would make the browser scroll to it.
 */
export function sinkPlace(caret: Rect, direction: Direction, linePitch: number, visible: Rect): Point {
  if (direction === "lrTb") return { x: caret.x, y: caret.y };
  const limit = Math.max(caret.x, visible.x + visible.width - linePitch);
  return { x: Math.min(caret.x + IME_COLUMN_OFFSET * linePitch, limit), y: caret.y };
}

export function createSink(parent: HTMLElement, signal: AbortSignal): Sink {
  const doc = parent.ownerDocument;
  const element = doc.createElement("textarea");
  element.className = CLASS.sink;
  element.wrap = "off";
  element.spellcheck = false;
  element.autocapitalize = "off";
  element.setAttribute("autocorrect", "off");
  element.setAttribute("autocomplete", "off");
  element.setAttribute("aria-label", "text");
  parent.appendChild(element);

  return {
    read() {
      return {
        text: element.value,
        selection: {
          start: element.selectionStart,
          end: element.selectionEnd,
          direction: element.selectionDirection,
        },
      };
    },
    write(start, end, text) {
      element.setRangeText(text, start, end, "preserve");
    },
    select({ start, end, direction }) {
      element.setSelectionRange(start, end, direction);
    },
    reset(text) {
      element.value = text;
      element.setSelectionRange(0, 0, "none");
    },
    focus() {
      element.focus({ preventScroll: true });
    },
    hasFocus() {
      return doc.activeElement === element;
    },
    moveTo(at, em) {
      element.style.fontSize = `${em}px`;
      element.style.left = `${at.x}px`;
      element.style.top = `${at.y}px`;
    },
    on(type, listener) {
      element.addEventListener(type, listener, { signal });
    },
    onSelectionChange(listener) {
      doc.addEventListener("selectionchange", listener, { signal });
      element.addEventListener("select", listener, { signal });
    },
  };
}
