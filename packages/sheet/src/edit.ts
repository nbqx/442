/** A selection as the sink holds it: plain UTF-16 offsets with start <= end. */
export interface SinkSelection {
  readonly start: number;
  readonly end: number;
  readonly direction: "forward" | "backward" | "none";
}

/** One reading of the sink. Everything the editor knows about the text comes from two of these. */
export interface Snapshot {
  readonly text: string;
  readonly selection: SinkSelection;
}

/** Replace `removed` at `start` with `inserted`. */
export interface Edit {
  readonly start: number;
  readonly removed: string;
  readonly inserted: string;
}

export function caretAt(at: number): SinkSelection {
  return { start: at, end: at, direction: "none" };
}

export function sameSelection(a: SinkSelection, b: SinkSelection): boolean {
  return a.start === b.start && a.end === b.end && a.direction === b.direction;
}

/** A textarea holds LF only. Text is normalised wherever it enters, so offsets never drift from the sink's. */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function applyEdit(text: string, edit: Edit): string {
  return text.slice(0, edit.start) + edit.inserted + text.slice(edit.start + edit.removed.length);
}

function commonPrefix(a: string, b: string, limit: number): number {
  let n = 0;
  while (n < limit && a.charCodeAt(n) === b.charCodeAt(n)) n += 1;
  return n;
}

function commonSuffix(a: string, b: string, limit: number): number {
  let n = 0;
  while (n < limit && a.charCodeAt(a.length - 1 - n) === b.charCodeAt(b.length - 1 - n)) n += 1;
  return n;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

function splitsPair(text: string, at: number): boolean {
  return at > 0 && at < text.length && isHighSurrogate(text.charCodeAt(at - 1)) && isLowSurrogate(text.charCodeAt(at));
}

interface Span {
  readonly prefix: number;
  readonly suffix: number;
}

/**
 * The edit that turned one sink reading into the next. A prefix and suffix comparison alone cannot
 * place an edit among repeated characters, so the prior selection bounds it: an input never starts
 * after the selection's start and never ends before its end. Between the two placements that are
 * left, the caret afterwards picks the one the user made.
 */
export function deriveEdit(before: Snapshot, after: Snapshot): Edit | null {
  const a = before.text;
  const b = after.text;
  if (a === b) return null;

  const shorter = Math.min(a.length, b.length);
  const prefixLimit = Math.min(before.selection.start, shorter);
  const suffixLimit = Math.min(a.length - before.selection.end, shorter);

  const prefixFirst = (): Span => {
    const prefix = commonPrefix(a, b, prefixLimit);
    return { prefix, suffix: commonSuffix(a, b, Math.min(suffixLimit, shorter - prefix)) };
  };
  const suffixFirst = (): Span => {
    const suffix = commonSuffix(a, b, suffixLimit);
    return { prefix: commonPrefix(a, b, Math.min(prefixLimit, shorter - suffix)), suffix };
  };
  const leavesCaret = (span: Span): boolean => b.length - span.suffix === after.selection.end;

  const first = prefixFirst();
  const second = suffixFirst();
  let { prefix, suffix } = leavesCaret(first) || !leavesCaret(second) ? first : second;

  if (splitsPair(a, prefix) || splitsPair(b, prefix)) prefix -= 1;
  if (splitsPair(a, a.length - suffix) || splitsPair(b, b.length - suffix)) suffix -= 1;

  return { start: prefix, removed: a.slice(prefix, a.length - suffix), inserted: b.slice(prefix, b.length - suffix) };
}
