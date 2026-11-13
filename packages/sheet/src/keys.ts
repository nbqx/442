import type { Direction } from "@non-standardworld/stone-engine.js";
import type { Motion } from "./geometry";
import { chordOf, motionForKey, type KeyStroke } from "./motion-keys";

/** The part of a KeyboardEvent the editor decides on. */
export interface KeyInput extends KeyStroke {
  readonly isComposing: boolean;
  readonly keyCode: number;
}

export type Platform = "mac" | "other";

export interface KeyContext {
  readonly direction: Direction;
  readonly platform: Platform;
  readonly selectionIsEmpty: boolean;
}

export type KeyAction =
  /** Not the editor's key. The sink handles it: typing, Enter, Backspace, word motions, copy and cut. */
  | { readonly kind: "native" }
  | { readonly kind: "move"; readonly motion: Motion; readonly extend: boolean }
  /** A plain step along the line with a selection goes to that end of it instead of moving. */
  | { readonly kind: "collapse"; readonly edge: "start" | "end" }
  | { readonly kind: "undo" }
  | { readonly kind: "redo" }
  | { readonly kind: "selectAll" }
  /** Typed as if from the keyboard: one typing entry, replacing a selection. */
  | { readonly kind: "insert"; readonly text: string }
  /** Kept from the browser, whose default would move focus out of the sheet, and otherwise ignored. */
  | { readonly kind: "inert" };

type Command = Extract<KeyAction["kind"], "undo" | "redo" | "selectAll">;

/** Ctrl+A is the line start everywhere, so select-all needs another chord off macOS. */
const COMMANDS: Readonly<Record<Platform, Readonly<Record<string, Command>>>> = {
  mac: {
    "Meta+Z": "undo",
    "Shift+Meta+Z": "redo",
    "Meta+A": "selectAll",
  },
  other: {
    "Ctrl+Z": "undo",
    "Ctrl+Shift+Z": "redo",
    "Ctrl+Y": "redo",
    "Ctrl+Shift+A": "selectAll",
  },
};

/** Keys whose browser default is focus navigation. The same on every platform. */
const FOCUS_KEYS: Readonly<Record<string, KeyAction>> = {
  Tab: { kind: "insert", text: "\t" },
  "Shift+Tab": { kind: "inert" },
};

const COLLAPSE_EDGE: Partial<Readonly<Record<Motion["kind"], "start" | "end">>> = {
  charPrev: "start",
  charNext: "end",
};

/** 229 is the keyCode every key carries while an IME is handling it, including the Enter that commits in WebKit. */
export const IME_KEY_CODE = 229;

/** Whether the sheet acts on this chord in either writing direction, so a host must not bind it. */
export function isSheetKey(stroke: KeyStroke, platform: Platform): boolean {
  const input: KeyInput = { ...stroke, isComposing: false, keyCode: 0 };
  return (["lrTb", "tbRl"] as const).some(
    (direction) => actionForKey(input, { direction, platform, selectionIsEmpty: true }).kind !== "native",
  );
}

export function actionForKey(input: KeyInput, context: KeyContext): KeyAction {
  if (input.isComposing || input.keyCode === IME_KEY_CODE) return { kind: "native" };

  const chord = chordOf(input);
  const command = COMMANDS[context.platform][chord];
  if (command !== undefined) return { kind: command };
  const focusKey = FOCUS_KEYS[chord];
  if (focusKey !== undefined) return focusKey;

  const binding = motionForKey(input, context.direction);
  if (binding === null) return { kind: "native" };

  const edge = COLLAPSE_EDGE[binding.motion.kind];
  if (!binding.extend && !context.selectionIsEmpty && edge !== undefined) return { kind: "collapse", edge };
  return { kind: "move", motion: binding.motion, extend: binding.extend };
}
