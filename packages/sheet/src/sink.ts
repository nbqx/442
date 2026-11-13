import type { Rect } from "@non-standardworld/stone-engine.js";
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
  /** Puts the 1 em box at the caret, so the IME candidate window opens next to it. */
  moveTo(caret: Rect, em: number): void;
  on<K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void): void;
  onSelectionChange(listener: () => void): void;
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
    moveTo(caret, em) {
      element.style.fontSize = `${em}px`;
      element.style.left = `${caret.x}px`;
      element.style.top = `${caret.y}px`;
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
