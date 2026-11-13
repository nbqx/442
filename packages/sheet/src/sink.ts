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
 * How far from the caret the sink sits, in line pitches, so the candidate window opens clear of the
 * composing string. The OS opens the window under the sink's box and lets it run to the right from
 * the box's left edge. The user chose one and a half pitches in the desktop app.
 */
export const IME_PITCH_OFFSET = 1.5;

/**
 * The width the candidate window is taken to need, in px. The OS sizes it by its own type, not the
 * sheet's, and moves it left when it would cross the screen's right edge, which puts it back on the
 * composing string.
 */
export const IME_WINDOW_PX = 300;

/**
 * Where the sink's box goes on the surface for a drawn caret.
 *
 * In tbRl it is IME_PITCH_OFFSET columns to the right at the caret's height. From the caret the
 * window would lie across the composing string, which runs down the caret's column. From the right
 * it covers only text that is already written. When the screen has less than IME_WINDOW_PX to the
 * right of that place, the box goes IME_WINDOW_PX and half a pitch to the left of the caret instead,
 * so the window ends short of the column: `screenRight` is the screen's right edge on the surface.
 *
 * In lrTb it is under the caret, lower by the same blank the vertical placement leaves between the
 * column and the window, which is IME_PITCH_OFFSET pitches less the 1 em of the column itself.
 *
 * The box never leaves the last line pitch of `visible`, the part of the surface the window shows: a
 * focused textarea outside the window would make the browser scroll to it.
 */
export function sinkPlace(caret: Rect, direction: Direction, linePitch: number, em: number, visible: Rect, screenRight = Infinity): Point {
  if (direction === "lrTb") {
    const limit = Math.max(caret.y, visible.y + visible.height - linePitch);
    return { x: caret.x, y: Math.min(caret.y + IME_PITCH_OFFSET * linePitch - em, limit) };
  }
  const right = caret.x + IME_PITCH_OFFSET * linePitch;
  const wanted = screenRight - right < IME_WINDOW_PX ? caret.x - IME_WINDOW_PX - linePitch / 2 : right;
  const low = Math.min(caret.x, visible.x);
  const high = Math.max(caret.x, visible.x + visible.width - linePitch);
  return { x: Math.min(Math.max(wanted, low), high), y: caret.y };
}

export function createSink(parent: HTMLElement, signal: AbortSignal): Sink {
  const doc = parent.ownerDocument;
  const element = doc.createElement("textarea");
  element.className = CLASS.sink;
  element.wrap = "soft";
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
      element.style.setProperty("--mms-sink-em", `${em}px`);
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
