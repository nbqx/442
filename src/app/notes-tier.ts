import { mount, range, type Lead, type SheetHandle } from "@memo/sheet";
import { noteLabel } from "./anchors";
import type { SheetAppearance } from "./appearance";
import { estimatedWidth, notesInView, placeNotes, type PlacedNote } from "./placement";

export interface TierNote {
  readonly id: number;
  readonly number: number;
  /** What a sheet for the note is mounted with. A mounted sheet holds the note's text from then on. */
  readonly text: string;
  /** Shown in front of the note's text and wrapped with it, but not part of it. Empty for none. */
  readonly head: string;
  /** The centre of the text column that holds the end of the note's string, in viewport px. */
  readonly column: number;
}

/** Everything the lower tier shows, as one value. show() makes the tier match it. */
export interface TierView {
  /** In reading order. */
  readonly notes: readonly TierNote[];
  readonly appearance: SheetAppearance;
  /** The blank a note's sheet keeps above and below its columns, in px. It sizes a note that is not mounted yet. */
  readonly margin: number;
  /** The text's left end in viewport px. See Placement.floor. */
  readonly floor: number;
  /** The note whose string holds the text's caret. */
  readonly current: number | null;
  /** The note that has the caret. It stays mounted wherever it is. */
  readonly editing: number | null;
}

export interface TierEvents {
  edited(id: number, text: string): void;
  /** Enter, outside a composition. */
  entered(id: number): void;
  focused(id: number): void;
  /** A note's sheet drew itself, so its size may have changed. */
  resized(): void;
  /** A wheel over the tier, as a distance toward the end of the text. */
  scrolled(delta: number): void;
}

export interface NotesTier {
  show(view: TierView): void;
  /** Gives a mounted note the caret, at the end of its text. Returns where the note sits, or null when it is not mounted. */
  focus(id: number): PlacedNote | null;
  sheet(id: number): SheetHandle | null;
  /** The note an event target is in. */
  noteOf(target: EventTarget | null): number | null;
  /** Unmounts every note. */
  clear(): void;
}

interface Mounted {
  readonly el: HTMLElement;
  readonly number: HTMLElement;
  readonly sheet: SheetHandle;
  appearance: SheetAppearance;
  width: number;
  placed: PlacedNote;
}

/** Notes this far outside the window are mounted too, so a scroll does not show an empty tier. */
const AROUND_PX = 240;
const GAP_EM = 1.5;
const WHEEL_LINE_PX = 16;
/** A note's width settles in two passes: placed by estimate, then by the mounted sheets' own extents. */
const MAX_PASSES = 4;
/** A head is set heavier than its note, as a printed annotation sets its 【】 heading. */
const HEAD_WEIGHT = 600;

const leadOf = (note: TierNote): Lead => ({ text: note.head, weight: HEAD_WEIGHT });

/** Writes a style or data value only when it differs, so a pass that moves nothing leaves the DOM alone. */
function set<K extends string>(target: { [key in K]?: string }, key: K, value: string): void {
  if (target[key] !== value) target[key] = value;
}

export function createNotesTier(el: HTMLElement, events: TierEvents): NotesTier {
  const doc = el.ownerDocument;
  const mounted = new Map<number, Mounted>();
  let showing = false;
  let again = false;
  /** The tier's box in the viewport. Read once per size, so a pass reads no layout. */
  let bounds: DOMRect | null = null;
  let shownEm = 0;

  const make = (className: string): HTMLDivElement => {
    const element = doc.createElement("div");
    element.className = className;
    return element;
  };

  function noteOf(target: EventTarget | null): number | null {
    const note = target instanceof Element ? target.closest<HTMLElement>(".note") : null;
    const id = note === null || !el.contains(note) ? undefined : note.dataset["id"];
    return id === undefined ? null : Number(id);
  }

  function add(note: TierNote, appearance: SheetAppearance): Mounted {
    const box = make("note");
    box.dataset["id"] = String(note.id);
    const number = make("note-number");
    const host = make("note-sheet");
    box.append(host, number);
    el.append(box);
    const sheet = mount(host, { text: note.text, appearance, fit: "content", paragraphs: "one", lead: leadOf(note) });
    sheet.onEdit(() => events.edited(note.id, sheet.text()));
    sheet.onPaint(() => events.resized());
    const entry: Mounted = { el: box, number, sheet, appearance, width: sheet.info().blockExtent, placed: { id: note.id, left: 0, right: 0 } };
    mounted.set(note.id, entry);
    return entry;
  }

  function remove(id: number): void {
    const entry = mounted.get(id);
    if (entry === undefined) return;
    entry.sheet.destroy();
    entry.el.remove();
    mounted.delete(id);
  }

  /** One pass. Returns true when a sheet's own width differs from the width the pass placed it with. */
  function pass(view: TierView): boolean {
    const em = view.appearance.size;
    const pitch = em * view.appearance.linePitch;
    const tier = (bounds ??= el.getBoundingClientRect());
    const [any] = mounted.values();
    const perColumn = any?.sheet.info().charsPerLine ?? Math.floor((tier.height - 2 * view.margin) / em);
    const boxes = view.notes.map((note) => ({
      id: note.id,
      column: note.column,
      width: mounted.get(note.id)?.width ?? estimatedWidth(note.head.length + note.text.length, perColumn, em, pitch),
    }));
    const placed = placeNotes(boxes, { column: em, gap: em * GAP_EM, floor: view.floor });
    const wanted = notesInView(placed, tier.width, AROUND_PX);
    if (view.editing !== null) wanted.add(view.editing);

    for (const id of [...mounted.keys()]) if (!wanted.has(id)) remove(id);
    let moved = false;
    view.notes.forEach((note, i) => {
      if (!wanted.has(note.id)) return;
      const at = placed[i];
      if (at === undefined) return;
      const entry = mounted.get(note.id) ?? add(note, view.appearance);
      if (entry.appearance !== view.appearance) {
        entry.appearance = view.appearance;
        entry.sheet.setAppearance(view.appearance);
      }
      entry.sheet.setLead(leadOf(note));
      entry.width = entry.sheet.info().blockExtent;
      if (entry.width !== boxes[i]?.width) moved = true;
      entry.placed = at;
      set(entry.el.style, "left", `${at.left - tier.left}px`);
      set(entry.el.style, "width", `${entry.width}px`);
      set(entry.el.dataset, "current", String(note.id === view.current));
      if (entry.number.textContent !== noteLabel(note.number)) entry.number.textContent = noteLabel(note.number);
    });
    if (em !== shownEm) el.style.setProperty("--note-em", `${em}px`);
    shownEm = em;
    return moved;
  }

  new ResizeObserver(() => {
    bounds = null;
    events.resized();
  }).observe(el);

  // A press on the blank between notes must not take focus from the editor that has the caret.
  el.addEventListener("mousedown", (event) => {
    if (noteOf(event.target) === null) event.preventDefault();
  });

  el.addEventListener("focusin", (event) => {
    const id = noteOf(event.target);
    if (id !== null) events.focused(id);
  });

  el.addEventListener("keydown", (event) => {
    const id = noteOf(event.target);
    if (id === null || event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    events.entered(id);
  });

  el.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
      const distance = vertical ? event.deltaY : -event.deltaX;
      events.scrolled(event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? distance : distance * WHEEL_LINE_PX);
    },
    { capture: true, passive: false },
  );

  return {
    show(view) {
      if (showing) {
        again = true;
        return;
      }
      showing = true;
      try {
        for (let round = 0; round < MAX_PASSES; round++) {
          again = false;
          if (!pass(view) && !again) break;
        }
      } finally {
        showing = false;
      }
    },

    focus(id) {
      const entry = mounted.get(id);
      if (entry === undefined) return null;
      const end = entry.sheet.text().length;
      entry.sheet.focus();
      entry.sheet.select(range(end, end));
      return entry.placed;
    },

    sheet: (id) => mounted.get(id)?.sheet ?? null,
    noteOf,

    clear() {
      for (const id of [...mounted.keys()]) remove(id);
    },
  };
}
