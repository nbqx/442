export type Eol = "\n" | "\r\n" | "\r";

export interface DocText {
  /** Always LF in memory. */
  readonly text: string;
  readonly eol: Eol;
  readonly encoding: "utf-8" | "utf-8-bom" | "shift_jis";
}

export interface FileRef {
  readonly name: string;
}

export interface FileHost {
  open(): Promise<{ readonly ref: FileRef; readonly doc: DocText } | null>;
  /** Behaves as saveAs when ref is null or has no writable handle. Returns the ref to use next time. */
  save(ref: FileRef | null, doc: DocText): Promise<FileRef | null>;
  saveAs(doc: DocText, suggestedName: string): Promise<FileRef | null>;
}

/** `family` is the name CSS is given and settings store. `displayName` is only ever shown. */
export interface FontFamily {
  readonly family: string;
  readonly displayName: string;
}

export interface FontCatalog {
  list(): Promise<{ readonly families: readonly FontFamily[]; readonly source: "system" | "probed" }>;
  /** Whether a family renders differently from the fallback fonts, i.e. is installed. */
  has(family: string): boolean;
  /** The name to show for a family: its Japanese name when known, else the family itself. */
  labelOf(family: string): string;
}

export interface Host {
  readonly kind: "browser" | "tauri";
  readonly files: FileHost;
  readonly fonts: FontCatalog;
}
