import { describe, expect, test } from "vitest";
import { blocksIn, caretInViewport, caretOnSurface, frameOf, paragraphOrigin, pointInDocument, rectOnSurface } from "../src/frame";
import { caretRect, hitTest } from "../src/geometry";
import { LayoutStore } from "../src/layout-store";
import { OWN_LATIN } from "../src/latin";
import { resolveLayout } from "../src/resolve-layout";
import { offset } from "../src/text";
import { appearance, real } from "./fixtures";

/* 10 px em, 15 px line pitch, 20 px margins. A 20 em cap in a 600 by 400 window. */
const VIEWPORT = { width: 600, height: 400 };
const TWO_LINES = `${"あ".repeat(20)}${"い".repeat(5)}`;

function placed(direction: "lrTb" | "tbRl", text: string) {
  const cap = direction === "lrTb" ? { maxInlineEm: 20 } : { maxColumnEm: 20 };
  const resolved = resolveLayout(appearance(direction, { ...cap, align: "start" }), VIEWPORT, 0, OWN_LATIN);
  const doc = new LayoutStore(real).place(text, resolved);
  return { doc, frame: frameOf(doc, VIEWPORT) };
}

describe("lrTb", () => {
  const { doc, frame } = placed("lrTb", TWO_LINES);

  test("a line shorter than the window is centred across it", () => {
    expect(doc.resolved.key.lineLength).toBe(200);
    expect(rectOnSurface(frame, caretRect(doc, offset(0), "downstream"))).toMatchObject({ x: 200, y: 20 });
    expect(rectOnSurface(frame, caretRect(doc, offset(20), "upstream"))).toMatchObject({ x: 400, y: 20 });
  });

  test("a paragraph's SVG starts at the centred line start", () => {
    expect(paragraphOrigin(frame, doc.paragraphs[0]).x).toBe(200);
  });

  test("a pointer in the side margin maps to the nearest end of its line", () => {
    expect(hitTest(doc, pointInDocument(frame, { x: 5, y: 25 }))).toEqual({ offset: 0, affinity: "downstream" });
    expect(hitTest(doc, pointInDocument(frame, { x: 595, y: 25 }))).toEqual({ offset: 20, affinity: "upstream" });
    expect(hitTest(doc, pointInDocument(frame, { x: 5, y: 40 })).offset).toBe(20);
    expect(hitTest(doc, pointInDocument(frame, { x: 595, y: 40 })).offset).toBe(25);
  });

  test("the surface is the window when the text is shorter, and grows along the block axis", () => {
    expect(frame).toMatchObject({ width: 600, height: 400 });
    const long = placed("lrTb", "あ\n".repeat(100));
    expect(long.frame.height).toBe(101 * 15 + 40);
  });

  test("a window narrower than the cap keeps the margin", () => {
    const narrow = { width: 150, height: 400 };
    const narrowDoc = new LayoutStore(real).place("あ", resolveLayout(appearance("lrTb"), narrow, 0, OWN_LATIN));
    expect(frameOf(narrowDoc, narrow).dx).toBe(20);
  });

  test("the visible block range follows the scrolled rectangle", () => {
    expect(blocksIn(frame, { x: 0, y: 100, width: 600, height: 400 })).toEqual({ from: 80, to: 480 });
  });
});

describe("tbRl", () => {
  const { doc, frame } = placed("tbRl", TWO_LINES);

  test("a column shorter than the window is centred down it, and the first column is at the right", () => {
    expect(doc.resolved.key.lineLength).toBe(200);
    expect(rectOnSurface(frame, caretRect(doc, offset(0), "downstream"))).toEqual({ x: 570, y: 100, width: 10, height: 2 });
    expect(rectOnSurface(frame, caretRect(doc, offset(20), "upstream"))).toMatchObject({ x: 570, y: 300 });
    expect(rectOnSurface(frame, caretRect(doc, offset(20), "downstream"))).toMatchObject({ x: 555, y: 100 });
  });

  test("a pointer above or below the column maps to the nearest end of that column", () => {
    expect(hitTest(doc, pointInDocument(frame, { x: 575, y: 5 })).offset).toBe(0);
    expect(hitTest(doc, pointInDocument(frame, { x: 575, y: 395 }))).toEqual({ offset: 20, affinity: "upstream" });
    expect(hitTest(doc, pointInDocument(frame, { x: 560, y: 395 })).offset).toBe(25);
  });

  test("the surface grows leftward with the text", () => {
    expect(frame).toMatchObject({ width: 600, height: 400 });
    const long = placed("tbRl", "あ\n".repeat(100));
    expect(long.frame.width).toBe(101 * 15 + 40);
    expect(rectOnSurface(long.frame, caretRect(long.doc, offset(0), "downstream")).x).toBe(long.frame.width - 30);
  });

  test("local x = lineOrigin of a paragraph's SVG lands on its first column's right edge", () => {
    const origin = paragraphOrigin(frame, doc.paragraphs[0]);
    expect(origin.x + doc.paragraphs[0].layout.lineOrigin).toBe(580);
    expect(origin.y).toBe(100);
  });
});

describe("the caret in the viewport", () => {
  const scrolled = { x: -40, y: -500 };

  test.each(["lrTb", "tbRl"] as const)("in %s it is the drawn caret moved by where the scrolled surface sits", (direction) => {
    const { doc, frame } = placed(direction, TWO_LINES);
    for (const [head, affinity] of [[0, "downstream"], [20, "upstream"], [23, "downstream"]] as const) {
      const selection = { head: offset(head), affinity };
      const drawn = caretOnSurface(doc, frame, selection);
      expect(caretInViewport(doc, frame, selection, scrolled)).toEqual({ ...drawn, x: drawn.x - 40, y: drawn.y - 500 });
    }
  });

  test("in lrTb it is a one-em bar at the start of the second line after a soft wrap", () => {
    const { doc, frame } = placed("lrTb", TWO_LINES);
    expect(caretInViewport(doc, frame, { head: offset(20), affinity: "downstream" }, { x: 0, y: 0 })).toEqual({ x: 200, y: 35, width: 2, height: 10 });
  });

  test("in tbRl it is a one-em bar across the top of the second column", () => {
    const { doc, frame } = placed("tbRl", TWO_LINES);
    expect(caretInViewport(doc, frame, { head: offset(20), affinity: "downstream" }, { x: 10, y: 20 })).toEqual({ x: 565, y: 120, width: 10, height: 2 });
  });
});
