import { range, type SheetChange, type SuspendToken, type TextRange } from "@memo/sheet";
import type { Appearance } from "../app/appearance";
import type { Sheet } from "../app/sheet";

interface Caret {
  readonly anchor: number;
  readonly head: number;
}

interface Entry {
  readonly start: number;
  readonly removed: string;
  readonly inserted: string;
  readonly before: Caret;
  readonly after: Caret;
  readonly typing: boolean;
}

export interface FakeProbe extends Sheet {
  highlights(): { readonly ranges: readonly TextRange[]; readonly current: number | undefined };
}

declare global {
  interface Window {
    __fakeSheet?: FakeProbe;
  }
}

const ALIGN_CSS = { justify: "justify", start: "left", center: "center", end: "right" } as const;

export function mountFake(container: HTMLElement, options: { readonly text: string; readonly appearance: Appearance }): FakeProbe {
  const area = document.createElement("textarea");
  area.spellcheck = false;
  area.wrap = "off";
  Object.assign(area.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    padding: "48px 64px",
    border: "0",
    outline: "none",
    resize: "none",
    background: "#ffffff",
    color: "#1a1a1a",
  });
  container.append(area);
  area.value = options.text;

  const abort = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(target: EventTarget, type: K | string, fn: (e: Event) => void): void =>
    target.addEventListener(type, fn, { signal: abort.signal });

  let appearance = options.appearance;
  let previous = area.value;
  let undoStack: Entry[] = [];
  let redoStack: Entry[] = [];
  let composing = false;
  let highlights: { ranges: readonly TextRange[]; current: number | undefined } = { ranges: [], current: undefined };
  const listeners = new Set<(c: SheetChange) => void>();
  let pending: { text: boolean; selection: boolean; appearance: boolean } | null = null;

  const caret = (): Caret =>
    area.selectionDirection === "backward"
      ? { anchor: area.selectionEnd, head: area.selectionStart }
      : { anchor: area.selectionStart, head: area.selectionEnd };
  const setCaret = (c: Caret): void => {
    area.setSelectionRange(Math.min(c.anchor, c.head), Math.max(c.anchor, c.head), c.head < c.anchor ? "backward" : "forward");
  };

  const notify = (change: Partial<SheetChange>): void => {
    const first = pending === null;
    pending = { text: false, selection: false, appearance: false, ...pending, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v)) };
    if (!first) return;
    requestAnimationFrame(() => {
      const c = pending;
      pending = null;
      if (c !== null) listeners.forEach((l) => l(c));
    });
  };

  let caretBefore = caret();
  const recordTyping = (): void => {
    const next = area.value;
    if (next === previous) return;
    let start = 0;
    while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
    let endOld = previous.length;
    let endNew = next.length;
    while (endOld > start && endNew > start && previous[endOld - 1] === next[endNew - 1]) {
      endOld--;
      endNew--;
    }
    const entry: Entry = {
      start,
      removed: previous.slice(start, endOld),
      inserted: next.slice(start, endNew),
      before: caretBefore,
      after: caret(),
      typing: true,
    };
    const top = undoStack.at(-1);
    if (top?.typing === true && top.removed === "" && entry.removed === "" && top.start + top.inserted.length === entry.start) {
      undoStack[undoStack.length - 1] = { ...top, inserted: top.inserted + entry.inserted, after: entry.after };
    } else {
      undoStack.push(entry);
    }
    redoStack = [];
    previous = next;
    notify({ text: true, selection: true });
  };

  const apply = (entry: Entry, direction: "undo" | "redo"): void => {
    const [out, into] = direction === "undo" ? [entry.inserted, entry.removed] : [entry.removed, entry.inserted];
    area.setRangeText(into, entry.start, entry.start + out.length, "preserve");
    setCaret(direction === "undo" ? entry.before : entry.after);
    previous = area.value;
    notify({ text: true, selection: true });
  };

  const undo = (): boolean => {
    const entry = undoStack.pop();
    if (composing || entry === undefined) {
      if (entry !== undefined) undoStack.push(entry);
      return false;
    }
    apply(entry, "undo");
    redoStack.push(entry);
    return true;
  };
  const redo = (): boolean => {
    const entry = redoStack.pop();
    if (composing || entry === undefined) {
      if (entry !== undefined) redoStack.push(entry);
      return false;
    }
    apply(entry, "redo");
    undoStack.push({ ...entry, typing: false });
    return true;
  };

  on(area, "beforeinput", (e) => {
    caretBefore = caret();
    if (e instanceof InputEvent && (e.inputType === "historyUndo" || e.inputType === "historyRedo")) e.preventDefault();
  });
  on(area, "input", () => {
    if (!composing) recordTyping();
  });
  on(area, "compositionstart", () => {
    composing = true;
  });
  on(area, "compositionend", () => {
    composing = false;
    recordTyping();
  });
  on(area, "keydown", (e) => {
    if (!(e instanceof KeyboardEvent) || composing || e.isComposing) return;
    const mod = /Mac/.test(navigator.platform) ? e.metaKey : e.ctrlKey;
    if (!mod || e.key.toLowerCase() !== "z") return;
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  });
  on(document, "selectionchange", () => notify({ selection: true }));

  const applyLook = (): void => {
    const a = appearance;
    const family = a.type.japanese === null ? "" : `"${a.type.japanese}", `;
    area.style.fontFamily = `${family}"Hiragino Mincho ProN", "Noto Serif CJK JP", serif`;
    area.style.fontSize = `${a.size}px`;
    area.style.lineHeight = String(1 + a.lineGap);
    area.style.textAlign = ALIGN_CSS[a.align];
    area.style.writingMode = a.direction === "tbRl" ? "vertical-rl" : "horizontal-tb";
    area.style.lineBreak = a.kinsoku ? "strict" : "anywhere";
    const cap = a.direction === "lrTb" ? a.maxInlineEm : a.maxColumnEm;
    area.dataset["measure"] = String(cap);
    area.dataset["punctuation"] = a.punctuation;
  };
  applyLook();

  const handle: FakeProbe = {
    text: () => area.value,
    setText(text) {
      area.value = text;
      previous = text;
      undoStack = [];
      redoStack = [];
      area.setSelectionRange(0, 0);
      notify({ text: true, selection: true });
    },
    edit(r, replacement) {
      if (composing) return false;
      const removed = area.value.slice(r.start, r.end);
      const before = caret();
      area.setRangeText(replacement, r.start, r.end, "end");
      undoStack.push({ start: r.start, removed, inserted: replacement, before, after: caret(), typing: false });
      redoStack = [];
      previous = area.value;
      notify({ text: true, selection: true });
      return true;
    },
    select(r, opts) {
      area.setSelectionRange(r.start, r.end, opts?.backward === true ? "backward" : "forward");
      notify({ selection: true });
    },
    selection() {
      const c = caret();
      return { anchor: range(c.anchor, c.anchor).start, head: range(c.head, c.head).start, affinity: "downstream" };
    },
    setHighlights(ranges, current) {
      highlights = { ranges, current };
      container.dataset["highlights"] = JSON.stringify(ranges.map((r) => [r.start, r.end]));
    },
    highlights: () => highlights,
    appearance: () => appearance,
    setAppearance(a) {
      appearance = a;
      applyLook();
      notify({ appearance: true });
    },
    undo,
    redo,
    suspend() {
      const c = caret();
      const token: SuspendToken = {
        start: range(c.anchor, c.head).start,
        end: range(c.anchor, c.head).end,
        resume() {
          const now = caret();
          if (Math.min(now.anchor, now.head) === token.start && Math.max(now.anchor, now.head) === token.end) setCaret(c);
          area.focus({ preventScroll: true });
        },
      };
      return token;
    },
    info: () => ({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, composing }),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    focus: () => area.focus({ preventScroll: true }),
    destroy() {
      abort.abort();
      area.remove();
      listeners.clear();
    },
  };
  window.__fakeSheet = handle;
  return handle;
}
