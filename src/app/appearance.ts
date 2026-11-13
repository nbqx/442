import {
  DEFAULT_APPEARANCE as SHEET_DEFAULT,
  SIZE_STEPS,
  type Align,
  type Appearance,
  type Direction,
  type FontClass,
  type Punctuation,
  type TypeChoice,
} from "@memo/sheet";

export type { Align, Appearance, Direction, FontClass, Punctuation, TypeChoice };

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];
export const ALIGNS: readonly Align[] = ["justify", "start", "center", "end"];
export const PUNCTUATIONS: readonly Punctuation[] = ["contextual", "full", "half"];
export const FONT_CLASSES: readonly FontClass[] = ["serif", "sans-serif"];

export const LIMITS = {
  size: { min: 10, max: 72 },
  lineGap: { min: 0, max: 3 },
  measure: { min: 10, max: 100 },
} as const;

/** Hiragino Mincho on macOS. Elsewhere the core's serif chain reaches Noto Serif CJK JP and the generic serif. */
export const DEFAULT_TYPE: TypeChoice = {
  japanese: "Hiragino Mincho ProN",
  fallback: "serif",
  latin: { kind: "followJapanese" },
};

export const DEFAULT_APPEARANCE: Appearance = { ...SHEET_DEFAULT, type: DEFAULT_TYPE };

export const MEASURE_STEPS: readonly number[] = [20, 25, 30, 35, 40, 45, 50];

export function measureOf(a: Appearance): number | null {
  return a.direction === "lrTb" ? a.maxInlineEm : a.maxColumnEm;
}

export function withMeasure(a: Appearance, value: number | null): Appearance {
  return a.direction === "lrTb" ? { ...a, maxInlineEm: value } : { ...a, maxColumnEm: value };
}

export function isValidFamilyName(name: string): boolean {
  if (name.length === 0 || name.length > 100 || name !== name.trim()) return false;
  return ![...name].some((ch) => `"'\`<>;`.includes(ch) || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
}

export function sameType(a: TypeChoice, b: TypeChoice): boolean {
  return (
    a.japanese === b.japanese &&
    a.fallback === b.fallback &&
    (a.latin.kind === "followJapanese"
      ? b.latin.kind === "followJapanese"
      : b.latin.kind === "family" && a.latin.family === b.latin.family)
  );
}

export function sameAppearance(a: Appearance, b: Appearance): boolean {
  return (
    a.direction === b.direction &&
    a.size === b.size &&
    a.lineGap === b.lineGap &&
    a.align === b.align &&
    a.kinsoku === b.kinsoku &&
    a.punctuation === b.punctuation &&
    a.maxInlineEm === b.maxInlineEm &&
    a.maxColumnEm === b.maxColumnEm &&
    sameType(a.type, b.type)
  );
}

export function nextSize(size: number, dir: 1 | -1): number {
  const candidates = dir === 1 ? SIZE_STEPS.filter((s) => s > size) : SIZE_STEPS.filter((s) => s < size).reverse();
  return candidates[0] ?? size;
}
