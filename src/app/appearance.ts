import {
  ALIGNS,
  DEFAULT_APPEARANCE as SHEET_DEFAULT,
  LATIN_SIZINGS,
  PUNCTUATIONS,
  SIZE_STEPS,
  WAOU_GAPS,
  type Align,
  type Appearance as SheetAppearance,
  type Direction,
  type FontClass,
  type LatinChoice,
  type LatinSizing,
  type Punctuation,
  type TypeChoice,
  type WaouGap,
} from "@memo/sheet";
import { MODE_SPECS, NOTE_SCALE, modeOfDirection, type Mode } from "./mode";

export type { Align, FontClass, LatinChoice, LatinSizing, Punctuation, SheetAppearance, TypeChoice, WaouGap };
export { ALIGNS, LATIN_SIZINGS, PUNCTUATIONS, WAOU_GAPS };

/** The app's settings: the sheet's appearance with the mode in place of the direction, which follows from it. */
export type Appearance = Omit<SheetAppearance, "direction"> & { readonly mode: Mode };

export function directionOf(a: Pick<Appearance, "mode">): Direction {
  return MODE_SPECS[a.mode].direction;
}

/** What the text's sheet is given. */
export function sheetAppearance(a: Appearance): SheetAppearance {
  const { mode, ...rest } = a;
  return { ...rest, direction: MODE_SPECS[mode].direction };
}

/**
 * What a note's sheet is given: the text's typography at NOTE_SCALE of the size the text is set at,
 * in columns as long as the lower tier allows.
 */
export function noteAppearance(a: Appearance, textSize: number): SheetAppearance {
  return { ...sheetAppearance(a), direction: "tbRl", size: textSize * NOTE_SCALE, maxColumnEm: null, preferLineLength: false };
}

export const FONT_CLASSES: readonly FontClass[] = ["serif", "sans-serif"];

/** Hiragino Mincho on macOS. Elsewhere the core's serif chain reaches Noto Serif CJK JP and the generic serif. */
export const DEFAULT_TYPE: TypeChoice = {
  japanese: "Hiragino Mincho ProN",
  fallback: "serif",
  latin: { kind: "auto" },
};

const { direction: defaultDirection, ...sheetDefaults } = SHEET_DEFAULT;

export const DEFAULT_APPEARANCE: Appearance = { ...sheetDefaults, mode: modeOfDirection(defaultDirection) ?? "yoko", type: DEFAULT_TYPE };

export function measureOf(a: Appearance): number | null {
  return directionOf(a) === "lrTb" ? a.maxInlineEm : a.maxColumnEm;
}

export function withMeasure(a: Appearance, value: number | null): Appearance {
  return directionOf(a) === "lrTb" ? { ...a, maxInlineEm: value } : { ...a, maxColumnEm: value };
}

export function isValidFamilyName(name: string): boolean {
  if (name.length === 0 || name.length > 100 || name !== name.trim()) return false;
  return ![...name].some((ch) => `"'\`<>;`.includes(ch) || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
}

export function sameType(a: TypeChoice, b: TypeChoice): boolean {
  return (
    a.japanese === b.japanese &&
    a.fallback === b.fallback &&
    (a.latin.kind === "auto" ? b.latin.kind === "auto" : b.latin.kind === "family" && a.latin.family === b.latin.family)
  );
}

export function sameAppearance(a: Appearance, b: Appearance): boolean {
  return (
    a.mode === b.mode &&
    a.size === b.size &&
    a.linePitch === b.linePitch &&
    a.align === b.align &&
    a.kinsoku === b.kinsoku &&
    a.punctuation === b.punctuation &&
    a.maxInlineEm === b.maxInlineEm &&
    a.maxColumnEm === b.maxColumnEm &&
    a.preferLineLength === b.preferLineLength &&
    a.latinSizing === b.latinSizing &&
    a.waou === b.waou &&
    sameType(a.type, b.type)
  );
}

export function nextSize(size: number, dir: 1 | -1): number {
  const candidates = dir === 1 ? SIZE_STEPS.filter((s) => s > size) : SIZE_STEPS.filter((s) => s < size).reverse();
  return candidates[0] ?? size;
}
