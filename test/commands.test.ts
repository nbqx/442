import { describe, expect, it } from "vitest";
import type { Branch, CommandNode, Leaf } from "../src/app/command-types";
import { COMMANDS } from "../src/app/commands";
import { canonicalChord, chordOf, deriveShortcuts, formatChord } from "../src/app/shortcuts";
import { stubApp } from "./helpers";

function leaf(id: string, shortcut?: string): Leaf {
  return { kind: "leaf", id, label: id, run: () => undefined, ...(shortcut === undefined ? {} : { shortcut }) };
}
function branch(id: string, children: Branch["children"], shortcut?: string): Branch {
  return { kind: "branch", id, label: id, children, ...(shortcut === undefined ? {} : { shortcut }) };
}

const rootChildren = (): readonly CommandNode[] => {
  if (!Array.isArray(COMMANDS.children)) throw new Error("root children must be static");
  return COMMANDS.children;
};
const find = (id: string): CommandNode => {
  const n = rootChildren().find((c) => c.id === id);
  if (n === undefined) throw new Error(`missing ${id}`);
  return n;
};
async function childrenOf(id: string, app = stubApp().app): Promise<readonly CommandNode[]> {
  const n = find(id);
  if (n.kind !== "branch") throw new Error("not a branch");
  return typeof n.children === "function" ? await n.children(app) : n.children;
}

describe("deriveShortcuts", () => {
  const MAC_CHORDS = {
    "Mod+K": "root",
    "Mod+N": "file.new",
    "Mod+O": "file.open",
    "Mod+S": "file.save",
    "Mod+Shift+S": "file.saveAs",
    "Mod+F": "find",
    "Mod+Alt+F": "replace",
    "Mod+=": "size.larger",
    "Mod+-": "size.smaller",
    "Mod+0": "size.reset",
  };
  const derived = (isMac: boolean) => Object.fromEntries(deriveShortcuts(COMMANDS, isMac).map((s) => [s.chord, s.node.id]));

  it("derives every chord from the tree on macOS", () => {
    expect(derived(true)).toEqual(MAC_CHORDS);
  });

  it("leaves Ctrl+N to the sheet's next-line motion off macOS, so 新規 is reached through the menu there", () => {
    expect(derived(false)).toEqual(Object.fromEntries(Object.entries(MAC_CHORDS).filter(([chord]) => chord !== "Mod+N")));
  });

  it("throws on a duplicate chord, naming both nodes", () => {
    const tree = branch("root", [leaf("a", "Mod+S"), leaf("b", "Mod+S")]);
    expect(() => deriveShortcuts(tree, true)).toThrow(/duplicate shortcut Mod\+S: a and b/);
  });

  it("treats chords that differ only in modifier order as duplicates", () => {
    const tree = branch("root", [leaf("a", "Mod+Shift+S"), leaf("b", "Shift+Mod+S")]);
    expect(() => deriveShortcuts(tree, true)).toThrow(/duplicate/);
  });

  it("does not call a children function while deriving", () => {
    let called = false;
    const tree = branch("root", () => {
      called = true;
      return [leaf("a", "Mod+S")];
    });
    expect(deriveShortcuts(tree, true)).toEqual([]);
    expect(called).toBe(false);
  });
});

describe("chords", () => {
  const ev = (o: Partial<Parameters<typeof chordOf>[0]>) => ({ key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

  it("maps Mod to meta on macOS and ctrl elsewhere", () => {
    expect(chordOf(ev({ key: "s", metaKey: true }), true)).toBe("Mod+S");
    expect(chordOf(ev({ key: "s", ctrlKey: true }), false)).toBe("Mod+S");
    expect(chordOf(ev({ key: "k", ctrlKey: true }), true)).toBe("Ctrl+K");
  });

  it("orders modifiers canonically and uppercases letters", () => {
    expect(chordOf(ev({ key: "S", metaKey: true, shiftKey: true }), true)).toBe("Mod+Shift+S");
    expect(canonicalChord("Shift+Mod+S")).toBe("Mod+Shift+S");
  });

  it("reads the physical letter when Alt rewrites the key (macOS)", () => {
    expect(chordOf(ev({ key: "ƒ", code: "KeyF", metaKey: true, altKey: true }), true)).toBe("Mod+Alt+F");
  });

  it("matches = and + for zoom in, including the JIS Shift+; form", () => {
    expect(chordOf(ev({ key: "=", ctrlKey: true }), false)).toBe("Mod+=");
    expect(chordOf(ev({ key: "+", ctrlKey: true, shiftKey: true }), false)).toBe("Mod+=");
    expect(chordOf(ev({ key: "-", ctrlKey: true }), false)).toBe("Mod+-");
  });

  it("formats hints for each platform", () => {
    expect(formatChord("Mod+Shift+S", true)).toBe("⌘⇧S");
    expect(formatChord("Mod+Shift+S", false)).toBe("Ctrl+Shift+S");
    expect(formatChord("Mod+=", false)).toBe("Ctrl+=");
  });
});

describe("the command tree", () => {
  it("lists every required command at the root in order", () => {
    const labels = rootChildren().filter((n) => n.hidden !== true).map((n) => n.label);
    expect(labels).toEqual([
      "新規", "開く", "保存", "別名で保存", "元に戻す", "やり直す", "切り取り", "コピー", "貼り付け", "すべて選択", "検索", "置換",
      "書字方向", "書体", "文字サイズ", "行間", "行の長さ", "揃え", "禁則", "約物の詰め",
    ]);
  });

  it("has no paper command anywhere", () => {
    expect(JSON.stringify(rootChildren().map((n) => [n.id, n.label]))).not.toMatch(/紙|paper|genko/i);
  });

  it("offers direction, align, kinsoku and punctuation leaves with keywords", async () => {
    expect((await childrenOf("direction")).map((n) => n.label)).toEqual(["横書き", "縦書き"]);
    const align = await childrenOf("align");
    expect(align.map((n) => n.label)).toEqual(["両端揃え", "行頭揃え", "中央揃え", "行末揃え"]);
    expect(align.flatMap((n) => n.keywords ?? [])).toEqual(expect.arrayContaining(["justify", "left", "center", "right"]));
    expect((await childrenOf("kinsoku")).map((n) => n.label)).toEqual(["する", "しない"]);
    expect((await childrenOf("punctuation")).map((n) => n.label)).toEqual(["前後を見て詰める", "常に全角", "常に半角"]);
    expect(find("measure").keywords).toEqual(expect.arrayContaining(["length", "width", "measure"]));
  });

  it("commits a direction leaf through the settings store", async () => {
    const { app, sheet } = stubApp();
    const vertical = (await childrenOf("direction", app))[1];
    if (vertical?.kind !== "leaf") throw new Error("leaf expected");
    await vertical.run(app);
    expect(sheet.appearance().direction).toBe("tbRl");
    expect(vertical.checked?.(app)).toBe(true);
  });

  it("previews a leaf live and reverts without persisting", async () => {
    const { app, sheet, storage } = stubApp();
    const center = (await childrenOf("align", app))[2];
    if (center?.kind !== "leaf" || center.preview === undefined) throw new Error("preview expected");
    const revert = center.preview(app);
    expect(sheet.appearance().align).toBe("center");
    expect(storage.data.size).toBe(0);
    revert();
    expect(sheet.appearance().align).toBe("justify");
    expect(center.checked?.(app)).toBe(false);
  });

  it("edits the line length of the direction in use", async () => {
    const { app, sheet } = stubApp();
    const pick = async (label: string): Promise<void> => {
      const n = (await childrenOf("measure", app)).find((c) => c.label === label);
      if (n?.kind !== "leaf") throw new Error(`leaf ${label} missing`);
      await n.run(app);
    };
    await pick("25字");
    expect(sheet.appearance()).toMatchObject({ maxInlineEm: 25, maxColumnEm: 30 });
    app.settings.update((s) => ({ ...s, appearance: { ...s.appearance, direction: "tbRl" } }));
    await pick("窓に合わせる");
    expect(sheet.appearance()).toMatchObject({ maxInlineEm: 25, maxColumnEm: null });
    const fit = (await childrenOf("measure", app)).find((c) => c.label === "窓に合わせる");
    expect(fit?.kind === "leaf" && fit.checked?.(app)).toBe(true);
    expect((await childrenOf("measure", app)).map((n) => n.label)).toEqual(["20字", "25字", "30字", "35字", "40字", "45字", "50字", "窓に合わせる", "その他…"]);
  });

  it("steps the size from the hidden zoom leaves", async () => {
    const { app, sheet } = stubApp();
    const run = async (id: string) => {
      const n = find(id);
      if (n.kind === "leaf") await n.run(app);
    };
    await run("size.larger");
    expect(sheet.appearance().size).toBe(20);
    await run("size.smaller");
    await run("size.smaller");
    expect(sheet.appearance().size).toBe(16);
    await run("size.reset");
    expect(sheet.appearance().size).toBe(18);
  });

  it("validates a typed size and commits only a valid one", () => {
    const { app, sheet } = stubApp();
    const custom = (async () => (await childrenOf("size", app)).find((n) => n.kind === "prompt"))();
    return custom.then((prompt) => {
      if (prompt?.kind !== "prompt") throw new Error("prompt expected");
      const session = prompt.start(app);
      expect(session.submit({ value: "abc" }, { back: false, alt: false })).toMatchObject({ message: expect.stringContaining("10") });
      expect(sheet.appearance().size).toBe(18);
      expect(session.input({ value: "30" })).toEqual({});
      expect(sheet.appearance().size).toBe(30);
      session.cancel();
      expect(sheet.appearance().size).toBe(18);
      expect(session.submit({ value: "30" }, { back: false, alt: false })).toBe("close");
      expect(app.settings.get().appearance.size).toBe(30);
    });
  });

  it("lists fonts from the host, drops invalid names and offers a typed-name prompt only when probed", async () => {
    const families = [{ family: "Good Mincho", displayName: "Good Mincho" }, { family: 'Bad"Font', displayName: "bad" }];
    const probed = stubApp({ fonts: { list: async () => ({ families, source: "probed" }), has: (n) => n === "Good Mincho" } });
    const nodes = await childrenOf("type", probed.app);
    expect(nodes.map((n) => n.label)).toEqual(["既定", "Good Mincho", "名前を入力…"]);
    const prompt = nodes.at(-1);
    if (prompt?.kind !== "prompt") throw new Error("prompt expected");
    const session = prompt.start(probed.app);
    expect(session.submit({ family: "Missing" }, { back: false, alt: false })).toMatchObject({ message: "見つかりません" });
    expect(session.submit({ family: "Good Mincho" }, { back: false, alt: false })).toBe("close");
    expect(probed.sheet.appearance().type.japanese).toBe("Good Mincho");

    const system = stubApp({ fonts: { list: async () => ({ families, source: "system" }), has: () => true } });
    expect((await childrenOf("type", system.app)).map((n) => n.label)).toEqual(["既定", "Good Mincho"]);
  });
});
