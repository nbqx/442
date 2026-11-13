import { invoke } from "@tauri-apps/api/core";
import { decode, encode } from "./codec";
import { canvasMeasure, orderFamilies, probeFamily, type MeasureText } from "./fonts";
import type { FileHost, FileRef, FontCatalog, FontFamily } from "./types";

/** Rust's row id in its file table. The WebView never holds a path. */
export type FileId = number & { readonly __brand: "FileId" };

export interface FileEntry {
  readonly id: FileId;
  readonly name: string;
}

export const FILE_ID_HEADER = "memo-file-id";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauri(): boolean {
  return window.__TAURI_INTERNALS__ !== undefined;
}

function parseEntry(value: unknown): FileEntry | null {
  if (value === null) return null;
  if (typeof value === "object" && "id" in value && "name" in value) {
    const { id, name } = value;
    if (typeof id === "number" && Number.isInteger(id) && typeof name === "string") return { id: id as FileId, name };
  }
  throw new Error(`unexpected file entry from the shell: ${JSON.stringify(value)}`);
}

export const tauriFileCommands = {
  pickOpen: async (): Promise<FileEntry | null> => parseEntry(await invoke("pick_open")),
  pickSave: async (suggestedName: string): Promise<FileEntry | null> => parseEntry(await invoke("pick_save", { suggestedName })),
  read: async (id: FileId): Promise<Uint8Array> => new Uint8Array(await invoke<ArrayBuffer>("read_file", { id })),
  write: (id: FileId, bytes: Uint8Array): Promise<void> => invoke("write_file_atomic", bytes, { headers: { [FILE_ID_HEADER]: String(id) } }),
};

export function createTauriFiles(commands = tauriFileCommands): FileHost {
  const ids = new WeakMap<FileRef, FileId>();
  const refFor = (entry: FileEntry): FileRef => {
    const ref: FileRef = { name: entry.name };
    ids.set(ref, entry.id);
    return ref;
  };
  const saveAs: FileHost["saveAs"] = async (doc, suggestedName) => {
    const entry = await commands.pickSave(suggestedName);
    if (entry === null) return null;
    await commands.write(entry.id, encode(doc));
    return refFor(entry);
  };
  return {
    async open() {
      const entry = await commands.pickOpen();
      if (entry === null) return null;
      return { ref: refFor(entry), doc: decode(await commands.read(entry.id)) };
    },
    async save(ref, doc) {
      const id = ref === null ? undefined : ids.get(ref);
      if (ref === null || id === undefined) return saveAs(doc, ref?.name ?? "memo.txt");
      await commands.write(id, encode(doc));
      return ref;
    },
    saveAs,
  };
}

function memoized(measure: MeasureText): MeasureText {
  const widths = new Map<string, number>();
  return (font, text) => {
    const key = `${font}\u0000${text}`;
    const known = widths.get(key);
    if (known !== undefined) return known;
    const width = measure(font, text);
    widths.set(key, width);
    return width;
  };
}

const PROBE_SLICE_MS = 8;
const yieldToEvents = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * WebKit pays about 13 ms the first time it is asked for a family it will not draw, and on macOS it
 * will not draw user-installed fonts, so a full probe takes seconds. It runs in slices between
 * events, once per process.
 */
async function probeInSlices(names: readonly string[], has: (family: string) => boolean): Promise<string[]> {
  const usable: string[] = [];
  let sliceStart = performance.now();
  for (const name of names) {
    if (has(name)) usable.push(name);
    if (performance.now() - sliceStart > PROBE_SLICE_MS) {
      await yieldToEvents();
      sliceStart = performance.now();
    }
  }
  return usable;
}

export function createTauriFonts(
  listFamilies = () => invoke<string[]>("list_font_families"),
  measureText: MeasureText = canvasMeasure(),
): FontCatalog {
  const measure = memoized(measureText);
  const has = (family: string): boolean => probeFamily(measure, family);
  let usable: Promise<FontFamily[]> | null = null;
  return {
    has,
    async list() {
      usable ??= listFamilies().then((names) => probeInSlices(names, has)).then(orderFamilies);
      try {
        return { families: await usable, source: "system" };
      } catch (e) {
        usable = null;
        throw e;
      }
    },
  };
}
