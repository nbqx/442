import { decode, encode } from "./codec";
import type { DocText, FileHost, FileRef } from "./types";

interface WritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}
interface FileHandleLike {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<WritableLike>;
}
interface PickerOptions {
  readonly suggestedName?: string;
  readonly types?: readonly { readonly description: string; readonly accept: Record<string, readonly string[]> }[];
}

declare global {
  interface Window {
    showOpenFilePicker?: (options?: PickerOptions) => Promise<FileHandleLike[]>;
    showSaveFilePicker?: (options?: PickerOptions) => Promise<FileHandleLike>;
  }
}

const TEXT_TYPES: PickerOptions["types"] = [{ description: "テキスト", accept: { "text/plain": [".txt", ".text", ".md"] } }];

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}

function pickWithInput(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".txt,.text,.md,text/plain";
    input.addEventListener("change", () => resolve(input.files?.item(0) ?? null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

function download(name: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function createBrowserFiles(): FileHost {
  const handles = new WeakMap<FileRef, FileHandleLike>();
  const refFor = (name: string, handle: FileHandleLike | null): FileRef => {
    const ref: FileRef = { name };
    if (handle !== null) handles.set(ref, handle);
    return ref;
  };
  const write = async (handle: FileHandleLike, doc: DocText): Promise<void> => {
    const writable = await handle.createWritable();
    await writable.write(encode(doc));
    await writable.close();
  };
  const saveAs = async (doc: DocText, suggestedName: string): Promise<FileRef | null> => {
    if (window.showSaveFilePicker === undefined) {
      download(suggestedName, encode(doc));
      return refFor(suggestedName, null);
    }
    try {
      const handle = await window.showSaveFilePicker({ suggestedName, types: TEXT_TYPES });
      await write(handle, doc);
      return refFor(handle.name, handle);
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  };
  return {
    async open() {
      if (window.showOpenFilePicker !== undefined) {
        try {
          const [handle] = await window.showOpenFilePicker({ types: TEXT_TYPES });
          if (handle === undefined) return null;
          const file = await handle.getFile();
          return { ref: refFor(handle.name, handle), doc: decode(new Uint8Array(await file.arrayBuffer())) };
        } catch (e) {
          if (isAbort(e)) return null;
          throw e;
        }
      }
      const file = await pickWithInput();
      if (file === null) return null;
      return { ref: refFor(file.name, null), doc: decode(new Uint8Array(await file.arrayBuffer())) };
    },
    async save(ref, doc) {
      const handle = ref === null ? undefined : handles.get(ref);
      if (ref === null || handle === undefined) return saveAs(doc, ref?.name ?? "memo.txt");
      await write(handle, doc);
      return ref;
    },
    saveAs,
  };
}
