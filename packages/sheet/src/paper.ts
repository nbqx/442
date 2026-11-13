import {
  DEFAULT_FONTS,
  JAPANESE_ASCENT_RATIO,
  JAPANESE_DESCENT_RATIO,
  type Direction,
  type FontMeasurer,
  type FontMetrics,
  type StoneContext,
  type StoneOptions,
} from "@non-standardworld/stone-engine.js";
import type { Appearance, TypeChoice } from "./appearance";

/** Glyph size as a fraction of the genkō cell, so glyphs sit inside the cell rules. */
export const GLYPH_RATIO = 0.82;

/** Blank band on each side of the line, in em of Appearance.size. */
export const MARGIN_EM = 2;

/** Everything a paragraph layout depends on besides its text. */
export interface LayoutKey {
  readonly direction: Direction;
  /** Line length in px: the width in lrTb, the column height in tbRl. */
  readonly lineLength: number;
  readonly options: StoneOptions;
  readonly measurer: "canvas" | "grid";
  readonly fontEpoch: number;
}

/** Present only for genkō paper. All lengths in px. */
export interface GridMetrics {
  /** Cell size on both axes. A grapheme occupies exactly one cell. */
  readonly pitch: number;
  /** true when the window forced pitch below Appearance.size. */
  readonly shrunk: boolean;
  readonly cellsPerLine: number;
  /** Distance between the cell rows of consecutive lines. */
  readonly linePitch: number;
  readonly linesPerSheet: number;
  readonly glyphSize: number;
}

export interface ResolvedLayout {
  readonly key: LayoutKey;
  readonly grid: GridMetrics | null;
  /** Size of a line box along the block axis, in px. The cell size on genkō paper. */
  readonly em: number;
  /** Distance between consecutive line boxes, in px. */
  readonly linePitch: number;
  /** The band resolveLayout kept free on each side of the line, in px. */
  readonly margin: number;
  /** Equal for two resolutions exactly when every field above is equal. */
  readonly hash: string;
}

function quoted(family: string): string {
  return `"${family.replace(/["\\]/g, "\\$&")}"`;
}

function fontsOf(type: TypeChoice, glyphScale: number | null): NonNullable<StoneOptions["fonts"]> {
  const japanese =
    type.japanese === null
      ? DEFAULT_FONTS.japanese.family
      : `${quoted(type.japanese)}, ${DEFAULT_FONTS.japanese.family}`;
  const latinLead = type.latin.kind === "family" ? type.latin.family : type.japanese;
  const latin =
    latinLead === null ? DEFAULT_FONTS.latin.family : `${quoted(latinLead)}, ${DEFAULT_FONTS.latin.family}`;
  if (glyphScale === null) return { japanese: { family: japanese }, latin: { family: latin } };
  return {
    japanese: { family: japanese, scale: glyphScale },
    latin: { family: latin, scale: 1 },
    emoji: { family: DEFAULT_FONTS.emoji.family, scale: glyphScale },
  };
}

/**
 * The one derivation of stone's options and the grid numbers, so glyphs and cells cannot disagree.
 * It trusts the Appearance: the app validates settings where they enter.
 */
export function resolveLayout(
  a: Appearance,
  viewport: { readonly width: number; readonly height: number },
  fontEpoch: number,
): ResolvedLayout {
  const margin = MARGIN_EM * a.size;
  const available = (a.direction === "lrTb" ? viewport.width : viewport.height) - 2 * margin;
  const lineHeightScale = 1 + a.lineGap;

  const finish = (
    em: number,
    lineLength: number,
    options: StoneOptions,
    grid: GridMetrics | null,
  ): ResolvedLayout => {
    const key: LayoutKey = {
      direction: a.direction,
      lineLength,
      options: { ...options, direction: a.direction, fontSize: em, lineHeightScale, kinsoku: true },
      measurer: grid === null ? "canvas" : "grid",
      fontEpoch,
    };
    const linePitch = em * lineHeightScale;
    return { key, grid, em, linePitch, margin, hash: JSON.stringify([key, grid, em, linePitch, margin]) };
  };

  switch (a.paper.kind) {
    case "plain": {
      const em = a.size;
      const cap = (a.direction === "lrTb" ? a.paper.maxInlineEm : a.paper.maxColumnEm) * em;
      // Whole em, so full lines end flush.
      const lineLength = Math.max(1, Math.floor(Math.min(available, cap) / em)) * em;
      return finish(
        em,
        lineLength,
        { textAlign: "justify", punctuationMode: "stone", fonts: fontsOf(a.type, null) },
        null,
      );
    }
    case "genko": {
      const { cellsPerLine, linesPerSheet } = a.paper;
      // The format wins over size: a 20-cell line stays 20 cells and the cells shrink.
      const pitch = Math.max(1, Math.min(a.size, Math.floor(available / cellsPerLine)));
      const grid: GridMetrics = {
        pitch,
        shrunk: pitch < a.size,
        cellsPerLine,
        linePitch: pitch * lineHeightScale,
        linesPerSheet,
        glyphSize: pitch * GLYPH_RATIO,
      };
      return finish(
        pitch,
        // Float slack so exactly cellsPerLine cells fit.
        cellsPerLine * pitch + 0.5,
        {
          punctuationMode: "whole",
          // Justify would spread the lines kinsoku left short off the grid.
          textAlign: "leading",
          // Not used for the cell pitch: stone adds no spacing inside "……" and "——", so the grid would drift.
          letterSpacing: 0,
          textIndent: 0,
          // Word segmentation would push whole 文節 to the next line and leave runs of empty cells.
          dividesByWords: false,
          // Digits stay rotated like other Latin. With one token per grapheme, stone would otherwise stand each digit upright in its own cell and never pair two.
          allowsTateChuYoko: false,
          fonts: fontsOf(a.type, GLYPH_RATIO),
        },
        grid,
      );
    }
  }
}

/**
 * Makes every grapheme advance exactly one cell, whatever the font says. The metrics are the
 * Japanese body at glyph size for every script, so all runs share one baseline and stone's
 * first-line shift is the same for every paragraph.
 */
export class GridMeasurer implements FontMeasurer {
  constructor(private readonly grid: Pick<GridMetrics, "pitch" | "glyphSize">) {}

  advance(): number {
    return this.grid.pitch;
  }

  metrics(): FontMetrics {
    const { glyphSize } = this.grid;
    return { ascent: glyphSize * JAPANESE_ASCENT_RATIO, descent: glyphSize * JAPANESE_DESCENT_RATIO };
  }
}

/**
 * Genkō only. Moves each run's drawing origin so the real glyph is centred in its cell. Frames stay
 * as stone made them.
 */
export function centerGlyphsInCells(ctx: StoneContext, real: FontMeasurer, grid: GridMetrics): void {
  const fonts = ctx.fontManager;
  for (const run of ctx.runs) {
    if (run.isNewline) continue;
    const font = fonts.font(run.fontId);
    const size = fonts.scaledSize(run.fontId, ctx.adjustFontSize);
    // stone draws these at one em whatever the font's advance is.
    const advance = ctx.usesFullWidthGlyph(run) ? size : real.advance(font, size, run.char);
    const slack = (grid.pitch - advance) / 2;
    if (ctx.direction === "lrTb") {
      run.position = { x: run.position.x + slack, y: run.position.y };
    } else if (ctx.isClockwise(run)) {
      const { ascent, descent } = real.metrics(font, size);
      run.position = {
        x: run.frame.x + (grid.pitch - ascent - descent) / 2 + descent,
        y: run.position.y + slack,
      };
    } else {
      run.position = { x: run.position.x + slack, y: run.position.y - (grid.pitch - size) / 2 };
    }
  }
}
