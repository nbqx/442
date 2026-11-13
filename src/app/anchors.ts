import { noteOrder, type NoteEntry, type Span } from "./annotated";

/** A note while the document is open. The id is its identity for the session and is not in the file. */
export interface Note extends NoteEntry {
  readonly id: number;
}

/** `removed` characters at `start` became `inserted` characters. */
export interface SpanEdit {
  readonly start: number;
  readonly removed: number;
  readonly inserted: number;
}

/**
 * Where an anchor is after an edit. Text typed at either edge of the string stays outside it, text
 * typed inside joins it, and a deletion takes what it covers. An anchor whose string is gone is an
 * empty span after whatever replaced it, and from then on it stays after text typed at its place.
 */
export function mapSpan(span: Span, edit: SpanEdit): Span {
  const { start: s, removed, inserted } = edit;
  const e = s + removed;
  const shift = inserted - removed;
  const after = (p: number): number => (p < s ? p : p >= e ? p + shift : s + inserted);
  const before = (p: number): number => (p <= s ? p : p >= e ? p + shift : s + inserted);
  const start = after(span.start);
  return { start, end: span.start === span.end ? start : before(span.end) };
}

/** One change of the text as the sheet reports it: an edit, or an entry of its undo history going back or forth. */
export interface TextChange {
  readonly start: number;
  readonly removed: string;
  readonly inserted: string;
  readonly cause: "edit" | "undo" | "redo";
  /** The undo entry the change belongs to. Typing that the sheet merges into one entry shares one. */
  readonly entry: number;
}

/** Entries the sheet has long dropped are forgotten past this many. */
const REMEMBERED = 1200;

/**
 * Moves anchors with the text. A deletion loses where an anchor was, so the anchors are kept as they
 * stood before each undo entry and are put back when the entry is undone, and likewise for redo. A
 * note made after the entry has no kept place and is mapped through the change instead.
 */
export interface AnchorTracker {
  apply<N extends Note>(notes: readonly N[], change: TextChange): readonly N[];
  /** For a text that was replaced as a whole, whose undo history is gone. */
  forget(): void;
}

export function createAnchorTracker(): AnchorTracker {
  const before = new Map<number, ReadonlyMap<number, Span>>();
  const after = new Map<number, ReadonlyMap<number, Span>>();
  const keep = (notes: readonly Note[]): ReadonlyMap<number, Span> => new Map(notes.map((n) => [n.id, n.range]));

  return {
    apply(notes, change) {
      const edit: SpanEdit = { start: change.start, removed: change.removed.length, inserted: change.inserted.length };
      let kept: ReadonlyMap<number, Span> | undefined;
      if (change.cause === "edit") {
        after.clear();
        if (!before.has(change.entry)) {
          before.set(change.entry, keep(notes));
          for (const oldest of before.keys()) {
            if (before.size <= REMEMBERED) break;
            before.delete(oldest);
          }
        }
      } else if (change.cause === "undo") {
        after.set(change.entry, keep(notes));
        kept = before.get(change.entry);
      } else {
        kept = after.get(change.entry);
      }
      return notes.map((note) => ({ ...note, range: kept?.get(note.id) ?? mapSpan(note.range, edit) }));
    },
    forget() {
      before.clear();
      after.clear();
    },
  };
}

/** How a note's number is shown beside its string and at the head of its note. */
export const noteLabel = (number: number): string => `*${number}`;

/** How a note's string is shown in front of the note: in 【】, or not at all once the string is gone. Newlines are dropped. */
export const noteHead = (string: string): string => (string === "" ? "" : `【${string.replace(/\n/g, "")}】`);

/** The notes in reading order of their strings. A note's number is its place here plus one. */
export function numbered<N extends NoteEntry>(notes: readonly N[]): readonly N[] {
  return [...notes].sort(noteOrder);
}

/** The note whose string holds a caret position, ends included. The innermost when strings nest. */
export function noteAt<N extends NoteEntry>(notes: readonly N[], offset: number): N | null {
  const holding = notes.filter((n) => n.range.start <= offset && offset <= n.range.end);
  return holding.reduce<N | null>((best, n) => (best === null || n.range.end - n.range.start < best.range.end - best.range.start ? n : best), null);
}
