import { describe, expect, it } from "vitest";
import { estimatedWidth, notesInView, placeNotes, type NoteBox } from "../src/app/placement";

const RULE = { column: 14, gap: 20, floor: -Infinity };
const box = (id: number, column: number, width: number): NoteBox => ({ id, column, width });

describe("placeNotes", () => {
  it("centres a note's first column under the column of its string", () => {
    const [placed] = placeNotes([box(1, 500, 14)], RULE);
    expect(placed).toEqual({ id: 1, left: 493, right: 507 });
  });

  it("lets a note of several columns run to the left of its string's column", () => {
    const [placed] = placeNotes([box(1, 500, 68)], RULE);
    expect(placed).toEqual({ id: 1, left: 439, right: 507 });
  });

  it("leaves notes under their own columns when they do not meet", () => {
    const placed = placeNotes([box(1, 500, 14), box(2, 400, 14)], RULE);
    expect(placed.map((p) => p.right)).toEqual([507, 407]);
  });

  it("starts a note further left when the one before it is in the way, keeping the gap", () => {
    const placed = placeNotes([box(1, 500, 68), box(2, 466, 14)], RULE);
    expect(placed[0]).toEqual({ id: 1, left: 439, right: 507 });
    expect(placed[1]).toEqual({ id: 2, left: 405, right: 419 });
    expect((placed[0]?.left ?? 0) - (placed[1]?.right ?? 0)).toBe(RULE.gap);
  });

  it("puts two notes on strings in one column side by side, the first under the column", () => {
    const placed = placeNotes([box(1, 500, 14), box(2, 500, 14)], RULE);
    expect(placed.map((p) => p.right)).toEqual([507, 473]);
  });

  it("carries the push along a run of crowded notes and stops where there is room again", () => {
    const placed = placeNotes([box(1, 500, 40), box(2, 480, 40), box(3, 460, 40), box(4, 200, 14)], RULE);
    expect(placed.map((p) => p.right)).toEqual([507, 447, 387, 207]);
    for (let i = 1; i < placed.length; i++) expect((placed[i - 1]?.left ?? 0) - (placed[i]?.right ?? 0)).toBeGreaterThanOrEqual(RULE.gap);
  });

  it("never overlaps two notes, whatever the columns and widths", () => {
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 500; round++) {
      let column = 900;
      const boxes = Array.from({ length: 1 + next(8) }, (_, i) => {
        column -= next(3) * 34;
        return box(i, column, 14 + next(5) * 27);
      });
      const floor = next(2) === 0 ? -Infinity : column - 40;
      const placed = placeNotes(boxes, { ...RULE, floor });
      for (let i = 1; i < placed.length; i++) expect((placed[i - 1]?.left ?? 0) - (placed[i]?.right ?? 0)).toBeGreaterThanOrEqual(RULE.gap);
      for (const p of placed) expect(p.left).toBeGreaterThanOrEqual(floor);
    }
  });

  it("moves the notes of the text's last columns right, so none passes the text's left end", () => {
    const placed = placeNotes([box(1, 300, 14), box(2, 60, 68), box(3, 26, 41)], { ...RULE, floor: 8 });
    expect(placed[2]).toEqual({ id: 3, left: 8, right: 49 });
    expect(placed[1]).toEqual({ id: 2, left: 69, right: 137 });
    expect(placed[0]).toEqual({ id: 1, left: 293, right: 307 });
  });

  it("places nothing for no notes", () => {
    expect(placeNotes([], RULE)).toEqual([]);
  });
});

describe("estimatedWidth", () => {
  it("is one column for an empty or short note and one more pitch per full column after it", () => {
    expect(estimatedWidth(0, 12, 14, 27)).toBe(14);
    expect(estimatedWidth(12, 12, 14, 27)).toBe(14);
    expect(estimatedWidth(13, 12, 14, 27)).toBe(41);
    expect(estimatedWidth(30, 12, 14, 27)).toBe(68);
  });
});

describe("notesInView", () => {
  it("keeps the notes that reach into the widened window", () => {
    const placed = [
      { id: 1, left: 900, right: 914 },
      { id: 2, left: 400, right: 414 },
      { id: 3, left: -60, right: -46 },
      { id: 4, left: -500, right: -486 },
      { id: 5, left: 1300, right: 1314 },
    ];
    expect([...notesInView(placed, 1000, 100)]).toEqual([1, 2, 3]);
  });
});
