import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, DEFAULT_TYPE } from "../src/app/appearance";
import { SETTINGS_KEY, loadSettings, parseSettings, settingsStore } from "../src/app/settings";
import { memoryStorage, stubSheet } from "./helpers";
import { LINE_PITCH, MEASURE, SIZE } from "../src/app/settings-table";

describe("parseSettings", () => {
  it("gives the documented defaults for missing or non-object input", () => {
    for (const raw of [null, undefined, 5, "x", []]) {
      expect(parseSettings(raw).appearance).toEqual(DEFAULT_APPEARANCE);
    }
    expect(DEFAULT_APPEARANCE).toMatchObject({ preferLineLength: false, size: 18, linePitch: 1.9, maxInlineEm: 40, maxColumnEm: 30, align: "justify", kinsoku: true, punctuation: "contextual" });
    expect(DEFAULT_APPEARANCE.type).toEqual({ japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } });
  });

  it("falls back field by field and keeps the valid fields", () => {
    const a = parseSettings({ appearance: { direction: "tbRl", size: "big", linePitch: 99, align: "sideways", kinsoku: "yes", punctuation: "half" } }).appearance;
    expect(a.direction).toBe("tbRl");
    expect(a.size).toBe(18);
    expect(a.linePitch).toBe(LINE_PITCH.range.max);
    expect(a.align).toBe("justify");
    expect(a.kinsoku).toBe(true);
    expect(a.punctuation).toBe("half");
  });

  it("clamps size into the settings table's range", () => {
    expect(parseSettings({ appearance: { size: 1 } }).appearance.size).toBe(SIZE.range.min);
    expect(parseSettings({ appearance: { size: 500 } }).appearance.size).toBe(SIZE.range.max);
  });

  it("accepts null or a number in the table's line-length range for the caps and defaults anything else", () => {
    const parse = (v: unknown) => parseSettings({ appearance: { maxInlineEm: v, maxColumnEm: v } }).appearance;
    expect(parse(null)).toMatchObject({ maxInlineEm: null, maxColumnEm: null });
    expect(parse(25)).toMatchObject({ maxInlineEm: 25, maxColumnEm: 25 });
    expect(parse(25.5)).toMatchObject({ maxInlineEm: 25.5 });
    for (const bad of [MEASURE.range.min - 1, MEASURE.range.max + 1, "30", undefined, Number.NaN]) {
      expect(parse(bad)).toMatchObject({ maxInlineEm: 40, maxColumnEm: 30 });
    }
  });

  it.each(['Evil"Font', "a'b", "<b>", "a;b", "tab\there", "nul\u0000", "", "   ", "x".repeat(101)])(
    "rejects the family name %j",
    (name) => {
      const a = parseSettings({ appearance: { type: { japanese: name, latin: { kind: "family", family: name } } } }).appearance;
      expect(a.type).toEqual(DEFAULT_TYPE);
    },
  );

  it("keeps a null family and a known fallback class, and defaults an unknown class", () => {
    expect(parseSettings({ appearance: { type: { japanese: null, fallback: "sans-serif" } } }).appearance.type).toMatchObject({ japanese: null, fallback: "sans-serif" });
    expect(parseSettings({ appearance: { type: { japanese: "Osaka", fallback: "cursive" } } }).appearance.type.fallback).toBe("serif");
  });

  it("keeps a valid Latin family and a known size policy, and defaults anything else to 自動 and 控えめ", () => {
    const kept = parseSettings({ appearance: { type: { japanese: "Hiragino Mincho ProN", latin: { kind: "family", family: "Georgia" } }, latinSizing: "match" } }).appearance;
    expect(kept.type.latin).toEqual({ kind: "family", family: "Georgia" });
    expect(kept.latinSizing).toBe("match");
    for (const latin of [{ kind: "family", family: 'Bad"Font' }, { kind: "followJapanese" }, "Georgia", null]) {
      expect(parseSettings({ appearance: { type: { latin } } }).appearance.type.latin).toEqual({ kind: "auto" });
    }
    expect(parseSettings({ appearance: { latinSizing: "huge" } }).appearance.latinSizing).toBe("modest");
  });

  it("keeps a known 和欧間 and defaults anything else to 四分", () => {
    expect(parseSettings({ appearance: { waou: "eighth" } }).appearance.waou).toBe("eighth");
    expect(parseSettings({ appearance: { waou: "none" } }).appearance.waou).toBe("none");
    for (const waou of ["half", 0.25, null, undefined]) expect(parseSettings({ appearance: { waou } }).appearance.waou).toBe("quarter");
  });

  it("keeps a plain family name", () => {
    const a = parseSettings({ appearance: { type: { japanese: "Hiragino Mincho ProN", latin: { kind: "auto" } } } }).appearance;
    expect(a.type.japanese).toBe("Hiragino Mincho ProN");
  });
});

describe("settingsStore", () => {
  it("persists on update and applies to the sheet", () => {
    const sheet = stubSheet();
    const storage = memoryStorage();
    const store = settingsStore(loadSettings(storage), sheet, storage);
    store.update((s) => ({ ...s, appearance: { ...s.appearance, direction: "tbRl" } }));
    expect(sheet.appearance().direction).toBe("tbRl");
    expect(loadSettings(storage).appearance.direction).toBe("tbRl");
    expect(storage.data.has(SETTINGS_KEY)).toBe(true);
  });

  it("re-validates what an update writes", () => {
    const sheet = stubSheet();
    const storage = memoryStorage();
    const store = settingsStore(loadSettings(storage), sheet, storage);
    store.update((s) => ({ ...s, appearance: { ...s.appearance, size: 9000 } }));
    expect(store.get().appearance.size).toBe(SIZE.range.max);
  });

  it("previews without persisting and reverts to the stored value", () => {
    const sheet = stubSheet();
    const storage = memoryStorage();
    const store = settingsStore(loadSettings(storage), sheet, storage);
    store.preview({ ...DEFAULT_APPEARANCE, size: 32 });
    expect(sheet.appearance().size).toBe(32);
    expect(storage.data.size).toBe(0);
    store.revert();
    expect(sheet.appearance().size).toBe(18);
  });

  it("settle persists without touching the sheet", () => {
    const sheet = stubSheet();
    const storage = memoryStorage();
    const store = settingsStore(loadSettings(storage), sheet, storage);
    store.settle({ ...DEFAULT_APPEARANCE, size: 24 });
    expect(sheet.appearanceCalls).toHaveLength(0);
    expect(loadSettings(storage).appearance.size).toBe(24);
  });

  it("does not call the sheet again for an equal appearance", () => {
    const sheet = stubSheet();
    const storage = memoryStorage();
    const store = settingsStore(loadSettings(storage), sheet, storage);
    store.preview({ ...DEFAULT_APPEARANCE, size: 32 });
    store.preview({ ...DEFAULT_APPEARANCE, size: 32 });
    expect(sheet.appearanceCalls).toHaveLength(1);
  });

  it("survives a storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadSettings(broken).appearance).toEqual(DEFAULT_APPEARANCE);
    const store = settingsStore(loadSettings(broken), stubSheet(), broken);
    expect(() => store.update((s) => s)).not.toThrow();
  });
});
