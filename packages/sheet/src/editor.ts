import { getSharedCanvasMeasurer, type Point, type Rect } from "@non-standardworld/stone-engine.js";
import type { Appearance } from "./appearance";
import {
  caretAt,
  deriveEdit,
  normalizeNewlines,
  sameSelection,
  type Edit,
  type SinkSelection,
  type Snapshot,
} from "./edit";
import { blockExtent, caretInViewport, frameOf, pointInDocument, rectOnSurface, type Fit, type Frame, type Viewport } from "./frame";
import { ALL_BLOCKS, hitTest, lineBoxes, move } from "./geometry";
import type { MountOptions, SheetChange, SheetEdit, SheetHandle, SuspendToken } from "./handle";
import { EMPTY_HISTORY, nextRedo, nextUndo, reduceHistory, type History, type HistoryEntry } from "./history";
import { IME_KEY_CODE, actionForKey, type KeyAction, type Platform } from "./keys";
import { LayoutStore, isFresh, normalLead, paragraphsIn, posOfOffset, sameLead, type DocLayout, type Lead } from "./layout-store";
import type { SideMark } from "./marks";
import { createPainter, type CaretLook, type View } from "./paint";
import { attachPointer } from "./pointer";
import { documentFonts } from "./document-fonts";
import { resolveLayout, type ResolvedLayout } from "./resolve-layout";
import { createSink, sinkPlace } from "./sink";
import { acquireStyle } from "./style";
import {
  offset,
  range,
  readStamp,
  stamp,
  type Affinity,
  type EditorSelection,
  type MotionMemory,
  type TextRange,
} from "./text";

/**
 * composing: the IME owns a span of the text. settling: it ended, and the events that trail the end
 * are still due. `entry` is the id the composition's history entry will have.
 */
type Ime =
  | { readonly phase: "idle" }
  | { readonly phase: "composing"; readonly before: Snapshot; readonly tail: number; readonly entry: number }
  | { readonly phase: "settling"; readonly before: Snapshot; readonly timer: number; readonly entry: number };

interface Suspension {
  readonly selection: SinkSelection;
  readonly scroll: { readonly x: number; readonly y: number };
}

interface EditorState {
  /** The sink as of the last sync. Every change is derived by comparing a new reading with it. */
  readonly snapshot: Snapshot;
  readonly history: History;
  readonly ime: Ime;
  readonly memory: MotionMemory;
  /** They differ only while a composition holds back a requested change. */
  readonly appearance: { readonly applied: Appearance; readonly requested: Appearance };
  readonly viewport: Viewport;
  readonly fontEpoch: number;
  readonly doc: DocLayout;
  /** doc is laid out for it once commit() has run. */
  readonly lead: Lead | null;
  readonly highlights: { readonly ranges: readonly TextRange[]; readonly current: number | null };
  readonly marks: readonly SideMark[];
  readonly suspended: Suspension | null;
  /** What listeners have not been told yet, and the animation frame that will tell them. */
  readonly pending: { readonly change: SheetChange; readonly frame: number } | null;
  /** The timer that will lay out doc's stand-in paragraphs, while it has any. */
  readonly refining: number | null;
}

type Drawing = Omit<View, "frame"> & {
  readonly viewport: Viewport;
  /** The sink is moved to the caret only outside a composition. */
  readonly sinkFollows: boolean;
};

function sameDrawing(a: Drawing, b: Drawing): boolean {
  return (
    a.doc === b.doc &&
    a.viewport === b.viewport &&
    a.highlights === b.highlights &&
    a.marks === b.marks &&
    a.caret === b.caret &&
    a.sinkFollows === b.sinkFollows &&
    a.selection.anchor === b.selection.anchor &&
    a.selection.head === b.selection.head &&
    a.selection.affinity === b.selection.affinity &&
    a.composition?.start === b.composition?.start &&
    a.composition?.end === b.composition?.end
  );
}

const NO_MEMORY: MotionMemory = { goalInline: null, affinity: null };
const WHEEL_LINE_PX = 16;
/** Stand-ins wait until the key has held this long, so a value being dragged is not slowed by layout it will discard. */
const REFINE_DELAY_MS = 120;
const REFINE_SLICE_MS = 8;
/** Enough rounds for a viewport that grew by several times its paragraphs. */
const MAX_PLACE_ROUNDS = 4;

function platformOf(view: Window): Platform {
  return /Mac|iPhone|iPad/.test(view.navigator.platform) ? "mac" : "other";
}

function sameAppearance(a: Appearance, b: Appearance): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Room for the sink with no edge near any caret. */
const UNBOUNDED: Rect = { x: -1e7, y: -1e7, width: 2e7, height: 2e7 };

export function mountSheet(container: HTMLElement, options: MountOptions): SheetHandle {
  const measurer = getSharedCanvasMeasurer();
  if (measurer === null) {
    throw new Error("@memo/sheet: mount() measures text with a 2D canvas, and this environment has none.");
  }
  const { defaultView } = container.ownerDocument;
  if (defaultView === null) throw new Error("@memo/sheet: mount() needs a container in a document that has a window.");
  const view: Window = defaultView;
  const fonts = documentFonts(container.ownerDocument);
  if (fonts === null) throw new Error("@memo/sheet: mount() pairs Latin type by drawing it on a 2D canvas, and this environment has none.");
  /** Pairing measures only for a type or font epoch no sheet in the document has seen, so typing, dragging a number and mounting another sheet hit its cache. */
  const resolve = (a: Appearance, viewport: Viewport, fontEpoch: number): ResolvedLayout =>
    resolveLayout(a, viewport, fontEpoch, fonts.pairs.get(a.type, fontEpoch));

  const lifetime = new AbortController();
  const { signal } = lifetime;
  const releaseStyle = acquireStyle(container.ownerDocument);
  const painter = createPainter(container);
  const sink = createSink(painter.surface, signal);
  const store = new LayoutStore(measurer);
  const platform = platformOf(view);
  const listeners = new Set<(change: SheetChange) => void>();
  const editListeners = new Set<(edit: SheetEdit) => void>();
  const paintListeners = new Set<() => void>();
  const fit: Fit = options.fit ?? "window";
  if (fit === "content") painter.scroller.parentElement?.setAttribute("data-fit", "content");
  const oneParagraph = options.paragraphs === "one";
  /** Text is normalised wherever it enters, so offsets never drift from the sink's. */
  const entering = (text: string): string => {
    const normal = normalizeNewlines(text);
    return oneParagraph ? normal.replace(/\n/g, "") : normal;
  };
  /** Edits seen since the last commit, which reports them once the layout matches the text. */
  let unreported: SheetEdit[] = [];
  let nextEntry = 1;
  /** True while listeners run that are followed by a draw, or that a draw called. */
  let quiet = false;
  /** The last drawing, and where it put the surface in the viewport. */
  let drawn: { readonly view: Drawing; readonly frame: Frame; readonly origin: Point } | null = null;

  const readViewport = (): Viewport => ({ width: painter.root.clientWidth, height: painter.root.clientHeight });

  sink.reset(entering(options.text));
  const firstSnapshot = sink.read();
  const firstViewport = readViewport();
  const firstLead = normalLead(options.lead);
  let state: EditorState = {
    snapshot: firstSnapshot,
    history: EMPTY_HISTORY,
    ime: { phase: "idle" },
    memory: NO_MEMORY,
    appearance: { applied: options.appearance, requested: options.appearance },
    viewport: firstViewport,
    fontEpoch: fonts.epoch(),
    doc: store.place(firstSnapshot.text, resolve(options.appearance, firstViewport, fonts.epoch()), "all", firstLead),
    lead: firstLead,
    highlights: { ranges: [], current: null },
    marks: [],
    suspended: null,
    pending: null,
    refining: null,
  };

  function editorSelection(): EditorSelection {
    const { start, end, direction } = state.snapshot.selection;
    const backward = direction === "backward";
    const ends = { anchor: offset(backward ? end : start), head: offset(backward ? start : end) };
    return { ...ends, affinity: readStamp(state.memory.affinity, ends, state.doc.resolved.hash) ?? "downstream" };
  }

  const frame = (): Frame => frameOf(state.doc, state.viewport, fit);

  function caretLook(): CaretLook {
    const { start, end } = state.snapshot.selection;
    if (start !== end) return "hidden";
    if (state.suspended !== null) return "steady";
    // A page can hold several sheets. Only the one being typed in, or held for a menu, shows where its caret is.
    return sink.hasFocus() ? "blinking" : "hidden";
  }

  function compositionRange(): TextRange | null {
    if (state.ime.phase !== "composing") return null;
    const start = state.ime.before.selection.start;
    const end = state.snapshot.text.length - state.ime.tail;
    return end > start ? range(start, end) : null;
  }

  /** What decides a drawing, besides where the window is scrolled to. */
  function drawing(): Drawing {
    return {
      doc: state.doc,
      viewport: state.viewport,
      selection: editorSelection(),
      highlights: state.highlights,
      marks: state.marks,
      composition: compositionRange(),
      caret: caretLook(),
      sinkFollows: state.ime.phase === "idle",
    };
  }

  /** The caret and window of the last drawing, for placing the sink again without drawing. */
  let sinkAt: { caret: Rect; visible: Rect } | null = null;

  /**
   * Puts the sink where the IME window should open for the last drawn caret. It reads where the
   * surface is now, because a host moves a sheet sized to its content without a drawing here, and
   * the side the window opens on depends on how far the screen's right edge is.
   */
  function placeSink(): void {
    if (sinkAt === null || state.ime.phase !== "idle") return;
    const { key, em, linePitch } = state.doc.resolved;
    const view = container.ownerDocument.defaultView;
    let screenRight = Infinity;
    if (view !== null) {
      const screen = view.screen as Screen & { availLeft?: number };
      const viewportLeft = view.screenX + (view.outerWidth - view.innerWidth) / 2;
      screenRight = (screen.availLeft ?? 0) + screen.availWidth - viewportLeft - painter.surface.getBoundingClientRect().left;
    }
    // A sheet sized to its content is too small to hold the sink clear of the composing string, and
    // it cannot be scrolled, so the sink there is not kept inside it.
    const room = fit === "content" ? UNBOUNDED : sinkAt.visible;
    sink.moveTo(sinkPlace(sinkAt.caret, key.direction, linePitch, em, room, screenRight), em);
  }

  function draw(): void {
    const view = drawing();
    const at = frame();
    const { caret, visible, origin } = painter.paint({ ...view, frame: at });
    drawn = { view, frame: at, origin };
    // The IME anchors its candidate window to the sink, so it stays put until the composition is over.
    if (state.ime.phase === "idle") {
      sinkAt = { caret, visible };
      placeSink();
    }
    if (quiet) return;
    quiet = true;
    try {
      for (const listener of [...paintListeners]) listener();
    } finally {
      quiet = false;
    }
  }

  /** For a change that is not followed by a draw of its own. */
  function redraw(): void {
    if (!quiet) draw();
  }

  function report(edit: Edit, cause: SheetEdit["cause"], entry: number): void {
    unreported.push({ start: offset(edit.start), removed: edit.removed, inserted: edit.inserted, cause, entry });
  }

  function reportEdits(): void {
    if (unreported.length === 0) return;
    const edits = unreported;
    unreported = [];
    const outer = quiet;
    quiet = true;
    try {
      for (const edit of edits) for (const listener of [...editListeners]) listener(edit);
    } finally {
      quiet = outer;
    }
  }

  function announce(change: SheetChange): void {
    if (!change.text && !change.selection && !change.appearance) return;
    const earlier = state.pending;
    const merged: SheetChange =
      earlier === null
        ? change
        : {
            text: earlier.change.text || change.text,
            selection: earlier.change.selection || change.selection,
            appearance: earlier.change.appearance || change.appearance,
          };
    const frameId = earlier?.frame ?? view.requestAnimationFrame(flush);
    state = { ...state, pending: { change: merged, frame: frameId } };
  }

  function flush(): void {
    const { pending } = state;
    if (pending === null) return;
    state = { ...state, pending: null };
    for (const listener of [...listeners]) listener(pending.change);
  }

  /** How far the first paragraph in the window moved along the block axis on the surface, from one layout of the same text to the next. */
  function anchorShift(before: DocLayout, after: DocLayout, anchor: number): number {
    const at = (doc: DocLayout): number => doc.resolved.margin + (doc.paragraphs[anchor]?.blockStart ?? 0);
    return at(after) - at(before);
  }

  /**
   * A new key for the same text. Only the paragraphs in the window and the caret's are laid out
   * now. The window stays on the paragraph it showed, and the rest follow in refine().
   */
  function placeAroundView(text: string, resolved: ResolvedLayout): { doc: DocLayout; shift: number } {
    const before = state.doc;
    if (before.resolved.key.direction !== resolved.key.direction) return { doc: store.place(text, resolved, "all", state.lead), shift: 0 };
    const oldFrame = frame();
    const anchor = paragraphsIn(before, painter.blocksInView(oldFrame, 0)).first;
    const shown = painter.blocksInView(oldFrame, 0);
    const needed = new Set<number>([posOfOffset(before, editorSelection().head).para]);
    const addAll = (range: { first: number; last: number }): void => {
      for (let i = range.first; i <= range.last; i++) needed.add(i);
    };
    addAll(paragraphsIn(before, shown));
    let doc = store.place(text, resolved, (i) => needed.has(i), state.lead);
    for (let round = 0; round < MAX_PLACE_ROUNDS; round++) {
      const moved = (doc.paragraphs[anchor]?.blockStart ?? 0) - (before.paragraphs[anchor]?.blockStart ?? 0);
      const range = paragraphsIn(doc, { from: shown.from + moved, to: shown.to + moved });
      if (doc.paragraphs.slice(range.first, range.last + 1).every((p) => isFresh(doc, p))) break;
      addAll(range);
      doc = store.place(text, resolved, (i) => needed.has(i), state.lead);
    }
    return { doc, shift: anchorShift(before, doc, anchor) };
  }

  function scheduleRefine(delay: number): void {
    if (state.refining !== null) view.clearTimeout(state.refining);
    state = { ...state, refining: state.doc.stale === 0 ? null : view.setTimeout(refine, delay) };
  }

  function refine(): void {
    state = { ...state, refining: null };
    if (signal.aborted || state.doc.stale === 0) return;
    const deadline = view.performance.now() + REFINE_SLICE_MS;
    const before = state.doc;
    const anchor = paragraphsIn(before, painter.blocksInView(frame(), 0)).first;
    const doc = store.refine(state.snapshot.text, before, () => view.performance.now() > deadline);
    state = { ...state, doc };
    keepView(anchorShift(before, doc, anchor));
    scheduleRefine(0);
  }

  function keepView(shift: number): void {
    if (shift !== 0) {
      painter.fit(frame());
      painter.scrollBlocksBy(shift);
    }
    draw();
  }

  /** One keystroke reaches sync() through several events. Only the first finds anything to draw. */
  function drawIfChanged(): void {
    if (drawn === null || !sameDrawing(drawn.view, drawing())) draw();
  }

  /** Geometry that can reach any paragraph, such as a motion, needs every paragraph laid out for the key. */
  function completeLayout(): void {
    if (state.doc.stale === 0) return;
    state = { ...state, doc: store.place(state.snapshot.text, state.doc.resolved, "all", state.doc.lead) };
    scheduleRefine(0);
  }

  /** Makes the layout and the screen match a sink reading. It records nothing. */
  function commit(now: Snapshot): void {
    const resolved = resolve(state.appearance.applied, state.viewport, state.fontEpoch);
    const textChanged = now.text !== state.snapshot.text;
    const selectionChanged = !sameSelection(now.selection, state.snapshot.selection);
    const layoutChanged = resolved.hash !== state.doc.resolved.hash;
    const placed =
      textChanged || state.lead !== state.doc.lead
        ? { doc: store.place(now.text, resolved, "all", state.lead), shift: 0 }
        : layoutChanged
          ? placeAroundView(now.text, resolved)
          : { doc: state.doc, shift: 0 };
    state = { ...state, snapshot: now, doc: placed.doc };
    reportEdits();
    if (textChanged || layoutChanged) scheduleRefine(REFINE_DELAY_MS);
    if (placed.shift !== 0) keepView(placed.shift);
    else drawIfChanged();
    if ((textChanged || selectionChanged || layoutChanged) && painter.reveal()) draw();
    announce({ text: textChanged, selection: selectionChanged, appearance: false });
  }

  /** `composed` is the id of a composition whose steps were reported as they happened. */
  function record(edit: Edit, before: SinkSelection, after: SinkSelection, origin: "typing" | "atomic", composed?: number): void {
    const entry: HistoryEntry = { ...edit, id: composed ?? nextEntry++, before, after };
    const history = reduceHistory(state.history, { type: "record", entry, origin, at: view.performance.now() });
    state = { ...state, history };
    if (composed === undefined) report(edit, "edit", nextUndo(history)?.id ?? entry.id);
  }

  /**
   * Every listener ends here. It compares the sink with the last reading, so it does not matter which
   * event came first or how many times it runs.
   */
  function sync(): void {
    if (signal.aborted) return;
    const now = sink.read();
    if (state.ime.phase === "idle") {
      const before = state.snapshot;
      const edit = deriveEdit(before, now);
      if (edit !== null) record(edit, before.selection, now.selection, "typing");
      else if (!sameSelection(before.selection, now.selection)) {
        state = { ...state, history: reduceHistory(state.history, { type: "seal" }) };
      }
    } else {
      const step = deriveEdit(state.snapshot, now);
      if (step !== null) report(step, "edit", state.ime.entry);
    }
    commit(now);
  }

  /** The one path for a change the user did not type: edit(), paste. Always its own history entry. */
  function replace(start: number, end: number, text: string, caret: "keep" | "after"): void {
    sync();
    const before = state.snapshot;
    const removed = before.text.slice(start, end);
    sink.write(start, end, text);
    if (caret === "after") sink.select(caretAt(start + text.length));
    const now = sink.read();
    if (removed !== text) record({ start, removed, inserted: text }, before.selection, now.selection, "atomic");
    commit(now);
  }

  /** Writes text over the selection and lets sync() find it, as it finds what the keyboard typed. */
  function type(text: string): void {
    sync();
    const { start, end } = state.snapshot.selection;
    sink.write(start, end, text);
    sink.select(caretAt(start + text.length));
    sync();
  }

  function travel(direction: "undo" | "redo"): boolean {
    if (state.ime.phase !== "idle") return false;
    sync();
    const entry = direction === "undo" ? nextUndo(state.history) : nextRedo(state.history);
    if (entry === null) return false;
    if (direction === "undo") {
      sink.write(entry.start, entry.start + entry.inserted.length, entry.removed);
      sink.select(entry.before);
      report({ start: entry.start, removed: entry.inserted, inserted: entry.removed }, "undo", entry.id);
    } else {
      sink.write(entry.start, entry.start + entry.removed.length, entry.inserted);
      sink.select(entry.after);
      report(entry, "redo", entry.id);
    }
    state = { ...state, history: reduceHistory(state.history, { type: direction }) };
    commit(sink.read());
    return true;
  }

  function setSelection(anchor: number, head: number, affinity: Affinity, goalInline: number | null): void {
    const direction = head === anchor ? "none" : head < anchor ? "backward" : "forward";
    sink.select({ start: Math.min(anchor, head), end: Math.max(anchor, head), direction });
    const ends = { anchor: offset(anchor), head: offset(head) };
    const key = state.doc.resolved.hash;
    state = {
      ...state,
      memory: {
        goalInline: goalInline === null ? null : stamp(goalInline, ends, key),
        affinity: stamp(affinity, ends, key),
      },
    };
    sync();
  }

  function perform(action: Exclude<KeyAction, { kind: "native" }>): void {
    switch (action.kind) {
      case "move": {
        completeLayout();
        const selection = editorSelection();
        const moved = move(state.doc, selection, state.memory, action.motion);
        setSelection(action.extend ? selection.anchor : moved.head, moved.head, moved.affinity, moved.goalInline);
        return;
      }
      case "collapse": {
        const { start, end } = state.snapshot.selection;
        const edge = action.edge === "start" ? start : end;
        setSelection(edge, edge, "downstream", null);
        return;
      }
      case "undo":
        travel("undo");
        return;
      case "redo":
        travel("redo");
        return;
      case "selectAll":
        setSelection(0, state.snapshot.text.length, "downstream", null);
        return;
      case "insert":
        type(action.text);
        return;
      case "inert":
        return;
      default: {
        const _exhaustive: never = action;
        return _exhaustive;
      }
    }
  }

  function applyRequestedAppearance(): void {
    const { applied, requested } = state.appearance;
    if (applied === requested) return;
    state = { ...state, appearance: { applied: requested, requested } };
    sync();
    announce({ text: false, selection: false, appearance: true });
  }

  /** Ends a composition as one history entry, once the events that trail compositionend have run. */
  function settle(): void {
    if (state.ime.phase !== "settling") return;
    const { before, timer, entry } = state.ime;
    view.clearTimeout(timer);
    state = { ...state, ime: { phase: "idle" } };
    const now = sink.read();
    const step = deriveEdit(state.snapshot, now);
    if (step !== null) report(step, "edit", entry);
    const edit = deriveEdit(before, now);
    if (edit !== null) record(edit, before.selection, now.selection, "atomic", entry);
    commit(now);
    applyRequestedAppearance();
  }

  function abandonComposition(): void {
    if (state.ime.phase === "settling") view.clearTimeout(state.ime.timer);
    state = { ...state, ime: { phase: "idle" } };
  }

  sink.on("keydown", (event) => {
    // Before a key can start a composition: the sheet may have been moved since the last drawing.
    placeSink();
    if (state.ime.phase !== "idle") return;
    sync();
    const { start, end } = state.snapshot.selection;
    const action = actionForKey(
      {
        key: event.key,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        isComposing: event.isComposing,
        keyCode: event.keyCode,
      },
      { direction: state.appearance.applied.direction, platform, selectionIsEmpty: start === end },
    );
    if (action.kind === "native") {
      const composing = event.isComposing || event.keyCode === IME_KEY_CODE;
      if (oneParagraph && event.key === "Enter" && !composing) event.preventDefault();
      return;
    }
    event.preventDefault();
    perform(action);
  });

  sink.on("beforeinput", (event) => {
    // Native undo never runs. An undo asked for some other way than the keys still gets the core's.
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      travel(event.inputType === "historyUndo" ? "undo" : "redo");
      return;
    }
    if (oneParagraph && (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph")) {
      event.preventDefault();
      return;
    }
    sync();
  });

  sink.on("input", sync);

  sink.on("compositionstart", () => {
    settle();
    sync();
    const { text, selection } = state.snapshot;
    state = { ...state, ime: { phase: "composing", before: state.snapshot, tail: text.length - selection.end, entry: nextEntry++ } };
    sync();
  });

  sink.on("compositionupdate", sync);

  sink.on("compositionend", () => {
    if (state.ime.phase !== "composing") return;
    // WebKit can deliver the committed text after compositionend, so the entry is recorded one task later.
    const timer = view.setTimeout(settle, 0);
    state = { ...state, ime: { phase: "settling", before: state.ime.before, timer, entry: state.ime.entry } };
    sync();
  });

  sink.on("paste", (event) => {
    if (state.ime.phase !== "idle" || event.clipboardData === null) return;
    event.preventDefault();
    const pasted = entering(event.clipboardData.getData("text/plain"));
    const { start, end } = sink.read().selection;
    replace(start, end, pasted, "after");
  });

  sink.on("focus", sync);
  sink.on("blur", sync);
  sink.onSelectionChange(sync);

  painter.scroller.addEventListener("scroll", draw, { signal });

  painter.scroller.addEventListener(
    "wheel",
    (event) => {
      const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
      if (state.appearance.applied.direction !== "tbRl" || !vertical || event.ctrlKey) return;
      event.preventDefault();
      const px = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * WHEEL_LINE_PX;
      painter.scroller.scrollLeft -= px;
    },
    { signal, passive: false },
  );

  function hitAt(clientX: number, clientY: number): ReturnType<typeof hitTest> {
    return hitTest(state.doc, pointInDocument(frame(), painter.pointOnSurface(clientX, clientY)));
  }

  attachPointer(
    {
      target: painter.scroller,
      platform,
      text: () => state.snapshot.text,
      selection: editorSelection,
      hit: hitAt,
      select: (anchor, head, affinity) => setSelection(anchor, head, affinity, null),
      focus: () => sink.focus(),
    },
    signal,
  );

  const resizeObserver = new ResizeObserver(() => {
    state = { ...state, viewport: readViewport() };
    sync();
  });
  resizeObserver.observe(container);

  // WebKit drops a FontFaceSet no script holds, and its listeners with it, so destroy() holds it.
  const fontSet = container.ownerDocument.fonts;
  const onFontsLoaded = (): void => {
    measurer.invalidate();
    state = { ...state, fontEpoch: fonts.epoch() };
    sync();
  };
  fontSet.addEventListener("loadingdone", onFontsLoaded);

  draw();

  return {
    text: () => sink.read().text,

    setText(text) {
      abandonComposition();
      sink.reset(entering(text));
      unreported = [];
      state = { ...state, history: EMPTY_HISTORY, memory: NO_MEMORY };
      commit(sink.read());
    },

    edit(target, replacement) {
      if (state.ime.phase !== "idle") return false;
      const length = sink.read().text.length;
      replace(Math.min(target.start, length), Math.min(target.end, length), entering(replacement), "keep");
      return true;
    },

    select(target, opts) {
      if (state.ime.phase !== "idle") return;
      const length = sink.read().text.length;
      const start = Math.min(target.start, length);
      const end = Math.min(target.end, length);
      if (opts?.backward === true) setSelection(end, start, "downstream", null);
      else setSelection(start, end, "downstream", null);
    },

    selection() {
      sync();
      return editorSelection();
    },

    caretRect() {
      sync();
      return caretInViewport(state.doc, frame(), editorSelection(), painter.surfaceOrigin());
    },

    offsetAt(x, y) {
      sync();
      return hitAt(x, y).offset;
    },

    setHighlights(ranges, current) {
      state = { ...state, highlights: { ranges, current: current ?? null } };
      redraw();
    },

    setMarks(marks) {
      state = { ...state, marks };
      redraw();
    },

    setLead(lead) {
      const next = normalLead(lead);
      if (sameLead(next, state.lead)) return;
      state = { ...state, lead: next };
      sync();
    },

    rangeRects(target) {
      if (drawn === null) return [];
      const { view, frame: at, origin } = drawn;
      return lineBoxes(view.doc, target, ALL_BLOCKS).map((box) => {
        const rect = rectOnSurface(at, box);
        return { ...rect, x: rect.x + origin.x, y: rect.y + origin.y };
      });
    },

    scrollBy(delta) {
      painter.scrollBlocksBy(delta);
    },

    appearance: () => state.appearance.requested,

    setAppearance(appearance) {
      if (sameAppearance(appearance, state.appearance.requested)) return;
      state = { ...state, appearance: { applied: state.appearance.applied, requested: appearance } };
      if (state.ime.phase === "idle") applyRequestedAppearance();
    },

    undo: () => travel("undo"),
    redo: () => travel("redo"),

    suspend(): SuspendToken {
      sync();
      const captured: Suspension = { selection: state.snapshot.selection, scroll: painter.scrollPosition() };
      state = { ...state, suspended: captured };
      draw();
      return {
        start: offset(captured.selection.start),
        end: offset(captured.selection.end),
        resume() {
          if (signal.aborted) return;
          sink.focus();
          if (state.suspended !== captured) return;
          state = { ...state, suspended: null };
          sync();
          const current = state.snapshot.selection;
          const untouched = current.start === captured.selection.start && current.end === captured.selection.end;
          if (!untouched) return;
          sink.select(captured.selection);
          sync();
          painter.scrollTo(captured.scroll);
          draw();
        },
      };
    },

    info() {
      const idle = state.ime.phase === "idle";
      return {
        canUndo: idle && nextUndo(state.history) !== null,
        canRedo: idle && nextRedo(state.history) !== null,
        composing: !idle,
        effectiveSize: state.doc.resolved.em,
        charsPerLine: state.doc.resolved.chars,
        reduced: state.doc.resolved.reduced,
        latin: { family: state.doc.resolved.latin.pairing.family, scale: state.doc.resolved.latin.scale, source: state.doc.resolved.latin.pairing.source },
        margin: state.doc.resolved.margin,
        blockExtent: blockExtent(state.doc, fit),
      };
    },

    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    onEdit(listener) {
      editListeners.add(listener);
      return () => {
        editListeners.delete(listener);
      };
    },

    onPaint(listener) {
      paintListeners.add(listener);
      return () => {
        paintListeners.delete(listener);
      };
    },

    focus() {
      sink.focus();
      sync();
    },

    destroy() {
      if (signal.aborted) return;
      if (state.pending !== null) view.cancelAnimationFrame(state.pending.frame);
      if (state.refining !== null) view.clearTimeout(state.refining);
      abandonComposition();
      lifetime.abort();
      fontSet.removeEventListener("loadingdone", onFontsLoaded);
      resizeObserver.disconnect();
      listeners.clear();
      editListeners.clear();
      paintListeners.clear();
      painter.destroy();
      releaseStyle();
    },
  };
}
