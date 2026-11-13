import { describe, expect, it } from "vitest";
import { decode } from "../src/host/codec";
import { createTauriFiles, createTauriFonts, type FileEntry, type FileId, tauriFileCommands } from "../src/host/tauri";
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

describe("createTauriFonts", () => {
  const installed = new Set(["Hiragino Mincho ProN", "Zapfino"]);
  const measure = (font: string, text: string): number => {
    const m = /^72px "([^"]+)", /.exec(font);
    return text.length * (m?.[1] !== undefined && installed.has(m[1]) ? 70 : 60);
  };

  it("offers only the listed families the probe can draw, curated Japanese first", async () => {
    const fonts = createTauriFonts(() => Promise.resolve(["Zapfino", "YuMincho", "Hiragino Mincho ProN", ".Hidden"]), measure);
    const { families, source } = await fonts.list();
    expect(families.map((f) => f.family)).toEqual(["Hiragino Mincho ProN", "Zapfino"]);
    expect(source).toBe("system");
  });
});
