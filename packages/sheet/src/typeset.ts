import {
  Layouter,
  StoneContext,
  isInseparablePair,
  isSpaceChar,
  measureRuns,
  parseText,
  unicodeCategoryOf,
  type FontMeasurer,
  type Run,
  type StoneOptions,
  type UnicodeCategory,
} from "@non-standardworld/stone-engine.js";
import type { WaouGap } from "./appearance";

/** 和欧間 in em of the effective size. */
export const WAOU_EM: Readonly<Record<WaouGap, number>> = { none: 0, eighth: 1 / 8, quarter: 1 / 4 };

/** Blocks, in stone's own naming, whose Japanese-face characters are kana or kanji. */
const KANA_KANJI: ReadonlySet<UnicodeCategory> = new Set<UnicodeCategory>([
  "hiragana",
  "katakana",
  "katakanaPhoneticExtensions",
  "cjkUnifiedIdeographs",
  "cjkUnifiedIdeographsExtensionA",
  "cjkUnifiedIdeographsExtensionB",
  "cjkUnifiedIdeographsExtensionC",
  "cjkUnifiedIdeographsExtensionD",
  "cjkUnifiedIdeographsExtensionE",
  "cjkUnifiedIdeographsExtensionF",
  "cjkUnifiedIdeographsExtensionG",
  "cjkUnifiedIdeographsExtensionH",
  "cjkUnifiedIdeographsExtensionI",
  "cjkCompatibilityIdeographs",
  "cjkCompatibilityIdeographsSupplement",
]);

/** Blocks whose Latin-face characters are Western letters, numerals and Western punctuation. */
const WESTERN: ReadonlySet<UnicodeCategory> = new Set<UnicodeCategory>([
  "basicLatin",
  "latin1Supplement",
  "latinExtendedA",
  "latinExtendedB",
  "latinExtendedAdditional",
  "greekAndCoptic",
  "cyrillic",
  "generalPunctuation",
]);

const LONG_VOWEL_MARK = "ー";

type Side = "japanese" | "western";

/**
 * Which side of a 和欧間 a run stands on, from stone's classification of it: the face it is set in,
 * its Unicode block, its punctuation class and whether it is set as tate-chu-yoko. null for
 * everything that takes no 和欧間: Japanese punctuation, brackets, ー, dashes, whitespace, newlines,
 * emoji, and tate-chu-yoko digits, which stand upright in one cell like a kanji.
 */
function sideOf(ctx: StoneContext, run: Run): Side | null {
  if (run.isNewline || isSpaceChar(run.char)) return null;
  const block = unicodeCategoryOf(run.char.codePointAt(0) ?? 0);
  if (block === null) return null;
  const script = ctx.fontManager.script(run.fontId);
  if (script === "japanese") {
    return KANA_KANJI.has(block) && run.punctuation === "whole" && run.char !== LONG_VOWEL_MARK ? "japanese" : null;
  }
  if (script === "latin") return WESTERN.has(block) && !ctx.isTateChuYoko(run) ? "western" : null;
  return null;
}

/**
 * A layout whose spacing after a run is the 和欧間 that follows it. stone adds letterSpacingAfter to
 * the run's frame along the line and counts it when it breaks lines and justifies, so the gap is one
 * blank that layout, caret, selection and hit testing all read from the frames.
 */
class WaouContext extends StoneContext {
  /** gaps[i] is the blank in px between run i and run i + 1. */
  gaps: Float64Array = new Float64Array(0);

  override letterSpacingAfter(runId: number): number {
    return super.letterSpacingAfter(runId) + (runId < this.gaps.length ? this.gaps[runId] : 0);
  }
}

function waouGaps(ctx: StoneContext, gap: number): Float64Array {
  const { runs } = ctx;
  const gaps = new Float64Array(runs.length);
  if (gap === 0) return gaps;
  let side = runs.length > 0 ? sideOf(ctx, runs[0]) : null;
  for (let i = 0; i + 1 < runs.length; i++) {
    const next = sideOf(ctx, runs[i + 1]);
    if (side !== null && next !== null && side !== next) gaps[i] = gap;
    side = next;
  }
  return gaps;
}

function moveAlongLine(ctx: StoneContext, run: Run, by: number): void {
  if (by === 0) return;
  if (ctx.direction === "lrTb") {
    run.position = { x: run.position.x + by, y: run.position.y };
    run.frame = { ...run.frame, x: run.frame.x + by };
  } else {
    run.position = { x: run.position.x, y: run.position.y + by };
    run.frame = { ...run.frame, y: run.frame.y + by };
  }
}

const isSpaceRun = (run: Run): boolean => !run.isNewline && isSpaceChar(run.char);

/** stone's own rule for where justification may add space (Layouter.isJustifiableGap and isJustifiableGapTbRl). */
function isJustifiableGap(ctx: StoneContext, prev: Run, run: Run): boolean {
  if (ctx.direction === "tbRl" && prev.tokenId === run.tokenId && ctx.isTateChuYoko(run)) return false;
  if (isSpaceRun(prev) || isSpaceRun(run)) return true;
  if (isInseparablePair(prev.char, run.char)) return false;
  return !(ctx.fontManager.script(prev.fontId) === "latin" && ctx.fontManager.script(run.fontId) === "latin");
}

/**
 * Takes a 和欧間 back out of the last run of the line [start, end) and places the line as stone's
 * alignment would have placed it without that blank. The break stays where stone put it: the run
 * after the gap did not fit with the gap in front of it, which is the gap it would have had.
 */
function trimLineEnd(ctx: StoneContext, start: number, end: number, gap: number): void {
  const { runs } = ctx;
  const last = runs[end - 1];
  last.frame =
    ctx.direction === "lrTb" ? { ...last.frame, width: last.frame.width - gap } : { ...last.frame, height: last.frame.height - gap };

  switch (ctx.textAlign) {
    case "leading":
      return;
    case "center":
    case "trailing": {
      const by = ctx.textAlign === "center" ? gap / 2 : gap;
      for (let i = start; i < end; i++) moveAlongLine(ctx, runs[i], by);
      return;
    }
    case "justify": {
      let count = 0;
      for (let i = start + 1; i < end; i++) if (isJustifiableGap(ctx, runs[i - 1], runs[i])) count += 1;
      if (count === 0) return;
      let before = 0;
      for (let i = start + 1; i < end; i++) {
        if (isJustifiableGap(ctx, runs[i - 1], runs[i])) before += 1;
        moveAlongLine(ctx, runs[i], (gap * before) / count);
      }
      return;
    }
  }
}

/** A 和欧間 never ends a line: the one before a break is removed after stone has broken the lines. */
function trimLineEndGaps(ctx: WaouContext): void {
  const { runs, gaps } = ctx;
  let start = 0;
  for (let i = 0; i < runs.length; i++) {
    if (i + 1 < runs.length && runs[i + 1].line === runs[i].line) continue;
    if (gaps[i] > 0) {
      trimLineEnd(ctx, start, i + 1, gaps[i]);
      gaps[i] = 0;
    }
    start = i + 1;
  }
}

/**
 * stone's layoutText (parse, measure, lay out) with 和欧間 of `waouEm` em between kana or kanji and
 * Western characters. A gap belongs to the run before it, so the caret at that boundary sits after
 * the gap, against the next character. `size` is the line length: width in lrTb, height in tbRl.
 */
export function typeset(
  text: string,
  options: StoneOptions,
  measurer: FontMeasurer,
  size: { readonly width: number } | { readonly height: number },
  waouEm: number,
): StoneContext {
  const ctx = new WaouContext(options, measurer);
  ctx.renderSize = "width" in size ? { width: size.width, height: Infinity } : { width: Infinity, height: size.height };
  const parsed = parseText(text, ctx.dividesByWords);
  ctx.runs = parsed.runs;
  ctx.tokens = parsed.tokens;
  ctx.lineCount = 0;
  ctx.adjustFontScale = 1;
  ctx.gaps = waouGaps(ctx, waouEm * ctx.adjustFontSize);
  measureRuns(ctx);
  new Layouter(ctx).layout();
  trimLineEndGaps(ctx);
  return ctx;
}
