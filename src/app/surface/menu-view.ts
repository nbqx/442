import { element, type Point } from "./dom";

export type MenuItem =
  | { readonly kind: "rule" }
  | { readonly kind: "item"; readonly label: string; readonly key: string; readonly enabled: boolean; readonly checked: boolean };

export interface MenuEvents {
  point(index: number, at: Point): void;
  choose(index: number): void;
}

export interface MenuView {
  readonly el: HTMLElement;
  /** Rebuilds the rows only when the items differ from the ones on screen. */
  render(items: readonly MenuItem[], highlighted: number | null, open: number | null): void;
  row(index: number): HTMLElement | null;
}

export function createMenuView(parent: HTMLElement, name: string, events: MenuEvents): MenuView {
  const el = element("div", `surface menu ${name}`);
  el.hidden = true;
  el.tabIndex = -1;
  el.setAttribute("role", "menu");
  parent.append(el);
  let shown = "";
  const rows: (HTMLButtonElement | null)[] = [];

  const indexOf = (e: Event): number | null => {
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>(".menu-row") : null;
    return row === null ? null : Number(row.dataset["index"]);
  };
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("pointermove", (e) => {
    const i = indexOf(e);
    if (i !== null) events.point(i, { x: e.clientX, y: e.clientY });
  });
  el.addEventListener("click", (e) => {
    const i = indexOf(e);
    if (i !== null) events.choose(i);
  });

  return {
    el,
    render(items, highlighted, open) {
      const signature = JSON.stringify(items);
      if (signature !== shown) {
        shown = signature;
        rows.length = 0;
        el.replaceChildren(
          ...items.map((item, i) => {
            if (item.kind === "rule") {
              rows.push(null);
              return element("hr", "menu-rule");
            }
            const row = element("button", "menu-row");
            row.type = "button";
            row.tabIndex = -1;
            row.disabled = !item.enabled;
            row.dataset["index"] = String(i);
            row.setAttribute("role", "menuitem");
            if (item.checked) row.dataset["checked"] = "true";
            row.append(element("span", "menu-label", item.label), element("kbd", "menu-key", item.key));
            rows.push(row);
            return row;
          }),
        );
      }
      rows.forEach((row, i) => {
        if (row === null) return;
        row.dataset["on"] = String(i === highlighted);
        row.dataset["open"] = String(i === open);
      });
    },
    row: (index) => rows[index] ?? null,
  };
}
