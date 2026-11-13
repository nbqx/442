import type { FontCatalog, FontFamily } from "./types";

export const CURATED_JAPANESE_FAMILIES: readonly string[] = [
  "Hiragino Mincho ProN",
  "Hiragino Kaku Gothic ProN",
  "Hiragino Maru Gothic ProN",
  "YuMincho",
  "YuGothic",
  "Yu Mincho",
  "Yu Gothic",
  "BIZ UDMincho",
  "BIZ UDGothic",
  "BIZ UDPMincho",
  "Noto Serif CJK JP",
  "Noto Sans CJK JP",
  "Noto Serif JP",
  "Noto Sans JP",
  "Source Han Serif JP",
  "Source Han Sans JP",
  "IPAexMincho",
  "IPAexGothic",
  "IPAMincho",
  "IPAGothic",
  "Klee",
  "Toppan Bunkyu Mincho",
  "Shippori Mincho",
  "Meiryo",
  "MS Mincho",
  "MS Gothic",
  "Osaka",
  "AppleMyungjo",
];

const PROBE_TEXT = "あ漢永Aa";
const FALLBACKS = ["monospace", "serif", "sans-serif"] as const;

export type MeasureText = (font: string, text: string) => number;

export function probeFamily(measure: MeasureText, family: string): boolean {
  return FALLBACKS.some((fallback) => measure(`72px "${family}", ${fallback}`, PROBE_TEXT) !== measure(`72px ${fallback}`, PROBE_TEXT));
}

export function usableFamilyName(name: string): boolean {
  return name !== "" && !name.startsWith(".");
}

export function dedupeFamilies(names: readonly string[]): FontFamily[] {
  const seen = new Set<string>();
  const out: FontFamily[] = [];
  for (const name of names) {
    if (!usableFamilyName(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ family: name, displayName: name });
  }
  return out;
}

/** Curated Japanese families first, then the rest in Japanese collation, deduplicated. */
export function orderFamilies(names: readonly string[]): FontFamily[] {
  const curated = new Set(CURATED_JAPANESE_FAMILIES);
  const unique = [...new Set(names)];
  unique.sort((a, b) => Number(curated.has(b)) - Number(curated.has(a)) || a.localeCompare(b, "ja"));
  return dedupeFamilies(unique);
}

export function canvasMeasure(): MeasureText {
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx === null) return () => 0;
  return (font, text) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
}

interface LocalFontData {
  readonly family: string;
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<LocalFontData[]>;
  }
}

export function createBrowserFonts(): FontCatalog {
  const measure = canvasMeasure();
  const has = (family: string): boolean => probeFamily(measure, family);
  return {
    has,
    async list() {
      if (window.queryLocalFonts !== undefined) {
        try {
          const local = await window.queryLocalFonts();
          return { families: orderFamilies(local.map((f) => f.family)), source: "system" };
        } catch {
          // Permission denied or no user gesture: fall back to the probed list.
        }
      }
      return { families: dedupeFamilies(CURATED_JAPANESE_FAMILIES.filter(has)), source: "probed" };
    },
  };
}
