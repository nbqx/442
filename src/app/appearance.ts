export type Direction = "lrTb" | "tbRl";
export type Align = "justify" | "start" | "center" | "end";
export type Punctuation = "contextual" | "full" | "half";

export interface TypeChoice {
  readonly japanese: string | null;
  readonly latin: { readonly kind: "followJapanese" } | { readonly kind: "family"; readonly family: string };
}

export interface Appearance {
  readonly direction: Direction;
  readonly type: TypeChoice;
  readonly size: number;
  readonly lineGap: number;
  readonly align: Align;
  readonly kinsoku: boolean;
  readonly punctuation: Punctuation;
  /** Characters per line in lrTb. null fills the window. */
  readonly maxInlineEm: number | null;
  /** Characters per column in tbRl. null fills the window. */
  readonly maxColumnEm: number | null;
}

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];
export const ALIGNS: readonly Align[] = ["justify", "start", "center", "end"];
export const PUNCTUATIONS: readonly Punctuation[] = ["contextual", "full", "half"];

export const LIMITS = {
  size: { min: 10, max: 72 },
  lineGap: { min: 0, max: 3 },
  measure: { min: 10, max: 100 },
} as const;

export const DEFAULT_APPEARANCE: Appearance = {
  direction: "lrTb",
  type: { japanese: null, latin: { kind: "followJapanese" } },
  size: 18,
  lineGap: 0.9,
  align: "justify",
  kinsoku: true,
  punctuation: "contextual",
  maxInlineEm: 40,
  maxColumnEm: 30,
};

export const SIZE_STEPS: readonly number[] = [12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40];

export const GAP_STEPS: readonly { readonly em: number; readonly label: string }[] = [
  { em: 0.25, label: "詰める" },
  { em: 0.5, label: "やや狭い" },
  { em: 0.9, label: "標準" },
  { em: 1.2, label: "やや広い" },
  { em: 1.5, label: "広い" },
];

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
    a.type.japanese === b.type.japanese &&
    (a.type.latin.kind === "followJapanese"
      ? b.type.latin.kind === "followJapanese"
      : b.type.latin.kind === "family" && a.type.latin.family === b.type.latin.family)
  );
}

export function nextSize(size: number, dir: 1 | -1): number {
  const candidates = dir === 1 ? SIZE_STEPS.filter((s) => s > size) : SIZE_STEPS.filter((s) => s < size).reverse();
  return candidates[0] ?? size;
}
