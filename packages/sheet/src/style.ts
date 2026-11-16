/** Every class the sheet puts in the DOM. The prefix keeps the one injected stylesheet out of the host page's way. */
export const CLASS = {
  root: "mms-root",
  scroller: "mms-scroller",
  surface: "mms-surface",
  layer: "mms-layer",
  text: "mms-text",
  paragraph: "mms-para",
  svg: "mms-svg",
  highlight: "mms-highlight",
  currentHighlight: "mms-highlight-current",
  emphasis: "mms-emphasis",
  selection: "mms-selection",
  composition: "mms-composition",
  mark: "mms-mark",
  markLabel: "mms-mark-label",
  caret: "mms-caret",
  sink: "mms-sink",
} as const;

export const PAPER = "#ffffff";

/** The custom property a host sets, on the container or any ancestor, to choose the ink. */
export const INK_PROPERTY = "--memo-ink";
/** The only ink literal in the core and the app. Everything inked derives from INK_PROPERTY. */
export const DEFAULT_INK = "#808080";

const INK = `var(${INK_PROPERTY},${DEFAULT_INK})`;
const tint = (percent: number): string => `color-mix(in srgb,${INK} ${percent}%,transparent)`;

const CSS = `
.${CLASS.root}{position:relative;width:100%;height:100%;overflow:hidden;background:${PAPER};color:${INK};cursor:text}
.${CLASS.root}[data-direction="tbRl"]{cursor:vertical-text}
.${CLASS.scroller}{position:absolute;inset:0;overflow-x:hidden;overflow-y:auto;scrollbar-width:none;overscroll-behavior:contain}
.${CLASS.scroller}::-webkit-scrollbar{display:none}
.${CLASS.root}[data-direction="tbRl"] .${CLASS.scroller}{direction:rtl;overflow-x:auto;overflow-y:hidden}
.${CLASS.surface}{position:relative;direction:ltr;overflow:hidden}
.${CLASS.root}[data-fit="content"],.${CLASS.root}[data-fit="content"] .${CLASS.scroller},.${CLASS.root}[data-fit="content"] .${CLASS.surface}{overflow:clip}
.${CLASS.layer}{position:absolute;inset:0;pointer-events:none}
.${CLASS.text}{user-select:none;-webkit-user-select:none}
.${CLASS.paragraph}{position:absolute}
.${CLASS.highlight},.${CLASS.currentHighlight},.${CLASS.emphasis},.${CLASS.selection},.${CLASS.composition},.${CLASS.caret},.${CLASS.mark},.${CLASS.markLabel}{position:absolute}
.${CLASS.mark}{background:${tint(55)}}
.${CLASS.markLabel}{color:${tint(70)};line-height:1;white-space:nowrap;font-variant-numeric:lining-nums}
.${CLASS.mark}[data-emphasis="true"]{background:${INK}}
.${CLASS.markLabel}[data-emphasis="true"]{color:${INK}}
.${CLASS.highlight}::after{content:"";position:absolute;left:0;right:0;bottom:-2px;height:1px;background:${tint(70)}}
.${CLASS.root}[data-direction="tbRl"] .${CLASS.highlight}::after{top:0;bottom:0;left:-2px;right:auto;width:1px;height:auto}
.${CLASS.currentHighlight}{outline:1px solid ${INK};outline-offset:1px}
.${CLASS.emphasis}{background:${tint(10)}}
.${CLASS.selection}{background:${tint(20)}}
.${CLASS.composition}{background:${INK}}
.${CLASS.caret}{background:${INK}}
.${CLASS.caret}[data-look="hidden"]{visibility:hidden}
.${CLASS.caret}[data-look="blinking"][data-beat="a"]{animation:mms-blink-a 1.06s steps(1) infinite}
.${CLASS.caret}[data-look="blinking"][data-beat="b"]{animation:mms-blink-b 1.06s steps(1) infinite}
@keyframes mms-blink-a{0%{opacity:1}50%{opacity:0}}
@keyframes mms-blink-b{0%{opacity:1}50%{opacity:0}}
/* The sink's text takes almost no room: 1px type on lines of no height, broken after every character
   in a 1px content box. The textarea holds the whole document and does not scroll to its caret when
   the selection is set by script, and WebKit places the IME window where the caret is laid out, so a
   sized text threw the window as far off as that stale scroll. Type of no size at all gives WebKit an
   empty rectangle, and the window then opens at the page's corner. The content box sits at the
   bottom left of a 1 em box, where the IME window's corner goes. */
.${CLASS.sink}{position:absolute;box-sizing:content-box;width:1px;height:1px;margin:0;padding:calc(var(--mms-sink-em,1em) - 1px) calc(var(--mms-sink-em,1em) - 1px) 0 0;border:0;outline:0;resize:none;overflow:hidden;opacity:0;background:transparent;color:transparent;caret-color:transparent;font-family:inherit;font-size:1px;line-height:0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;line-break:anywhere;pointer-events:none}
.${CLASS.sink}::selection{background:transparent;color:transparent}
.${CLASS.root}[data-direction="tbRl"] .${CLASS.sink}{writing-mode:vertical-rl}
`;

const STYLE_ATTRIBUTE = "data-memo-sheet";

const users = new WeakMap<Document, number>();

/** Adds the stylesheet for the first sheet in a document and removes it with the last. Returns the release. */
export function acquireStyle(doc: Document): () => void {
  const count = users.get(doc) ?? 0;
  if (count === 0) {
    const style = doc.createElement("style");
    style.setAttribute(STYLE_ATTRIBUTE, "");
    style.textContent = CSS;
    doc.head.appendChild(style);
  }
  users.set(doc, count + 1);
  return () => {
    const left = (users.get(doc) ?? 1) - 1;
    users.set(doc, left);
    if (left === 0) doc.head.querySelector(`style[${STYLE_ATTRIBUTE}]`)?.remove();
  };
}
