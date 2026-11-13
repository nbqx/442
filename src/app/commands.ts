import { findPrompt, replacePrompt } from "../find/session";
import { GAP_STEPS, SIZE_STEPS, range } from "@memo/sheet";
import { DEFAULT_APPEARANCE, DEFAULT_TYPE, LIMITS, MEASURE_STEPS, measureOf, withMeasure, isValidFamilyName, nextSize, sameType, type Align, type Appearance, type Direction, type Punctuation } from "./appearance";
import type { AppContext, Branch, CommandNode, Leaf, Prompt, PromptSession } from "./command-types";

type Change = (a: Appearance) => Appearance;

function commit(app: AppContext, change: Change): void {
  app.settings.update((s) => ({ ...s, appearance: change(s.appearance) }));
}

function trial(change: Change): (app: AppContext) => () => void {
  return (app) => {
    app.settings.preview(change(app.settings.get().appearance));
    return () => app.settings.revert();
  };
}

function choice(
  id: string,
  label: string,
  change: Change,
  isCurrent: (a: Appearance) => boolean,
  keywords: readonly string[] = [],
): Leaf {
  return {
    kind: "leaf",
    id,
    label,
    keywords,
    run: (app) => commit(app, change),
    preview: trial(change),
    checked: (app) => isCurrent(app.settings.get().appearance),
  };
}

function direction(id: string, label: string, value: Direction, keywords: readonly string[]): Leaf {
  return choice(id, label, (a) => ({ ...a, direction: value }), (a) => a.direction === value, keywords);
}

function align(id: string, label: string, value: Align, keywords: readonly string[]): Leaf {
  return choice(id, label, (a) => ({ ...a, align: value }), (a) => a.align === value, keywords);
}

function punctuation(id: string, label: string, value: Punctuation, keywords: readonly string[]): Leaf {
  return choice(id, label, (a) => ({ ...a, punctuation: value }), (a) => a.punctuation === value, keywords);
}

function kinsoku(id: string, label: string, value: boolean): Leaf {
  return choice(id, label, (a) => ({ ...a, kinsoku: value }), (a) => a.kinsoku === value, ["kinsoku"]);
}

function numberPrompt(
  id: string,
  label: string,
  placeholder: string,
  limits: { readonly min: number; readonly max: number },
  integer: boolean,
  change: (a: Appearance, n: number) => Appearance,
  keywords: readonly string[],
): Prompt {
  const parse = (raw: string | undefined): number | null => {
    const n = Number((raw ?? "").normalize("NFKC").trim());
    return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && (!integer || Number.isInteger(n)) && n >= limits.min && n <= limits.max ? n : null;
  };
  return {
    kind: "prompt",
    id,
    label,
    keywords,
    fields: [{ name: "value", placeholder }],
    start(app): PromptSession {
      return {
        input(values) {
          const n = parse(values["value"]);
          if (n === null) {
            app.settings.revert();
            return { message: `${limits.min} から ${limits.max} の数` };
          }
          app.settings.preview(change(app.settings.get().appearance, n));
          return {};
        },
        submit(values) {
          const n = parse(values["value"]);
          if (n === null) return { message: `${limits.min} から ${limits.max} の数` };
          commit(app, (a) => change(a, n));
          return "close";
        },
        cancel: () => app.settings.revert(),
        finish: () => app.settings.revert(),
      };
    },
  };
}

const sizeBranch: Branch = {
  kind: "branch",
  id: "size",
  label: "文字サイズ",
  keywords: ["size", "moji", "font size"],
  children: [
    ...SIZE_STEPS.map((px) =>
      choice(`size.${px}`, `${px} px`, (a) => ({ ...a, size: px }), (a) => a.size === px),
    ),
    numberPrompt("size.custom", "その他…", "px", LIMITS.size, false, (a, n) => ({ ...a, size: n }), ["custom", "number"]),
  ],
};

const gapBranch: Branch = {
  kind: "branch",
  id: "gap",
  label: "行間",
  keywords: ["gap", "line spacing", "gyokan"],
  children: [
    ...GAP_STEPS.map((g) =>
      choice(`gap.${g.em}`, `${g.label} ${g.em}`, (a) => ({ ...a, lineGap: g.em }), (a) => a.lineGap === g.em),
    ),
    numberPrompt("gap.custom", "その他…", "em", LIMITS.lineGap, false, (a, n) => ({ ...a, lineGap: n }), ["custom", "number"]),
  ],
};

const measureBranch: Branch = {
  kind: "branch",
  id: "measure",
  label: "行の長さ",
  keywords: ["length", "width", "measure", "gyo"],
  children: [
    ...MEASURE_STEPS.map((n) =>
      choice(`measure.${n}`, `${n}字`, (a) => withMeasure(a, n), (a) => measureOf(a) === n),
    ),
    choice("measure.fit", "窓に合わせる", (a) => withMeasure(a, null), (a) => measureOf(a) === null, ["fit", "window"]),
    numberPrompt("measure.custom", "その他…", "字 (10〜100)", LIMITS.measure, true, (a, n) => withMeasure(a, n), ["custom", "number"]),
  ],
};

const directionBranch: Branch = {
  kind: "branch",
  id: "direction",
  label: "書字方向",
  keywords: ["direction", "writing mode", "tate", "yoko", "tategaki", "yokogaki", "縦書き", "横書き"],
  children: [
    direction("direction.lrTb", "横書き", "lrTb", ["yokogaki", "horizontal"]),
    direction("direction.tbRl", "縦書き", "tbRl", ["tategaki", "vertical"]),
  ],
};

const alignBranch: Branch = {
  kind: "branch",
  id: "align",
  label: "揃え",
  keywords: ["align", "alignment", "soroe"],
  children: [
    align("align.justify", "両端揃え", "justify", ["justify"]),
    align("align.start", "行頭揃え", "start", ["left", "start"]),
    align("align.center", "中央揃え", "center", ["center"]),
    align("align.end", "行末揃え", "end", ["right", "end"]),
  ],
};

const kinsokuBranch: Branch = {
  kind: "branch",
  id: "kinsoku",
  label: "禁則",
  keywords: ["kinsoku"],
  children: [kinsoku("kinsoku.on", "する", true), kinsoku("kinsoku.off", "しない", false)],
};

const punctuationBranch: Branch = {
  kind: "branch",
  id: "punctuation",
  label: "約物の詰め",
  keywords: ["punctuation", "yakumono"],
  children: [
    punctuation("punctuation.contextual", "前後を見て詰める", "contextual", ["contextual"]),
    punctuation("punctuation.full", "常に全角", "full", ["full"]),
    punctuation("punctuation.half", "常に半角", "half", ["half"]),
  ],
};

function typedFontPrompt(): Prompt {
  return {
    kind: "prompt",
    id: "type.typed",
    label: "名前を入力…",
    keywords: ["name", "custom"],
    fields: [{ name: "family", placeholder: "書体の名前" }],
    start(app) {
      const check = (raw: string | undefined): string | null => {
        const name = (raw ?? "").trim();
        return isValidFamilyName(name) && app.host.fonts.has(name) ? name : null;
      };
      return {
        input: (values) => (values["family"] === "" || check(values["family"]) !== null ? {} : { message: "見つかりません" }),
        submit(values) {
          const name = check(values["family"]);
          if (name === null) return { message: "見つかりません" };
          commit(app, (a) => ({ ...a, type: { ...a.type, japanese: name } }));
          return "close";
        },
        cancel() {},
        finish() {},
      };
    },
  };
}

const typeBranch: Branch = {
  kind: "branch",
  id: "type",
  label: "書体",
  keywords: ["font", "typeface", "shotai"],
  async children(app) {
    const { families, source } = await app.host.fonts.list();
    const nodes: CommandNode[] = [
      choice("type.default", "既定", (a) => ({ ...a, type: DEFAULT_TYPE }), (a) => sameType(a.type, DEFAULT_TYPE)),
      ...families
        .filter((f) => isValidFamilyName(f.family))
        .map((f) =>
          choice(`type.${f.family}`, f.displayName, (a) => ({ ...a, type: { ...a.type, japanese: f.family } }), (a) => a.type.japanese === f.family, [f.family]),
        ),
    ];
    if (source === "probed") nodes.push(typedFontPrompt());
    return nodes;
  },
};

function plain(id: string, label: string, run: Leaf["run"], extra: Partial<Leaf> = {}): Leaf {
  return { kind: "leaf", id, label, run, ...extra };
}

function selectedRange(app: AppContext): { start: number; end: number } {
  const sel = app.sheet.selection();
  return { start: Math.min(sel.anchor, sel.head), end: Math.max(sel.anchor, sel.head) };
}

async function copy(app: AppContext): Promise<boolean> {
  const { start, end } = selectedRange(app);
  if (start === end) return false;
  await navigator.clipboard.writeText(app.sheet.text().slice(start, end));
  return true;
}

export const COMMANDS: Branch = {
  kind: "branch",
  id: "root",
  label: "メニュー",
  shortcut: "Mod+K",
  children: [
    plain("file.new", "新規", (app) => app.doc.newDoc(), { shortcut: "Mod+N", keywords: ["new", "shinki"] }),
    plain("file.open", "開く", (app) => app.doc.open(), { shortcut: "Mod+O", keywords: ["open", "hiraku"] }),
    plain("file.save", "保存", (app) => app.doc.save(), { shortcut: "Mod+S", keywords: ["save", "hozon"] }),
    plain("file.saveAs", "別名で保存", (app) => app.doc.saveAs(), { shortcut: "Mod+Shift+S", keywords: ["save as"] }),
    plain("edit.undo", "元に戻す", (app) => void app.sheet.undo(), { hint: "Mod+Z", keywords: ["undo"] }),
    plain("edit.redo", "やり直す", (app) => void app.sheet.redo(), { hint: "Mod+Shift+Z", keywords: ["redo"] }),
    plain(
      "edit.cut",
      "切り取り",
      async (app) => {
        const { start, end } = selectedRange(app);
        if (await copy(app)) app.sheet.edit(range(start, end), "");
      },
      { hint: "Mod+X", keywords: ["cut"] },
    ),
    plain("edit.copy", "コピー", async (app) => void (await copy(app)), { hint: "Mod+C", keywords: ["copy"] }),
    plain(
      "edit.paste",
      "貼り付け",
      async (app) => {
        const text = (await navigator.clipboard.readText()).replace(/\r\n?/g, "\n");
        const { start, end } = selectedRange(app);
        app.sheet.edit(range(start, end), text);
      },
      { hint: "Mod+V", keywords: ["paste"] },
    ),
    plain("edit.selectAll", "すべて選択", (app) => app.sheet.select(range(0, app.sheet.text().length)), { keywords: ["select all"] }),
    findPrompt,
    replacePrompt,
    directionBranch,
    typeBranch,
    sizeBranch,
    gapBranch,
    measureBranch,
    alignBranch,
    kinsokuBranch,
    punctuationBranch,
    {
      ...choice("size.larger", "大きく", (a) => ({ ...a, size: nextSize(a.size, 1) }), () => false),
      shortcut: "Mod+=",
      hidden: true,
    },
    {
      ...choice("size.smaller", "小さく", (a) => ({ ...a, size: nextSize(a.size, -1) }), () => false),
      shortcut: "Mod+-",
      hidden: true,
    },
    {
      ...choice("size.reset", "標準の大きさ", (a) => ({ ...a, size: DEFAULT_APPEARANCE.size }), () => false),
      shortcut: "Mod+0",
      hidden: true,
    },
  ],
};
