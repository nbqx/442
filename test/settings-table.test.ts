import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE } from "../src/app/appearance";
import { LINE_PITCH, MEASURE, SETTINGS, SIZE, formatValue, fraction, settled } from "../src/app/settings-table";

describe("the settings table", () => {
  it("lists the twelve settings in the panel's order", () => {
    expect(SETTINGS.map((s) => s.label)).toEqual(["文字サイズ", "行送り", "行の文字数", "行の文字数を優先", "モード", "揃え", "書体", "欧文書体", "欧文の大きさ", "和欧間", "禁則", "約物の詰め"]);
  });

  it("offers モード as 横組, 縦組 and なんクリ, where 組方向 was, with 横組 the default", () => {
    const mode = SETTINGS.find((s) => s.id === "mode");
    if (mode?.kind !== "pick") throw new Error("pick expected");
    expect(SETTINGS.findIndex((s) => s.id === "mode")).toBe(4);
    expect(mode.options.map((o) => o.label)).toEqual(["横組", "縦組", "なんクリ"]);
    expect(mode.options.map((o) => o.isCurrent(DEFAULT_APPEARANCE))).toEqual([true, false, false]);
    expect(mode.options.map((o) => o.apply(DEFAULT_APPEARANCE).mode)).toEqual(["yoko", "tate", "nankuri"]);
    expect(mode.fonts).toBeNull();
  });

  it("edits the column cap in 縦組 and in なんクリ, and the line cap in 横組", () => {
    expect(MEASURE.write({ ...DEFAULT_APPEARANCE, mode: "nankuri" }, 25)).toMatchObject({ maxInlineEm: 40, maxColumnEm: 25 });
    expect(MEASURE.write({ ...DEFAULT_APPEARANCE, mode: "yoko" }, 25)).toMatchObject({ maxInlineEm: 25, maxColumnEm: 30 });
  });

  it("offers 和欧間 as なし, 八分 and 四分, with 四分 the default", () => {
    const waou = SETTINGS.find((s) => s.id === "waou");
    if (waou?.kind !== "pick") throw new Error("pick expected");
    expect(waou.options.map((o) => o.label)).toEqual(["なし", "八分", "四分"]);
    expect(waou.options.find((o) => o.isCurrent(DEFAULT_APPEARANCE))?.label).toBe("四分");
    expect(waou.options[1]?.apply(DEFAULT_APPEARANCE).waou).toBe("eighth");
  });

  it("offers 自動 above the catalog for the Latin typeface and writes a picked family as the user's choice", () => {
    const latin = SETTINGS.find((s) => s.id === "latinType");
    if (latin?.kind !== "pick" || latin.fonts === null) throw new Error("a typeface pick expected");
    expect(latin.options.map((o) => o.label)).toEqual(["自動"]);
    expect(latin.options[0]?.isCurrent(DEFAULT_APPEARANCE)).toBe(true);
    const chosen = latin.fonts.choose(DEFAULT_APPEARANCE, "Georgia");
    expect(chosen.type).toEqual({ ...DEFAULT_APPEARANCE.type, latin: { kind: "family", family: "Georgia" } });
    expect(latin.fonts.chosen(chosen)).toBe("Georgia");
    expect(latin.options[0]?.apply(chosen).type).toEqual(DEFAULT_APPEARANCE.type);
  });

  it("names the Latin size policies 控えめ, the default, and 高さをそろえる", () => {
    const sizing = SETTINGS.find((s) => s.id === "latinSizing");
    if (sizing?.kind !== "pick") throw new Error("pick expected");
    expect(sizing.options.map((o) => o.label)).toEqual(["控えめ", "高さをそろえる"]);
    expect(sizing.options.find((o) => o.isCurrent(DEFAULT_APPEARANCE))?.label).toBe("控えめ");
  });

  it("settles size on a whole pixel, the line pitch on 0.05 and the line length on a whole character", () => {
    expect(settled(SIZE, 18.4)).toBe(18);
    expect(settled(SIZE, 18.6)).toBe(19);
    expect(settled(LINE_PITCH, 1.93)).toBe(1.95);
    expect(settled(LINE_PITCH, 1.87)).toBe(1.85);
    expect(settled(MEASURE, 33.5)).toBe(34);
    expect(settled(SIZE, 500)).toBe(SIZE.range.max);
  });

  it("shows a value with its unit, with a decimal only while the size is between whole pixels", () => {
    expect(formatValue(SIZE, 18)).toEqual({ value: "18", unit: "px" });
    expect(formatValue(SIZE, 18.43)).toEqual({ value: "18.4", unit: "px" });
    expect(formatValue(LINE_PITCH, 1.9)).toEqual({ value: "1.90", unit: "字" });
    expect(formatValue(MEASURE, 40)).toEqual({ value: "40", unit: "字" });
  });

  it("reads a window-wide line as the longest line length and writes the longest back as window-wide", () => {
    expect(MEASURE.read({ ...DEFAULT_APPEARANCE, maxInlineEm: null })).toBe(MEASURE.range.max);
    expect(MEASURE.write(DEFAULT_APPEARANCE, MEASURE.range.max).maxInlineEm).toBeNull();
    expect(MEASURE.write({ ...DEFAULT_APPEARANCE, mode: "tate" }, 25)).toMatchObject({ maxInlineEm: 40, maxColumnEm: 25 });
    expect(formatValue(MEASURE, MEASURE.range.max).value).toBe("窓幅");
  });

  it("names the punctuation options in the order the user chose", () => {
    const punctuation = SETTINGS.find((s) => s.id === "punctuation");
    if (punctuation?.kind !== "pick") throw new Error("pick expected");
    expect(punctuation.options.map((o) => o.label)).toEqual(["連続するときのみ", "なし", "すべて"]);
  });

  it("places a value on its bar between 0 and 1", () => {
    expect(fraction(SIZE, SIZE.range.min)).toBe(0);
    expect(fraction(SIZE, SIZE.range.max)).toBe(1);
    expect(fraction(SIZE, 1000)).toBe(1);
  });

  it("offers every option list from the core and marks exactly one as current", () => {
    for (const setting of SETTINGS) {
      if (setting.kind !== "pick" || setting.fonts !== null) continue;
      expect(setting.options.filter((o) => o.isCurrent(DEFAULT_APPEARANCE))).toHaveLength(1);
    }
  });
});
