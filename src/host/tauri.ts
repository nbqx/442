import { invoke } from "@tauri-apps/api/core";
import { decode, encode } from "./codec";
import type { FileHost, FileRef } from "./types";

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
