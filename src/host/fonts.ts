import type { FontCatalog, FontFamily } from "./types";

/**
 * Japanese families the browser build looks for, with the Japanese name each font carries in its
 * name table. A family whose files carry none, such as BIZ UD and Noto, keeps its English name.
 */
export const CURATED_JAPANESE: ReadonlyMap<string, string> = new Map([
  ["Hiragino Mincho ProN", "ヒラギノ明朝 ProN"],
  ["Hiragino Kaku Gothic ProN", "ヒラギノ角ゴ ProN"],
  ["Hiragino Maru Gothic ProN", "ヒラギノ丸ゴ ProN"],
  ["Hiragino Sans", "ヒラギノ角ゴシック"],
  ["YuMincho", "游明朝体"],
  ["YuGothic", "游ゴシック体"],
  ["Yu Mincho", "游明朝"],
  ["Yu Gothic", "游ゴシック"],
  ["BIZ UDMincho", "BIZ UDMincho"],
  ["BIZ UDGothic", "BIZ UDGothic"],
  ["BIZ UDPMincho", "BIZ UDPMincho"],
  ["Noto Serif CJK JP", "Noto Serif CJK JP"],
  ["Noto Sans CJK JP", "Noto Sans CJK JP"],
  ["Noto Serif JP", "Noto Serif JP"],
  ["Noto Sans JP", "Noto Sans JP"],
  ["Source Han Serif JP", "源ノ明朝"],
  ["Source Han Sans JP", "源ノ角ゴシック"],
  ["IPAexMincho", "IPAex明朝"],
  ["IPAexGothic", "IPAexゴシック"],
  ["IPAMincho", "IPA明朝"],
  ["IPAGothic", "IPAゴシック"],
  ["Klee", "クレー"],
  ["Toppan Bunkyu Mincho", "凸版文久明朝"],
  ["Toppan Bunkyu Gothic", "凸版文久ゴシック"],
  ["Tsukushi A Round Gothic", "筑紫A丸ゴシック"],
  ["Shippori Mincho", "しっぽり明朝"],
  ["Meiryo", "メイリオ"],
  ["MS Mincho", "ＭＳ 明朝"],
  ["MS Gothic", "ＭＳ ゴシック"],
  ["Osaka", "Osaka"],
]);

const PROBE_TEXT = "あ漢永Aa";
const FALLBACKS = ["monospace", "serif", "sans-serif"] as const;

export type MeasureText = (font: string, text: string) => number;

export function probeFamily(measure: MeasureText, family: string): boolean {
  return FALLBACKS.some((fallback) => measure(`72px "${family}", ${fallback}`, PROBE_TEXT) !== measure(`72px ${fallback}`, PROBE_TEXT));
}

export function usableFamilyName(name: string): boolean {
  return name !== "" && !name.startsWith(".");
}

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]/;
const ja = new Intl.Collator("ja");
const en = new Intl.Collator("en", { sensitivity: "base" });

/** Families with a Japanese label first, in Japanese collation, then the rest alphabetically. */
export function orderForJapaneseReader(families: readonly FontFamily[]): FontFamily[] {
  const japanese = (f: FontFamily): boolean => JAPANESE.test(f.displayName);
  return [...families].sort((a, b) => Number(japanese(b)) - Number(japanese(a)) || (japanese(a) ? ja.compare(a.displayName, b.displayName) : en.compare(a.displayName, b.displayName)));
}

/** Deduplicated, each labelled from `labels` or with its own name. */
export function labelFamilies(names: readonly string[], labels: ReadonlyMap<string, string>): FontFamily[] {
  const seen = new Set<string>();
  const out: FontFamily[] = [];
  for (const name of names) {
    if (!usableFamilyName(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ family: name, displayName: labels.get(name) ?? name });
  }
  return orderForJapaneseReader(out);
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

export function createBrowserFonts(measure: MeasureText = canvasMeasure()): FontCatalog {
  const has = (family: string): boolean => probeFamily(measure, family);
  return {
    has,
    labelOf: (family) => CURATED_JAPANESE.get(family) ?? family,
    async list() {
      if (window.queryLocalFonts !== undefined) {
        try {
          const local = await window.queryLocalFonts();
          return { families: labelFamilies(local.map((f) => f.family), CURATED_JAPANESE), source: "system" };
        } catch {
          // Permission denied or no user gesture: fall back to the probed list.
        }
      }
      return { families: labelFamilies([...CURATED_JAPANESE.keys()].filter(has), CURATED_JAPANESE), source: "probed" };
    },
  };
}
