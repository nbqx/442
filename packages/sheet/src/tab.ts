import type { FontMeasurer } from "@non-standardworld/stone-engine.js";

/** A tab is a blank this many em of the effective size long, in both directions. stone has no tab stops, so tabs do not align columns. */
export const TAB_EM = 2;

/**
 * stone measures a tab like any other character, and a canvas gives it the width of a thin space.
 * Every layout goes through this measurer, so the caret, selection and hit testing read the same width.
 */
export function withTabWidth(real: FontMeasurer): FontMeasurer {
  return {
    advance: (font, size, char) => (char === "\t" ? (TAB_EM * size) / font.scale : real.advance(font, size, char)),
    metrics: (font, size) => real.metrics(font, size),
  };
}
