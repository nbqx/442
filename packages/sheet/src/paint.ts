import { svgString, type Point, type Rect } from "@non-standardworld/stone-engine.js";
import { blocksIn, caretOnSurface, paragraphOrigin, rectOnSurface, type Frame } from "./frame";
import { lineBoxes, selectionRects, type BlockRange, type LogicalRect } from "./geometry";
import { paragraphsIn, type DocLayout, type ParaLayout } from "./layout-store";
import { besideLine, labelSize, markGeometry, type SideMark } from "./marks";
import { CLASS } from "./style";
import { range, type EditorSelection, type TextRange } from "./text";

export type CaretLook = "blinking" | "steady" | "hidden";

/** Everything on screen, as one value. paint() makes the DOM match it. */
export interface View {
  readonly doc: DocLayout;
  readonly frame: Frame;
  readonly selection: EditorSelection;
  readonly highlights: { readonly ranges: readonly TextRange[]; readonly current: number | null };
  readonly marks: readonly SideMark[];
  readonly composition: TextRange | null;
  readonly caret: CaretLook;
}

export interface Painter {
  readonly root: HTMLElement;
  readonly scroller: HTMLElement;
  /** The scrolled element every layer and the sink are positioned in. */
  readonly surface: HTMLElement;
  /**
   * Returns where the caret was drawn and the part of the surface the window shows, in surface
   * coordinates, and the surface's top-left corner in the viewport.
   */
  paint(view: View): { readonly caret: Rect; readonly visible: Rect; readonly origin: Point };
  /**
   * The block range the window shows, widened by `around` window sizes on each side. Valid for the
   * frame the surface is drawn with now.
   */
  blocksInView(frame: Frame, around: number): { readonly from: number; readonly to: number };
  /** Sizes the surface for a frame, so a scroll that follows is not clamped to the old size. */
  fit(frame: Frame): void;
  /** Scrolls toward the end of the block axis: down in lrTb, left in tbRl. */
  scrollBlocksBy(delta: number): void;
  /** Scrolls the caret into view. Returns true when it scrolled. */
  reveal(): boolean;
  pointOnSurface(clientX: number, clientY: number): Point;
  /** The surface's top-left corner in viewport coordinates. */
  surfaceOrigin(): Point;
  scrollPosition(): Point;
  scrollTo(position: Point): void;
  destroy(): void;
}

const COMPOSITION_THICKNESS = 1.5;
const COMPOSITION_OFFSET = 1;

/** The only string that becomes markup. stone escapes the text and every attribute value, font families included. */
export function paragraphMarkup(layout: ParaLayout): string {
  return svgString(layout.ctx, { className: CLASS.svg });
}

function place(element: HTMLElement, rect: Rect): void {
  element.style.left = `${rect.x}px`;
  element.style.top = `${rect.y}px`;
  element.style.width = `${rect.width}px`;
  element.style.height = `${rect.height}px`;
}

/** The line a composition is underlined with: under the line in lrTb, to the right of the column in tbRl. */
function underlineOf(doc: DocLayout, line: LogicalRect): LogicalRect {
  const lineStart = line.block + line.blockSize - doc.resolved.em;
  const block = besideLine(doc, lineStart, COMPOSITION_THICKNESS, COMPOSITION_OFFSET);
  return { inline: line.inline, inlineSize: line.inlineSize, block, blockSize: COMPOSITION_THICKNESS };
}

export function createPainter(container: HTMLElement): Painter {
  const doc = container.ownerDocument;
  const make = (...classes: string[]): HTMLDivElement => {
    const element = doc.createElement("div");
    element.className = classes.join(" ");
    return element;
  };

  const root = make(CLASS.root);
  const scroller = make(CLASS.scroller);
  const surface = make(CLASS.surface);
  const marks = make(CLASS.layer);
  const text = make(CLASS.layer, CLASS.text);
  const sides = make(CLASS.layer);
  const composition = make(CLASS.layer);
  const caret = make(CLASS.caret);
  surface.append(marks, text, sides, composition, caret);
  scroller.appendChild(surface);
  root.appendChild(scroller);
  container.appendChild(root);

  let paragraphs = new Map<ParaLayout, HTMLElement[]>();
  let caretPlace = "";
  let revealPadding = 0;

  const box = (className: string, frame: Frame, rect: LogicalRect): HTMLElement => {
    const element = make(className);
    place(element, rectOnSurface(frame, rect));
    return element;
  };

  function windowOnSurface(): { visible: Rect; origin: Point } {
    const window = scroller.getBoundingClientRect();
    const sheet = surface.getBoundingClientRect();
    return {
      visible: { x: window.left - sheet.left, y: window.top - sheet.top, width: window.width, height: window.height },
      origin: { x: sheet.left, y: sheet.top },
    };
  }

  function widened(window: Rect, around: number): Rect {
    return {
      x: window.x - around * window.width,
      y: window.y - around * window.height,
      width: (1 + 2 * around) * window.width,
      height: (1 + 2 * around) * window.height,
    };
  }

  function blocksInView(frame: Frame, around: number): { from: number; to: number } {
    return blocksIn(frame, widened(windowOnSurface().visible, around));
  }

  function fit(frame: Frame): void {
    surface.style.width = `${frame.width}px`;
    surface.style.height = `${frame.height}px`;
  }

  function sideMarks(view: View, shown: BlockRange): HTMLElement[] {
    const family = view.doc.resolved.key.options.fonts?.latin?.family ?? "";
    const size = labelSize(view.doc);
    return view.marks.flatMap((mark) => {
      const geometry = markGeometry(view.doc, mark, shown);
      const emphasis = String(mark.emphasis === true);
      const drawn = geometry.lines.map((line) => box(CLASS.mark, view.frame, line));
      if (geometry.label !== null && mark.label !== "") {
        const at = rectOnSurface(view.frame, geometry.label);
        const label = make(CLASS.markLabel);
        label.textContent = mark.label;
        label.style.left = `${at.x}px`;
        label.style.top = `${at.y}px`;
        label.style.fontSize = `${size}px`;
        label.style.fontFamily = family;
        drawn.push(label);
      }
      for (const element of drawn) element.dataset.emphasis = emphasis;
      return drawn;
    });
  }

  function paintParagraphs(view: View, shown: { from: number; to: number }): void {
    const placed = view.doc.paragraphs;
    const next = new Map<ParaLayout, HTMLElement[]>();
    const { first, last } = paragraphsIn(view.doc, shown);
    for (let i = first; i <= last; i++) {
      const paragraph = placed[i];
      const { layout } = paragraph;
      if (layout.ctx.runs.length === 0) continue;

      let element = paragraphs.get(layout)?.pop();
      if (element === undefined) {
        element = make(CLASS.paragraph);
        element.innerHTML = paragraphMarkup(layout);
        text.appendChild(element);
      }
      const origin = paragraphOrigin(view.frame, paragraph);
      element.style.left = `${origin.x}px`;
      element.style.top = `${origin.y}px`;

      const sharing = next.get(layout);
      if (sharing === undefined) next.set(layout, [element]);
      else sharing.push(element);
    }
    for (const unused of paragraphs.values()) for (const element of unused) element.remove();
    paragraphs = next;
  }

  return {
    root,
    scroller,
    surface,

    paint(view) {
      const { frame, selection } = view;
      root.dataset.direction = view.doc.resolved.key.direction;
      fit(frame);

      // Stand-in paragraphs are never drawn, and only the window itself is sure to have none.
      const { visible, origin } = windowOnSurface();
      const shown = blocksIn(frame, widened(visible, view.doc.stale === 0 ? 1 : 0));
      paintParagraphs(view, shown);

      const { ranges, current } = view.highlights;
      const highlights = ranges.flatMap((highlighted, i) =>
        lineBoxes(view.doc, highlighted, shown).map((rect) =>
          box(i === current ? CLASS.currentHighlight : CLASS.highlight, frame, rect),
        ),
      );
      const emphasised = view.marks
        .filter((mark) => mark.emphasis === true)
        .flatMap((mark) => selectionRects(view.doc, mark.range, shown).map((rect) => box(CLASS.emphasis, frame, rect)));
      const selectedRange = range(selection.anchor, selection.head);
      const found = current === null ? undefined : ranges[current];
      const coversFound = found !== undefined && found.start === selectedRange.start && found.end === selectedRange.end;
      const selected = coversFound
        ? []
        : selectionRects(view.doc, selectedRange, shown).map((rect) => box(CLASS.selection, frame, rect));
      marks.replaceChildren(...highlights, ...emphasised, ...selected);
      sides.replaceChildren(...sideMarks(view, shown));

      const composing = view.composition === null ? [] : selectionRects(view.doc, view.composition, shown);
      composition.replaceChildren(
        ...composing.map((line) => box(CLASS.composition, frame, underlineOf(view.doc, line))),
      );

      const caretBox = caretOnSurface(view.doc, frame, selection);
      place(caret, caretBox);
      caret.dataset.look = view.caret;
      const here = `${caretBox.x},${caretBox.y},${caretBox.width}`;
      if (here !== caretPlace) {
        // A different animation name restarts the blink, so the caret is solid right after it moves.
        caret.dataset.beat = caret.dataset.beat === "a" ? "b" : "a";
        caretPlace = here;
      }
      revealPadding = view.doc.resolved.em;
      return { caret: caretBox, visible, origin };
    },

    blocksInView,
    fit,

    scrollBlocksBy(delta) {
      if (root.dataset.direction === "tbRl") scroller.scrollBy(-delta, 0);
      else scroller.scrollBy(0, delta);
    },

    reveal() {
      const window = scroller.getBoundingClientRect();
      const at = caret.getBoundingClientRect();
      const padX = Math.min(revealPadding, window.width / 4);
      const padY = Math.min(revealPadding, window.height / 4);
      const short = (low: number, high: number, from: number, to: number, pad: number): number => {
        if (low < from + pad) return low - from - pad;
        if (high > to - pad) return high - to + pad;
        return 0;
      };
      const dx = short(at.left, at.right, window.left, window.right, padX);
      const dy = short(at.top, at.bottom, window.top, window.bottom, padY);
      if (dx === 0 && dy === 0) return false;
      const before = { left: scroller.scrollLeft, top: scroller.scrollTop };
      scroller.scrollBy(dx, dy);
      return scroller.scrollLeft !== before.left || scroller.scrollTop !== before.top;
    },

    pointOnSurface(clientX, clientY) {
      const sheet = surface.getBoundingClientRect();
      return { x: clientX - sheet.left, y: clientY - sheet.top };
    },

    surfaceOrigin() {
      const sheet = surface.getBoundingClientRect();
      return { x: sheet.left, y: sheet.top };
    },

    scrollPosition() {
      return { x: scroller.scrollLeft, y: scroller.scrollTop };
    },

    scrollTo(position) {
      scroller.scrollLeft = position.x;
      scroller.scrollTop = position.y;
    },

    destroy() {
      root.remove();
    },
  };
}
