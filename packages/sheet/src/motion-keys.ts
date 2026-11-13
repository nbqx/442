import type { Direction } from "@non-standardworld/stone-engine.js";
import type { Motion } from "./geometry";

/** The part of a KeyboardEvent a chord is made of. */
export interface KeyStroke {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}

/** Modifiers in the fixed order Ctrl, Alt, Shift, Meta, then the key. A one-character key is upper-cased. */
export function chordOf(stroke: KeyStroke): string {
  const parts: string[] = [];
  if (stroke.ctrlKey) parts.push("Ctrl");
  if (stroke.altKey) parts.push("Alt");
  if (stroke.shiftKey) parts.push("Shift");
  if (stroke.metaKey) parts.push("Meta");
  parts.push(stroke.key.length === 1 ? stroke.key.toUpperCase() : stroke.key);
  return parts.join("+");
}

export interface MotionBinding {
  readonly chord: string;
  /** Absent when the key means the same in both directions. */
  readonly direction?: Direction;
  readonly motion: Motion;
  readonly extend: boolean;
}

type Modifier = "none" | "ctrl" | "meta";

interface Row {
  readonly key: string;
  readonly modifier: Modifier;
  readonly direction?: Direction;
  readonly motion: Motion["kind"];
}

/**
 * Editing keys, not commands. Every arrow is bound in both directions, so the hidden textarea's own
 * layout never decides a motion. In tbRl up and down move along the column and left is the next column.
 */
const ROWS: readonly Row[] = [
  { key: "ArrowUp", modifier: "none", direction: "lrTb", motion: "linePrev" },
  { key: "ArrowDown", modifier: "none", direction: "lrTb", motion: "lineNext" },
  { key: "ArrowLeft", modifier: "none", direction: "lrTb", motion: "charPrev" },
  { key: "ArrowRight", modifier: "none", direction: "lrTb", motion: "charNext" },
  { key: "ArrowLeft", modifier: "meta", direction: "lrTb", motion: "lineStart" },
  { key: "ArrowRight", modifier: "meta", direction: "lrTb", motion: "lineEnd" },

  { key: "ArrowUp", modifier: "none", direction: "tbRl", motion: "charPrev" },
  { key: "ArrowDown", modifier: "none", direction: "tbRl", motion: "charNext" },
  { key: "ArrowLeft", modifier: "none", direction: "tbRl", motion: "lineNext" },
  { key: "ArrowRight", modifier: "none", direction: "tbRl", motion: "linePrev" },
  { key: "ArrowUp", modifier: "meta", direction: "tbRl", motion: "lineStart" },
  { key: "ArrowDown", modifier: "meta", direction: "tbRl", motion: "lineEnd" },

  { key: "Home", modifier: "none", motion: "lineStart" },
  { key: "End", modifier: "none", motion: "lineEnd" },
  { key: "a", modifier: "ctrl", motion: "lineStart" },
  { key: "e", modifier: "ctrl", motion: "lineEnd" },
  { key: "p", modifier: "ctrl", motion: "linePrev" },
  { key: "n", modifier: "ctrl", motion: "lineNext" },
];

function binding(row: Row, extend: boolean): MotionBinding {
  const chord = chordOf({
    key: row.key,
    ctrlKey: row.modifier === "ctrl",
    altKey: false,
    shiftKey: extend,
    metaKey: row.modifier === "meta",
  });
  const base = { chord, motion: { kind: row.motion }, extend };
  return row.direction === undefined ? base : { ...base, direction: row.direction };
}

/** Each row once as it is and once with Shift, which extends the selection. */
export const MOTION_KEYS: readonly MotionBinding[] = ROWS.flatMap((row) => [binding(row, false), binding(row, true)]);

export function motionForKey(stroke: KeyStroke, direction: Direction): MotionBinding | null {
  const chord = chordOf(stroke);
  const found = MOTION_KEYS.find(
    (candidate) => candidate.chord === chord && (candidate.direction ?? direction) === direction,
  );
  return found ?? null;
}
