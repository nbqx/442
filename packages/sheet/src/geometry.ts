import type { Direction, Point, Rect, Run, StoneContext } from "@non-standardworld/stone-engine.js";
import {
  lastIndexAtMost,
  offsetOfPos,
  posOfOffset,
  type DocLayout,
  type ParaLayout,
  type PlacedParagraph,
  type RunPos,
} from "./layout-store";
import { offset, readStamp, type Affinity, type EditorSelection, type MotionMemory, type Offset, type TextRange } from "./text";

/**
 * Writing-mode-neutral coordinates. inline runs along the line from its start. block runs across
 * lines in reading order from the first line box of the document. Geometry and motions use only
 * these, and toPhysical and toLogical are the only place a direction turns into x and y.
 */
export interface LogicalPoint {
  readonly inline: number;
  readonly block: number;
}

export interface LogicalRect {
  readonly inline: number;
  readonly block: number;
  readonly inlineSize: number;
  readonly blockSize: number;
}

/**
 * The box the painter lays the document in. blockSize is its width in tbRl, where the document
 * starts at the right edge. It is unused in lrTb.
 */
export interface Surface {
  readonly direction: Direction;
  readonly blockSize: number;
}

export function toPhysical(surface: Surface, rect: LogicalRect): Rect {
  if (surface.direction === "lrTb") {
    return { x: rect.inline, y: rect.block, width: rect.inlineSize, height: rect.blockSize };
  }
  return {
    x: surface.blockSize - rect.block - rect.blockSize,
    y: rect.inline,
    width: rect.blockSize,
    height: rect.inlineSize,
  };
}

export function toLogical(surface: Surface, point: Point): LogicalPoint {
  if (surface.direction === "lrTb") return { inline: point.x, block: point.y };
  return { inline: point.y, block: surface.blockSize - point.x };
}

export const CARET_THICKNESS = 2;

function inlineStartOf(ctx: StoneContext, run: Run): number {
  if (ctx.direction === "lrTb") return run.frame.x;
  if (!ctx.isTateChuYoko(run)) return run.frame.y;
  // The digits of a tate-chu-yoko sit side by side in one cell and share frame.y. Their boundaries are spread down the cell so the caret moves between them.
  const token = ctx.tokens[run.tokenId];
  return run.frame.y + (run.frame.height * run.tokenRunIndex) / (token.end - token.start);
}

function inlineEndOf(ctx: StoneContext, run: Run): number {
  return ctx.direction === "lrTb" ? run.frame.x + run.frame.width : run.frame.y + run.frame.height;
}

/** True when line ends where the next line starts with no newline between them. */
function endsAtSoftWrap(layout: ParaLayout, line: number): boolean {
  return line + 1 < layout.lineCount && !layout.ctx.runs[layout.lineStarts[line + 1] - 1].isNewline;
}

function lineOf(layout: ParaLayout, boundary: number, affinity: Affinity): number {
  const line = lastIndexAtMost(layout.lineCount, (k) => layout.lineStarts[k], boundary);
  const atLineStart = line > 0 && boundary === layout.lineStarts[line];
  return affinity === "upstream" && atLineStart && endsAtSoftWrap(layout, line - 1) ? line - 1 : line;
}

/** The last boundary a caret can take on the line. A newline character inside the paragraph stays after it. */
function lineEndOf(layout: ParaLayout, line: number): number {
  const end = layout.lineStarts[line + 1];
  return end > layout.lineStarts[line] && layout.ctx.runs[end - 1].isNewline ? end - 1 : end;
}

function affinityOn(layout: ParaLayout, line: number, boundary: number): Affinity {
  return boundary === layout.lineStarts[line + 1] && endsAtSoftWrap(layout, line) ? "upstream" : "downstream";
}

function inlineOfBoundary(doc: DocLayout, layout: ParaLayout, line: number, boundary: number): number {
  const start = layout.lineStarts[line];
  const end = layout.lineStarts[line + 1];
  const { ctx } = layout;
  if (boundary < end) return inlineStartOf(ctx, ctx.runs[boundary]);
  return end > start ? inlineEndOf(ctx, ctx.runs[end - 1]) : doc.resolved.emptyInline;
}

function boundaryNear(doc: DocLayout, layout: ParaLayout, line: number, inline: number): number {
  const end = lineEndOf(layout, line);
  let boundary = layout.lineStarts[line];
  while (boundary < end) {
    const middle =
      (inlineOfBoundary(doc, layout, line, boundary) + inlineOfBoundary(doc, layout, line, boundary + 1)) / 2;
    if (inline < middle) break;
    boundary += 1;
  }
  return Math.max(boundary, layout.leadRuns);
}

function lineBlock(doc: DocLayout, paragraph: PlacedParagraph, line: number): number {
  return paragraph.blockStart + line * doc.resolved.linePitch;
}

function paragraphAtBlock(doc: DocLayout, block: number): number {
  return lastIndexAtMost(doc.paragraphs.length, (i) => doc.paragraphs[i].blockStart, block);
}

/** A bar across the line box at the caret's edge. toPhysical turns it into a vertical bar in lrTb and a horizontal one in tbRl. */
export function caretRect(doc: DocLayout, head: Offset, affinity: Affinity): LogicalRect {
  const pos = posOfOffset(doc, head);
  const paragraph = doc.paragraphs[pos.para];
  const line = lineOf(paragraph.layout, pos.boundary, affinity);
  return {
    inline: inlineOfBoundary(doc, paragraph.layout, line, pos.boundary),
    block: lineBlock(doc, paragraph, line),
    inlineSize: CARET_THICKNESS,
    blockSize: doc.resolved.em,
  };
}

export interface BlockRange {
  readonly from: number;
  readonly to: number;
}

export const ALL_BLOCKS: BlockRange = { from: -Infinity, to: Infinity };

/** The part of one visual line a range covers, as the line box between the two boundaries. */
interface LinePart {
  readonly box: LogicalRect;
  /** The line ends its paragraph and the range goes on into the next one. */
  readonly holdsNewline: boolean;
}

function lineParts(doc: DocLayout, range: TextRange, visible: BlockRange): LinePart[] {
  const { em } = doc.resolved;
  const from = posOfOffset(doc, range.start);
  const to = posOfOffset(doc, range.end);
  const firstPara = Math.max(from.para, paragraphAtBlock(doc, visible.from));
  const lastPara = Math.min(to.para, paragraphAtBlock(doc, visible.to));

  const parts: LinePart[] = [];
  for (let para = firstPara; para <= lastPara; para++) {
    const paragraph = doc.paragraphs[para];
    const { layout } = paragraph;
    const startBoundary = para === from.para ? from.boundary : layout.leadRuns;
    const endBoundary = para === to.para ? to.boundary : layout.ctx.runs.length;
    const lastLine = lineOf(layout, endBoundary, "upstream");

    for (let line = lineOf(layout, startBoundary, "downstream"); line <= lastLine; line++) {
      const start = Math.max(startBoundary, layout.lineStarts[line]);
      const end = Math.min(endBoundary, layout.lineStarts[line + 1]);
      const inline = inlineOfBoundary(doc, layout, line, start);
      const inlineSize = inlineOfBoundary(doc, layout, line, end) - inline;
      parts.push({
        box: { inline, block: lineBlock(doc, paragraph, line), inlineSize, blockSize: em },
        holdsNewline: para < to.para && line === layout.lineCount - 1,
      });
    }
  }
  return parts;
}

/**
 * One rect per visual line. A rect also covers the gap before its line, so a selection over several
 * lines is one area. A selected "\n" adds half an em after its line. Only paragraphs that reach into
 * visible are visited.
 */
export function selectionRects(doc: DocLayout, range: TextRange, visible: BlockRange): LogicalRect[] {
  const { em, linePitch } = doc.resolved;
  const gap = linePitch - em;
  return lineParts(doc, range, visible).flatMap(({ box, holdsNewline }) => {
    const inlineSize = box.inlineSize + (holdsNewline ? em / 2 : 0);
    if (inlineSize <= 0) return [];
    const before = box.block === 0 ? 0 : gap;
    return [{ inline: box.inline, block: box.block - before, inlineSize, blockSize: em + before }];
  });
}

/**
 * The line box under each visual line of a range: one em across the lines, as long as the characters
 * of the range on that line, with no gap and nothing for a newline. An empty range gives one box of
 * no length where its caret would be.
 */
export function lineBoxes(doc: DocLayout, range: TextRange, visible: BlockRange): LogicalRect[] {
  if (range.start === range.end) return [{ ...caretRect(doc, range.start, "downstream"), inlineSize: 0 }];
  return lineParts(doc, range, visible)
    .map((part) => part.box)
    .filter((box) => box.inlineSize > 0);
}

/** The caret position nearest a point. The gap between two lines is split between them. */
export function hitTest(doc: DocLayout, point: LogicalPoint): { offset: Offset; affinity: Affinity } {
  const { em, linePitch } = doc.resolved;
  const block = point.block + (linePitch - em) / 2;
  const para = paragraphAtBlock(doc, block);
  const paragraph = doc.paragraphs[para];
  const { layout } = paragraph;
  const row = Math.floor((block - paragraph.blockStart) / linePitch);
  const line = Math.min(Math.max(row, 0), layout.lineCount - 1);
  const boundary = boundaryNear(doc, layout, line, point.inline);
  return { offset: offsetOfPos(doc, { para, boundary }), affinity: affinityOn(layout, line, boundary) };
}

/**
 * Named in reading order, not screen direction. A line is a column in tbRl, and the previous line is
 * the column to the right. Only motion-keys.ts maps keys to these.
 */
export type Motion =
  | { readonly kind: "linePrev" }
  | { readonly kind: "lineNext" }
  | { readonly kind: "lineStart" }
  | { readonly kind: "lineEnd" }
  | { readonly kind: "charPrev" }
  | { readonly kind: "charNext" };

export interface MotionResult {
  readonly head: Offset;
  readonly affinity: Affinity;
  /** The inline position linePrev and lineNext return to. null after any other motion. */
  readonly goalInline: number | null;
}

function charBefore(doc: DocLayout, pos: RunPos, head: Offset): RunPos {
  // A head inside a grapheme moves to the grapheme's start, not past the one before it.
  if (offsetOfPos(doc, pos) < head) return pos;
  if (pos.boundary > doc.paragraphs[pos.para].layout.leadRuns) return { para: pos.para, boundary: pos.boundary - 1 };
  if (pos.para === 0) return pos;
  return { para: pos.para - 1, boundary: doc.paragraphs[pos.para - 1].layout.ctx.runs.length };
}

function charAfter(doc: DocLayout, pos: RunPos): RunPos {
  if (pos.boundary < doc.paragraphs[pos.para].layout.ctx.runs.length) {
    return { para: pos.para, boundary: pos.boundary + 1 };
  }
  if (pos.para === doc.paragraphs.length - 1) return pos;
  return { para: pos.para + 1, boundary: 0 };
}

function lineBeside(doc: DocLayout, para: number, line: number, step: -1 | 1): { para: number; line: number } | null {
  const beside = line + step;
  if (beside >= 0 && beside < doc.paragraphs[para].layout.lineCount) return { para, line: beside };
  const next = para + step;
  if (next < 0 || next >= doc.paragraphs.length) return null;
  return { para: next, line: step < 0 ? doc.paragraphs[next].layout.lineCount - 1 : 0 };
}

/**
 * The head after a motion. It reads sel.head and sel.affinity only: collapsing or extending the
 * selection is the caller's decision. The caller stamps goalInline with the new selection to keep
 * the goal column for the next line motion.
 */
export function move(doc: DocLayout, sel: EditorSelection, memory: MotionMemory, motion: Motion): MotionResult {
  const pos = posOfOffset(doc, sel.head);
  const { layout } = doc.paragraphs[pos.para];
  const line = lineOf(layout, pos.boundary, sel.affinity);

  const charMotion = (to: RunPos): MotionResult => ({
    head: offsetOfPos(doc, to),
    affinity: "downstream",
    goalInline: null,
  });
  const onLine = (boundary: number): MotionResult => ({
    head: offsetOfPos(doc, { para: pos.para, boundary }),
    affinity: affinityOn(layout, line, boundary),
    goalInline: null,
  });
  const lineMotion = (step: -1 | 1): MotionResult => {
    const goalInline =
      readStamp(memory.goalInline, sel, doc.resolved.hash) ?? inlineOfBoundary(doc, layout, line, pos.boundary);
    const target = lineBeside(doc, pos.para, line, step);
    if (target === null) {
      return { head: offset(step < 0 ? 0 : doc.length), affinity: "downstream", goalInline };
    }
    const targetLayout = doc.paragraphs[target.para].layout;
    const boundary = boundaryNear(doc, targetLayout, target.line, goalInline);
    return {
      head: offsetOfPos(doc, { para: target.para, boundary }),
      affinity: affinityOn(targetLayout, target.line, boundary),
      goalInline,
    };
  };

  switch (motion.kind) {
    case "charPrev":
      return charMotion(charBefore(doc, pos, sel.head));
    case "charNext":
      return charMotion(charAfter(doc, pos));
    case "lineStart":
      return onLine(Math.max(layout.lineStarts[line], layout.leadRuns));
    case "lineEnd":
      return onLine(lineEndOf(layout, line));
    case "linePrev":
      return lineMotion(-1);
    case "lineNext":
      return lineMotion(1);
    default: {
      const _exhaustive: never = motion;
      return _exhaustive;
    }
  }
}
