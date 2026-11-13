import { range, type TextRange } from "@memo/sheet";

export interface FindQuery {
  readonly needle: string;
  readonly ignoreCase: boolean;
}

/** Same length as the input, so offsets in the folded text are offsets in the original. */
function fold(text: string): string {
  let out = "";
  for (const ch of text) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

export function findAll(text: string, q: FindQuery): TextRange[] {
  if (q.needle === "") return [];
  const haystack = q.ignoreCase ? fold(text) : text;
  const needle = q.ignoreCase ? fold(q.needle) : q.needle;
  const hits: TextRange[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    hits.push(range(at, at + needle.length));
  }
  return hits;
}

export function replaceAll(text: string, q: FindQuery, replacement: string): string {
  let out = "";
  let from = 0;
  for (const hit of findAll(text, q)) {
    out += text.slice(from, hit.start) + replacement;
    from = hit.end;
  }
  return out + text.slice(from);
}

export function smartCase(needle: string): boolean {
  return needle === needle.toLowerCase();
}

export interface Editable {
  text(): string;
  edit(range: TextRange, replacement: string): boolean;
}

/** One edit over the whole text, so one undo entry. Returns how many matches were replaced. */
export function applyReplaceAll(sheet: Editable, q: FindQuery, replacement: string): number {
  const text = sheet.text();
  const count = findAll(text, q).length;
  if (count === 0) return 0;
  return sheet.edit(range(0, text.length), replaceAll(text, q, replacement)) ? count : 0;
}
