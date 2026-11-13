import { describe, expect, it } from "vitest";
import { IME_COLUMN_OFFSET, sinkPlace } from "../src/sink";

const PITCH = 34.2;
const WINDOW = { x: 300, y: 0, width: 900, height: 700 };

describe("sinkPlace", () => {
  it("puts the sink on the caret in horizontal writing", () => {
    expect(sinkPlace({ x: 400, y: 120, width: 2, height: 18 }, "lrTb", PITCH, WINDOW)).toEqual({ x: 400, y: 120 });
  });

  it("puts the sink one column pitch to the left of the caret's column, at the caret's height, in vertical writing", () => {
    const at = sinkPlace({ x: 800, y: 120, width: 18, height: 2 }, "tbRl", PITCH, WINDOW);
    expect(at).toEqual({ x: 800 - IME_COLUMN_OFFSET * PITCH, y: 120 });
  });

  it("stops at the window's left edge when the next column is outside it", () => {
    expect(sinkPlace({ x: 318, y: 120, width: 18, height: 2 }, "tbRl", PITCH, WINDOW)).toEqual({ x: 300, y: 120 });
  });

  it("stops at the surface's left edge in the document's last column", () => {
    expect(sinkPlace({ x: 20, y: 60, width: 18, height: 2 }, "tbRl", PITCH, { ...WINDOW, x: 0 })).toEqual({ x: 0, y: 60 });
  });

  it("never moves the sink to the right of the caret when the caret itself is left of the window", () => {
    expect(sinkPlace({ x: 250, y: 60, width: 18, height: 2 }, "tbRl", PITCH, WINDOW)).toEqual({ x: 250, y: 60 });
  });
});
