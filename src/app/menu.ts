import type { TypeChoice } from "./appearance";
import type { AppContext, Branch, CommandNode, Prompt } from "./command-types";
import {
  breadcrumb,
  highlightedNode,
  moveHighlight,
  popLevel,
  pushLevel,
  replaceTop,
  topOf,
  visibleNodes,
  withFilter,
  withItems,
  type Level,
  type ListLevel,
  type MenuState,
  type Point,
  type PromptLevel,
} from "./menu-state";
import { formatChord, runLeaf, type Shortcut } from "./shortcuts";

export interface Menu {
  open(node: Branch | Prompt, at?: Point): void;
  close(): void;
  isOpen(): boolean;
  isOpenAt(node: CommandNode): boolean;
}

export interface MenuDeps {
  readonly parent: HTMLElement;
  readonly app: AppContext;
  readonly root: Branch;
  readonly isMac: boolean;
  /** The chords this platform registered, so a row never shows a key that does nothing. */
  readonly shortcuts: readonly Shortcut[];
  readonly onError: (e: unknown) => void;
}

const EDGE = 8;

function fontStack(type: TypeChoice): string {
  return type.japanese === null ? type.fallback : `"${type.japanese}", ${type.fallback}`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  return el;
}

export function createMenu(deps: MenuDeps): Menu {
  const { app, root, isMac, onError } = deps;
  const chords = new Map(deps.shortcuts.map((s) => [s.node.id, s.chord]));
  let state: MenuState = { kind: "closed" };
  let nextId = 1;
  let revertPreview: (() => void) | null = null;
  let justEndedComposition = false;
  let renderedLevelId = 0;

  const el = element("div", "menu");
  el.hidden = true;
  el.setAttribute("role", "menu");
  const crumb = element("div", "menu-crumb");
  const filterInput = element("input", "menu-filter");
  filterInput.type = "text";
  filterInput.placeholder = "絞り込み";
  filterInput.autocomplete = "off";
  filterInput.spellcheck = false;
  const list = element("ul", "menu-list");
  list.setAttribute("role", "listbox");
  const fields = element("div", "menu-fields");
  const note = element("div", "menu-status");
  el.append(crumb, filterInput, list, fields, note);
  deps.parent.append(el);

  const clearPreview = (): void => {
    revertPreview?.();
    revertPreview = null;
  };

  const previewHighlighted = (level: ListLevel): void => {
    clearPreview();
    const node = highlightedNode(level);
    if (node?.kind === "leaf" && node.preview !== undefined) revertPreview = node.preview(app);
  };

  const leave = (level: Level, how: "cancel" | "finish"): void => {
    if (level.kind === "prompt") level.session[how]();
  };

  const makeLevel = (node: Branch | Prompt): Level => {
    const id = nextId++;
    if (node.kind === "prompt") {
      return { kind: "prompt", id, node, session: node.start(app), values: {}, message: "" };
    }
    const base: ListLevel = { kind: "list", id, node, filter: "", items: { kind: "loading" }, highlighted: 0 };
    const source = node.children;
    if (Array.isArray(source)) return withItems(base, { kind: "ready", nodes: source }, app);
    if (typeof source !== "function") return base;
    let produced: ReturnType<typeof source>;
    try {
      produced = source(app);
    } catch (e) {
      onError(e);
      return withItems(base, { kind: "failed" }, app);
    }
    if (!(produced instanceof Promise)) return withItems(base, { kind: "ready", nodes: produced }, app);
    const settle = (items: ListLevel["items"]): void => {
      if (state.kind !== "open") return;
      const top = topOf(state.levels);
      if (top.id !== id || top.kind !== "list") return;
      state = { ...state, levels: replaceTop(state.levels, withItems(top, items, app)) };
      render();
    };
    produced.then(
      (nodes) => settle({ kind: "ready", nodes }),
      (e: unknown) => {
        onError(e);
        settle({ kind: "failed" });
      },
    );
    return base;
  };

  const place = (at: Point): void => {
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(at.x, window.innerWidth - width - EDGE));
    let top = at.y;
    if (top + height > window.innerHeight - EDGE) top = at.y - height >= EDGE ? at.y - height : Math.max(EDGE, window.innerHeight - height - EDGE);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };

  const rowHint = (node: CommandNode): string => {
    if (node.kind === "branch") return "›";
    const chord = chords.get(node.id) ?? node.hint;
    return chord === undefined ? "" : formatChord(chord, isMac);
  };

  const renderList = (level: ListLevel): void => {
    list.replaceChildren();
    const nodes = visibleNodes(level);
    if (level.items.kind !== "ready" || nodes.length === 0) {
      const text = level.items.kind === "loading" ? "読み込み中…" : level.items.kind === "failed" ? "読み込めませんでした" : "該当なし";
      list.append(Object.assign(element("li", "menu-note"), { textContent: text }));
      return;
    }
    nodes.forEach((node, i) => {
      const row = element("li", "menu-row");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === level.highlighted));
      row.dataset["checked"] = String(node.checked?.(app) === true);
      row.dataset["id"] = node.id;
      row.dataset["index"] = String(i);
      row.append(Object.assign(element("span", "menu-label"), { textContent: node.label }), Object.assign(element("span", "menu-hint"), { textContent: rowHint(node) }));
      list.append(row);
    });
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  };

  const buildFields = (level: PromptLevel): void => {
    fields.replaceChildren();
    for (const f of level.node.fields) {
      const input = element("input", "menu-field");
      input.type = "text";
      input.name = f.name;
      input.placeholder = f.placeholder;
      input.autocomplete = "off";
      input.spellcheck = false;
      fields.append(input);
    }
  };

  const render = (): void => {
    if (state.kind !== "open") return;
    const top = topOf(state.levels);
    crumb.textContent = breadcrumb(state.levels, root.label);
    const isList = top.kind === "list";
    filterInput.hidden = !isList;
    list.hidden = !isList;
    fields.hidden = isList;
    if (top.kind === "list") {
      if (filterInput.value !== top.filter) filterInput.value = top.filter;
      renderList(top);
      note.textContent = "";
    } else {
      if (renderedLevelId !== top.id) buildFields(top);
      note.textContent = top.message;
    }
    const levelChanged = renderedLevelId !== top.id;
    renderedLevelId = top.id;
    place(state.at);
    if (levelChanged) {
      const target = top.kind === "list" ? filterInput : fields.querySelector("input");
      target?.focus({ preventScroll: true });
    }
  };

  const setTop = (level: Level): void => {
    if (state.kind !== "open") return;
    state = { ...state, levels: replaceTop(state.levels, level) };
    render();
  };

  const close = (): void => {
    if (state.kind !== "open") return;
    const { token, levels } = state;
    clearPreview();
    for (const level of levels) leave(level, "finish");
    state = { kind: "closed" };
    el.hidden = true;
    renderedLevelId = 0;
    token.resume();
  };

  const goUp = (): void => {
    if (state.kind !== "open") return;
    const top = topOf(state.levels);
    clearPreview();
    const up = popLevel(state.levels);
    if (up === null) {
      leave(top, "cancel");
      close();
      return;
    }
    leave(top, "cancel");
    state = { ...state, levels: up };
    renderedLevelId = 0;
    render();
  };

  const drill = (node: Branch | Prompt): void => {
    if (state.kind !== "open") return;
    clearPreview();
    state = { ...state, levels: pushLevel(state.levels, makeLevel(node)) };
    render();
  };

  const activate = (back: boolean, alt: boolean): void => {
    if (state.kind !== "open") return;
    const top = topOf(state.levels);
    if (top.kind === "prompt") {
      const result = top.session.submit(top.values, { back, alt });
      if (result === "close") close();
      else setTop({ ...top, message: result.message ?? "" });
      return;
    }
    const node = highlightedNode(top);
    if (node === undefined) return;
    if (node.kind === "leaf") {
      clearPreview();
      close();
      runLeaf(node, app, onError);
    } else {
      drill(node);
    }
  };

  const moveTo = (index: number): void => {
    if (state.kind !== "open") return;
    const top = topOf(state.levels);
    if (top.kind !== "list" || top.highlighted === index) return;
    const next = { ...top, highlighted: index };
    setTop(next);
    previewHighlighted(next);
  };

  el.addEventListener("keydown", (e) => {
    if (state.kind !== "open" || e.isComposing || e.keyCode === 229 || justEndedComposition) return;
    const top = topOf(state.levels);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (top.kind !== "list") return;
      e.preventDefault();
      const next = moveHighlight(top, e.key === "ArrowDown" ? 1 : -1);
      setTop(next);
      previewHighlighted(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      activate(e.shiftKey, e.altKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (top.kind === "list" && top.filter !== "") {
        clearPreview();
        setTop(withFilter(top, ""));
      } else {
        goUp();
      }
    } else if (e.key === "Backspace" && top.kind === "list" && top.filter === "" && popLevel(state.levels) !== null) {
      e.preventDefault();
      goUp();
    }
  });
  el.addEventListener("keyup", () => {
    justEndedComposition = false;
  });
  el.addEventListener("compositionend", () => {
    justEndedComposition = true;
  });
  el.addEventListener("input", (e) => {
    if (state.kind !== "open") return;
    const top = topOf(state.levels);
    if (top.kind === "list" && e.target === filterInput) {
      clearPreview();
      setTop(withFilter(top, filterInput.value));
    } else if (top.kind === "prompt" && e.target instanceof HTMLInputElement) {
      const values = { ...top.values, [e.target.name]: e.target.value };
      const status = top.session.input(values);
      setTop({ ...top, values, message: status.message ?? "" });
    }
  });
  list.addEventListener("mousedown", (e) => e.preventDefault());
  const rowAt = (e: Event): number | null => {
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>(".menu-row") : null;
    return row === null ? null : Number(row.dataset["index"]);
  };
  list.addEventListener("mousemove", (e) => {
    const i = rowAt(e);
    if (i !== null) moveTo(i);
  });
  list.addEventListener("click", (e) => {
    const i = rowAt(e);
    if (i === null || state.kind !== "open") return;
    const top = topOf(state.levels);
    if (top.kind !== "list") return;
    setTop({ ...top, highlighted: i });
    activate(false, false);
  });
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (state.kind === "open" && !(e.target instanceof Node && el.contains(e.target))) close();
    },
    { capture: true },
  );

  return {
    open(node, at) {
      const level = makeLevel(node);
      if (state.kind === "open") {
        clearPreview();
        for (const old of state.levels) leave(old, "cancel");
        state = { ...state, levels: [level], at: at ?? state.at };
      } else {
        const anchor = at ?? { x: Math.max(EDGE, window.innerWidth / 2 - 140), y: window.innerHeight / 3 };
        state = { kind: "open", at: anchor, token: app.sheet.suspend(), levels: [level] };
        el.style.fontFamily = fontStack(app.settings.get().appearance.type);
        el.hidden = false;
      }
      renderedLevelId = 0;
      render();
    },
    close,
    isOpen: () => state.kind === "open",
    isOpenAt: (node) => state.kind === "open" && state.levels.length === 1 && topOf(state.levels).node.id === node.id,
  };
}
