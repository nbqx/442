/** A half-open range of UTF-16 offsets in the text, start <= end. Empty when the annotated string is gone. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface NoteEntry {
  /** The annotated string's place in `text`. */
  readonly range: Span;
  /** One paragraph: it never holds a newline. */
  readonly note: string;
}

/** A text and the notes attached to strings in it. The file is derived from this value and parsed back into it. */
export interface Annotated<N extends NoteEntry = NoteEntry> {
  readonly text: string;
  readonly notes: readonly N[];
}

/**
 * The file format: the notes are Markdown footnotes, and no other Markdown is read.
 *
 * A file is `body`, or `body + "\n\n" + block`. The block is the longest run of note lines that ends
 * the file, and it counts only when a blank line separates it from a body. One newline after the
 * block's last line is tolerated and dropped. A note line is `[^N]: string：note`: N is ASCII digits,
 * one space follows the colon, and the string ends at the first `：` that no backslash precedes. In
 * the string `\\`, `\：` and `\n` stand for a backslash, a fullwidth colon and a newline, and the note
 * is taken as written.
 *
 * A note is recognised when its digits head exactly one line of the block and `[^N]` occurs exactly
 * once in the body. Its marker and its line leave the text. Everything else stays in the text as it
 * is: a marker with no line, a line with no marker, a number used twice on either side, a block
 * that is not at the end, and a file that is only a block, which has no body to hold a marker.
 *
 * A recognised note annotates `string` when the text before its marker ends with it. Otherwise the
 * note is kept with an empty range at the marker.
 */
const MARKER = /\[\^(\d+)\]/g;
const LINE_HEAD = /^\[\^(\d+)\]: /;
const COLON = "：";
const ESCAPES: Readonly<Record<string, string>> = { "\\": "\\", [COLON]: COLON, n: "\n" };

const marker = (digits: string): string => `[^${digits}]`;
const lineHead = (digits: string): string => `${marker(digits)}: `;

function escapeString(text: string): string {
  return text.replace(/[\\：\n]/g, (ch) => (ch === "\n" ? "\\n" : `\\${ch}`));
}

interface NoteLine {
  readonly digits: string;
  readonly string: string;
  readonly note: string;
}

function noteLineOf(line: string): NoteLine | null {
  const head = LINE_HEAD.exec(line);
  if (head === null) return null;
  const digits = head[1] ?? "";
  let string = "";
  for (let i = head[0].length; i < line.length; i++) {
    const ch = line.charAt(i);
    const escaped = ch === "\\" ? ESCAPES[line.charAt(i + 1)] : undefined;
    if (escaped !== undefined) {
      string += escaped;
      i += 1;
    } else if (ch === COLON) {
      return { digits, string, note: line.slice(i + 1) };
    } else {
      string += ch;
    }
  }
  return null;
}

/** A part of the file that is not in the text, in file offsets. */
interface Cut {
  readonly at: number;
  readonly length: number;
}

interface Analysis {
  readonly doc: Annotated;
  /** Ascending. Empty when nothing was recognised. */
  readonly cuts: readonly Cut[];
}

const NOTHING = (file: string): Analysis => ({ doc: { text: file, notes: [] }, cuts: [] });

function countBy<T>(items: Iterable<T>, key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

/** Reading order of the annotated strings. Notes on the same string keep the order they were given in. */
export function noteOrder(a: NoteEntry, b: NoteEntry): number {
  return a.range.start - b.range.start || a.range.end - b.range.end;
}

function analyse(file: string): Analysis {
  const lines = file.split("\n");
  const end = lines.length > 1 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
  let runStart = end;
  const run: NoteLine[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const parsed = noteLineOf(lines[i] ?? "");
    if (parsed === null) break;
    run.unshift(parsed);
    runStart = i;
  }
  if (run.length === 0 || runStart < 2 || lines[runStart - 1] !== "") return NOTHING(file);

  const body = lines.slice(0, runStart - 1).join("\n");
  const markers = [...body.matchAll(MARKER)];
  const inBody = countBy(markers, (m) => m[1] ?? "");
  const inBlock = countBy(run, (line) => line.digits);
  const recognised = (digits: string): boolean => inBody.get(digits) === 1 && inBlock.get(digits) === 1;
  if (!run.some((line) => recognised(line.digits))) return NOTHING(file);

  let text = "";
  let copied = 0;
  const cuts: Cut[] = [];
  const position = new Map<string, number>();
  for (const found of markers) {
    const digits = found[1] ?? "";
    if (!recognised(digits)) continue;
    text += body.slice(copied, found.index);
    copied = found.index + found[0].length;
    cuts.push({ at: found.index, length: found[0].length });
    position.set(digits, text.length);
  }
  text += body.slice(copied);
  const bodyText = text;

  const left = run.filter((line) => !recognised(line.digits)).map((line) => lines[runStart + run.indexOf(line)] ?? "");
  if (left.length > 0) text += `\n\n${left.join("\n")}`;
  cuts.push({ at: body.length, length: file.length - body.length - (text.length - bodyText.length) });

  const notes = run
    .filter((line) => recognised(line.digits))
    .map((line) => {
      const at = position.get(line.digits) ?? 0;
      const start = at - line.string.length;
      const annotates = start >= 0 && bodyText.startsWith(line.string, start);
      return { at, entry: { range: { start: annotates ? start : at, end: at }, note: line.note } };
    })
    .sort((a, b) => noteOrder(a.entry, b.entry) || a.at - b.at)
    .map((n) => n.entry);

  return { doc: { text, notes }, cuts };
}

/** A file with no recognised note comes back as its own text, byte for byte. */
export function parseAnnotated(file: string): Annotated {
  return analyse(file).doc;
}

interface Placed {
  readonly entry: NoteEntry;
  readonly digits: string;
}

/** Numbers in reading order, passing over any number the text itself spells as `[^N]`, so the text's own marker is never taken for a note's. */
function placed(doc: Annotated): Placed[] {
  const taken = new Set([...doc.text.matchAll(MARKER)].map((m) => m[1] ?? ""));
  let n = 0;
  return [...doc.notes].sort(noteOrder).map((entry) => {
    do n += 1;
    while (taken.has(String(n)));
    return { entry, digits: String(n) };
  });
}

/** The inverse of parseAnnotated: parsing the result gives the same text and the same notes in reading order. */
export function writeAnnotated(doc: Annotated): string {
  if (doc.notes.length === 0) return doc.text;
  const notes = placed(doc);
  const byEnd = [...notes].sort((a, b) => a.entry.range.end - b.entry.range.end);
  let body = "";
  let copied = 0;
  for (const { entry, digits } of byEnd) {
    body += doc.text.slice(copied, entry.range.end) + marker(digits);
    copied = entry.range.end;
  }
  body += doc.text.slice(copied);
  const block = notes.map(({ entry, digits }) => `${lineHead(digits)}${escapeString(doc.text.slice(entry.range.start, entry.range.end))}${COLON}${entry.note}`);
  return `${body}\n\n${block.join("\n")}`;
}

/** Where a position in the file is in the parsed text. A position inside a marker or the notes block is where that part was cut out. */
export function textOffsetIn(file: string, fileOffset: number): number {
  const { doc, cuts } = analyse(file);
  let removed = 0;
  for (const cut of cuts) {
    if (cut.at >= fileOffset) break;
    removed += Math.min(cut.length, fileOffset - cut.at);
  }
  return Math.min(doc.text.length, fileOffset - removed);
}

/** Where a position in the text is in the written file. At the end of an annotated string it is after the string's marker. */
export function fileOffsetIn(doc: Annotated, textOffset: number): number {
  const before = placed(doc).filter(({ entry }) => entry.range.end <= textOffset);
  return textOffset + before.reduce((sum, { digits }) => sum + marker(digits).length, 0);
}
