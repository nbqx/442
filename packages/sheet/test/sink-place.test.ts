import { describe, expect, it } from "vitest";
import { IME_PITCH_OFFSET, IME_WINDOW_PX, sinkPlace } from "../src/sink";

const EM = 18;
const PITCH = 34.2;
const WINDOW = { x: 300, y: 0, width: 900, height: 700 };

describe("sinkPlace", () => {
  it("puts the sink under the caret in horizontal writing, lower by the offset less the line's own em", () => {
    const at = sinkPlace({ x: 400, y: 120, width: 2, height: EM }, "lrTb", PITCH, EM, WINDOW);
    expect(at).toEqual({ x: 400, y: 120 + IME_PITCH_OFFSET * PITCH - EM });
  });

  it("stops one line pitch short of the window's bottom edge in horizontal writing", () => {
    expect(sinkPlace({ x: 400, y: 650, width: 2, height: EM }, "lrTb", PITCH, EM, WINDOW)).toEqual({ x: 400, y: 700 - PITCH });
  });

  it("never moves the sink above the caret when the caret itself is below the window", () => {
    expect(sinkPlace({ x: 400, y: 760, width: 2, height: EM }, "lrTb", PITCH, EM, WINDOW)).toEqual({ x: 400, y: 760 });
  });

  it("puts the sink the offset in column pitches to the right of the caret's column, at the caret's height, in vertical writing", () => {
    const at = sinkPlace({ x: 800, y: 120, width: EM, height: 2 }, "tbRl", PITCH, EM, WINDOW);
    expect(at).toEqual({ x: 800 + IME_PITCH_OFFSET * PITCH, y: 120 });
  });

  it("stops one column pitch short of the window's right edge in the first column", () => {
    expect(sinkPlace({ x: 1150, y: 120, width: EM, height: 2 }, "tbRl", PITCH, EM, WINDOW)).toEqual({ x: 1200 - PITCH, y: 120 });
  });

  it("goes to the left of the caret by the window's width and half a pitch when the screen has no room to the right", () => {
    const at = sinkPlace({ x: 800, y: 120, width: EM, height: 2 }, "tbRl", PITCH, EM, WINDOW, 800 + IME_PITCH_OFFSET * PITCH + IME_WINDOW_PX - 1);
    expect(at).toEqual({ x: 800 - IME_WINDOW_PX - PITCH / 2, y: 120 });
  });

  it("stays to the right when the screen has just enough room there", () => {
    const at = sinkPlace({ x: 800, y: 120, width: EM, height: 2 }, "tbRl", PITCH, EM, WINDOW, 800 + IME_PITCH_OFFSET * PITCH + IME_WINDOW_PX);
    expect(at).toEqual({ x: 800 + IME_PITCH_OFFSET * PITCH, y: 120 });
  });

  it("stops at the window's left edge when the place to the left is outside it", () => {
    expect(sinkPlace({ x: 400, y: 120, width: EM, height: 2 }, "tbRl", PITCH, EM, WINDOW, 500)).toEqual({ x: 300, y: 120 });
  });

  it("never moves the sink to the left of the caret when the caret itself is right of the window", () => {
    expect(sinkPlace({ x: 1250, y: 60, width: EM, height: 2 }, "tbRl", PITCH, EM, WINDOW)).toEqual({ x: 1250, y: 60 });
  });
});
