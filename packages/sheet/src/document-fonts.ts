import { canvasFaceProbe } from "./canvas-probe";
import { latinPairs, type LatinPairs } from "./latin";

/** What every sheet in one document shares about its fonts. */
export interface DocumentFonts {
  /** Counts the times the document finished loading fonts. A layout made for an earlier count is stale. */
  epoch(): number;
  /** Pairings measured once per type and epoch, whichever sheet asks first. */
  readonly pairs: LatinPairs;
}

const shared = new WeakMap<Document, DocumentFonts>();

/**
 * null when the document has no 2D canvas to measure with. The listener it adds lives as long as the
 * document: it is registered before any sheet's own, so a sheet that hears `loadingdone` reads the
 * new count.
 */
export function documentFonts(doc: Document): DocumentFonts | null {
  const known = shared.get(doc);
  if (known !== undefined) return known;
  const probe = canvasFaceProbe(doc);
  if (probe === null) return null;
  let count = 0;
  doc.fonts.addEventListener("loadingdone", () => {
    count += 1;
  });
  const fonts: DocumentFonts = { epoch: () => count, pairs: latinPairs(probe) };
  shared.set(doc, fonts);
  return fonts;
}
