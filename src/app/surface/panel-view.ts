import type { SheetInfo } from "@memo/sheet";
import type { Appearance } from "../appearance";
import { SETTINGS, formatValue, fraction, type ContinuousSetting, type PickOption, type PickSetting, type Setting } from "../settings-table";
import { element, type Point } from "./dom";

export interface PanelEvents {
  press(row: number, at: Point): void;
  move(at: Point, fine: boolean): void;
  release(): void;
  wheel(row: number, deltaY: number, fine: boolean): void;
  face(row: number): void;
  hover(option: number): void;
  leave(): void;
  choose(option: number): void;
  filter(text: string): void;
  toggle(row: number): void;
  reset(): void;
}

/** What the sheet reports it laid out, which can be less than chosen in a narrow window. */
export interface Effective {
  readonly size: number;
  readonly chars: number;
  readonly reduced: { readonly size: boolean; readonly chars: boolean };
  readonly latin: SheetInfo["latin"];
}

export interface PanelSync {
  readonly effective: Effective;
  /** What the sheet shows: eased while a value moves, previewed while a list is pointed at. */
  readonly shown: Appearance;
  /** What is persisted. Faces and the ✓ show this. */
  readonly committed: Appearance;
  readonly row: number | null;
  readonly held: number | null;
  readonly drop: { readonly row: number; readonly highlighted: number | null; readonly options: readonly PickOption[]; readonly note: string } | null;
  /** The name shown for a stored family. */
  readonly labelOf: (family: string) => string;
}

export interface PanelView {
  readonly el: HTMLElement;
  sync(view: PanelSync): void;
  /** The filter input of the open list, when that list has one. */
  filterInput(row: number): HTMLInputElement | null;
}

interface ContinuousRow {
  readonly kind: "continuous";
  readonly el: HTMLElement;
  readonly value: HTMLElement;
  readonly unit: HTMLElement;
  readonly fill: HTMLElement;
  readonly thumb: HTMLElement;
}

interface PickRow {
  readonly kind: "pick";
  readonly el: HTMLElement;
  readonly drop: HTMLElement;
  readonly face: HTMLButtonElement;
  readonly list: HTMLElement;
  readonly filter: HTMLInputElement | null;
  readonly options: HTMLElement;
  shown: string;
}

interface CheckRow {
  readonly kind: "check";
  readonly el: HTMLElement;
  readonly box: HTMLElement;
}

type Row = ContinuousRow | PickRow | CheckRow;

/** The 文字サイズ or 行の文字数 row shows what the sheet laid out, marked 自動, when the window forced it down. */
function autoText(setting: ContinuousSetting, value: number, effective: Effective): { value: string; unit: string } {
  if (setting.id === "size" && effective.reduced.size) return { value: formatValue(setting, effective.size).value, unit: "px 自動" };
  if (setting.id === "measure" && effective.reduced.chars) return { value: String(effective.chars), unit: "字 自動" };
  return formatValue(setting, value);
}

/** A face's pale note says the core chose the value: 自動, or 自動（代替） when the chosen family is not on this machine. */
function faceText(setting: PickSetting, a: Appearance, effective: Effective, labelOf: (family: string) => string): { readonly name: string; readonly note: string } {
  if (setting.id === "type") return { name: a.type.japanese === null ? "既定" : labelOf(a.type.japanese), note: "" };
  if (setting.id === "latinType") {
    const { family, source } = effective.latin;
    const name = family === null ? "和文と同じ" : labelOf(family);
    return source === "chosen" ? { name, note: "" } : { name, note: source === "missing" ? "自動（代替）" : "自動" };
  }
  return { name: setting.options.find((o) => o.isCurrent(a))?.label ?? "", note: "" };
}

export function createPanelView(parent: HTMLElement, events: PanelEvents): PanelView {
  const el = element("div", "surface panel");
  el.hidden = true;
  el.tabIndex = -1;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "設定");
  parent.append(el);

  const build = (setting: Setting, index: number): Row => {
    const row = element("div", "setting");
    row.dataset["kind"] = setting.kind;
    row.dataset["id"] = setting.id;
    if (setting.kind === "check") {
      const box = element("span", "setting-box");
      row.setAttribute("role", "checkbox");
      row.append(element("div", "setting-name"), box, element("span", "setting-check-label", setting.label));
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", () => events.toggle(index));
      el.append(row);
      return { kind: "check", el: row, box };
    }
    row.append(element("div", "setting-name", setting.label));
    if (setting.kind === "continuous") {
      const value = element("span", "setting-value");
      const number = element("span", "setting-number");
      const unit = element("span", "setting-unit");
      value.append(number, unit);
      const track = element("div", "setting-track");
      const fill = element("div", "setting-fill");
      const thumb = element("div", "setting-thumb");
      track.append(fill, thumb);
      row.append(value, track);
      row.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const pointer = e.pointerId;
        const view = row.ownerDocument.defaultView;
        const root = row.ownerDocument.documentElement;
        if (view === null || root.dataset.adjusting === "true") return;
        // WKWebView keeps the captured row's cursor after a pointer capture ends, so the drag is
        // followed on the window and the cursor is set for the whole page while it lasts.
        const move = (ev: PointerEvent): void => {
          if (ev.pointerId === pointer) events.move({ x: ev.clientX, y: ev.clientY }, ev.shiftKey);
        };
        const stop = (): void => {
          view.removeEventListener("pointermove", move);
          view.removeEventListener("pointerup", up);
          view.removeEventListener("pointercancel", up);
          view.removeEventListener("blur", stop);
          delete root.dataset.adjusting;
          events.release();
        };
        const up = (ev: PointerEvent): void => {
          if (ev.pointerId === pointer) stop();
        };
        root.dataset.adjusting = "true";
        view.addEventListener("pointermove", move);
        view.addEventListener("pointerup", up);
        view.addEventListener("pointercancel", up);
        view.addEventListener("blur", stop);
        events.press(index, { x: e.clientX, y: e.clientY });
      });
      row.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          events.wheel(index, e.deltaY, e.shiftKey);
        },
        { passive: false },
      );
      el.append(row);
      return { kind: "continuous", el: row, value: number, unit, fill, thumb };
    }
    const drop = element("div", "drop");
    const face = element("button", "drop-face");
    face.type = "button";
    face.tabIndex = -1;
    row.addEventListener("mousedown", (e) => {
      if (!(e.target instanceof Node && list.contains(e.target))) e.preventDefault();
    });
    row.addEventListener("click", (e) => {
      if (!(e.target instanceof Node && list.contains(e.target))) events.face(index);
    });
    const list = element("div", "drop-list");
    list.hidden = true;
    list.setAttribute("role", "listbox");
    const filter = setting.fonts !== null ? element("input", "drop-filter") : null;
    if (filter !== null) {
      filter.type = "text";
      filter.placeholder = "絞り込み";
      filter.autocomplete = "off";
      filter.spellcheck = false;
      filter.addEventListener("input", () => events.filter(filter.value));
      list.append(filter);
    }
    const options = element("div", "drop-options");
    list.append(options);
    options.addEventListener("mousedown", (e) => e.preventDefault());
    const optionAt = (e: Event): number | null => {
      const option = e.target instanceof Element ? e.target.closest<HTMLElement>(".drop-option") : null;
      return option === null ? null : Number(option.dataset["index"]);
    };
    options.addEventListener("pointermove", (e) => {
      const i = optionAt(e);
      if (i !== null) events.hover(i);
    });
    options.addEventListener("pointerleave", () => events.leave());
    options.addEventListener("click", (e) => {
      const i = optionAt(e);
      if (i !== null) events.choose(i);
    });
    drop.append(face, list);
    row.append(drop);
    el.append(row);
    return { kind: "pick", el: row, drop, face, list, filter, options, shown: "" };
  };

  const rows = SETTINGS.map(build);
  const foot = element("div", "panel-foot");
  const reset = element("button", "panel-reset", "デフォルトにする");
  reset.type = "button";
  reset.tabIndex = -1;
  reset.addEventListener("mousedown", (e) => e.preventDefault());
  reset.addEventListener("click", () => events.reset());
  foot.append(reset);
  el.append(foot);

  return {
    el,
    filterInput: (index) => {
      const row = rows[index];
      return row?.kind === "pick" ? row.filter : null;
    },
    sync(view) {
      reset.dataset["on"] = String(view.row === SETTINGS.length);
      SETTINGS.forEach((setting, i) => {
        const row = rows[i];
        if (row === undefined) return;
        row.el.dataset["on"] = String(i === view.row && view.drop === null);
        if (setting.kind === "check" && row.kind === "check") {
          const on = setting.read(view.committed);
          row.box.dataset["checked"] = String(on);
          row.el.setAttribute("aria-checked", String(on));
          return;
        }
        if (setting.kind === "continuous" && row.kind === "continuous") {
          const value = setting.read(view.shown);
          const text = autoText(setting, value, view.effective);
          row.value.textContent = text.value;
          row.unit.textContent = text.unit;
          const at = `${fraction(setting, value) * 100}%`;
          row.fill.style.width = at;
          row.thumb.style.left = at;
          row.el.dataset["held"] = String(view.held === i);
          return;
        }
        if (setting.kind !== "pick" || row.kind !== "pick") return;
        const face = faceText(setting, view.committed, view.effective, view.labelOf);
        row.face.replaceChildren(face.name, ...(face.note === "" ? [] : [element("span", "setting-unit", face.note)]));
        const latin = view.committed.type.latin;
        row.face.title = setting.id === "latinType" && view.effective.latin.source === "missing" && latin.kind === "family" ? `${view.labelOf(latin.family)} はこの環境にないため、自動で選んだ書体を使っています` : "";
        const open = view.drop?.row === i ? view.drop : null;
        row.drop.dataset["open"] = String(open !== null);
        row.list.hidden = open === null;
        row.el.style.zIndex = open === null ? "" : "4";
        row.el.style.position = open === null ? "" : "relative";
        if (open === null) return;
        const signature = JSON.stringify([open.options.map((o) => o.label), open.note]);
        if (signature !== row.shown) {
          row.shown = signature;
          const buttons = open.options.map((option, j) => {
            const button = element("button", "menu-row drop-option", option.label);
            button.type = "button";
            button.tabIndex = -1;
            button.dataset["index"] = String(j);
            button.setAttribute("role", "option");
            return button;
          });
          row.options.replaceChildren(...buttons, ...(open.note === "" ? [] : [element("div", "menu-note", open.note)]));
        }
        row.options.querySelectorAll<HTMLElement>(".drop-option").forEach((button, j) => {
          const option = open.options[j];
          button.dataset["on"] = String(j === open.highlighted);
          button.dataset["chosen"] = String(option?.isCurrent(view.committed) === true);
          if (j === open.highlighted) button.scrollIntoView({ block: "nearest" });
        });
      });
    },
  };
}
