import { describe, expect, it } from "vitest";
import { decode } from "../src/host/codec";
import { createTauriFiles, type FileEntry, type FileId, tauriFileCommands } from "../src/host/tauri";
import { createTauriFonts, faceNeeded, familiesIn, orderEntries, parseFontEntries, type FaceId, type FontEntry } from "../src/host/tauri-fonts";
import type { DocText } from "../src/host/types";

const doc = (text: string): DocText => ({ text, eol: "\n", encoding: "utf-8" });

function fakeShell(picks: { open?: FileEntry | null; save?: FileEntry | null }) {
  const disk = new Map<FileId, Uint8Array>();
  const calls: string[] = [];
  const commands: typeof tauriFileCommands = {
    pickOpen: () => (calls.push("pickOpen"), Promise.resolve(picks.open ?? null)),
    pickSave: (name) => (calls.push(`pickSave ${name}`), Promise.resolve(picks.save ?? null)),
    read: (id) => (calls.push(`read ${id}`), Promise.resolve(disk.get(id) ?? new Uint8Array())),
    write: (id, bytes) => (calls.push(`write ${id}`), disk.set(id, bytes), Promise.resolve()),
  };
  return { disk, calls, commands };
}

const entry = (id: number, name: string): FileEntry => ({ id: id as FileId, name });

describe("createTauriFiles", () => {
  it("opens through the shell's id and saves back to the same id without a dialog", async () => {
    const shell = fakeShell({ open: entry(7, "a.txt") });
    shell.disk.set(7 as FileId, new TextEncoder().encode("いろは"));
    const files = createTauriFiles(shell.commands);
    const opened = await files.open();
    expect(opened?.ref.name).toBe("a.txt");
    expect(opened?.doc.text).toBe("いろは");
    const again = await files.save(opened?.ref ?? null, doc("にほへ"));
    expect(again).toBe(opened?.ref);
    expect(decode(shell.disk.get(7 as FileId) ?? new Uint8Array()).text).toBe("にほへ");
    expect(shell.calls).toEqual(["pickOpen", "read 7", "write 7"]);
  });

  it("asks for a place when the document has no file yet, and keeps nothing on cancel", async () => {
    const cancelled = fakeShell({ save: null });
    expect(await createTauriFiles(cancelled.commands).save(null, doc("x"))).toBeNull();
    expect(cancelled.calls).toEqual(["pickSave memo.txt"]);

    const chosen = fakeShell({ save: entry(3, "b.txt") });
    const ref = await createTauriFiles(chosen.commands).saveAs(doc("x"), "下書き.txt");
    expect(ref?.name).toBe("b.txt");
    expect(chosen.calls).toEqual(["pickSave 下書き.txt", "write 3"]);
  });

  it("treats a ref it did not hand out as unsaved", async () => {
    const shell = fakeShell({ save: entry(1, "c.txt") });
    await createTauriFiles(shell.commands).save({ name: "c.txt" }, doc("x"));
    expect(shell.calls).toEqual(["pickSave c.txt", "write 1"]);
  });
});

describe("the desktop font list", () => {
  const entries: FontEntry[] = [
    { kind: "byName", family: "Hiragino Mincho ProN", label: "ヒラギノ明朝 ProN" },
    { kind: "fromFile", family: "YuMincho", label: "游明朝体", id: 3 as FaceId },
    { kind: "fromFile", family: "A-OTF A1 Mincho Std", label: "A-OTF A1明朝 Std", id: 4 as FaceId },
    { kind: "byName", family: "Zapfino", label: "Zapfino" },
  ];
  const byFamily = new Map(entries.map((e) => [e.family, e]));

  it("parses the shell's tagged entries and refuses anything else", () => {
    expect(parseFontEntries([{ kind: "fromFile", family: "A", label: "あ", id: 2 }, { kind: "byName", family: "B", label: "B" }])).toEqual([
      { kind: "fromFile", family: "A", label: "あ", id: 2 },
      { kind: "byName", family: "B", label: "B" },
    ]);
    expect(() => parseFontEntries([{ kind: "fromFile", family: "A", label: "A" }])).toThrow();
    expect(() => parseFontEntries([{ kind: "byPath", family: "A", label: "A", path: "/etc/hosts" }])).toThrow();
    expect(() => parseFontEntries("A")).toThrow();
  });

  it("fetches a face only for the first listed family of a font-family list, and only if it is file-backed", () => {
    const needed = (list: string): string | null => faceNeeded(list, byFamily)?.family ?? null;
    expect(needed('"A-OTF A1 Mincho Std", "Noto Serif CJK JP", "Yu Mincho", YuMincho, serif')).toBe("A-OTF A1 Mincho Std");
    expect(needed('"Hiragino Mincho ProN", "Noto Serif CJK JP", "Yu Mincho", YuMincho, serif')).toBeNull();
    expect(needed('"Noto Serif CJK JP", "Yu Mincho", YuMincho, serif')).toBe("YuMincho");
    expect(needed("serif")).toBeNull();
  });

  it("shows Japanese labels first in Japanese collation, keeping the drawing name beside each", () => {
    expect(orderEntries(entries).map((f) => f.displayName)).toEqual(["A-OTF A1明朝 Std", "ヒラギノ明朝 ProN", "游明朝体", "Zapfino"]);
    expect(orderEntries(entries)[2]).toEqual({ family: "YuMincho", displayName: "游明朝体" });
  });

  it("resolves a stored drawing name to its label once the list has come, and to itself before", async () => {
    class InertObserver {
      observe(): void {}
    }
    const restore = globalThis.MutationObserver;
    globalThis.MutationObserver = InertObserver as unknown as typeof MutationObserver;
    try {
      let arrive: (list: readonly FontEntry[]) => void = () => undefined;
      const listed = new Promise<readonly FontEntry[]>((resolve) => (arrive = resolve));
      const root = { documentElement: { getAttribute: () => null, querySelectorAll: () => [] }, fonts: { add: () => undefined } } as unknown as Document;
      const fonts = createTauriFonts({ list: () => listed, face: () => Promise.reject(new Error("no faces here")) }, root, () => 0);
      expect(fonts.labelOf("YuMincho")).toBe("YuMincho");
      arrive(entries);
      await fonts.list();
      expect(fonts.labelOf("YuMincho")).toBe("游明朝体");
      expect(fonts.labelOf("Not Installed")).toBe("Not Installed");
    } finally {
      globalThis.MutationObserver = restore;
    }
  });

  it("splits a font-family list into names", () => {
    expect(familiesIn(`"Yu Mincho", YuMincho , 'X', serif`)).toEqual(["Yu Mincho", "YuMincho", "X", "serif"]);
  });
});
