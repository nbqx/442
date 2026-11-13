import type { Point, Rect } from "@non-standardworld/stone-engine.js";
import { toLogical, toPhysical, type LogicalPoint, type LogicalRect, type Surface } from "./geometry";
import type { DocLayout, PlacedParagraph } from "./layout-store";

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/**
 * Where the document sits on the scrolled surface, in px. The only place the margins and the centring
 * of a line shorter than the window are decided, so the painter and the pointer cannot disagree.
 */
export interface Frame {
  readonly surface: Surface;
  /** Size of the scrolled surface. It is never smaller than the viewport. */
  readonly width: number;
  readonly height: number;
  /** Added to toPhysical's result. */
  readonly dx: number;
  readonly dy: number;
}

export function frameOf(doc: DocLayout, viewport: Viewport): Frame {
  const { key, margin } = doc.resolved;
  const blockSize = doc.blockTotal + 2 * margin;
  if (key.direction === "lrTb") {
    return {
      surface: { direction: "lrTb", blockSize: 0 },
      width: viewport.width,
      height: Math.max(viewport.height, blockSize),
      dx: Math.max(margin, Math.floor((viewport.width - key.lineLength) / 2)),
      dy: margin,
    };
  }
  const width = Math.max(viewport.width, blockSize);
  return {
    surface: { direction: "tbRl", blockSize: width - margin },
    width,
    height: viewport.height,
    dx: 0,
    dy: Math.max(margin, Math.floor((viewport.height - key.lineLength) / 2)),
  };
}

export function rectOnSurface(frame: Frame, rect: LogicalRect): Rect {
  const physical = toPhysical(frame.surface, rect);
  return { ...physical, x: physical.x + frame.dx, y: physical.y + frame.dy };
}

export function pointInDocument(frame: Frame, point: Point): LogicalPoint {
  return toLogical(frame.surface, { x: point.x - frame.dx, y: point.y - frame.dy });
}

/** Top-left corner of the element that holds a paragraph's SVG. */
export function paragraphOrigin(frame: Frame, paragraph: PlacedParagraph): Point {
  const { blockStart, layout } = paragraph;
  if (frame.surface.direction === "lrTb") {
    return { x: frame.dx, y: frame.dy + blockStart - layout.lineOrigin };
  }
  return { x: frame.surface.blockSize - blockStart - layout.lineOrigin, y: frame.dy };
}

/** The block range a rectangle of the surface shows. */
export function blocksIn(frame: Frame, view: Rect): { readonly from: number; readonly to: number } {
  const a = pointInDocument(frame, { x: view.x, y: view.y }).block;
  const b = pointInDocument(frame, { x: view.x + view.width, y: view.y + view.height }).block;
  return { from: Math.min(a, b), to: Math.max(a, b) };
}
