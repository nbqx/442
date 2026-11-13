import { describe, expect, test } from "vitest";
import { blockExtent, frameOf, rectOnSurface } from "../src/frame";
import { caretRect, lineBoxes, ALL_BLOCKS } from "../src/geometry";
import { MARK_OFFSET, MARK_THICKNESS, EMPHASIS_THICKNESS, labelSize, markGeometry } from "../src/marks";
import { offset, range } from "../src/text";
import { place } from "./fixtures";

/* 10 px em, 15 px line pitch, 12 characters per line. */
const TEXT = `${"あ".repeat(28)}\n二段落目`;

describe("lineBoxes", () => {
  const doc = place(TEXT, "tbRl", { align: "start" });

  test("gives one em-wide box per visual line of the range, as long as its characters there", () => {
    expect(lineBoxes(doc, range(10, 26), ALL_BLOCKS)).toEqual([
      { inline: 100, block: 0, inlineSize: 20, blockSize: 10 },
      { inline: 0, block: 15, inlineSize: 120, blockSize: 10 },
      { inline: 0, block: 30, inlineSize: 20, blockSize: 10 },
    ]);
  });

  test("keeps a range that ends at a soft wrap on the line of its last character", () => {
    expect(lineBoxes(doc, range(8, 12), ALL_BLOCKS)).toEqual([{ inline: 80, block: 0, inlineSize: 40, blockSize: 10 }]);
  });

  test("gives nothing for the newline a range crosses", () => {
    const boxes = lineBoxes(doc, range(27, 30), ALL_BLOCKS);
    expect(boxes.map((b) => [b.block, b.inlineSize])).toEqual([[30, 10], [45, 10]]);
  });

  test("gives one box of no length where an empty range's caret would be", () => {
    const caret = caretRect(doc, offset(14), "downstream");
    expect(lineBoxes(doc, range(14, 14), ALL_BLOCKS)).toEqual([{ ...caret, inlineSize: 0 }]);
  });

  test("visits only the paragraphs that reach into the visible blocks", () => {
    expect(lineBoxes(doc, range(0, 28), { from: 14, to: 20 }).map((b) => b.block)).toEqual([0, 15, 30]);
    expect(lineBoxes(doc, range(0, 33), { from: 46, to: 50 }).map((b) => b.block)).toEqual([45]);
  });
});

describe("a side mark", () => {
  test.each(["lrTb", "tbRl"] as const)("in %s lies in the gap beside its line and never in a line box", (direction) => {
    const PITCH = 20;
    const doc = place(TEXT, direction, { align: "start", linePitch: 2 });
    const { lines, label } = markGeometry(doc, { range: range(10, 26), label: "1" });
    expect(lines.map((l) => [l.inline, l.inlineSize, l.blockSize])).toEqual([[100, 20, MARK_THICKNESS], [0, 120, MARK_THICKNESS], [0, 20, MARK_THICKNESS]]);
    const inGap = (block: number, size: number): boolean => {
      const row = Math.floor((block + PITCH - 10) / PITCH);
      return block >= row * PITCH - (PITCH - 10) && block + size <= row * PITCH;
    };
    for (const line of lines) expect(inGap(line.block, line.blockSize), JSON.stringify(line)).toBe(true);
    expect(label).not.toBeNull();
    if (label !== null) expect(inGap(label.block, label.blockSize), JSON.stringify(label)).toBe(true);
  });

  test("keeps a readable label when the gap is narrower than the smallest label", () => {
    const tight = place(TEXT, "tbRl", { align: "start", linePitch: 1.2 });
    expect(labelSize(tight)).toBe(5);
    const small = place(TEXT, "tbRl", { align: "start", linePitch: 1.2, size: 20, maxColumnEm: 6 });
    expect(labelSize(small)).toBe(6);
  });

  test("runs to the right of the column in tbRl and under the line in lrTb", () => {
    const vertical = markGeometry(place(TEXT, "tbRl", { align: "start" }), { range: range(12, 14), label: "1" });
    expect(vertical.lines[0]?.block).toBe(15 - MARK_OFFSET - MARK_THICKNESS);
    const horizontal = markGeometry(place(TEXT, "lrTb", { align: "start" }), { range: range(12, 14), label: "1" });
    expect(horizontal.lines[0]?.block).toBe(15 + 10 + MARK_OFFSET);
  });

  test("puts its label just before the start of the range, on the line of the range's first character", () => {
    const doc = place(TEXT, "tbRl", { align: "start" });
    const size = labelSize(doc);
    expect(size).toBeLessThanOrEqual(5);
    const atColumnTop = markGeometry(doc, { range: range(12, 14), label: "1" }).label;
    expect(atColumnTop).toMatchObject({ inlineSize: size, blockSize: size });
    expect(atColumnTop?.inline).toBeLessThan(0);
    expect(atColumnTop?.inline).toBeGreaterThanOrEqual(-size - 1);
    const inside = markGeometry(doc, { range: range(8, 12), label: "1" }).label;
    expect(inside?.inline).toBeLessThan(80 - size);
    expect(inside?.inline).toBeGreaterThanOrEqual(80 - size - 1);
    expect(inside?.block).toBe(markGeometry(doc, { range: range(8, 9), label: "1" }).label?.block);
  });

  test("has a label and no line when its range is empty", () => {
    const doc = place(TEXT, "tbRl", { align: "start" });
    const { lines, label } = markGeometry(doc, { range: range(14, 14), label: "3" });
    expect(lines).toEqual([]);
    expect(label?.inline).toBeGreaterThanOrEqual(20);
  });

  test("is drawn thicker when emphasised, still inside the gap", () => {
    const doc = place(TEXT, "tbRl", { align: "start" });
    const [line] = markGeometry(doc, { range: range(12, 14), label: "1", emphasis: true }).lines;
    expect(line?.blockSize).toBe(EMPHASIS_THICKNESS);
    expect((line?.block ?? 0) + EMPHASIS_THICKNESS).toBe(15 - MARK_OFFSET);
  });

  test("drops the label of a range whose end is out of view", () => {
    const doc = place(TEXT, "tbRl", { align: "start" });
    expect(markGeometry(doc, { range: range(12, 14), label: "1" }, { from: 100, to: 200 }).label).toBeNull();
  });
});

describe("a sheet fitted to its content", () => {
  const VIEWPORT = { width: 40, height: 160 };

  test("is as wide as its columns with no margin, and its first column touches the right edge", () => {
    const doc = place(TEXT, "tbRl", { align: "start" });
    expect(blockExtent(doc, "content")).toBe(3 * 15 + 10);
    const frame = frameOf(doc, { ...VIEWPORT, width: blockExtent(doc, "content") }, "content");
    expect(frame.width).toBe(blockExtent(doc, "content"));
    const first = rectOnSurface(frame, caretRect(doc, offset(0), "downstream"));
    expect(first.x + first.width).toBe(frame.width);
    const last = rectOnSurface(frame, caretRect(doc, offset(TEXT.length), "downstream"));
    expect(last.x).toBe(0);
  });

  test("is one em across for an empty text", () => {
    expect(blockExtent(place("", "tbRl"), "content")).toBe(10);
  });

  test("keeps its margins and its extent when it fills a window", () => {
    const doc = place(TEXT, "tbRl", { align: "start" });
    expect(blockExtent(doc, "window")).toBe(4 * 15 + 2 * 20);
    expect(frameOf(doc, VIEWPORT)).toEqual(frameOf(doc, VIEWPORT, "window"));
  });

  test("has no margin above its first line in lrTb", () => {
    const doc = place(TEXT, "lrTb", { align: "start" });
    const frame = frameOf(doc, { width: 160, height: 10 }, "content");
    expect(rectOnSurface(frame, caretRect(doc, offset(0), "downstream")).y).toBe(0);
    expect(frame.height).toBe(blockExtent(doc, "content"));
  });
});
