import { range, type TextRange } from "./text";

/** The paragraph around an offset, without its newline. */
export function paragraphRangeAt(text: string, at: number): TextRange {
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const newline = text.indexOf("\n", at);
  return range(start, newline === -1 ? text.length : newline);
}

type WordSegmenter = Pick<Intl.Segmenter, "segment">;

let sharedSegmenter: WordSegmenter | null = null;

function wordSegmenter(): WordSegmenter {
  sharedSegmenter ??= new Intl.Segmenter("ja", { granularity: "word" });
  return sharedSegmenter;
}

/** The word segment that holds the character after an offset, or the last one at a paragraph's end. */
export function wordRangeAt(text: string, at: number): TextRange {
  const paragraph = paragraphRangeAt(text, at);
  if (paragraph.start === paragraph.end) return paragraph;
  const inside = Math.min(at, paragraph.end - 1) - paragraph.start;
  const segment = wordSegmenter().segment(text.slice(paragraph.start, paragraph.end)).containing(inside);
  if (segment === undefined) return range(at, at);
  return range(paragraph.start + segment.index, paragraph.start + segment.index + segment.segment.length);
}

export type PointerUnit = "character" | "word" | "paragraph";

export function unitRangeAt(text: string, at: number, unit: PointerUnit): TextRange {
  switch (unit) {
    case "character":
      return range(at, at);
    case "word":
      return wordRangeAt(text, at);
    case "paragraph":
      return paragraphRangeAt(text, at);
    default: {
      const _exhaustive: never = unit;
      return _exhaustive;
    }
  }
}

/** A drag from one unit to another selects both. The head is the far end of the unit under the pointer. */
export function spanOfUnits(from: TextRange, to: TextRange): { readonly anchor: number; readonly head: number } {
  return to.start < from.start ? { anchor: from.end, head: to.start } : { anchor: from.start, head: to.end };
}
