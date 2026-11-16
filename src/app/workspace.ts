import { range, type SheetHandle, type SideMark } from "@memo/sheet";
import { createAnchorTracker, noteAt, noteHead, noteLabel, numbered, type Note } from "./anchors";
import { fileOffsetIn, parseAnnotated, textOffsetIn, writeAnnotated, type NoteEntry } from "./annotated";
import { noteAppearance, sheetAppearance, type Appearance, type SheetAppearance } from "./appearance";
import type { ActiveEditor, NoteCommands } from "./command-types";
import { MODE_SPECS, type Mode, type Tiers } from "./mode";
import type { AppearanceTarget } from "./mode-fade";
import { createNotesTier, type TierNote } from "./notes-tier";

/** The document as the file holds it, whatever the mode shows. */
export interface TextSource {
  text(): string;
  setText(text: string): void;
}

export interface WorkspaceDeps {
  /** The text's sheet, already mounted in `textEl`. */
  readonly body: SheetHandle;
  readonly textEl: HTMLElement;
  readonly notesEl: HTMLElement;
  readonly appearance: Appearance;
}

export interface Inspection {
  readonly mode: Mode;
  /** In reading order: a note's number is its index plus one. */
  readonly notes: readonly { readonly id: number; readonly start: number; readonly end: number; readonly note: string }[];
  /** The id of the note that has the caret. */
  readonly editing: number | null;
}

/**
 * The text's sheet, the lower tier and the mode, as one thing. While the mode shows notes, the
 * text's sheet and `notes` are the document and the file's text is written from them. In the other
 * modes the sheet's text is the file's text.
 */
export interface Workspace extends AppearanceTarget, TextSource {
  /** The editor that has the caret: the text's sheet or a note's. */
  readonly active: ActiveEditor;
  readonly notes: NoteCommands;
  /** The file's text may have changed. */
  onChange(listener: () => void): () => void;
  /**
   * Gives the caret to the editor a press landed in, before a menu opens over it. False when the
   * press landed in no editor, on the blank of the lower tier, and no menu should open.
   */
  activate(target: EventTarget | null): boolean;
  inspect(): Inspection;
}

/** Blank kept between the window's left edge and a note at the text's end, in px. */
const EDGE_PX = 8;
const END_OF_TEXT = Number.MAX_SAFE_INTEGER;

export function createWorkspace(deps: WorkspaceDeps): Workspace {
  const { body, textEl, notesEl } = deps;
  const tracker = createAnchorTracker();
  const listeners = new Set<() => void>();
  let appearance = deps.appearance;
  /** null while the mode shows the file as it is. */
  let notes: readonly Note[] | null = null;
  let nextId = 1;
  let editing: number | null = null;
  /** The note whose string holds the text's caret. */
  let caretNote: number | null = null;
  let noteLook: { readonly from: Appearance; readonly size: number; readonly value: SheetAppearance } | null = null;
  let written: { readonly text: string; readonly notes: readonly Note[]; readonly file: string } | null = null;

  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const withIds = (entries: readonly NoteEntry[]): Note[] => entries.map((entry) => ({ ...entry, id: nextId++ }));

  function noteStyle(): SheetAppearance {
    const size = body.info().effectiveSize;
    if (noteLook === null || noteLook.from !== appearance || noteLook.size !== size) {
      noteLook = { from: appearance, size, value: noteAppearance(appearance, size) };
    }
    return noteLook.value;
  }

  function columnOf(note: Note): number {
    const { start, end } = note.range;
    const boxes = body.rangeRects(range(Math.max(start, end - 1), end));
    const box = boxes[boxes.length - 1] ?? body.rangeRects(range(end, end))[0];
    return box === undefined ? 0 : box.x + box.width / 2;
  }

  function render(): void {
    if (notes === null) return;
    const lastColumn = body.rangeRects(range(END_OF_TEXT, END_OF_TEXT))[0];
    const { margin, effectiveSize } = body.info();
    const look = noteStyle();
    const text = body.text();
    const shown: TierNote[] = numbered(notes).map((note, i) => ({
      id: note.id,
      number: i + 1,
      text: note.note,
      head: noteHead(text.slice(note.range.start, note.range.end)),
      column: columnOf(note),
    }));
    tier.show({
      notes: shown,
      appearance: look,
      margin: (margin * look.size) / effectiveSize,
      floor: Math.min(EDGE_PX, (lastColumn?.x ?? 0) - margin + EDGE_PX),
      current: editing === null ? caretNote : null,
      editing,
    });
  }

  function mark(): void {
    const marks: SideMark[] =
      notes === null
        ? []
        : numbered(notes).map((note, i) => ({ range: range(note.range.start, note.range.end), label: noteLabel(i + 1), emphasis: note.id === editing }));
    body.setMarks(marks);
  }

  function refresh(): void {
    mark();
    render();
  }

  function setEditing(id: number | null): void {
    if (editing === id) return;
    editing = id;
    refresh();
  }

  const tier = createNotesTier(notesEl, {
    edited(id, text) {
      if (notes === null) return;
      notes = notes.map((note) => (note.id === id ? { ...note, note: text } : note));
      changed();
    },
    entered(id) {
      const note = notes?.find((n) => n.id === id);
      if (note === undefined) return;
      body.focus();
      body.select(range(note.range.end, note.range.end));
      setEditing(null);
    },
    focused: (id) => setEditing(id),
    resized: () => render(),
    scrolled: (delta) => body.scrollBy(delta),
  });

  textEl.addEventListener("focusin", () => setEditing(null));

  body.onEdit((edit) => {
    if (notes === null) return;
    notes = tracker.apply(notes, edit);
    mark();
  });
  body.onPaint(render);
  body.onChange((change) => {
    if (change.text) changed();
    if (notes === null || !(change.text || change.selection)) return;
    const holding = noteAt(notes, body.selection().head)?.id ?? null;
    if (holding === caretNote) return;
    caretNote = holding;
    render();
  });

  function layoutTiers(tiers: Tiers): void {
    const share = tiers.kind === "two" ? tiers.text : 1;
    textEl.style.bottom = `${(1 - share) * 100}%`;
    notesEl.style.top = `${share * 100}%`;
    notesEl.hidden = tiers.kind === "one";
  }

  const editor = (): SheetHandle => (editing === null ? null : tier.sheet(editing)) ?? body;

  function focusNote(id: number): void {
    editing = id;
    refresh();
    const at = tier.focus(id);
    if (at === null) return;
    const { left, right } = notesEl.getBoundingClientRect();
    if (at.left < left + EDGE_PX) body.scrollBy(left + EDGE_PX - at.left);
    else if (at.right > right - EDGE_PX) body.scrollBy(right - EDGE_PX - at.right);
  }

  /** The text a change of mode puts in the sheet replaces all of it, so the undo history and its kept anchors go. */
  function replaceText(text: string, caret: number): void {
    body.setText(text);
    body.select(range(caret, caret));
    tracker.forget();
  }

  function enterNotes(): void {
    const file = body.text();
    const parsed = parseAnnotated(file);
    if (parsed.notes.length > 0) replaceText(parsed.text, textOffsetIn(file, body.selection().head));
    notes = withIds(parsed.notes);
  }

  function leaveNotes(): void {
    const doc = { text: body.text(), notes: notes ?? [] };
    const held = doc.notes.find((note) => note.id === editing);
    const caret = held === undefined ? body.selection().head : held.range.end;
    notes = null;
    editing = null;
    caretNote = null;
    tier.clear();
    if (doc.notes.length > 0) replaceText(writeAnnotated(doc), fileOffsetIn(doc, caret));
  }

  function fileText(): string {
    const text = body.text();
    if (notes === null) return text;
    if (written === null || written.text !== text || written.notes !== notes) written = { text, notes, file: writeAnnotated({ text, notes }) };
    return written.file;
  }

  const target = (): Note | null => {
    if (notes === null) return null;
    if (editing !== null) return notes.find((note) => note.id === editing) ?? null;
    return noteAt(notes, body.selection().head);
  };

  const selected = (): { start: number; end: number } => {
    const { anchor, head } = body.selection();
    return { start: Math.min(anchor, head), end: Math.max(anchor, head) };
  };

  layoutTiers(MODE_SPECS[appearance.mode].tiers);
  if (MODE_SPECS[appearance.mode].annotated) notes = [];

  return {
    appearance: () => appearance,

    setAppearance(next) {
      const was = MODE_SPECS[appearance.mode];
      const now = MODE_SPECS[next.mode];
      appearance = next;
      if (!was.annotated && now.annotated) enterNotes();
      if (was.annotated && !now.annotated) leaveNotes();
      layoutTiers(now.tiers);
      body.setAppearance(sheetAppearance(next));
      refresh();
    },

    text: fileText,

    setText(file) {
      tier.clear();
      editing = null;
      caretNote = null;
      tracker.forget();
      if (notes === null) {
        body.setText(file);
        return;
      }
      const parsed = parseAnnotated(file);
      body.setText(parsed.text);
      notes = withIds(parsed.notes);
      refresh();
    },

    active: {
      text: () => editor().text(),
      edit: (at, replacement) => editor().edit(at, replacement),
      select: (at, opts) => editor().select(at, opts),
      selection: () => editor().selection(),
      caretRect: () => editor().caretRect(),
      offsetAt: (x, y) => editor().offsetAt(x, y),
      setHighlights: (ranges, current) => editor().setHighlights(ranges, current),
      rangeRects: (at) => editor().rangeRects(at),
      onPaint: (listener) => editor().onPaint(listener),
      suspend() {
        const held = editor();
        const token = held.suspend();
        // A note's sheet can be gone by the time a menu closes: its note was deleted, or the mode was left.
        const resume = (): void => (held === body || held === editor() ? token.resume() : body.focus());
        return { start: token.start, end: token.end, resume };
      },
      info() {
        const { canUndo, canRedo, composing } = editor().info();
        return { ...body.info(), canUndo, canRedo, composing };
      },
      focus: () => editor().focus(),
    },

    notes: {
      canCreate() {
        if (notes === null || editing !== null || body.info().composing) return false;
        const { start, end } = selected();
        return start !== end;
      },
      create() {
        if (notes === null || editing !== null) return;
        const { start, end } = selected();
        if (start === end) return;
        const id = nextId++;
        notes = [...notes, { id, range: { start, end }, note: "" }];
        body.select(range(end, end));
        refresh();
        changed();
        // The menu that ran this gives the caret back to the text when it closes, just after this returns.
        queueMicrotask(() => focusNote(id));
      },
      canDelete: () => target() !== null,
      delete() {
        const note = target();
        if (notes === null || note === null) return;
        notes = notes.filter((n) => n.id !== note.id);
        if (editing === note.id) {
          editing = null;
          body.focus();
        }
        caretNote = null;
        refresh();
        changed();
      },
    },

    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    activate(pressed) {
      if (editor().info().composing) return true;
      const id = tier.noteOf(pressed);
      if (id === null && pressed instanceof Node && notesEl.contains(pressed)) return false;
      if (id !== null && id !== editing) focusNote(id);
      else if (id === null && editing !== null) {
        body.focus();
        setEditing(null);
      }
      return true;
    },

    inspect: () => ({
      mode: appearance.mode,
      notes: numbered(notes ?? []).map((note) => ({ id: note.id, start: note.range.start, end: note.range.end, note: note.note })),
      editing,
    }),
  };
}
