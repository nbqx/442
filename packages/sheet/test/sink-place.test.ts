import { describe, expect, it } from "vitest";
import { IME_COLUMN_OFFSET, sinkPlace } from "../src/sink";

const PITCH = 34.2;
const WINDOW = { x: 300, y: 0, width: 900, height: 700 };

describe("sinkPlace", () => {
  it("puts the sink on the caret in horizontal writing", () => {
    expect(sinkPlace({ x: 400, y: 120, width: 2, height: 18 }, "lrTb", PITCH, WINDOW)).toEqual({ x: 400, y: 120 });
  });

  it("puts the sink IME_COLUMN_OFFSET column pitches to the right of the caret's column, at the caret's height, in vertical writing", () => {
    const at = sinkPlace({ x: 800, y: 120, width: 18, height: 2 }, "tbRl", PITCH, WINDOW);
    expect(at).toEqual({ x: 800 + IME_COLUMN_OFFSET * PITCH, y: 120 });
  });

  it("stops one column pitch short of the window's right edge in the first column", () => {
    const at = sinkPlace({ x: 1150, y: 120, width: 18, height: 2 }, "tbRl", PITCH, WINDOW);
    expect(at).toEqual({ x: 1200 - PITCH, y: 120 });
  });

  it("never moves the sink to the left of the caret when the caret itself is right of the window", () => {
    expect(sinkPlace({ x: 1250, y: 60, width: 18, height: 2 }, "tbRl", PITCH, WINDOW)).toEqual({ x: 1250, y: 60 });
  });
});
