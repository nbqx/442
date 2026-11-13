import { describe, expect, test } from "vitest";
import { applyEdit, caretAt, type SinkSelection } from "../src/edit";
import {
  EMPTY_HISTORY,
  HISTORY_LIMIT,
  nextRedo,
  nextUndo,
  reduceHistory,
  type History,
  type HistoryAction,
  type HistoryEntry,
} from "../src/history";

let ids = 0;
const fresh = (): number => ++ids;

const run = (actions: readonly HistoryAction[], from: History = EMPTY_HISTORY): History =>
  actions.reduce(reduceHistory, from);

const typed = (start: number, inserted: string, at: number): HistoryAction => ({
  type: "record",
  origin: "typing",
  at,
  entry: { id: fresh(), start, removed: "", inserted, before: caretAt(start), after: caretAt(start + inserted.length) },
});

const backspaced = (caret: number, removed: string, at: number): HistoryAction => ({
  type: "record",
  origin: "typing",
  at,
  entry: {
    id: fresh(),
    start: caret - removed.length,
    removed,
    inserted: "",
    before: caretAt(caret),
    after: caretAt(caret - removed.length),
  },
});

const forwardDeleted = (caret: number, removed: string, at: number): HistoryAction => ({
  type: "record",
  origin: "typing",
  at,
  entry: { id: fresh(), start: caret, removed, inserted: "", before: caretAt(caret), after: caretAt(caret) },
});

const atomic = (entry: HistoryEntry): HistoryAction => ({ type: "record", origin: "atomic", at: 0, entry });

describe("typing merges into one entry", () => {
  test("contiguous inserts within a second become one entry", () => {
    const history = run([typed(0, "あ", 0), typed(1, "い", 300), typed(2, "う", 900)]);
    expect(history.done).toMatchObject([{ start: 0, removed: "", inserted: "あいう", before: caretAt(0), after: caretAt(3) }]);
  });

  test("the second is measured from the previous keystroke, not from the entry's first", () => {
    const history = run([typed(0, "あ", 0), typed(1, "い", 900), typed(2, "う", 1800)]);
    expect(history.done.length).toBe(1);
  });

  test("a pause of a second starts a new entry", () => {
    const history = run([typed(0, "あ", 0), typed(1, "い", 1000)]);
    expect(history.done.map((entry) => entry.inserted)).toEqual(["あ", "い"]);
  });

  test("typing somewhere else starts a new entry", () => {
    const history = run([typed(0, "あ", 0), typed(5, "い", 100)]);
    expect(history.done.length).toBe(2);
  });

  test("a caret move starts a new entry even when the caret comes back", () => {
    const history = run([typed(0, "あ", 0), { type: "seal" }, typed(1, "い", 100)]);
    expect(history.done.length).toBe(2);
  });

  test("a newline is its own entry and the typing after it starts another", () => {
    const history = run([typed(0, "あ", 0), typed(1, "\n", 100), typed(2, "い", 200), typed(3, "う", 300)]);
    expect(history.done.map((entry) => entry.inserted)).toEqual(["あ", "\n", "いう"]);
  });

  test("backspaces merge, oldest text last", () => {
    const history = run([backspaced(3, "う", 0), backspaced(2, "い", 100), backspaced(1, "あ", 200)]);
    expect(history.done).toMatchObject([{ start: 0, removed: "あいう", inserted: "", before: caretAt(3), after: caretAt(0) }]);
  });

  test("forward deletes merge, in reading order", () => {
    const history = run([forwardDeleted(1, "い", 0), forwardDeleted(1, "う", 100)]);
    expect(history.done).toMatchObject([{ start: 1, removed: "いう", inserted: "", before: caretAt(1), after: caretAt(1) }]);
  });

  test("an insert after deletes is a different kind, so a new entry", () => {
    const history = run([backspaced(2, "い", 0), typed(1, "か", 100)]);
    expect(history.done.length).toBe(2);
  });

  test("typing over a selection and going on is one entry that restores the selection", () => {
    const selection: SinkSelection = { start: 1, end: 3, direction: "forward" };
    const history = run([
      { type: "record", origin: "typing", at: 0, entry: { id: fresh(), start: 1, removed: "いう", inserted: "か", before: selection, after: caretAt(2) } },
      typed(2, "き", 100),
    ]);
    expect(history.done).toMatchObject([{ start: 1, removed: "いう", inserted: "かき", before: selection, after: caretAt(3) }]);
  });

  test("deleting a selection does not absorb the backspace after it", () => {
    const selection: SinkSelection = { start: 1, end: 3, direction: "forward" };
    const history = run([
      { type: "record", origin: "typing", at: 0, entry: { id: fresh(), start: 1, removed: "いう", inserted: "", before: selection, after: caretAt(1) } },
      backspaced(1, "あ", 100),
    ]);
    expect(history.done.length).toBe(2);
  });
});

describe("entry ids", () => {
  test("typing merged into an entry keeps the id the entry was recorded with", () => {
    const first = typed(0, "あ", 0);
    const history = run([first, typed(1, "い", 300), typed(2, "う", 600)]);
    expect(history.done.map((entry) => entry.id)).toEqual([first.type === "record" ? first.entry.id : -1]);
  });

  test("an entry keeps its id through undo and redo", () => {
    const history = run([typed(0, "あ", 0), typed(1, "\n", 10)]);
    const ids = history.done.map((entry) => entry.id);
    const back = run([{ type: "undo" }, { type: "undo" }, { type: "redo" }, { type: "redo" }], history);
    expect(back.done.map((entry) => entry.id)).toEqual(ids);
  });
});

describe("atomic entries", () => {
  const paste: HistoryEntry = { id: fresh(), start: 1, removed: "", inserted: "かき", before: caretAt(1), after: caretAt(3) };

  test("a paste never merges with typing before or after it", () => {
    const history = run([typed(0, "あ", 0), atomic(paste), typed(3, "い", 10)]);
    expect(history.done.map((entry) => entry.inserted)).toEqual(["あ", "かき", "い"]);
  });

  test("two programmatic edits are two entries", () => {
    expect(run([atomic(paste), atomic({ ...paste, start: 3, before: caretAt(3), after: caretAt(5) })]).done.length).toBe(2);
  });
});

describe("undo and redo", () => {
  const history = run([typed(0, "あ", 0), typed(1, "\n", 10), typed(2, "い", 20)]);

  test("undo hands back entries newest first and redo returns them in order", () => {
    const once = reduceHistory(history, { type: "undo" });
    expect(nextUndo(history)?.inserted).toBe("い");
    expect(nextUndo(once)?.inserted).toBe("\n");
    expect(nextRedo(once)?.inserted).toBe("い");
    expect(reduceHistory(once, { type: "redo" }).done).toEqual(history.done);
  });

  test("undoing everything and redoing everything replays the text", () => {
    let state = history;
    let text = "あ\nい";
    for (let entry = nextUndo(state); entry !== null; entry = nextUndo(state)) {
      text = applyEdit(text, { start: entry.start, removed: entry.inserted, inserted: entry.removed });
      state = reduceHistory(state, { type: "undo" });
    }
    expect(text).toBe("");
    for (let entry = nextRedo(state); entry !== null; entry = nextRedo(state)) {
      text = applyEdit(text, entry);
      state = reduceHistory(state, { type: "redo" });
    }
    expect(text).toBe("あ\nい");
    expect(state.done).toEqual(history.done);
  });

  test("a new edit after an undo drops what could be redone", () => {
    const state = run([{ type: "undo" }, typed(2, "う", 5000)], history);
    expect(nextRedo(state)).toBeNull();
    expect(state.done.map((entry) => entry.inserted)).toEqual(["あ", "\n", "う"]);
  });

  test("typing right after an undo does not merge into the entry before it", () => {
    const state = run([typed(0, "あ", 0), typed(1, "い", 2000), { type: "undo" }, typed(1, "う", 2100)]);
    expect(state.done.map((entry) => entry.inserted)).toEqual(["あ", "う"]);
  });

  test("undo and redo with nothing to do change nothing", () => {
    expect(reduceHistory(EMPTY_HISTORY, { type: "undo" })).toBe(EMPTY_HISTORY);
    expect(reduceHistory(EMPTY_HISTORY, { type: "redo" })).toBe(EMPTY_HISTORY);
  });

  test("clear forgets both directions", () => {
    expect(run([{ type: "undo" }, { type: "clear" }], history)).toEqual(EMPTY_HISTORY);
  });
});

test("the history keeps the newest entries up to its limit", () => {
  const actions = Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => typed(i, "\n", i));
  const history = run(actions);
  expect(history.done.length).toBe(HISTORY_LIMIT);
  expect(history.done[0].start).toBe(5);
});
