import { describe, expect, test } from "vitest";
import type { Direction } from "@non-standardworld/stone-engine.js";
import { caretRect, hitTest, lineBoxes, move, selectionRects, type Motion } from "../src/geometry";
import { LayoutStore, normalLead, offsetOfPos, posOfOffset, type DocLayout, type Lead } from "../src/layout-store";
import { paragraphMarkup } from "../src/paint";
import { offset, range, type EditorSelection } from "../src/text";
import { DIRECTIONS, real, resolve } from "./fixtures";

/* 10 px em, 15 px line pitch, 12 em per line, full-width glyphs 1 em each (see fixtures). */
const EVERYWHERE = { from: -Infinity, to: Infinity };
const HEAD: Lead = { text: "【ああああ】" };

function placeLed(text: string, direction: Direction, lead: Lead | null = HEAD): DocLayout {
  return new LayoutStore(real).place(text, resolve(direction, { punctuation: "full" }), "all", lead);
}

function caretAt(at: number): EditorSelection {
  return { anchor: offset(at), head: offset(at), affinity: "downstream" };
}

function moved(doc: DocLayout, at: number, kind: Motion["kind"]): number {
  return move(doc, caretAt(at), { goalInline: null, affinity: null }, { kind }).head;
}

describe.each(DIRECTIONS)("a lead before the first paragraph, %s", (direction) => {
  const TEXT = "い".repeat(10);
  const doc = placeLed(TEXT, direction);

  test("it is laid out with the paragraph and wraps with it", () => {
    const { layout } = doc.paragraphs[0];
    expect(layout.text).toBe(TEXT);
    expect(layout.leadRuns).toBe(6);
    expect(layout.lineCount).toBe(2);
    expect(doc.length).toBe(TEXT.length);
  });

  test("offset 0 is right after the lead, and no offset reaches into it", () => {
    expect(posOfOffset(doc, offset(0))).toEqual({ para: 0, boundary: 6 });
    for (let at = 0; at <= TEXT.length; at++) expect(offsetOfPos(doc, posOfOffset(doc, offset(at)))).toBe(at);
    expect(offsetOfPos(doc, { para: 0, boundary: 2 })).toBe(0);
  });

  test("the caret sits after the lead and wraps with the text", () => {
    expect(caretRect(doc, offset(0), "downstream")).toMatchObject({ inline: 60, block: 0 });
    expect(caretRect(doc, offset(6), "downstream")).toMatchObject({ inline: 0, block: 15 });
    expect(caretRect(doc, offset(6), "upstream")).toMatchObject({ inline: 120, block: 0 });
  });

  test("a hit on the lead puts the caret at the text's start", () => {
    expect(hitTest(doc, { inline: 5, block: 5 }).offset).toBe(0);
    expect(hitTest(doc, { inline: 45, block: 5 }).offset).toBe(0);
    expect(hitTest(doc, { inline: 64, block: 5 }).offset).toBe(0);
    expect(hitTest(doc, { inline: 66, block: 5 }).offset).toBe(1);
    expect(hitTest(doc, { inline: 25, block: 20 }).offset).toBe(9);
  });

  test("selection, line boxes and the composition underline start at the text, not the lead", () => {
    expect(selectionRects(doc, range(0, 3), EVERYWHERE)).toEqual([{ inline: 60, block: 0, inlineSize: 30, blockSize: 10 }]);
    expect(lineBoxes(doc, range(0, 10), EVERYWHERE)).toEqual([
      { inline: 60, block: 0, inlineSize: 60, blockSize: 10 },
      { inline: 0, block: 15, inlineSize: 40, blockSize: 10 },
    ]);
    expect(lineBoxes(doc, range(0, 0), EVERYWHERE)).toEqual([{ inline: 60, block: 0, inlineSize: 0, blockSize: 10 }]);
  });

  test("motions stop at the lead", () => {
    expect(moved(doc, 0, "charPrev")).toBe(0);
    expect(moved(doc, 1, "charPrev")).toBe(0);
    expect(moved(doc, 3, "lineStart")).toBe(0);
    expect(moved(doc, 8, "linePrev")).toBe(0);
    expect(caretRect(doc, offset(moved(doc, 8, "linePrev")), "downstream")).toMatchObject({ inline: 60, block: 0 });
    expect(moved(doc, 0, "lineNext")).toBe(10);
  });

  test("an empty text with a lead has its caret right after the lead", () => {
    const empty = placeLed("", direction);
    expect(empty.paragraphs[0].layout.lineCount).toBe(1);
    expect(caretRect(empty, offset(0), "downstream")).toMatchObject({ inline: 60, block: 0 });
    expect(hitTest(empty, { inline: 20, block: 5 }).offset).toBe(0);
  });

  test("a lead longer than a line wraps on its own and the text follows it", () => {
    const long = placeLed("う", direction, { text: `【${"あ".repeat(13)}】` });
    expect(long.paragraphs[0].layout.lineCount).toBe(2);
    expect(caretRect(long, offset(0), "downstream")).toMatchObject({ inline: 30, block: 15 });
    expect(hitTest(long, { inline: 50, block: 5 }).offset).toBe(0);
  });

  test("only the first paragraph has the lead", () => {
    const two = placeLed("いい\nうう", direction);
    expect(two.paragraphs[1].layout.leadRuns).toBe(0);
    expect(caretRect(two, offset(3), "downstream")).toMatchObject({ inline: 0, block: 15 });
    expect(selectionRects(two, range(1, 5), EVERYWHERE)[0]).toMatchObject({ inline: 70 });
  });
});

describe("leads and the layout cache", () => {
  test("a change of lead lays the paragraph out again, and no lead is the plain layout", () => {
    const store = new LayoutStore(real);
    const resolved = resolve("tbRl", { punctuation: "full" });
    const a = store.place("いい", resolved, "all", { text: "【あ】" });
    const b = store.place("いい", resolved, "all", { text: "【ああ】" });
    expect(store.place("いい", resolved, "all", { text: "【ああ】" }).paragraphs[0].layout).toBe(b.paragraphs[0].layout);
    const plain = store.place("いい", resolved, "all", null);
    expect(caretRect(a, offset(0), "downstream").inline).toBe(30);
    expect(caretRect(b, offset(0), "downstream").inline).toBe(40);
    expect(caretRect(plain, offset(0), "downstream").inline).toBe(0);
    expect(plain.paragraphs[0].layout.leadRuns).toBe(0);
  });

  test("a grapheme that joins the lead's end to the text's start belongs to the text", () => {
    const text = "\u0301い";
    const doc = placeLed(text, "lrTb", { text: "【a】" });
    for (let at = 0; at <= text.length; at++) expect(offsetOfPos(doc, posOfOffset(doc, offset(at)))).toBeLessThanOrEqual(at);
    expect(offsetOfPos(doc, posOfOffset(doc, offset(text.length)))).toBe(text.length);
  });

  test("a lead is normalised: newlines go, and one with no text is none", () => {
    expect(normalLead({ text: "【a\nb】", weight: 600 })).toEqual({ text: "【ab】", weight: 600 });
    expect(normalLead({ text: "\n" })).toBeNull();
    expect(normalLead(undefined)).toBeNull();
  });
});

describe("a lead's weight", () => {
  test("the lead's glyphs are drawn in its weight and the text's in its own", () => {
    const doc = placeLed("いい", "tbRl", { text: "【あ】", weight: 600 });
    const markup = paragraphMarkup(doc.paragraphs[0].layout);
    const glyphsIn = (weight: string): string =>
      markup
        .split("font-weight=")
        .filter((group) => group.startsWith(`"${weight}"`))
        .map((group) => [...group.matchAll(/data-run="\d+">([^<]*)</g)].map((m) => m[1]).join(""))
        .join("");
    expect(glyphsIn("600")).toBe("【あ】");
    expect(glyphsIn("normal")).toBe("いい");
  });

  test("a bold Latin lead is measured in its weight, so the text starts after its bold advances", () => {
    const regular = placeLed("い", "lrTb", { text: "ab" });
    const bold = placeLed("い", "lrTb", { text: "ab", weight: 600 });
    expect(caretRect(bold, offset(0), "downstream").inline).toBeGreaterThan(caretRect(regular, offset(0), "downstream").inline);
  });
});
