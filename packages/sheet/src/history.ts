import type { Edit, SinkSelection } from "./edit";

export interface HistoryEntry extends Edit {
  /** Given when the entry is recorded. Typing merged into the entry keeps it. */
  readonly id: number;
  readonly before: SinkSelection;
  readonly after: SinkSelection;
}

/** The newest entry is still growing: typing of this kind, last touched at this time. */
interface OpenRun {
  readonly kind: "insert" | "delete";
  readonly at: number;
}

export interface History {
  /** Oldest first. The last entry is the next to undo. */
  readonly done: readonly HistoryEntry[];
  /** The last entry is the next to redo. */
  readonly undone: readonly HistoryEntry[];
  readonly open: OpenRun | null;
}

export type HistoryAction =
  /** `typing` may merge into the newest entry. `atomic` is always its own entry: a paste, a programmatic edit, a composition. */
  | { readonly type: "record"; readonly entry: HistoryEntry; readonly origin: "typing" | "atomic"; readonly at: number }
  /** The caret moved without an edit, so the next typing starts a new entry. */
  | { readonly type: "seal" }
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "clear" };

export const EMPTY_HISTORY: History = { done: [], undone: [], open: null };

export const MERGE_WINDOW_MS = 1000;
export const HISTORY_LIMIT = 1000;

const isCaret = (selection: SinkSelection): boolean => selection.start === selection.end;

function kindOf(entry: HistoryEntry): OpenRun["kind"] {
  return entry.inserted === "" ? "delete" : "insert";
}

/** Typing keeps a run open unless it is a newline or it deleted a selection. */
function opens(entry: HistoryEntry): boolean {
  if (entry.inserted.includes("\n")) return false;
  return kindOf(entry) === "insert" || isCaret(entry.before);
}

function merged(last: HistoryEntry, open: OpenRun, entry: HistoryEntry, at: number): HistoryEntry | null {
  const continues =
    kindOf(entry) === open.kind &&
    at - open.at < MERGE_WINDOW_MS &&
    opens(entry) &&
    isCaret(entry.before) &&
    isCaret(last.after) &&
    entry.before.start === last.after.start;
  if (!continues) return null;

  if (open.kind === "insert") {
    if (entry.removed !== "" || entry.start !== last.start + last.inserted.length) return null;
    return { ...last, inserted: last.inserted + entry.inserted, after: entry.after };
  }
  if (entry.start + entry.removed.length === last.start) {
    return { ...last, start: entry.start, removed: entry.removed + last.removed, after: entry.after };
  }
  if (entry.start === last.start) {
    return { ...last, removed: last.removed + entry.removed, after: entry.after };
  }
  return null;
}

export function reduceHistory(history: History, action: HistoryAction): History {
  switch (action.type) {
    case "record": {
      const { entry, origin, at } = action;
      if (origin === "atomic") {
        return { done: [...history.done, entry].slice(-HISTORY_LIMIT), undone: [], open: null };
      }
      const last = history.done[history.done.length - 1];
      const grown = history.open === null || last === undefined ? null : merged(last, history.open, entry, at);
      const open = opens(entry) ? { kind: kindOf(entry), at } : null;
      if (grown !== null) return { done: [...history.done.slice(0, -1), grown], undone: [], open };
      return { done: [...history.done, entry].slice(-HISTORY_LIMIT), undone: [], open };
    }
    case "seal":
      return history.open === null ? history : { ...history, open: null };
    case "undo": {
      const entry = history.done[history.done.length - 1];
      if (entry === undefined) return history;
      return { done: history.done.slice(0, -1), undone: [...history.undone, entry], open: null };
    }
    case "redo": {
      const entry = history.undone[history.undone.length - 1];
      if (entry === undefined) return history;
      return { done: [...history.done, entry], undone: history.undone.slice(0, -1), open: null };
    }
    case "clear":
      return EMPTY_HISTORY;
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

export function nextUndo(history: History): HistoryEntry | null {
  return history.done[history.done.length - 1] ?? null;
}

export function nextRedo(history: History): HistoryEntry | null {
  return history.undone[history.undone.length - 1] ?? null;
}
