export interface Point {
  readonly x: number;
  readonly y: number;
}

const EDGE = 8;

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Puts an element's top-left corner at a point, inside the window, opening upward when there is no room below. */
export function placeAt(el: HTMLElement, at: Point): Point {
  const { width, height } = el.getBoundingClientRect();
  const left = Math.max(EDGE, Math.min(at.x, window.innerWidth - width - EDGE));
  const fitsBelow = at.y + height <= window.innerHeight - EDGE;
  const top = fitsBelow ? at.y : Math.max(EDGE, Math.min(at.y - height, window.innerHeight - height - EDGE));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  return { x: left, y: top };
}

/**
 * Beside a row of another menu: to its right, or to its left when the window has no room. Read from
 * layout offsets, so the other menu's opening animation does not shift it.
 */
export function placeBeside(el: HTMLElement, menu: HTMLElement, row: HTMLElement): void {
  const { width, height } = el.getBoundingClientRect();
  const menuLeft = menu.offsetLeft;
  const menuRight = menuLeft + menu.offsetWidth;
  const rowTop = menu.offsetTop + menu.clientTop + row.offsetTop;
  const inset = parseFloat(getComputedStyle(el).paddingTop) + el.clientTop;
  const right = menuRight - 1 + width <= window.innerWidth - EDGE;
  const left = right ? menuRight - 1 : Math.max(EDGE, menuLeft - width + 1);
  const top = Math.max(EDGE, Math.min(rowTop - inset, window.innerHeight - height - EDGE));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

/** Whether p lies in the triangle a, b, c, edges included. */
export function inTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const side = (u: Point, v: Point): number => (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);
  const d1 = side(a, b);
  const d2 = side(b, c);
  const d3 = side(c, a);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}
