import { SCRIPTS, type FontMeasurer, type StoneContext } from "@non-standardworld/stone-engine.js";
import type { ResolvedLayout } from "./resolve-layout";
import { withTabWidth } from "./tab";
import { offset, type Offset } from "./text";
import { typeset } from "./typeset";

/** One laid-out paragraph: the text between two "\n", without them. Immutable once built. */
export interface ParaLayout {
  readonly text: string;
  /** The ResolvedLayout.hash this paragraph was laid out for. */
  readonly hash: string;
  readonly ctx: StoneContext;
  /**
   * runStarts[i] is the UTF-16 offset of run i within the paragraph, and runStarts[runs.length] is
   * text.length. Runs are graphemes that concatenate back to the text.
   */
  readonly runStarts: Int32Array;
  /** lineStarts[k] is the first run of visual line k, and lineStarts[lineCount] is runs.length. */
  readonly lineStarts: Int32Array;
  readonly lineCount: number;
  /**
   * Where line 0's line box starts on the block axis, in ctx's own coordinates: its top (y) in lrTb,
   * its right edge (x) in tbRl. Line k's box starts one line pitch further per line. stone places a
   * text by the tallest run of its first line (lrTb) and by its widest column (tbRl), so this differs
   * between paragraphs and has to be subtracted when a paragraph is placed.
   */
  readonly lineOrigin: number;
  readonly blockExtent: number;
}

export interface PlacedParagraph {
  readonly start: Offset;
  /** Block-axis distance from the document's first line box to this paragraph's first line box. */
  readonly blockStart: number;
  readonly layout: ParaLayout;
}

export interface DocLayout {
  readonly resolved: ResolvedLayout;
  /**
   * A paragraph whose layout.hash differs from resolved.hash holds its layout for an earlier key as a
   * stand-in: only its line count is used, to stack the paragraphs after it. Geometry and painting
   * read only fresh paragraphs.
   */
  readonly paragraphs: readonly PlacedParagraph[];
  /** How many paragraphs are stand-ins. */
  readonly stale: number;
  /** text.length of the document. */
  readonly length: number;
  readonly blockTotal: number;
}

export interface RunPos {
  readonly para: number;
  /** Run boundary in [0, runs.length]. */
  readonly boundary: number;
}

const JAPANESE_FONT_ID = SCRIPTS.indexOf("japanese");

export function lineOriginOf(ctx: StoneContext): number {
  const first = ctx.runs[0];
  if (first === undefined) return 0;
  const em = ctx.adjustFontSize;
  const fonts = ctx.fontManager;

  if (ctx.direction === "lrTb") {
    // The line box is the em-tall band with the Japanese body centred in it.
    const bodyTop = fonts.ascent(JAPANESE_FONT_ID, em) + (em - fonts.scaledSize(JAPANESE_FONT_ID, em)) / 2;
    return first.position.y - bodyTop;
  }

  if (!ctx.isTateChuYoko(first)) return first.frame.x + em;
  // stone centres a tate-chu-yoko token in its column, so its frames are not the column box.
  const token = ctx.tokens[first.tokenId];
  const last = ctx.runs[token.end - 1].frame;
  return (first.frame.x + last.x + last.width + em) / 2;
}

export function layoutParagraph(text: string, resolved: ResolvedLayout, real: FontMeasurer): ParaLayout {
  const { key, linePitch } = resolved;
  const size = key.direction === "lrTb" ? { width: key.lineLength } : { height: key.lineLength };
  const ctx = typeset(text, key.options, withTabWidth(real), size, key.waouEm, key.figures);

  const { runs, lineCount } = ctx;
  const runStarts = new Int32Array(runs.length + 1);
  const lineStarts = new Int32Array(lineCount + 1);
  let line = 0;
  for (let i = 0; i < runs.length; i++) {
    runStarts[i + 1] = runStarts[i] + runs[i].char.length;
    while (line <= runs[i].line) lineStarts[line++] = i;
  }
  lineStarts.fill(runs.length, line);

  return {
    text,
    hash: resolved.hash,
    ctx,
    runStarts,
    lineStarts,
    lineCount,
    lineOrigin: lineOriginOf(ctx),
    blockExtent: lineCount * linePitch,
  };
}

/** The largest i in [0, length) with valueAt(i) <= target, or 0 when there is none. valueAt must not decrease. */
export function lastIndexAtMost(length: number, valueAt: (i: number) => number, target: number): number {
  let lo = 0;
  let hi = length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (valueAt(mid) <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Which paragraphs place() must lay out for the key: all of them, or those the predicate names. */
export type Needed = "all" | ((index: number) => boolean);

export class LayoutStore {
  /** The latest layout of each paragraph text, for whichever key it was made. Dropping it changes speed, never output. */
  private cache = new Map<string, ParaLayout>();

  constructor(private readonly measurer: FontMeasurer) {}

  /**
   * A paragraph that is not needed and has a layout for another key keeps it as a stand-in, so a
   * change of key costs only the needed paragraphs. refine() replaces the stand-ins later.
   */
  place(text: string, resolved: ResolvedLayout, needed: Needed = "all"): DocLayout {
    // Only the paragraphs of this text are kept. Every keystroke makes a new paragraph text, so a cache that kept them all would grow by one whole layout per key.
    const kept = new Map<string, ParaLayout>();
    const paragraphs: PlacedParagraph[] = [];
    let start = 0;
    let line = 0;
    let stale = 0;
    text.split("\n").forEach((paragraph, index) => {
      const cached = kept.get(paragraph) ?? this.cache.get(paragraph);
      const usable =
        cached !== undefined && (cached.hash === resolved.hash || (needed !== "all" && !needed(index)));
      const layout = usable ? cached : layoutParagraph(paragraph, resolved, this.measurer);
      if (layout.hash !== resolved.hash) stale += 1;
      if (kept.get(paragraph)?.hash !== resolved.hash) kept.set(paragraph, layout);
      // Counted in lines, not summed in px, so line boxes stay on the lattice in a long document.
      paragraphs.push({ start: offset(start), blockStart: line * resolved.linePitch, layout });
      start += paragraph.length + 1;
      line += layout.lineCount;
    });
    this.cache = kept;
    return { resolved, paragraphs, stale, length: text.length, blockTotal: line * resolved.linePitch };
  }

  /** Lays out stand-ins in document order until `stop()` says so, then places the text again. */
  refine(text: string, doc: DocLayout, stop: () => boolean): DocLayout {
    for (const { layout } of doc.paragraphs) {
      if (layout.hash === doc.resolved.hash) continue;
      if (stop()) break;
      const fresh = layoutParagraph(layout.text, doc.resolved, this.measurer);
      this.cache.set(fresh.text, fresh);
    }
    return this.place(text, doc.resolved, () => false);
  }
}

export function isFresh(doc: DocLayout, paragraph: PlacedParagraph): boolean {
  return paragraph.layout.hash === doc.resolved.hash;
}

/** The paragraphs that reach into a block range, as an inclusive index range. */
export function paragraphsIn(doc: DocLayout, blocks: { readonly from: number; readonly to: number }): { readonly first: number; readonly last: number } {
  const placed = doc.paragraphs;
  const first = lastIndexAtMost(placed.length, (i) => placed[i].blockStart, blocks.from);
  const last = lastIndexAtMost(placed.length, (i) => placed[i].blockStart, blocks.to);
  return { first, last };
}

/** An offset inside a grapheme floors to the grapheme's start. An offset past the end clamps to the end. */
export function posOfOffset(doc: DocLayout, at: Offset): RunPos {
  const { paragraphs } = doc;
  const para = lastIndexAtMost(paragraphs.length, (i) => paragraphs[i].start, at);
  const { start, layout } = paragraphs[para];
  const boundary = lastIndexAtMost(layout.runStarts.length, (i) => layout.runStarts[i], at - start);
  return { para, boundary };
}

export function offsetOfPos(doc: DocLayout, pos: RunPos): Offset {
  const { start, layout } = doc.paragraphs[pos.para];
  return offset(start + layout.runStarts[pos.boundary]);
}
