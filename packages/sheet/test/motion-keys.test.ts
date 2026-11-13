import type { Direction } from "@non-standardworld/stone-engine.js";
import { describe, expect, test } from "vitest";
import type { Motion } from "../src/geometry";
import { MOTION_KEYS, chordOf, motionForKey, type KeyStroke } from "../src/motion-keys";
import { DIRECTIONS } from "./fixtures";

type Modifier = "ctrlKey" | "altKey" | "shiftKey" | "metaKey";

function stroke(key: string, ...modifiers: Modifier[]): KeyStroke {
  return {
    key,
    ctrlKey: modifiers.includes("ctrlKey"),
    altKey: modifiers.includes("altKey"),
    shiftKey: modifiers.includes("shiftKey"),
    metaKey: modifiers.includes("metaKey"),
  };
}

function motionOf(direction: Direction, key: string, ...modifiers: Modifier[]): Motion["kind"] | null {
  return motionForKey(stroke(key, ...modifiers), direction)?.motion.kind ?? null;
}

describe("arrow keys", () => {
  test("lrTb: up and down change line, left and right move along it", () => {
    expect(motionOf("lrTb", "ArrowUp")).toBe("linePrev");
    expect(motionOf("lrTb", "ArrowDown")).toBe("lineNext");
    expect(motionOf("lrTb", "ArrowLeft")).toBe("charPrev");
    expect(motionOf("lrTb", "ArrowRight")).toBe("charNext");
  });

  test("tbRl: up and down move along the column, left is the next column and right the previous one", () => {
    expect(motionOf("tbRl", "ArrowUp")).toBe("charPrev");
    expect(motionOf("tbRl", "ArrowDown")).toBe("charNext");
    expect(motionOf("tbRl", "ArrowLeft")).toBe("lineNext");
    expect(motionOf("tbRl", "ArrowRight")).toBe("linePrev");
  });

  test("Cmd with the arrows along the line goes to its start and end", () => {
    expect(motionOf("lrTb", "ArrowLeft", "metaKey")).toBe("lineStart");
    expect(motionOf("lrTb", "ArrowRight", "metaKey")).toBe("lineEnd");
    expect(motionOf("tbRl", "ArrowUp", "metaKey")).toBe("lineStart");
    expect(motionOf("tbRl", "ArrowDown", "metaKey")).toBe("lineEnd");
  });

  test("Cmd with the arrows across lines is left to the textarea", () => {
    expect(motionOf("lrTb", "ArrowUp", "metaKey")).toBeNull();
    expect(motionOf("tbRl", "ArrowLeft", "metaKey")).toBeNull();
  });
});

describe.each(DIRECTIONS)("keys that mean the same in both directions, %s", (direction) => {
  test("Ctrl+A and Ctrl+E go to the start and end of the line or column", () => {
    expect(motionOf(direction, "a", "ctrlKey")).toBe("lineStart");
    expect(motionOf(direction, "e", "ctrlKey")).toBe("lineEnd");
  });

  test("Home, End, Ctrl+P and Ctrl+N", () => {
    expect(motionOf(direction, "Home")).toBe("lineStart");
    expect(motionOf(direction, "End")).toBe("lineEnd");
    expect(motionOf(direction, "p", "ctrlKey")).toBe("linePrev");
    expect(motionOf(direction, "n", "ctrlKey")).toBe("lineNext");
  });

  test("Shift extends the selection with the same motion", () => {
    for (const [key, ...modifiers] of [["ArrowUp"], ["ArrowLeft"], ["Home"], ["a", "ctrlKey"], ["ArrowDown", "metaKey"]] as const) {
      const plain = motionForKey(stroke(key, ...modifiers), direction);
      const shifted = motionForKey(stroke(key.length === 1 ? key.toUpperCase() : key, "shiftKey", ...modifiers), direction);
      if (plain === null) {
        expect(shifted).toBeNull();
        continue;
      }
      expect(plain.extend).toBe(false);
      expect(shifted).toMatchObject({ motion: plain.motion, extend: true });
    }
  });

  test("typing, deletion, the clipboard and select-all are left to the textarea", () => {
    expect(motionOf(direction, "a")).toBeNull();
    expect(motionOf(direction, "Backspace")).toBeNull();
    expect(motionOf(direction, "a", "metaKey")).toBeNull();
    expect(motionOf(direction, "c", "metaKey")).toBeNull();
    expect(motionOf(direction, "z", "metaKey")).toBeNull();
    expect(motionOf(direction, "ArrowLeft", "altKey")).toBeNull();
    expect(motionOf(direction, "k", "ctrlKey")).toBeNull();
  });

  test("no chord is bound twice", () => {
    const chords = MOTION_KEYS.filter((b) => (b.direction ?? direction) === direction).map((b) => b.chord);
    expect(new Set(chords).size).toBe(chords.length);
  });
});

test("a chord names its modifiers in one order, so a key event and the table agree", () => {
  expect(chordOf(stroke("a", "ctrlKey"))).toBe("Ctrl+A");
  expect(chordOf(stroke("A", "shiftKey", "ctrlKey"))).toBe("Ctrl+Shift+A");
  expect(chordOf(stroke("ArrowLeft", "metaKey", "shiftKey"))).toBe("Shift+Meta+ArrowLeft");
});
