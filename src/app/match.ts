export function foldForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

export interface Matchable {
  readonly label: string;
  readonly keywords?: readonly string[];
}

export function matchesFilter(item: Matchable, filter: string): boolean {
  const terms = foldForMatch(filter).split(/\s+/).filter((t) => t !== "");
  if (terms.length === 0) return true;
  const haystack = foldForMatch([item.label, ...(item.keywords ?? [])].join(" "));
  return terms.every((t) => haystack.includes(t));
}
