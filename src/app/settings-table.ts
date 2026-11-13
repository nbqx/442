import { ALIGNS, LATIN_SIZINGS, PUNCTUATIONS, WAOU_GAPS, measureOf, withMeasure, type Align, type Appearance, type LatinSizing, type Punctuation, type WaouGap } from "./appearance";
import { MODES, MODE_SPECS } from "./mode";

export type ContinuousId = "size" | "linePitch" | "measure";

/** A number dragged continuously and settled on a grid. */
export interface ContinuousSetting {
  readonly kind: "continuous";
  readonly id: ContinuousId;
  readonly label: string;
  readonly unit: string;
  readonly range: { readonly min: number; readonly max: number };
  /** The grid a value settles on, and one keyboard step. */
  readonly step: number;
  /** Change per pointer pixel. Shift multiplies it by FINE. */
  readonly perPixel: number;
  /** Decimals shown, and whether a whole value drops them (18px, but 18.4px while moving). */
  readonly digits: number;
  readonly trimWhole: boolean;
  read(a: Appearance): number;
  write(a: Appearance, value: number): Appearance;
}

export interface PickOption {
  readonly label: string;
  apply(a: Appearance): Appearance;
  isCurrent(a: Appearance): boolean;
}

/** Which typeface field a pick of an installed family writes. */
export interface FontField {
  choose(a: Appearance, family: string): Appearance;
  chosen(a: Appearance): string | null;
}

/** A choice among options. A typeface pick lists the font catalog's families after its own options, once the catalog is loaded. */
export interface PickSetting {
  readonly kind: "pick";
  readonly id: "align" | "mode" | "type" | "latinType" | "latinSizing" | "waou" | "kinsoku" | "punctuation";
  readonly label: string;
  readonly options: readonly PickOption[];
  readonly fonts: FontField | null;
}

/** On or off, drawn as a box beside its label. */
export interface CheckSetting {
  readonly kind: "check";
  readonly id: "preferLineLength";
  readonly label: string;
  read(a: Appearance): boolean;
  write(a: Appearance, on: boolean): Appearance;
}

export type Setting = ContinuousSetting | PickSetting | CheckSetting;

export const FINE = 0.25;

const MEASURE_RANGE = { min: 10, max: 100 } as const;

export const SIZE: ContinuousSetting = {
  kind: "continuous",
  id: "size",
  label: "文字サイズ",
  unit: "px",
  range: { min: 10, max: 48 },
  step: 1,
  perPixel: 0.075,
  digits: 1,
  trimWhole: true,
  read: (a) => a.size,
  write: (a, size) => ({ ...a, size }),
};

/** The distance from one line to the next, in characters of the type size. */
export const LINE_PITCH: ContinuousSetting = {
  kind: "continuous",
  id: "linePitch",
  label: "行送り",
  unit: "字",
  range: { min: 1.2, max: 3 },
  step: 0.05,
  perPixel: 0.0075,
  digits: 2,
  trimWhole: false,
  read: (a) => a.linePitch,
  write: (a, linePitch) => ({ ...a, linePitch }),
};

/** The longest line is no cap at all: the line fills the window. */
export const MEASURE: ContinuousSetting = {
  kind: "continuous",
  id: "measure",
  label: "行の文字数",
  unit: "字",
  range: MEASURE_RANGE,
  step: 1,
  perPixel: 0.15,
  digits: 0,
  trimWhole: true,
  read: (a) => measureOf(a) ?? MEASURE_RANGE.max,
  write: (a, value) => withMeasure(a, value >= MEASURE_RANGE.max ? null : value),
};

function options<T>(values: readonly T[], labels: Readonly<Record<string, string>>, field: (a: Appearance) => T, set: (a: Appearance, v: T) => Appearance): PickOption[] {
  return values.map((value) => ({
    label: labels[String(value)] ?? String(value),
    apply: (a) => set(a, value),
    isCurrent: (a) => field(a) === value,
  }));
}

const ALIGN_LABELS: Readonly<Record<Align, string>> = { justify: "両端揃え", start: "行頭揃え", center: "中央揃え", end: "行末揃え" };
const MODE_LABELS: Readonly<Record<string, string>> = Object.fromEntries(MODES.map((mode) => [mode, MODE_SPECS[mode].label]));
const PUNCTUATION_LABELS: Readonly<Record<Punctuation, string>> = { contextual: "連続するときのみ", full: "なし", half: "すべて" };
const LATIN_SIZING_LABELS: Readonly<Record<LatinSizing, string>> = { modest: "控えめ", match: "高さをそろえる" };
const WAOU_LABELS: Readonly<Record<WaouGap, string>> = { none: "なし", eighth: "八分", quarter: "四分" };
export const KINSOKU_VALUES: readonly boolean[] = [true, false];

const JAPANESE_FONTS: FontField = {
  choose: (a, japanese) => ({ ...a, type: { ...a.type, japanese } }),
  chosen: (a) => a.type.japanese,
};

const LATIN_FONTS: FontField = {
  choose: (a, family) => ({ ...a, type: { ...a.type, latin: { kind: "family", family } } }),
  chosen: (a) => (a.type.latin.kind === "family" ? a.type.latin.family : null),
};

/** The Latin face the core pairs with the Japanese typeface. */
export const AUTO_LATIN: PickOption = {
  label: "自動",
  apply: (a) => ({ ...a, type: { ...a.type, latin: { kind: "auto" } } }),
  isCurrent: (a) => a.type.latin.kind === "auto",
};

/** The settings in the order the panel shows them. Nothing else lists them. */
export const SETTINGS: readonly Setting[] = [
  SIZE,
  LINE_PITCH,
  MEASURE,
  {
    kind: "check",
    id: "preferLineLength",
    label: "行の文字数を優先",
    read: (a) => a.preferLineLength,
    write: (a, preferLineLength) => ({ ...a, preferLineLength }),
  },
  { kind: "pick", id: "mode", label: "モード", options: options(MODES, MODE_LABELS, (a) => a.mode, (a, mode) => ({ ...a, mode })), fonts: null },
  { kind: "pick", id: "align", label: "揃え", options: options(ALIGNS, ALIGN_LABELS, (a) => a.align, (a, align) => ({ ...a, align })), fonts: null },
  { kind: "pick", id: "type", label: "書体", options: [], fonts: JAPANESE_FONTS },
  { kind: "pick", id: "latinType", label: "欧文書体", options: [AUTO_LATIN], fonts: LATIN_FONTS },
  { kind: "pick", id: "latinSizing", label: "欧文の大きさ", options: options(LATIN_SIZINGS, LATIN_SIZING_LABELS, (a) => a.latinSizing, (a, latinSizing) => ({ ...a, latinSizing })), fonts: null },
  { kind: "pick", id: "waou", label: "和欧間", options: options(WAOU_GAPS, WAOU_LABELS, (a) => a.waou, (a, waou) => ({ ...a, waou })), fonts: null },
  { kind: "pick", id: "kinsoku", label: "禁則", options: options(KINSOKU_VALUES, { true: "する", false: "しない" }, (a) => a.kinsoku, (a, kinsoku) => ({ ...a, kinsoku })), fonts: null },
  { kind: "pick", id: "punctuation", label: "約物の詰め", options: options(PUNCTUATIONS, PUNCTUATION_LABELS, (a) => a.punctuation, (a, punctuation) => ({ ...a, punctuation })), fonts: null },
];

export function clampTo(setting: ContinuousSetting, value: number): number {
  return Math.min(setting.range.max, Math.max(setting.range.min, value));
}

/** The round value a drag lands on when it is released. */
export function settled(setting: ContinuousSetting, value: number): number {
  const steps = Math.round((clampTo(setting, value) - setting.range.min) / setting.step);
  return Number((setting.range.min + steps * setting.step).toFixed(6));
}

export function formatValue(setting: ContinuousSetting, value: number): { readonly value: string; readonly unit: string } {
  if (setting.id === "measure" && value >= setting.range.max - 0.5) return { value: "窓幅", unit: "" };
  const fixed = value.toFixed(setting.digits);
  const whole = Number(fixed);
  return { value: setting.trimWhole && Number.isInteger(whole) ? String(whole) : fixed, unit: setting.unit };
}

/** Where a value sits on its bar, from 0 to 1. */
export function fraction(setting: ContinuousSetting, value: number): number {
  const { min, max } = setting.range;
  return (clampTo(setting, value) - min) / (max - min);
}
