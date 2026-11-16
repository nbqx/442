import { range, type SuspendToken } from "@memo/sheet";
import type { FontFamily } from "../../host/types";
import { DEFAULT_APPEARANCE, isValidFamilyName, type Appearance } from "../appearance";
import type { AppContext, Branch, CommandNode, Leaf, Prompt } from "../command-types";
import { pressKeepsSelection } from "../commands";
import { matchesFilter } from "../match";
import {
  FINE,
  SETTINGS,
  clampTo,
  settled,
  type ContinuousId,
  type ContinuousSetting,
  type FontField,
  type PickOption,
  type PickSetting,
} from "../settings-table";
import { formatChord, runLeaf, type Invocable, type Shortcut } from "../shortcuts";
import { element, inTriangle, placeAt, placeBeside, type Point } from "./dom";
import { createMenuView, type MenuItem } from "./menu-view";
import { createPanelView } from "./panel-view";
import type { MenuSurface, PanelSurface, Submenu, Surface } from "./state";

export interface SurfaceDeps {
  readonly parent: HTMLElement;
  readonly app: AppContext;
  readonly root: Branch;
  /** The rows a right click lists, from the editor state. */
  readonly contextMenu: (app: AppContext) => readonly CommandNode[];
  readonly settingsCommand: Leaf;
  readonly isMac: boolean;
  /** The chords this platform registered, so a row never shows a key that does nothing. */
  readonly shortcuts: readonly Shortcut[];
  readonly nearCaret: () => Point;
  readonly onError: (e: unknown) => void;
}

export interface SurfaceControl {
  /** A right click or Ctrl+click at a point. */
  openMenu(at: Point): void;
  /** A chord from the shortcut table. */
  invoke(node: Invocable): void;
  openSettings(): void;
  state(): Surface["kind"];
}

/** How long the pointer may cross other rows on its way from ファイル to its menu before they take over. */
const SUBMENU_GRACE_MS = 350;
const WHEEL_SETTLE_MS = 180;
const WHEEL_SCALE = 0.3;
const EASE = 0.3;

type Motion = Map<ContinuousId, { shown: number; target: number }>;

const listed = (nodes: readonly CommandNode[]): readonly CommandNode[] => nodes.filter((n) => n.kind === "rule" || n.hidden !== true);

export function createSurface(deps: SurfaceDeps): SurfaceControl {
  const { app, isMac, onError } = deps;
  const { sheet, settings } = app;
  const chords = new Map(deps.shortcuts.map((s) => [s.node.id, s.chord]));
  const rowsOf = (): readonly CommandNode[] => (state.kind === "menu" ? state.rows : []);

  let state: Surface = { kind: "closed" };
  const motion: Motion = new Map();
  let frame: number | null = null;
  let wheelTimer: number | null = null;
  let stopPlacingPrompt = (): void => undefined;
  let graceTimer: number | null = null;
  /** Where the pointer last was on the row that opened the submenu: the apex of the safe triangle. */
  let apex: Point | null = null;
  let pointer: Point = { x: 0, y: 0 };
  let fonts: { readonly families: readonly FontFamily[]; readonly probed: boolean } | null = null;
  let fontsLoading = false;
  let justEndedComposition = false;

  const menu = createMenuView(deps.parent, "menu-root", {
    point: (i, at) => pointRoot(i, at),
    choose: (i) => chooseRoot(i, "pointer"),
  });
  const submenu = createMenuView(deps.parent, "menu-sub", {
    point: (i) => pointSub(i),
    choose: (i) => chooseSub(i, "pointer"),
  });
  const panel = createPanelView(deps.parent, {
    press: (row, at) => press(row, at),
    move: (at, fine) => drag(at, fine),
    release: () => release(),
    wheel: (row, dy, fine) => wheel(row, dy, fine),
    face: (row) => toggleDrop(row),
    hover: (i) => hoverOption(i),
    leave: () => leaveOptions(),
    choose: (i) => chooseOption(i),
    filter: (text) => filterOptions(text),
    toggle: (row) => toggleCheck(row),
    reset: () => resetAll(),
  });
  const prompt = element("div", "surface prompt");
  prompt.hidden = true;
  const promptFields = element("div", "prompt-fields");
  const promptStatus = element("div", "prompt-status");
  const promptHelp = element("div", "prompt-help");
  prompt.append(promptFields, promptHelp);
  deps.parent.append(prompt);
  const surfaces = [menu.el, submenu.el, panel.el, prompt];

  const committed = (): Appearance => settings.get().appearance;

  const keyOf = (node: CommandNode): string => {
    if (node.kind === "rule") return "";
    if (node.kind === "branch") return "›";
    const chord = chords.get(node.id) ?? (node.hint === undefined ? undefined : isMac ? node.hint.mac : node.hint.other);
    return chord === undefined ? "" : formatChord(chord, isMac);
  };
  const isEnabled = (node: CommandNode): boolean => node.kind !== "rule" && (node.kind !== "leaf" || node.enabled?.(app) !== false);
  const itemOf = (node: CommandNode): MenuItem =>
    node.kind === "rule" ? { kind: "rule" } : { kind: "item", label: node.label, key: keyOf(node), enabled: isEnabled(node), checked: node.kind === "leaf" && node.checked?.(app) === true };

  const subNodes = (sub: Submenu): readonly CommandNode[] => listed(sub.branch.children);
  const subItems = (sub: Submenu): readonly MenuItem[] =>
    sub.asking === null
      ? subNodes(sub).map(itemOf)
      : [{ kind: "item", label: sub.asking.question, key: "", enabled: true, checked: false }];

  const motionAppearance = (): Appearance => {
    let a = committed();
    for (const [id, value] of motion) {
      const setting = continuousById(id);
      a = setting.write(a, value.shown);
    }
    return a;
  };

  function continuousById(id: ContinuousId): ContinuousSetting {
    const found = SETTINGS.find((s): s is ContinuousSetting => s.kind === "continuous" && s.id === id);
    if (found === undefined) throw new Error(`no continuous setting ${id}`);
    return found;
  }

  function fontOptions(field: FontField, filter: string): readonly PickOption[] {
    if (fonts === null) return [];
    const option = (family: string, label: string): PickOption => ({
      label,
      apply: (a) => field.choose(a, family),
      isCurrent: (a) => field.chosen(a) === family,
    });
    const options = fonts.families
      .filter((f) => isValidFamilyName(f.family) && matchesFilter({ label: f.displayName, keywords: [f.family] }, filter))
      .map((f) => option(f.family, f.displayName));
    const typed = filter.trim();
    if (fonts.probed && options.length === 0 && isValidFamilyName(typed) && app.host.fonts.has(typed)) options.push(option(typed, typed));
    return options;
  }

  function optionsOf(setting: PickSetting, filter: string): readonly PickOption[] {
    if (setting.fonts === null) return setting.options;
    const fixed = setting.options.filter((o) => matchesFilter({ label: o.label, keywords: [] }, filter));
    return [...fixed, ...fontOptions(setting.fonts, filter)];
  }

  function dropView(s: PanelSurface): { row: number; highlighted: number | null; options: readonly PickOption[]; note: string } | null {
    if (s.drop === null) return null;
    const setting = SETTINGS[s.drop.row];
    if (setting?.kind !== "pick") return null;
    const options = optionsOf(setting, s.drop.filter);
    const note = setting.fonts !== null && fonts === null ? "読み込み中…" : options.length === 0 ? "該当なし" : "";
    return { row: s.drop.row, highlighted: s.drop.highlighted, options, note };
  }

  function render(): void {
    const visible = new Set<HTMLElement>(
      state.kind === "menu" ? (state.sub === null ? [menu.el] : [menu.el, submenu.el]) : state.kind === "panel" ? [panel.el] : state.kind === "prompt" ? [prompt] : [],
    );
    for (const el of surfaces) el.hidden = !visible.has(el);
    if (state.kind === "menu") {
      const s = state;
      const openIndex = s.sub === null ? null : s.rows.indexOf(s.sub.branch);
      menu.render(s.rows.map(itemOf), s.keys === "root" || s.sub === null ? s.highlighted : openIndex, openIndex);
      if (s.sub !== null) {
        submenu.render(subItems(s.sub), s.sub.highlighted, null);
        const row = menu.row(openIndex ?? 0);
        if (row !== null) placeBeside(submenu.el, menu.el, row);
      }
    } else if (state.kind === "panel") {
      const info = sheet.info();
      panel.sync({ effective: { size: info.effectiveSize, chars: info.charsPerLine, reduced: info.reduced, latin: info.latin }, shown: motionAppearance(), committed: committed(), row: state.row, held: state.drag?.row ?? null, drop: dropView(state), labelOf: app.host.fonts.labelOf });
    } else if (state.kind === "prompt") {
      promptStatus.textContent = state.message;
    }
  }

  function clearTimer(timer: number | null): null {
    if (timer !== null) window.clearTimeout(timer);
    return null;
  }

  /** Ends what the current view started, short of giving focus back. Esc and a click outside both restore a preview. */
  function leaveView(how: "cancel" | "finish"): void {
    graceTimer = clearTimer(graceTimer);
    apex = null;
    if (state.kind === "panel") {
      wheelTimer = clearTimer(wheelTimer);
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      motion.clear();
      settings.revert();
    } else if (state.kind === "prompt") {
      stopPlacingPrompt();
      if (how === "cancel") state.session.cancel();
      else state.session.finish();
    }
  }

  function close(how: "cancel" | "finish"): void {
    if (state.kind === "closed") return;
    leaveView(how);
    const { token } = state;
    state = { kind: "closed" };
    render();
    token.resume();
  }

  function begin(): SuspendToken {
    return state.kind === "closed" ? sheet.suspend() : state.token;
  }

  function show(el: HTMLElement, at: Point, focus: HTMLElement): Point {
    el.hidden = false;
    const placed = placeAt(el, at);
    focus.focus({ preventScroll: true });
    return placed;
  }

  function openMenu(at: Point, sub: Submenu | null = null): void {
    if (sheet.info().composing) return;
    const token = begin();
    leaveView("cancel");
    state = { kind: "menu", at, token, rows: sub === null ? deps.contextMenu(app) : listed(deps.root.children), highlighted: null, sub, keys: sub === null ? "root" : "sub" };
    render();
    const placed = show(menu.el, at, menu.el);
    state = { ...state, at: placed };
    render();
  }

  /** A secondary press outside the selection puts the caret where a primary click would. */
  function pressAt(at: Point): void {
    const offset = sheet.offsetAt(at.x, at.y);
    if (!pressKeepsSelection(sheet.selection(), offset)) sheet.select(range(offset, offset));
  }

  function setMenu(next: Partial<Omit<MenuSurface, "kind" | "token">>): void {
    if (state.kind !== "menu") return;
    state = { ...state, ...next };
    render();
  }

  function openSub(branch: Branch, keys: "root" | "sub"): void {
    if (state.kind !== "menu") return;
    graceTimer = clearTimer(graceTimer);
    const index = state.rows.indexOf(branch);
    if (state.sub?.branch === branch) {
      setMenu({ highlighted: index, keys, sub: keys === "sub" ? { ...state.sub, highlighted: state.sub.highlighted ?? firstEnabled(subItems(state.sub)) } : state.sub });
      return;
    }
    const sub: Submenu = { branch, highlighted: null, asking: null };
    setMenu({ highlighted: index, keys, sub: keys === "sub" ? { ...sub, highlighted: firstEnabled(subItems(sub)) } : sub });
  }

  function firstEnabled(items: readonly MenuItem[]): number | null {
    const i = items.findIndex((item) => item.kind === "item" && item.enabled);
    return i === -1 ? null : i;
  }

  function step(items: readonly MenuItem[], from: number | null, delta: 1 | -1): number | null {
    const n = items.length;
    for (let k = 1; k <= n; k++) {
      const i = ((from ?? (delta === 1 ? -1 : 0)) + delta * k + n * 2) % n;
      const item = items[i];
      if (item?.kind === "item" && item.enabled) return i;
    }
    return from;
  }

  /** The submenu's near corners, seen from the root menu. */
  function safeTriangle(at: Point): boolean {
    if (apex === null) return false;
    const sub = submenu.el.getBoundingClientRect();
    const toRight = sub.left >= menu.el.getBoundingClientRect().left;
    const x = toRight ? sub.left : sub.right;
    return inTriangle(at, apex, { x, y: sub.top }, { x, y: sub.bottom });
  }

  function pointRoot(index: number, at: Point): void {
    if (state.kind !== "menu") return;
    pointer = at;
    const node = rowsOf()[index];
    if (node === undefined || node.kind === "rule") return;
    if (node.kind === "branch") {
      apex = at;
      openSub(node, "root");
      return;
    }
    if (state.sub !== null && safeTriangle(at)) {
      if (graceTimer === null) {
        graceTimer = window.setTimeout(() => {
          graceTimer = null;
          const under = document.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>(".menu-row");
          if (under !== null && under !== undefined && menu.el.contains(under)) pointRoot(Number(under.dataset["index"]), pointer);
        }, SUBMENU_GRACE_MS);
      }
      apex = at;
      return;
    }
    graceTimer = clearTimer(graceTimer);
    apex = null;
    setMenu({ highlighted: index, sub: null, keys: "root" });
  }

  function pointSub(index: number): void {
    if (state.kind !== "menu" || state.sub === null) return;
    graceTimer = clearTimer(graceTimer);
    const item = subItems(state.sub)[index];
    if (item?.kind !== "item" || !item.enabled) return;
    setMenu({ sub: { ...state.sub, highlighted: index }, keys: "sub" });
  }

  /** Runs a leaf with the surface still open, so a leaf that opens another view can take its place. */
  function run(leaf: Leaf): void {
    const before = state;
    runLeaf(leaf, app, onError);
    if (state === before) close("finish");
  }

  function activate(node: CommandNode, keys: "pointer" | "keys"): void {
    if (state.kind !== "menu" || !isEnabled(node)) return;
    if (node.kind === "branch") openSub(node, keys === "keys" ? "sub" : "root");
    else if (node.kind === "prompt") openPrompt(node, state.at);
    else if (node.kind === "leaf") run(node);
  }

  function chooseRoot(index: number, via: "pointer" | "keys"): void {
    const node = rowsOf()[index];
    if (node !== undefined) activate(node, via);
  }

  function chooseSub(index: number, via: "pointer" | "keys"): void {
    if (state.kind !== "menu" || state.sub === null) return;
    const { sub } = state;
    if (sub.asking !== null) {
      const { leaf } = sub.asking;
      close("finish");
      runLeaf(leaf, app, onError);
      return;
    }
    const node = subNodes(sub)[index];
    if (node === undefined) return;
    if (node.kind === "leaf") {
      const question = node.confirm?.(app) ?? null;
      if (question !== null) {
        setMenu({ sub: { ...sub, asking: { leaf: node, question }, highlighted: via === "keys" ? 0 : null }, keys: "sub" });
        return;
      }
    }
    activate(node, "keys");
  }

  /** Moves the highlight to the next enabled row of the menu the keys are in, wrapping at the ends. */
  function moveInMenu(delta: 1 | -1): void {
    if (state.kind !== "menu") return;
    const s = state;
    if (s.keys === "sub" && s.sub !== null) setMenu({ sub: { ...s.sub, highlighted: step(subItems(s.sub), s.sub.highlighted, delta) } });
    else setMenu({ highlighted: step(s.rows.map(itemOf), s.highlighted, delta), sub: null });
  }

  function menuKey(e: KeyboardEvent): void {
    if (state.kind !== "menu") return;
    const s = state;
    const inSub = s.keys === "sub" && s.sub !== null;
    const current = inSub ? (s.sub?.highlighted ?? null) : s.highlighted;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveInMenu(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "ArrowRight" && !inSub) {
      e.preventDefault();
      const node = current === null ? undefined : s.rows[current];
      if (node?.kind === "branch") openSub(node, "sub");
    } else if (e.key === "ArrowLeft" && inSub) {
      e.preventDefault();
      setMenu({ sub: null, keys: "root" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (current === null) return;
      if (inSub) chooseSub(current, "keys");
      else chooseRoot(current, "keys");
    }
  }

  function openPanel(at: Point, keys: boolean): void {
    if (sheet.info().composing) return;
    const token = begin();
    leaveView("finish");
    state = { kind: "panel", at, token, row: keys ? 0 : null, drop: null, drag: null };
    render();
    const placed = show(panel.el, at, panel.el);
    state = { ...state, at: placed };
    render();
  }

  /** Asked when the typeface list first opens, inside the click or key that opened it, since Chromium asks the user for local fonts. */
  function loadFonts(): void {
    if (fonts === null && !fontsLoading) {
      fontsLoading = true;
      app.host.fonts.list().then(
        ({ families, source }) => {
          fonts = { families, probed: source === "probed" };
          render();
        },
        (e: unknown) => {
          fonts = { families: [], probed: false };
          onError(e);
          render();
        },
      );
    }
  }

  function setPanel(next: Partial<Omit<PanelSurface, "kind" | "token">>): void {
    if (state.kind !== "panel") return;
    state = { ...state, ...next };
    render();
  }

  function tick(): void {
    frame = null;
    if (state.kind !== "panel") return;
    const held = state.drag?.row ?? null;
    for (const [id, value] of motion) {
      const setting = continuousById(id);
      const gap = value.target - value.shown;
      value.shown = Math.abs(gap) < setting.step / 100 ? value.target : value.shown + gap * EASE;
      const resting = value.shown === value.target && SETTINGS[held ?? -1] !== setting && setting.read(committed()) === settledRead(setting, value.target);
      if (resting && wheelTimer === null) motion.delete(id);
    }
    settings.preview(motionAppearance());
    render();
    if (motion.size > 0) frame = window.requestAnimationFrame(tick);
  }

  function settledRead(setting: ContinuousSetting, value: number): number {
    return setting.read(setting.write(committed(), value));
  }

  function animate(): void {
    if (frame === null) frame = window.requestAnimationFrame(tick);
  }

  function nudge(setting: ContinuousSetting, delta: number): void {
    const value = motion.get(setting.id) ?? { shown: setting.read(committed()), target: setting.read(committed()) };
    value.target = clampTo(setting, value.target + delta);
    motion.set(setting.id, value);
    animate();
  }

  function land(setting: ContinuousSetting): void {
    const value = motion.get(setting.id);
    if (value === undefined) return;
    value.target = settled(setting, value.target);
    settings.settle(setting.write(committed(), value.target));
    animate();
  }

  function press(row: number, at: Point): void {
    if (state.kind !== "panel") return;
    const setting = SETTINGS[row];
    if (setting?.kind !== "continuous") return;
    nudge(setting, 0);
    setPanel({ drop: null, drag: { row, last: at } });
  }

  function drag(at: Point, fine: boolean): void {
    if (state.kind !== "panel" || state.drag === null) return;
    const setting = SETTINGS[state.drag.row];
    if (setting?.kind !== "continuous") return;
    const { last } = state.drag;
    nudge(setting, (at.x - last.x + (last.y - at.y)) * setting.perPixel * (fine ? FINE : 1));
    state = { ...state, drag: { ...state.drag, last: at } };
  }

  function release(): void {
    if (state.kind !== "panel" || state.drag === null) return;
    const setting = SETTINGS[state.drag.row];
    setPanel({ drag: null });
    if (setting?.kind === "continuous") land(setting);
  }

  function wheel(row: number, deltaY: number, fine: boolean): void {
    const setting = SETTINGS[row];
    if (state.kind !== "panel" || setting?.kind !== "continuous") return;
    nudge(setting, -deltaY * setting.perPixel * WHEEL_SCALE * (fine ? FINE : 1));
    wheelTimer = clearTimer(wheelTimer);
    wheelTimer = window.setTimeout(() => {
      wheelTimer = null;
      land(setting);
    }, WHEEL_SETTLE_MS);
  }

  function stepSetting(row: number, delta: 1 | -1): void {
    const setting = SETTINGS[row];
    if (setting === undefined) return;
    if (setting.kind === "continuous") {
      const from = motion.get(setting.id)?.target ?? setting.read(committed());
      nudge(setting, settled(setting, from + delta * setting.step) - from);
      land(setting);
      return;
    }
    if (setting.kind === "check") {
      toggleCheck(row);
      return;
    }
    const options = optionsOf(setting, "");
    if (options.length === 0) return;
    const current = options.findIndex((o) => o.isCurrent(committed()));
    const next = options[Math.max(0, Math.min(options.length - 1, current + delta))];
    if (next !== undefined) settings.update((s) => ({ ...s, appearance: next.apply(s.appearance) }));
    render();
  }

  /** Every setting back to the app's default in one step: values ease, a changed direction fades, the result is persisted. */
  function resetAll(): void {
    if (state.kind !== "panel") return;
    for (const setting of SETTINGS) {
      if (setting.kind !== "continuous") continue;
      const shown = motion.get(setting.id)?.shown ?? setting.read(committed());
      motion.set(setting.id, { shown, target: setting.read(DEFAULT_APPEARANCE) });
    }
    settings.settle(DEFAULT_APPEARANCE);
    setPanel({ drop: null, drag: null });
    panel.el.focus({ preventScroll: true });
    animate();
  }

  function toggleCheck(row: number): void {
    const setting = SETTINGS[row];
    if (state.kind !== "panel" || setting?.kind !== "check") return;
    settings.update((s) => ({ ...s, appearance: setting.write(s.appearance, !setting.read(s.appearance)) }));
    setPanel({ drop: null });
  }

  function toggleDrop(row: number): void {
    if (state.kind !== "panel") return;
    if (state.drop?.row === row) {
      settings.revert();
      setPanel({ drop: null });
      panel.el.focus({ preventScroll: true });
      return;
    }
    const setting = SETTINGS[row];
    if (setting?.kind !== "pick") return;
    if (setting.fonts !== null) loadFonts();
    settings.revert();
    const chosen = optionsOf(setting, "").findIndex((o) => o.isCurrent(committed()));
    setPanel({ drop: { row, highlighted: chosen === -1 ? null : chosen, filter: "" } });
    const filter = panel.filterInput(row);
    if (filter !== null) {
      filter.value = "";
      filter.focus({ preventScroll: true });
    }
  }

  function openOptions(): readonly PickOption[] {
    if (state.kind !== "panel" || state.drop === null) return [];
    const setting = SETTINGS[state.drop.row];
    return setting?.kind === "pick" ? optionsOf(setting, state.drop.filter) : [];
  }

  function hoverOption(index: number): void {
    if (state.kind !== "panel" || state.drop === null) return;
    const option = openOptions()[index];
    if (option === undefined) return;
    if (state.drop.highlighted !== index) setPanel({ drop: { ...state.drop, highlighted: index } });
    settings.preview(option.apply(committed()));
  }

  function leaveOptions(): void {
    if (state.kind !== "panel" || state.drop === null) return;
    settings.revert();
  }

  function chooseOption(index: number): void {
    if (state.kind !== "panel" || state.drop === null) return;
    const option = openOptions()[index];
    if (option === undefined) return;
    settings.update((s) => ({ ...s, appearance: option.apply(s.appearance) }));
    setPanel({ drop: null });
    panel.el.focus({ preventScroll: true });
  }

  function filterOptions(text: string): void {
    if (state.kind !== "panel" || state.drop === null) return;
    settings.revert();
    setPanel({ drop: { ...state.drop, filter: text, highlighted: openOptions().length > 0 ? 0 : null } });
    if (state.kind === "panel" && state.drop !== null) {
      const first = openOptions().length > 0 ? 0 : null;
      setPanel({ drop: { ...state.drop, highlighted: first } });
    }
  }

  /** Moves the keys to the next row of the panel, デフォルトにする included, wrapping at the ends. An open list closes and the keys move on from its row. */
  function moveInPanel(delta: 1 | -1): void {
    if (state.kind !== "panel") return;
    const rows = SETTINGS.length + 1;
    const from = state.drop?.row ?? state.row ?? (delta === 1 ? -1 : rows);
    if (state.drop !== null) {
      settings.revert();
      panel.el.focus({ preventScroll: true });
    }
    setPanel({ drop: null, row: (from + delta + rows) % rows });
  }

  /** Moves focus to the next field of the prompt, wrapping at the ends. */
  function moveInPrompt(delta: 1 | -1): void {
    const fields = [...promptFields.querySelectorAll("input")];
    if (fields.length === 0) return;
    const at = fields.findIndex((f) => f === document.activeElement);
    fields[(at + delta + fields.length) % fields.length]?.focus({ preventScroll: true });
  }

  function panelKey(e: KeyboardEvent): void {
    if (state.kind !== "panel") return;
    const s = state;
    if (s.drop !== null) {
      const options = openOptions();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (options.length === 0) return;
        const from = s.drop.highlighted ?? (e.key === "ArrowDown" ? -1 : options.length);
        const next = Math.max(0, Math.min(options.length - 1, from + (e.key === "ArrowDown" ? 1 : -1)));
        hoverOption(next);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (s.drop.highlighted !== null) chooseOption(s.drop.highlighted);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveInPanel(e.key === "ArrowDown" ? 1 : -1);
    } else if (s.row === null) {
      return;
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      stepSetting(s.row, e.key === "ArrowRight" ? 1 : -1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const kind = SETTINGS[s.row]?.kind;
      if (kind === "pick") toggleDrop(s.row);
      else if (kind === "check") toggleCheck(s.row);
      else if (s.row === SETTINGS.length) resetAll();
    }
  }

  function promptValues(): Record<string, string> {
    return Object.fromEntries([...promptFields.querySelectorAll("input")].map((input) => [input.name, input.value]));
  }

  function openPrompt(node: Prompt, at: Point): void {
    if (sheet.info().composing) return;
    if (state.kind === "prompt" && state.node === node) {
      close("cancel");
      return;
    }
    const token = begin();
    leaveView("finish");
    promptFields.replaceChildren(
      ...node.fields.map((f, i) => {
        const input = element("input", "prompt-field");
        input.type = "text";
        input.name = f.name;
        input.placeholder = f.placeholder;
        input.autocomplete = "off";
        input.spellcheck = false;
        const row = element("div", "prompt-row");
        row.append(input);
        if (i === 0) row.append(promptStatus);
        return row;
      }),
    );
    promptHelp.textContent = node.help;
    state = { kind: "prompt", at, token, node, session: node.start(app), message: "" };
    render();
    prompt.hidden = false;
    placePrompt();
    stopPlacingPrompt = sheet.onPaint(placePrompt);
    (promptFields.querySelector("input") ?? prompt).focus({ preventScroll: true });
  }

  /** The prompt sits at the bottom left, or at the top left while the current hit would be under it there. */
  function placePrompt(): void {
    const hit = state.kind === "prompt" ? state.session.current() : null;
    const covers = (corner: "bottom" | "top"): boolean => {
      prompt.dataset.corner = corner;
      const p = prompt.getBoundingClientRect();
      return hit !== null && sheet.rangeRects(hit).some((r) => r.x < p.right && r.x + r.width > p.left && r.y < p.bottom && r.y + r.height > p.top);
    };
    if (covers("bottom") && !covers("top")) return;
    prompt.dataset.corner = "bottom";
  }

  function promptKey(e: KeyboardEvent): void {
    if (state.kind !== "prompt" || e.key !== "Enter") return;
    e.preventDefault();
    const result = state.session.submit(promptValues(), { back: e.shiftKey, alt: e.altKey });
    if (result === "close") close("finish");
    else if (state.kind === "prompt") {
      state = { ...state, message: result.message ?? "" };
      render();
    }
  }

  prompt.addEventListener("input", () => {
    if (state.kind !== "prompt") return;
    const status = state.session.input(promptValues());
    state = { ...state, message: status.message ?? "" };
    render();
  });

  for (const el of surfaces) {
    el.addEventListener("compositionend", () => {
      justEndedComposition = true;
    });
    el.addEventListener("keyup", () => {
      justEndedComposition = false;
    });
    el.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229 || justEndedComposition) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close("cancel");
        return;
      }
      if (e.key === "Tab") {
        // The browser would move focus out of the surface to the sheet's textarea, which is next in tab order, and leave the surface open.
        e.preventDefault();
        const delta = e.shiftKey ? -1 : 1;
        if (state.kind === "menu") moveInMenu(delta);
        else if (state.kind === "panel") moveInPanel(delta);
        else if (state.kind === "prompt") moveInPrompt(delta);
        return;
      }
      if (state.kind === "menu") menuKey(e);
      else if (state.kind === "panel") panelKey(e);
      else if (state.kind === "prompt") promptKey(e);
    });
  }

  document.addEventListener(
    "keydown",
    (e) => {
      if (state.kind === "closed" || e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      const target = e.target;
      if (target instanceof Node && surfaces.some((el) => el.contains(target))) return;
      e.preventDefault();
      e.stopPropagation();
      close("cancel");
    },
    { capture: true },
  );

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (state.kind === "closed") return;
      const target = e.target;
      const inside = target instanceof Node && surfaces.some((el) => el.contains(target));
      if (!inside) close("finish");
    },
    { capture: true },
  );

  window.addEventListener("resize", () => {
    if (state.kind === "panel") render();
  });

  app.host.fullscreen.onChange(() => close("finish"));

  function invoke(node: Invocable): void {
    if (sheet.info().composing) return;
    if (node === deps.settingsCommand) {
      if (state.kind === "panel") close("cancel");
      else openPanel(deps.nearCaret(), true);
      return;
    }
    if (node.kind === "prompt") {
      openPrompt(node, deps.nearCaret());
      return;
    }
    if (node.kind !== "leaf") return;
    const question = node.confirm?.(app) ?? null;
    const parent = deps.root.children.find((n): n is Branch => n.kind === "branch" && n.children.includes(node));
    if (question !== null && parent !== undefined) {
      openMenu(deps.nearCaret(), { branch: parent, highlighted: 0, asking: { leaf: node, question } });
      return;
    }
    close("finish");
    runLeaf(node, app, onError);
  }

  return {
    openMenu: (at) => {
      if (sheet.info().composing) return;
      pressAt(at);
      openMenu(at);
    },
    invoke,
    openSettings: () => (state.kind === "menu" ? openPanel(state.at, false) : openPanel(deps.nearCaret(), true)),
    state: () => state.kind,
  };
}
