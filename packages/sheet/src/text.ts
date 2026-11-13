/** Document-level UTF-16 code-unit offset, the unit textarea.selectionStart uses. */
export type Offset = number & { readonly __brand: "Utf16Offset" };

export function isOffset(n: number): n is Offset {
  return Number.isInteger(n) && n >= 0;
}

export function offset(n: number): Offset {
  if (!isOffset(n)) throw new RangeError(`not a UTF-16 offset: ${n}`);
  return n;
}

/** Half-open [start, end). range() is the only constructor, so start <= end always holds. */
export interface TextRange {
  readonly start: Offset;
  readonly end: Offset;
}

export function range(a: number, b: number): TextRange {
  return { start: offset(Math.min(a, b)), end: offset(Math.max(a, b)) };
}

/** Which visual line the caret is on when its offset is a soft-wrap boundary (end of L == start of L+1). */
export type Affinity = "upstream" | "downstream";

export interface EditorSelection {
  readonly anchor: Offset;
  readonly head: Offset;
  readonly affinity: Affinity;
}

/**
 * Motion state the textarea cannot hold, stamped with the selection and the layout it was computed
 * for. A stamp that does not match reads as absent, so no event has to reset it.
 */
export interface Stamped<T> {
  readonly value: T;
  readonly forStart: Offset;
  readonly forEnd: Offset;
  /** ResolvedLayout.hash of the layout the value was computed in. */
  readonly forKey: string;
}

export interface MotionMemory {
  readonly goalInline: Stamped<number> | null;
  readonly affinity: Stamped<Affinity> | null;
}

type SelectionEnds = Pick<EditorSelection, "anchor" | "head">;

export function stamp<T>(value: T, sel: SelectionEnds, key: string): Stamped<T> {
  const { start, end } = range(sel.anchor, sel.head);
  return { value, forStart: start, forEnd: end, forKey: key };
}

export function readStamp<T>(stamped: Stamped<T> | null, sel: SelectionEnds, key: string): T | null {
  if (stamped === null) return null;
  const { start, end } = range(sel.anchor, sel.head);
  const matches = stamped.forStart === start && stamped.forEnd === end && stamped.forKey === key;
  return matches ? stamped.value : null;
}
