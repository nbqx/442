import { ALL_BLOCKS, caretRect, lineBoxes, type BlockRange, type LogicalRect } from "./geometry";
import type { DocLayout } from "./layout-store";
import type { TextRange } from "./text";

/**
 * A line drawn beside a range and a short label after its end, both in the gap between lines:
 * under the line in lrTb, to the right of the column in tbRl. Neither is part of the text, so
 * setting or removing a mark never moves a glyph. An empty range has a label and no line.
 */
export interface SideMark {
  readonly range: TextRange;
  readonly label: string;
  /** Drawn in full ink over a tinted range, to single one mark out. */
  readonly emphasis?: boolean;
}

export const MARK_THICKNESS = 1;
export const EMPHASIS_THICKNESS = 1.5;
/** From the line box to the side line, in px. Past the composition underline, so the two do not merge. */
export const MARK_OFFSET = 3;
const LABEL_OFFSET = 2;
const LABEL_MAX_EM = 0.5;
/** Below this a numeral cannot be read, so a gap narrower than it lets the label reach into the next line box. */
const LABEL_MIN_PX = 6;
const LABEL_LEAD_EM = 0.08;

/** Where something `thickness` across sits beside a line box that starts at `lineStart`, `offset` px clear of it. */
export function besideLine(doc: DocLayout, lineStart: number, thickness: number, offset: number): number {
  return doc.resolved.key.direction === "lrTb" ? lineStart + doc.resolved.em + offset : lineStart - offset - thickness;
}

export function labelSize(doc: DocLayout): number {
  const { em, linePitch } = doc.resolved;
  return Math.min(LABEL_MAX_EM * em, Math.max(LABEL_MIN_PX, linePitch - em - LABEL_OFFSET));
}

export interface MarkGeometry {
  readonly lines: readonly LogicalRect[];
  /** A square of labelSize() where the label starts, or null when its line is out of `visible`. */
  readonly label: LogicalRect | null;
}

export function markGeometry(doc: DocLayout, mark: SideMark, visible: BlockRange = ALL_BLOCKS): MarkGeometry {
  const { range } = mark;
  const thickness = mark.emphasis === true ? EMPHASIS_THICKNESS : MARK_THICKNESS;
  const lines =
    range.start === range.end
      ? []
      : lineBoxes(doc, range, visible).map((box) => ({
          inline: box.inline,
          inlineSize: box.inlineSize,
          block: besideLine(doc, box.block, thickness, MARK_OFFSET),
          blockSize: thickness,
        }));
  const end = caretRect(doc, range.end, range.start === range.end ? "downstream" : "upstream");
  if (end.block < visible.from - doc.resolved.linePitch || end.block > visible.to) return { lines, label: null };
  const size = labelSize(doc);
  return {
    lines,
    label: {
      inline: end.inline + LABEL_LEAD_EM * doc.resolved.em,
      inlineSize: size,
      block: besideLine(doc, end.block, size, LABEL_OFFSET),
      blockSize: size,
    },
  };
}
