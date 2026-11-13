import { describe, expect, test } from "vitest";
import { escapeLeavesFullscreen } from "../src/app/escape-fullscreen";
import { stubFullscreen } from "./helpers";

interface Pressed {
  readonly key?: string;
  readonly shiftKey?: boolean;
  readonly metaKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

function press(pressed: Pressed, state: { on: boolean; composing?: boolean; surfaceOpen?: boolean }) {
  const fullscreen = stubFullscreen(state.on);
  let prevented = false;
  const event = {
    key: "Escape",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 27,
    ...pressed,
    preventDefault: () => void (prevented = true),
  };
  const taken = escapeLeavesFullscreen(event, {
    fullscreen,
    composing: () => state.composing ?? false,
    surfaceOpen: () => state.surfaceOpen ?? false,
  });
  return { taken, prevented, calls: fullscreen.calls };
}

describe("Esc in full screen", () => {
  test("leaves full screen when nothing is open", () => {
    expect(press({}, { on: true })).toEqual({ taken: true, prevented: true, calls: [false] });
  });

  test("does nothing in a window", () => {
    expect(press({}, { on: false })).toEqual({ taken: false, prevented: false, calls: [] });
  });

  test("belongs to an open menu or panel first", () => {
    expect(press({}, { on: true, surfaceOpen: true })).toEqual({ taken: false, prevented: false, calls: [] });
  });

  test("belongs to the input method during a composition", () => {
    expect(press({}, { on: true, composing: true }).calls).toEqual([]);
    expect(press({ isComposing: true }, { on: true }).calls).toEqual([]);
    expect(press({ keyCode: 229 }, { on: true }).calls).toEqual([]);
  });

  test("ignores other keys and Esc with a modifier", () => {
    expect(press({ key: "a" }, { on: true }).calls).toEqual([]);
    expect(press({ shiftKey: true }, { on: true }).calls).toEqual([]);
    expect(press({ metaKey: true }, { on: true }).calls).toEqual([]);
  });
});
