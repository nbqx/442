import { DEFAULT_FONTS } from "@non-standardworld/stone-engine.js";
import type { FontClass } from "./appearance";

export function quoted(family: string): string {
  return `"${family.replace(/["\\]/g, "\\$&")}"`;
}

/** Mincho faces that ship with Linux, Windows and Office, then the generic serif. */
const MINCHO_CHAIN = '"Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif';

/** The CSS font-family list that follows a chosen family, for Japanese and for Latin text. */
export const FALLBACK: Readonly<Record<FontClass, { readonly japanese: string; readonly latin: string }>> = {
  "sans-serif": { japanese: DEFAULT_FONTS.japanese.family, latin: DEFAULT_FONTS.latin.family },
  serif: { japanese: MINCHO_CHAIN, latin: MINCHO_CHAIN },
};

/** A CSS font-family list: the families named, in order, then the fallback list. */
export function chain(leads: readonly (string | null)[], fallback: string): string {
  return [...leads.filter((f): f is string => f !== null).map(quoted), fallback].join(", ");
}
