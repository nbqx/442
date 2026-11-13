import { describe, expect, it } from "vitest";
import { MODES, MODE_SPECS, modeOfDirection, previewMode } from "../src/app/mode";

describe("the mode table", () => {
  it("lists 横組, 縦組 and なんクリ in that order", () => {
    expect(MODES.map((m) => MODE_SPECS[m].label)).toEqual(["横組", "縦組", "なんクリ"]);
  });

  it("sets 横組 horizontally and the other two vertically", () => {
    expect(MODES.map((m) => MODE_SPECS[m].direction)).toEqual(["lrTb", "tbRl", "tbRl"]);
  });

  it("gives only なんクリ two tiers, the text taking 70 % of the height, and only it shows notes", () => {
    expect(MODE_SPECS.yoko.tiers).toEqual({ kind: "one" });
    expect(MODE_SPECS.tate.tiers).toEqual({ kind: "one" });
    expect(MODE_SPECS.nankuri.tiers).toEqual({ kind: "two", text: 0.7 });
    expect(MODES.filter((m) => MODE_SPECS[m].annotated)).toEqual(["nankuri"]);
  });

  it("reads the direction stored before modes existed", () => {
    expect(modeOfDirection("lrTb")).toBe("yoko");
    expect(modeOfDirection("tbRl")).toBe("tate");
    expect(modeOfDirection("sideways")).toBeNull();
    expect(modeOfDirection(undefined)).toBeNull();
  });

  it("previews 横組 and 縦組 from each other, and never enters or leaves なんクリ by a preview", () => {
    expect(previewMode("yoko", "tate")).toBe("tate");
    expect(previewMode("tate", "yoko")).toBe("yoko");
    expect(previewMode("tate", "nankuri")).toBe("tate");
    expect(previewMode("nankuri", "yoko")).toBe("nankuri");
    expect(previewMode("nankuri", "nankuri")).toBe("nankuri");
  });
});
