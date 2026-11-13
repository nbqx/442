import { DEFAULT_FONTS } from "@non-standardworld/stone-engine.js";
import type { FontClass, TypeChoice } from "./appearance";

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

/** The CSS font-family list the sheet sets Japanese text in for a type choice: the chosen family, then its class's chain. */
export function japaneseFamily(type: Pick<TypeChoice, "japanese" | "fallback">): string {
  return chain([type.japanese], FALLBACK[type.fallback].japanese);
}

/** The CSS font-family list the sheet sets Latin text in: the Latin family in effect, then the Japanese family, then its class's chain. */
export function latinChain(type: Pick<TypeChoice, "japanese" | "fallback">, latinFamily: string | null): string {
  return chain([latinFamily, type.japanese], FALLBACK[type.fallback].latin);
}
