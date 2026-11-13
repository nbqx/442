/*
 * Candidate 1: "The textarea is the document."
 *
 * One hidden <textarea> is the single source of truth for text, selection, IME composition,
 * clipboard and undo. stone-engine.js is a pure renderer: what's on screen is a function of
 * (textarea.value, selectionStart, selectionEnd, selectionDirection, composition span, Appearance).
 * Our code only adds what the textarea cannot know about: stone's visual lines. So we own hit testing,
 * caret and selection painting, and the motions that depend on visual lines (prev/next line, Ctrl+A/E).
 * Every mutation we make goes through ONE function (SheetHandle.edit -> execCommand("insertText")),
 * so the browser's native undo stack stays the only undo stack.
 *
 * Everything that isn't typing goes through one command tree (src/app/commands.ts). The palette
 * displays the tree, and the global shortcuts are derived from it. The screen has no chrome.
 *
 * Module map. A pnpm workspace from day one, because that is the cheapest boundary that the BUILD enforces:
 *
 *   packages/sheet/            THE EDITOR CORE ("@memo/sheet"). Reusable by other apps; extracting it later
 *                              means publishing this folder unchanged.
 *     package.json             "exports": { ".": "./src/index.ts" }. A deep import such as
 *                              "@memo/sheet/src/geometry" fails module resolution (TS moduleResolution
 *                              "bundler" and Vite both honour exports), so the internals cannot be imported.
 *                              dependencies: ONLY @non-standardworld/stone-engine.js. No Tauri, no idb, nothing
 *                              from the app: there is no path to them, and an eslint rule forbids "../" imports
 *                              that leave packages/sheet.
 *     src/index.ts             the one entry file: mount(), SheetHandle, Appearance and its parts, TextRange,
 *                              SheetSelection, SIZE_STEPS/GAP_STEPS, DEFAULT_APPEARANCE. Nothing else is exported.
 *     src/sheet.ts             mount(): owns textarea + surface, sync loop, key & pointer handling, suspend()
 *     src/paper.ts             resolveLayout(Appearance, viewport) -> LayoutKey + GridMetrics; GridMeasurer
 *     src/layout-store.ts      paragraph layout cache, UTF-16 <-> run mapping, block placement
 *     src/geometry.ts          pure: caretRect, selectionRects, hitTest, motions
 *     src/paint.ts             DOM painting: grid, highlights, paragraph SVGs, IME underline, caret
 *     src/motion-keys.ts       editing-key table (arrows, Ctrl+A/E/N/P): not commands, never in the palette
 *     test/                    vitest + FixedMeasurer: geometry and layout-store tests (no DOM)
 *
 *   The app (root package "memo"), which uses ONLY `import { mount, ... } from "@memo/sheet"`:
 *   index.html                 <main id="paper"></main> + <script type="module" src="/src/main.ts">
 *   src/main.ts                boot: loadSettings, createHost, mount, restoreDraft, createPalette
 *   src/app/settings.ts        Settings wrapper around the core's Appearance; parse (boundary validation); localStorage
 *   src/app/commands.ts        THE command tree (data), deriveShortcuts()
 *   src/app/palette.ts         floating drill-down window: rendering, filter, Esc/Enter, focus hand-off
 *   src/find/find.ts           pure findAll()/replaceAll(); the inputs live in the palette. The core only paints
 *                              the ranges it is given (setHighlights), so find policy (loose matching) stays in the app
 *   src/host/host.ts           Host = { files: FileHost; fonts: FontCatalog }, createHost()
 *   src/host/browser.ts        File System Access / <input type=file> + download; queryLocalFonts / probe
 *   src/host/tauri.ts          plugin-dialog + Rust commands
 *   src/host/codec.ts          bytes <-> DocText (UTF-8 / BOM / Shift_JIS sniff, EOL)
 *   src/draft/draft.ts         IndexedDB autosave of the unsaved buffer
 *   src-tauri/                 at repo root (one app, not a monorepo). tauri.conf.json: frontendDist "../dist",
 *                              devUrl http://localhost:5173, one window, decorations on, no app menu items
 *                              beyond the macOS minimum (see installMinimalMacMenu). src/lib.rs commands:
 *                              read_file, write_file_atomic, list_font_families (fontdb + ttf-parser).
 *                              capabilities/default.json: core:default, dialog:default. No fs plugin.
 *   vite.config.ts             plain Vite + TS, no framework plugin; build.target "safari15" (WKWebView floor)
 */

import type {
  StoneContext,
  StoneOptions,
  Direction,
  Rect,
  Point,
  FontMeasurer,
} from "@non-standardworld/stone-engine.js";

/* ============================================================================================
 * Usage (caller's view). This is the spec; the types below are derived from it.
 * ============================================================================================
 *
 *   // src/main.ts
 *   import { mount } from "@memo/sheet";                     // the only import from the core
 *   const settings = loadSettings();                        // validated; defaults on any parse error
 *   const host = await createHost();                        // browser or Tauri, chosen once
 *   const editor = mount(document.getElementById("paper")!, {
 *     text: (await restoreDraft())?.text ?? "",
 *     appearance: settings.appearance,
 *   });
 *   editor.onChange((e) => { if (e.text) scheduleDraftSave(editor.text()); });
 *
 *   // Another app reusing the core needs nothing else:
 *   const sheet = mount(el, { text: "吾輩は猫である。", appearance: { ...DEFAULT_APPEARANCE, direction: "tbRl" } });
 *   sheet.edit({ start: 0, end: 2 } as TextRange, "我輩");
 *   sheet.destroy();
 *
 *   const app: AppContext = { editor, host, settings: settingsStore(settings), doc: openDocState() };
 *   const palette = createPalette(document.body, COMMANDS, app);
 *   installShortcuts(deriveShortcuts(COMMANDS), palette, app); // Mod+K opens the palette at the root
 *
 *   // commands use only public surfaces, e.g. the "縦書き" leaf:
 *   run: (app) => app.settings.update((s) => ({ ...s, appearance: { ...s.appearance, direction: "tbRl" } }))
 *   // settingsStore.update persists and calls editor.setAppearance(); caret and selection survive.
 *
 *   // find (palette prompt) live-updates highlights:
 *   editor.setHighlights(findAll(editor.text(), { needle, loose: false }), current);
 *   // replace all = one native undo step:
 *   editor.edit({ start: 0, end: editor.text().length }, replaceAll(editor.text(), q, replacement));
 */

/* ============================================================================================
 * Core value types
 * ============================================================================================ */

/** Document-level UTF-16 code-unit offset, the unit textarea.selectionStart uses. */
export type Offset = number & { readonly __brand: "Utf16Offset" };

/** Half-open [start, end). start <= end is enforced by the only constructor, range(). */
export interface TextRange {
  readonly start: Offset;
  readonly end: Offset;
}

/** Which visual line the caret is on when its offset is a soft-wrap boundary (end of L == start of L+1). */
export type Affinity = "upstream" | "downstream";

/** Derived from the textarea on every sync. Never stored as a second copy. */
export interface EditorSelection {
  readonly anchor: Offset;
  readonly head: Offset;
  readonly affinity: Affinity;
}

/**
 * Motion state the textarea cannot hold, stamped with the selection and the layout key it was
 * computed for. On read, a stamp mismatch means "absent". So a click, a native edit, an IME commit,
 * a direction toggle, a font change or a resize can never leave a stale goal column or affinity
 * behind, and nothing has to "reset on event X".
 */
export interface Stamped<T> {
  readonly value: T;
  readonly forStart: Offset;
  readonly forEnd: Offset;
  readonly forKey: LayoutKey;
}

export interface MotionMemory {
  /** Inline-axis px the caret returns to on repeated linePrev/lineNext. */
  goalInline: Stamped<number> | null;
  affinity: Stamped<Affinity> | null;
}

/**
 * IME composition span. Text outside the composition does not change while composing, so we record
 * how much text sits before and after it at compositionstart and derive the span:
 * [prefixLen, value.length - suffixLen). This stays correct even though Chromium and WebKit disagree
 * on selectionStart/End during composition.
 */
export interface Composing {
  readonly prefixLen: number;
  readonly suffixLen: number;
}

/** Writing-mode-neutral coordinates. Motions and hit testing work in these; geometry.ts converts. */
export interface LogicalPoint {
  /** Along the line: x in lrTb, y in tbRl. */
  readonly inline: number;
  /** Across lines in reading order: y in lrTb, (surfaceWidth - x) in tbRl. */
  readonly block: number;
}

/* ============================================================================================
 * Appearance (packages/sheet/src/index.ts exports these types) and Settings (src/app/settings.ts)
 * ============================================================================================
 *
 * Appearance = direction × paper × type × size × lineGap: ONE value, persisted as one record. Any
 * change to it, through any path (palette, shortcut, preview), produces a new LayoutKey, and the
 * LayoutStore drops EVERY cached paragraph layout (see LayoutStore.reset). Every combination is
 * valid. size and lineGap mean the same thing on both papers:
 *   size    = em in px. On genkō paper, em == the cell (one glyph per cell).
 *   lineGap = the empty band between consecutive lines (lrTb) or columns (tbRl), in em. On genkō paper
 *             this is the space between rows of cells.
 * stone's lineHeightScale is derived as 1 + lineGap. It is never stored, so the two cannot disagree.
 */

export type Paper =
  | {
      readonly kind: "plain";
      /** Cap on line length (lrTb) in em. Default 40. */
      readonly maxInlineEm: number;
      /** Cap on column length (tbRl) = paper height, in em. Default 30. */
      readonly maxColumnEm: number;
    }
  | {
      readonly kind: "genko";
      /** Cells per line (lrTb) or per column (tbRl). Default 20. This number IS the manuscript format, so it wins over size when the window is too small. */
      readonly cellsPerLine: number;
      /** Lines per sheet. Draws a heavier rule every N lines and drives the 枚数 count. Default 20. */
      readonly linesPerSheet: number;
    };

/** Palette steps; zoom shortcuts walk SIZE_STEPS. Values off the steps (typed in a prompt) are kept; zoom snaps to the next step in that direction. */
export declare const SIZE_STEPS: readonly number[]; // [12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40] px
export declare const GAP_STEPS: readonly { readonly em: number; readonly label: string }[];
// [{0.25,"詰める"}, {0.5,"やや狭い"}, {0.75,"標準"}, {1.0,"やや広い"}, {1.5,"広い"}]
// Default lineGap: plain 0.9, genkō 0.5. A paper switch keeps the user's value unless it is still the other paper's default.

/**
 * Font choice. The user picks ONE family: the Japanese slot. Latin follows it by default, because
 * every Japanese font ships Latin glyphs designed to match, and this keeps the UI to one list. An
 * explicit Latin family is reachable in the palette under 書体 › 欧文, never on screen. Emoji is
 * always the system emoji font (no slot).
 * null family = stone's default chain (Hiragino → Noto Sans JP → Yu Gothic).
 */
export interface TypeChoice {
  readonly japanese: string | null;
  readonly latin: { readonly kind: "followJapanese" } | { readonly kind: "family"; readonly family: string };
}

export interface Appearance {
  readonly direction: Direction;
  readonly paper: Paper;
  readonly type: TypeChoice;
  /** px, clamped to [10, 72] by parseSettings. On genkō paper this is the cell size. */
  readonly size: number;
  /** em, clamped to [0, 3]. */
  readonly lineGap: number;
}

export declare const DEFAULT_APPEARANCE: Appearance;
// { direction: "lrTb", paper: { kind: "plain", maxInlineEm: 40, maxColumnEm: 30 },
//   type: { japanese: null, latin: { kind: "followJapanese" } }, size: 18, lineGap: 0.9 }

/* ---- app side below: src/app/settings.ts (the core never persists anything) ---- */

/**
 * Persisted in localStorage["memo.settings.v1"] as JSON, in both the browser and Tauri (WKWebView and
 * WebKitGTK persist localStorage per app origin). Settings are per-device conveniences, so losing them
 * costs nothing. The draft (text) lives in IndexedDB instead. parseSettings validates at the boundary:
 * unknown or out-of-range fields fall back field by field to defaults, so a corrupt value never blocks
 * startup.
 */
export interface Settings {
  readonly version: 1;
  readonly appearance: Appearance;
}
export declare function loadSettings(): Settings;
export declare function parseSettings(raw: unknown): Settings;

/**
 * The one writer of Settings. update() persists, then calls editor.setAppearance(). preview() calls only
 * setAppearance (nothing is persisted); revert() goes back to get(). Writing the same value twice is a
 * no-op (structural equality check), so repeated preview of one row costs nothing.
 */
export interface SettingsStore {
  get(): Settings;
  update(f: (s: Settings) => Settings): void;
  preview(a: Appearance): void;
  revert(): void;
}
export declare function settingsStore(initial: Settings, editor: SheetHandle): SettingsStore;

/* ============================================================================================
 * Paper resolution (packages/sheet/src/paper.ts, internal): one function turns Appearance + viewport into every
 * number the layout and the grid painter need, so the grid and the glyphs cannot disagree.
 * ============================================================================================ */

/** Everything a paragraph layout depends on besides its text. Used as the cache key. */
export interface LayoutKey {
  readonly direction: Direction;
  /** Line length in px: the width for lrTb, the height ("paper height") for tbRl. */
  readonly lineLength: number;
  readonly options: StoneOptions;
  readonly measurer: "canvas" | "grid";
  /** Bumped on document.fonts "loadingdone" (after measurer.invalidate()). */
  readonly fontEpoch: number;
}

/** Present only for genkō paper. All lengths in px. */
export interface GridMetrics {
  /** Cell size on both axes = effective Appearance.size. A glyph occupies exactly one cell. */
  readonly pitch: number;
  /** true when the window forced pitch below Appearance.size (shown in the palette as 「縮小表示中」). */
  readonly shrunk: boolean;
  readonly cellsPerLine: number;
  /** Distance between consecutive lines' cell rows: pitch * (1 + lineGap). */
  readonly linePitch: number;
  readonly linesPerSheet: number;
  /** Glyph size within a cell (pitch * GLYPH_RATIO). */
  readonly glyphSize: number;
}

export interface ResolvedLayout {
  readonly key: LayoutKey;
  readonly grid: GridMetrics | null;
}

/**
 * plain:
 *   available  = (lrTb ? viewport.width : viewport.height) - 2 * margin
 *   em         = a.size
 *   cap        = (lrTb ? maxInlineEm : maxColumnEm) * em
 *   lineLength = floor(min(available, cap) / em) * em   // whole em, so full lines end flush
 *   options    = { fontSize: em, lineHeightScale: 1 + a.lineGap, textAlign: "justify",
 *                  punctuationMode: "stone", kinsoku: true, fonts: fontsOf(type) }
 *   In tbRl the paper height follows the window height, capped at maxColumnEm. The number of
 *   characters per line follows from size and window size.
 *
 * genko (characters per line are fixed by the format; the cell size is the user's size):
 *   pitch      = min(a.size, floor(available / cellsPerLine)); shrunk = pitch < a.size
 *                // a 20-cell sheet stays 20 cells: when the window is too narrow (lrTb) or short (tbRl)
 *                // the cells shrink rather than the line wrapping at 17
 *   linePitch  = pitch * (1 + a.lineGap)                             // the band between rows
 *   lineLength = cellsPerLine * pitch + 0.5                           // +0.5: float slack so exactly N cells fit
 *   options    = {
 *     fontSize: pitch,                  // stone's em == one cell
 *     lineHeightScale: 1 + a.lineGap,
 *     punctuationMode: "whole",         // no squeezing: 、。「」 each take a full cell
 *     textAlign: "leading",             // justify would spread the short (kinsoku) lines off the grid
 *     letterSpacing: 0,                 // NOT used for pitch: context.ts letterSpacingAfter skips "……"/"——" pairs, which would drift
 *     textIndent: 0,                    // the writer types the 字下げ　 themselves, as on paper
 *     kinsoku: true,                    // see empty cells below
 *     dividesByWords: false,            // ICU word segmentation would push whole 文節 to the next line
 *     allowsTateChuYoko: false,         // a 2-digit TCY is 2 cells wide in a 1-cell column under GridMeasurer
 *     fonts: fontsOf(type) with scale GLYPH_RATIO (0.82) on every script, so glyphs sit inside the cell lines
 *   }
 *   measurer = "grid" (GridMeasurer below)
 *
 * Empty cells from kinsoku: accepted. stone pushes the preceding characters to the next line
 * (追い出し), leaving blank cells at the end of the line, which is normal on handwritten 原稿用紙.
 * Hanging 、。 into the margin (ぶら下げ) is NOT available: punctuation.ts exports KINSOKU_HANGING,
 * but layout.ts never reads it.
 */
export declare function resolveLayout(a: Appearance, viewport: { width: number; height: number }, fontEpoch: number): ResolvedLayout;

/**
 * Makes every grapheme advance exactly one cell, whatever the font says: half-width Latin and digits,
 * emoji (Apple Color Emoji is about 1.24em at small sizes), half-width kana. Delegates metrics() to the
 * canvas measurer so baselines stay correct. With punctuationMode "whole" and this measurer, every run's
 * frame is exactly one cell, so frame-based caret, selection and hit testing land on cell boundaries
 * with no special cases.
 * Tradeoff: Latin is one letter per cell, not the handwritten two-per-cell convention. Two per cell
 * would need half-cell advances, and an odd-length word would then shift every following kanji by
 * half a cell. The engine has no hook to round a run of half-width characters up to whole cells.
 */
export declare class GridMeasurer implements FontMeasurer {
  constructor(real: FontMeasurer, pitch: number);
  advance(font: import("@non-standardworld/stone-engine.js").ResolvedFont, size: number, char: string): number;
  metrics(font: import("@non-standardworld/stone-engine.js").ResolvedFont, size: number): import("@non-standardworld/stone-engine.js").FontMetrics;
}

/**
 * Genkō only, run once per paragraph right after layoutText and before the ParaLayout is frozen.
 * It moves each run's drawing origin (run.position) so the real glyph is centered in its cell.
 * Frames are left alone (they ARE the cells).
 *   real = realMeasurer.advance(font, scaledSize, char)
 *   lrTb:                position.x += (pitch - real) / 2
 *   tbRl upright:        position.x += (pitch - real) / 2;  position.y -= (pitch - glyphSize) / 2
 *   tbRl rotated Latin:  position.y += (pitch - real) / 2
 * svgString reads run.position for every <tspan x y> (render/svg.ts glyphElements), so this is all the
 * renderer needs. Not verified: how the "emulated" WebKit vertical-form shifts compose with a moved
 * origin (see risks).
 */
declare function centerGlyphsInCells(ctx: StoneContext, real: FontMeasurer, grid: GridMetrics, direction: Direction): void;

/** fontsOf(type): japanese.family = `"${chosen}", ${stoneDefaultChain}` so an uninstalled choice degrades to defaults. */
declare function fontsOf(type: TypeChoice, scale?: number): StoneOptions["fonts"];

/* ============================================================================================
 * Layout store (packages/sheet/src/layout-store.ts, internal)
 * ============================================================================================
 *
 * The document is split on "\n" into paragraphs. stone's Layouter resets all line state at a
 * newline run: processNotEndingAndStarting returns at a newline, justify skips lines ending in a
 * newline, textIndentEachLine indents after a newline, and word segmentation gives "\n" its own token.
 * So laying out a paragraph on its own gives the same result as laying out the whole text, offset
 * along the block axis. Paragraphs are therefore the unit of caching and relayout. Every paragraph's
 * block extent is lineCount * linePitch, so genkō cell rows stay continuous across paragraphs.
 */

/** One laid-out paragraph. Immutable once built; paint.ts uses its identity to skip DOM work. */
export interface ParaLayout {
  readonly text: string;
  readonly ctx: StoneContext;
  /**
   * runStarts[i] = UTF-16 offset of run i within the paragraph; runStarts[runs.length] = text.length.
   * Prefix sums of run.char.length. Runs are graphemes and concatenate back to the text (parser.ts
   * parseText pushes every grapheme of every segment). Every offset<->run lookup is a binary search
   * on this array; no other index exists.
   */
  readonly runStarts: Int32Array;
  /** lineCount * adjustLineHeight. An empty paragraph has lineCount 1 (Layouter adds the final line). */
  readonly blockExtent: number;
  /** svgString(ctx), built on first paint and memoized. */
  svg(): string;
}

export interface PlacedParagraph {
  readonly start: Offset;
  readonly text: string;
  readonly blockStart: number;
  /**
   * The real layout, or an estimate until it is laid out (large files open progressively).
   * Estimated paragraphs are never hit-tested or painted: anything that enters the viewport, or holds
   * the caret, is laid out first.
   */
  readonly layout: ParaLayout | { readonly estimatedBlockExtent: number };
}

export interface DocLayout {
  readonly resolved: ResolvedLayout;
  readonly paragraphs: readonly PlacedParagraph[];
  readonly blockTotal: number;
}

export interface RunPos {
  readonly para: number;
  /** Run boundary in [0, runs.length]. */
  readonly boundary: number;
}

export class LayoutStore {
  /**
   * Content-addressed cache for the CURRENT key only: paragraphText -> ParaLayout. It is derived state:
   * dropping it changes speed, never output. A keystroke lays out exactly one paragraph again.
   */
  private cache = new Map<string, ParaLayout>();
  private cacheKeyHash = "";

  /**
   * place() compares hash(resolved.key) with cacheKeyHash. On any difference (Appearance change of any
   * field, resize, fontEpoch) it clears the whole cache before doing anything else. So "a setting
   * changed" can never be served a stale layout, and there is no per-field invalidation list.
   * Toggling back pays a full relayout (viewport first, progressive).
   */
  private reset(keyHash: string): void {
    throw new Error("not implemented");
  }

  constructor(private canvas: FontMeasurer) {}

  /**
   * Split the text, reuse cached layouts, lay out anything missing that intersects `mustLayout`
   * (viewport ± 1 screen, plus the caret's paragraph), and estimate the rest. The caller schedules
   * refine() in 8 ms setTimeout slices (WebKit has no requestIdleCallback).
   *   estimate(p) = max(1, ceil(chars(p) * em / lineLength)) * linePitch   // only affects scrollbar size
   */
  place(text: string, resolved: ResolvedLayout, mustLayout: { from: number; to: number }, caret: Offset): {
    doc: DocLayout;
    pending: boolean;
  } {
    throw new Error("not implemented");
  }

  refine(doc: DocLayout, budgetMs: number): { doc: DocLayout; pending: boolean } {
    throw new Error("not implemented");
  }

  /**
   * On document.fonts "loadingdone": canvas.invalidate(); the caller bumps fontEpoch. A font *choice*
   * change needs no invalidate: CanvasMeasurer keys its caches by the CSS font string, which includes
   * the family (measure/canvas.ts), and the new family is part of the LayoutKey.
   */
  invalidateFonts(): void {
    throw new Error("not implemented");
  }
}

/** layoutText(p, key.options, measurer, lrTb ? {width} : {height}); genkō: centerGlyphsInCells; then runStarts. */
declare function layoutParagraph(text: string, resolved: ResolvedLayout, canvas: FontMeasurer): ParaLayout;

/** Offset -> run boundary. An offset inside a grapheme floors to the grapheme's start. */
export declare function posOfOffset(doc: DocLayout, offset: Offset): RunPos;
export declare function offsetOfPos(doc: DocLayout, pos: RunPos): Offset;

/* ============================================================================================
 * Geometry (packages/sheet/src/geometry.ts, internal): pure functions over DocLayout, no DOM. Tested with FixedMeasurer.
 * ============================================================================================ */

/**
 * Caret rect in surface px.
 * - Boundary b < runs.length, unless upstream at a line start: the leading edge of runs[b].frame.
 * - b == runs.length, or upstream at a soft wrap: the trailing edge of runs[b-1].frame. Frames already
 *   include stone's line-end halving and trailing-space collapse.
 * - Empty paragraph: ctx.firstRunFrame(0).
 * The shape follows the direction in key (there is no separate flag):
 *   lrTb vertical bar   { x: edge, y: line top, width: 1, height: em }
 *   tbRl horizontal bar { x: column left, y: edge, width: em, height: 1 }
 * On genkō paper the edges are cell edges, because frames equal cells.
 */
export declare function caretRect(doc: DocLayout, head: Offset, affinity: Affinity): Rect;

/**
 * One rect per visual line (a column in tbRl): the union of ctx.runFrameWithLineGap over the runs in range.
 * Adds a 0.5em sliver for a selected "\n". Visits only paragraphs in `visible`.
 */
export declare function selectionRects(doc: DocLayout, range: TextRange, visible: { from: number; to: number }): Rect[];

/**
 * Binary-search the paragraph by blockStart, then call ctx.closestRunIndex(local point). Affinity is upstream
 * when the result is the end of the line under the point.
 */
export declare function hitTest(doc: DocLayout, p: Point): { offset: Offset; affinity: Affinity };

/**
 * Named in reading order, not screen direction. "Line" means a column in tbRl. "Previous line" is the
 * line above in lrTb and the column to the RIGHT in tbRl. Only motion-keys.ts maps arrows to these.
 */
export type Motion =
  | { kind: "linePrev" }
  | { kind: "lineNext" }
  | { kind: "lineStart" } // tbRl: top of the column
  | { kind: "lineEnd" } // tbRl: bottom of the column
  | { kind: "charBackward" }
  | { kind: "charForward" };

export interface MotionResult {
  readonly head: Offset;
  readonly affinity: Affinity;
  readonly goalInline: number | null;
}

/**
 * linePrev / lineNext work in LogicalPoint, so one body serves both directions:
 *   goal = memory.goalInline (if the stamp matches) ?? toLogical(caretRect(head)).inline
 *   target = the previous or next VisualLine, across paragraphs; past the first/last line -> doc start/end
 *   boundary = ctx.closestRunIndex(toPhysical({ inline: goal, block: target line middle }), that line's run range)
 *   affinity = upstream iff boundary == the target line's end and the line soft-wraps
 * lineStart / lineEnd: the first / last boundary of the head's visual line, respecting affinity.
 * charBackward / charForward: ±1 run boundary (one grapheme), crossing "\n".
 */
export declare function move(doc: DocLayout, sel: EditorSelection, memory: MotionMemory, motion: Motion): MotionResult;

/**
 * lrTb: identity. tbRl: inline = y, block = surfaceWidth - x. Columns and paragraphs flow right to left,
 * and the document starts at the right edge. Paragraph p occupies physical x in
 * [surfaceWidth - blockStart - blockExtent, surfaceWidth - blockStart). Inside it, stone's local
 * coordinates are used unchanged (stone already puts column 0 at the local right edge: context.ts
 * firstRunFrame = renderedSize.width - line*lineHeight - size).
 */
export declare function toLogical(doc: DocLayout, p: Point): LogicalPoint;
export declare function toPhysical(doc: DocLayout, p: LogicalPoint): Point;

/* ============================================================================================
 * Editing keys (packages/sheet/src/motion-keys.ts, internal)
 * ============================================================================================
 *
 * These are editing keys, not app commands. They are never shown in the palette, which is why they
 * are not in the command tree. A test asserts that no chord appears both here and in
 * deriveShortcuts(COMMANDS).
 *
 *   key          lrTb           tbRl
 *   ArrowUp      linePrev       charBackward   (up = earlier in the column)
 *   ArrowDown    lineNext       charForward
 *   ArrowLeft    charBackward   lineNext       (left = next column)
 *   ArrowRight   charForward    linePrev
 *   Home/End, Cmd+(lrTb ←/→ | tbRl ↑/↓), Ctrl+A / Ctrl+E      lineStart / lineEnd (top/bottom of the column in tbRl)
 *   Ctrl+P / Ctrl+N                                            linePrev / lineNext
 *   + Shift on any of these = extend
 *
 * Every arrow is overridden in both directions, so the textarea's own invisible (wrap=off) layout
 * never decides a motion. Keys not listed fall through to the textarea: typing, Backspace/Delete,
 * Option word motions, the clipboard, undo/redo, IME. During composition (isComposing ||
 * keyCode === 229) the table is bypassed.
 * Ctrl+A is line start on every platform, overriding Cocoa's moveToBeginningOfParagraph on macOS.
 * On Linux, where Mod = Ctrl, select-all is therefore only in the palette (編集 › すべて選択).
 */
export interface MotionBinding {
  readonly chord: string;
  readonly direction?: Direction;
  readonly motion: Motion;
  readonly extend: boolean;
}
export declare const MOTION_KEYS: readonly MotionBinding[];

/* ============================================================================================
 * The public handle (packages/sheet/src/index.ts -> sheet.ts). This is the WHOLE core surface:
 * mount + 12 methods. The app and any other consumer use nothing else.
 * ============================================================================================ */

export interface MountOptions {
  readonly text: string;
  readonly appearance: Appearance;
}

/** What changed since the last notification. Coalesced to one call per frame. */
export interface SheetChange {
  readonly text: boolean;
  readonly selection: boolean;
}

export interface SheetHandle {
  text(): string;
  /** Replace the document with a fresh undo history (swaps in a new textarea element). Used for open/new. */
  setText(text: string): void;
  /**
   * The only programmatic mutation. Focuses the sink, calls setSelectionRange(range), then
   * execCommand("insertText", false, replacement): one native undo step, and the same input event as
   * typing. Callers recompute ranges from text() each time and never cache them.
   */
  edit(range: TextRange, replacement: string): void;
  select(range: TextRange, opts?: { backward?: boolean }): void;
  selection(): SheetSelection;
  /** Painted like selection in a separate class; the core does not search, it only paints what it is given. */
  setHighlights(ranges: readonly TextRange[], current?: number): void;
  /**
   * Direction, paper, font, size and line-gap changes all go through here. The core takes Appearance as
   * plain data: font FAMILY NAMES, not a font list, so it never needs the host's catalog. Contract: text, selection and undo history
   * are untouched. They live in the textarea as UTF-16 offsets, which do not depend on the writing mode.
   *   1. resolveLayout(...) -> a new key; all Stamped motion memory is now absent
   *   2. sink.style.writingMode = lrTb ? "horizontal-tb" : "vertical-rl"; sink font = the chosen family
   *      (same element, so no history loss)
   *   3. font change: await document.fonts.load(`${px}px "${family}"`, "あ") before laying out, so canvas
   *      measures the real face and not a fallback; on "loadingdone" invalidate + bump fontEpoch
   *   4. place() lays out the caret's paragraph and the viewport first
   *   5. paint, then scroll so the caret keeps its position relative to the reading start (top edge in
   *      lrTb, right edge in tbRl), or center it if it was off-screen
   * Idempotent: an equal Appearance is a no-op (no key change, cache kept).
   */
  setAppearance(a: Appearance): void;
  /** For any overlay UI (the app's palette): freeze/restore the selection across a focus hand-off. */
  suspend(): SuspendToken;
  /** Derived facts an app may display: 枚数 on genkō paper, whether cells are shrunk to fit. */
  info(): { readonly sheets: number | null; readonly shrunk: boolean };
  onChange(listener: (c: SheetChange) => void): () => void;
  focus(): void;
  /** Removes all DOM and listeners. Calling it twice is a no-op. */
  destroy(): void;
}

/** Selection as the core exposes it (= the internal EditorSelection). */
export type SheetSelection = EditorSelection;

/**
 * Captured when the palette takes focus. resume() re-focuses the sink ({preventScroll: true}) and
 * re-applies the captured selection, but ONLY if the textarea's selection still equals the captured
 * one. If a command moved it on purpose (find selected a match, an edit replaced text), the command's
 * selection wins. This is the same stamp rule as MotionMemory, so there is no "did the command touch
 * the selection" flag.
 * While suspended, the selection is painted in the inactive color and the caret stops blinking.
 */
export interface SuspendToken {
  readonly start: Offset;
  readonly end: Offset;
  readonly backward: boolean;
  readonly scroll: { readonly left: number; readonly top: number };
  resume(): void;
}

export declare function mount(container: HTMLElement, options: MountOptions): SheetHandle;

/**
 * Internal DOM, inside root (the white sheet), back to front:
 *   <div class="scroller">       overflow auto. tbRl: CSS direction: rtl, so the scroll origin is the right
 *                                edge (document start) and growth extends left with no scrollLeft fix-up.
 *                                We never read or write a raw scrollLeft (the RTL sign convention differs
 *                                between engines' histories). Caret reveal uses
 *                                caretEl.scrollIntoView({block:"nearest", inline:"nearest"}). In tbRl, a
 *                                wheel handler maps deltaY -> scrollBy({left: -deltaY}).
 *     <div class="surface">      block size = max(blockTotal, viewport, genkō: whole sheets); children placed
 *                                with inset-inline-start = blockStart (right: in tbRl via the rtl container)
 *       <svg class="grid">       genkō only. One <pattern patternUnits="userSpaceOnUse"> of one line's cells
 *                                (cellsPerLine × pitch by linePitch) filling the surface, plus a heavier rule
 *                                every linesPerSheet lines and the 柱 at mid-sheet. Built from GridMetrics,
 *                                the same numbers that set stone's options. Repainted only when the key changes,
 *                                never per keystroke. Chosen over a CSS repeating-gradient because gradients
 *                                accumulate sub-pixel rounding over hundreds of rows in WebKit. Thin vermilion
 *                                lines (#d66a4a at 45% opacity) like printed 原稿用紙.
 *       <div class="hl-layer">   selection + find highlights (on genkō, each is a whole cell, because frames are cells)
 *       <div class="text-layer"> one absolutely positioned <div> per VISIBLE paragraph, innerHTML = svg()
 *       <div class="ime-layer">  composition underline: bottom in lrTb, right side (like 傍線) in tbRl
 *       <div class="caret">      caretRect as-is (bar or horizontal line); CSS blink
 *       <textarea class="sink">
 * The grid sits under the highlights so a selected cell tints the cell, not the rule lines. Caret and IME
 * are above the text. All layers share the surface coordinate space, so none of them knows about the others.
 *
 * The sink textarea holds the whole document: wrap="off", spellcheck off, opacity 0 (not display:none,
 * which drops focus and IME), caret-color transparent, pointer-events none. Its box is 1em × 1em at
 * caretRect() with overflow hidden. The browser scrolls the textarea's content to keep ITS caret inside
 * that box, so the native caret rect, which the OS uses to place the IME candidate window, is within 1em
 * of our caret. In tbRl the sink is writing-mode: vertical-rl, so the native caret is horizontal and the OS
 * lays the candidate window out for vertical text (macOS places it beside the column).
 */
export interface EditorInternals {
  sink: HTMLTextAreaElement;
  store: LayoutStore;
  doc: DocLayout;
  memory: MotionMemory;
  composing: Composing | null;
  suspended: SuspendToken | null;
}

/**
 * Called from: input, document selectionchange, select, composition*, keyup, scroll, ResizeObserver,
 * and a rAF coalescer. It reads the textarea -> place() -> paint(). Running it twice in a frame is a no-op.
 */
declare function sync(ed: EditorInternals): void;

/**
 * keydown on the sink:
 *   if (e.isComposing || e.keyCode === 229) return           // the IME owns the key, including Mod+K
 *   b = lookup(MOTION_KEYS, e, direction); if (!b) return      // native, or the window-level shortcut handler
 *   e.preventDefault(); r = move(...); setSelectionRange(...); memory = stamp(r, ...); sync()
 */
declare function onKeyDown(ed: EditorInternals, e: KeyboardEvent): void;

/**
 * pointerdown on the surface: preventDefault (keeps focus in the sink, blocks native SVG text selection),
 * setPointerCapture, anchor = hitTest. Double click = word (Intl.Segmenter "word"), triple click = paragraph.
 * pointermove: extend. No context menu: in the zen design, everything goes through the keyboard and the palette.
 */
declare function onPointer(ed: EditorInternals, e: PointerEvent): void;

/** compositionstart records Composing; compositionend clears it and syncs. Stone typesets the composing text live. */
declare function onComposition(ed: EditorInternals, e: CompositionEvent): void;

export declare function paint(ed: EditorInternals, sel: EditorSelection, highlights: { ranges: readonly TextRange[]; current?: number }): void;

/* ============================================================================================
 * Command tree (src/app/commands.ts): ONE registry. The palette displays it; shortcuts derive from it.
 * ============================================================================================ */

export interface AppContext {
  readonly editor: SheetHandle; // the public handle only
  readonly host: Host;
  readonly settings: SettingsStore;
  readonly doc: OpenDocState;
}

/** What is open: owned by the file commands, read by the window title (Tauri) / document.title. */
export interface OpenDocState {
  ref: FileRef | null;
  meta: Omit<DocText, "text">;
  /** text at the last save/open. dirty = editor.text() !== savedText (derived on demand, not tracked). */
  savedText: string;
}

/**
 * A node is one of three shapes. Branch children are a FUNCTION of the app state, so static menus,
 * state-dependent menus (文字サイズ shows px presets on plain paper and cell counts on genkō) and async
 * lists (installed fonts) all share one shape.
 */
export type CommandNode = Leaf | Branch | Prompt;

interface NodeBase {
  readonly id: string; // stable, dotted path: "paper.genko"
  readonly label: string; // 「原稿用紙」
  /** Extra filter words, so typing "tate", "vertical" or "縦" all find 縦書き. */
  readonly keywords?: readonly string[];
  /** Shown right-aligned in the palette and registered globally by deriveShortcuts. */
  readonly shortcut?: string; // "Mod+S"
  /** Checkmark for the current choice (direction, paper, font). */
  readonly checked?: (app: AppContext) => boolean;
}

export interface Leaf extends NodeBase {
  readonly kind: "leaf";
  /** May return a selection to leave in the editor; otherwise the suspended selection is restored. */
  run(app: AppContext): void | Promise<void>;
  /** Palette closes after run, unless the leaf is a toggle inside a list the user may keep browsing. */
  readonly keepOpen?: boolean;
}

export interface Branch extends NodeBase {
  readonly kind: "branch";
  children(app: AppContext): readonly CommandNode[] | Promise<readonly CommandNode[]>;
  /**
   * Optional live preview while the highlight moves over children (fonts, paper, direction): applied
   * through settings.preview(), reverted on Esc, committed on Enter.
   */
  readonly preview?: (app: AppContext, child: CommandNode) => void;
}

/**
 * A node whose level is a small form instead of a list: find, replace, custom font size, go to line.
 * Fields live inside the palette window, so there is one floating surface, not two.
 */
export interface Prompt extends NodeBase {
  readonly kind: "prompt";
  readonly fields: readonly { readonly name: string; readonly placeholder: string }[];
  /** Called on each input event (debounced to one frame). Find uses it to paint highlights live. */
  onInput?(app: AppContext, values: Readonly<Record<string, string>>): PromptStatus;
  /** Enter. Shift+Enter passes back: true (previous match). */
  onSubmit(app: AppContext, values: Readonly<Record<string, string>>, opts: { back: boolean; alt: boolean }): PromptStatus | "close";
}
export interface PromptStatus {
  readonly message?: string; // 「3 / 12」
}

/**
 * The tree (labels shown in Japanese; ids in English):
 *
 *   file          ファイル
 *     file.open     開く…              Mod+O
 *     file.save     保存               Mod+S
 *     file.saveAs   別名で保存…        Mod+Shift+S
 *     file.new      新規               Mod+N   (asks nothing; the draft keeps the old text until saved)
 *   find          検索                 Mod+F   prompt[needle]             Enter next, Shift+Enter prev
 *   replace       置換                 Mod+Alt+F prompt[needle, with]     Enter replace + next, Alt+Enter replace all
 *   edit          編集
 *     edit.selectAll すべて選択        (Cmd+A stays native on macOS; Linux has only this entry)
 *   direction     書字方向
 *     direction.lrTb 横書き  direction.tbRl 縦書き    Mod+Shift+V toggles (a hidden leaf: shortcut only, see below)
 *   paper         紙
 *     paper.plain 白紙   paper.genko 原稿用紙 › 20×20 / 20×10 / 自由(prompt)
 *   type          書体
 *     type.japanese 和文 › (async) installed families, with the current one checked; first entry 既定
 *     type.latin    欧文 › 和文に合わせる / (async) families
 *   size          文字サイズ  › SIZE_STEPS rows (「18 px」, current one checked; on genkō labelled 「マス 18 px」), その他…(prompt, number)
 *                 Live preview while the highlight moves: the sheet re-typesets behind the palette.
 *     size.larger   大きく          Mod+=   (hidden; also matches e.key "+" and JIS Mod+; / Mod+Shift+;)
 *     size.smaller  小さく          Mod+-   (hidden)
 *     size.reset    標準の大きさ    Mod+0   (hidden; 18 px)
 *   gap           行間        › GAP_STEPS rows (「標準 0.75」), その他…(prompt, em)
 *     gap.wider / gap.narrower      Mod+Alt+= / Mod+Alt+-   (hidden)
 *   paper.genko.cells  1 行の字数 › 20 / 24 / 30 / その他…  (only listed while paper is genkō: children() reads settings)
 *   Zoom leaves: settings.update(s => withSize(s, nextStep(s.appearance.size, ±1))). In the browser,
 *   preventDefault stops page zoom in Chromium and Firefox. In Tauri there is no page zoom to fight.
 *
 * Hidden leaves (shortcut but no palette row) are a flag on the node (hidden: true), so the toggle
 * shortcut still lives in this one table.
 */
export declare const COMMANDS: Branch;

export interface Shortcut {
  readonly chord: string;
  /** Leaves run directly; Prompts and Branches open the palette at that node. */
  readonly node: CommandNode;
  readonly path: readonly string[];
}
/** Walks the static part of the tree (it never calls children() on async branches; shortcuts only sit on static nodes). Throws on duplicate chords: the build's unit test runs it. */
export declare function deriveShortcuts(root: Branch): readonly Shortcut[];

/**
 * One window-level keydown listener (capture phase):
 *   if (e.isComposing || e.keyCode === 229) return     // a hotkey during IME composition is ignored, not queued:
 *                                                      // Mod+K etc. go to the IME. Blur-to-commit was rejected because it
 *                                                      // commits text the writer had not accepted
 *   chord "Mod+K" -> palette.open(root)
 *   s = shortcuts.get(chord): leaf -> run in the background (no palette); prompt/branch -> palette.open(path)
 */
export declare function installShortcuts(shortcuts: readonly Shortcut[], palette: Palette, app: AppContext): void;

/* ============================================================================================
 * Palette (src/app/palette.ts)
 * ============================================================================================ */

export interface Palette {
  open(path?: readonly string[]): void;
  close(): void;
}

/**
 * State is a stack of levels. Esc pops one level; Esc on the root closes the palette.
 * interface Level { node: Branch | Prompt; filter: string; items: CommandNode[] | "loading"; highlighted: number }
 *
 * Behaviour:
 *   open:   token = editor.suspend(); push root (or the path); focus the filter <input>.
 *           The <input> takes focus away from the sink. The sink keeps its selection natively, and we
 *           also hold the token.
 *   filter: case- and width-insensitive substring match over label + keywords (NFKC, kana folded to
 *           hiragana). Pressing Backspace in an empty filter pops one level, like Esc.
 *   async:  children() promise -> show 「読み込み中…」, a stale promise for a popped level is ignored
 *           (compare level identity on resolve)
 *   Enter:  leaf -> run, close (unless keepOpen); branch -> push; prompt -> onSubmit
 *   Enter while composing in the filter: ignored. WebKit fires keydown Enter AFTER compositionend with
 *           isComposing === false, so the check is: isComposing || keyCode === 229 || justEndedComposition
 *           (a flag set on compositionend and cleared on the next keyup).
 *   preview: branch.preview runs on highlight change. The level keeps the Settings snapshot from when it
 *           opened; Esc reverts to it, Enter commits.
 *   close:  remove the window, token.resume() (selection restored unless a command moved it), clear find
 *           highlights unless closing from find with a match selected.
 *
 * Look: a small sheet laid on top of the paper, not a dialog. It has the same paper white as the page,
 * a 0.5px warm-gray hairline, a very soft shadow (0 2px 12px rgba(0,0,0,.06)), and is set in the user's
 * chosen font at the body size. There is no icon or button chrome. A breadcrumb sits at the top
 * (書体 › 和文) and shortcuts are in light gray at the right. It is 22em wide, placed in the upper third
 * horizontally centered, and placed opposite the current find match so the match stays visible. In
 * tbRl it stays horizontal: lists of font names read better horizontally. Fades in over 80 ms.
 */
export declare function createPalette(mount: HTMLElement, root: Branch, app: AppContext): Palette;

/* ============================================================================================
 * Find (src/find/find.ts): pure. The input fields are the palette's find/replace Prompt nodes.
 * ============================================================================================ */

export interface FindQuery {
  readonly needle: string;
  /** true: compare after NFKC + case fold, so full-width and half-width forms match. */
  readonly loose: boolean;
}
/** All non-overlapping matches in document order, recomputed from the text every time (derived). */
export declare function findAll(text: string, q: FindQuery): TextRange[];
/** One pass; the caller applies it with a single editor.edit over the whole text, so it is one undo step. */
export declare function replaceAll(text: string, q: FindQuery, replacement: string): string;

/* ============================================================================================
 * Host (src/host/*): one interface over browser and Tauri, chosen once in createHost()
 * ============================================================================================ */

export interface Host {
  readonly kind: "browser" | "tauri";
  readonly files: FileHost;
  readonly fonts: FontCatalog;
}

/** "__TAURI_INTERNALS__" in window -> dynamic import("./tauri"), else import("./browser"). The browser bundle never loads Tauri code. */
export declare function createHost(): Promise<Host>;

export type Eol = "\n" | "\r\n" | "\r";
export interface DocText {
  readonly text: string; // always LF in memory
  readonly eol: Eol;
  readonly encoding: "utf-8" | "utf-8-bom" | "shift_jis";
}
export interface FileRef {
  readonly name: string;
  readonly __opaque: unique symbol;
}
export interface FileHost {
  open(): Promise<{ ref: FileRef; doc: DocText } | null>;
  /** Acts as saveAs when ref is null or not writable (browser download fallback). Returns the ref for next time. */
  save(ref: FileRef | null, doc: DocText): Promise<FileRef | null>;
  saveAs(doc: DocText, suggestedName: string): Promise<FileRef | null>;
}
/**
 * Browser: showOpenFilePicker/showSaveFilePicker (Chromium), otherwise <input type=file> plus a Blob
 * download.
 * Tauri: plugin-dialog for paths; Rust read_file(path) -> bytes; write_file_atomic(path, bytes) writes a
 * sibling temp file, fsyncs and renames, so an interrupted save never truncates the file.
 */
export declare function decode(bytes: Uint8Array): DocText; // BOM sniff, fatal UTF-8, fallback shift_jis, EOL -> LF
export declare function encode(doc: DocText): Uint8Array; // LF -> eol; always UTF-8 (TextEncoder cannot write SJIS)

export interface FontFamily {
  readonly family: string; // CSS family name
  /** Localized display name when the platform gives one (ヒラギノ明朝 ProN), else family. */
  readonly displayName: string;
  /** true / false when known; "unknown" when the platform cannot tell (Chromium queryLocalFonts). */
  readonly japanese: boolean | "unknown";
}

/**
 * Never null: every platform returns some list, with `source` telling the palette how complete it is.
 *   tauri:   invoke("list_font_families"). Rust: fontdb::Database::load_system_fonts(); group faces by
 *            family; japanese = the face's cmap covers U+3042 and U+6F22 (ttf-parser); displayName from the
 *            name table's ja entry. Run once on a background thread on first request, then cached in
 *            memory for the session. Same code path on macOS (CoreText dirs) and Linux (fontconfig dirs).
 *   chromium browser: window.queryLocalFonts() (permission prompt, needs user activation; the palette's
 *            Enter keydown counts). Families deduplicated, japanese = "unknown", then probed like below.
 *   Safari / Firefox / denied permission: a curated list of common Japanese families (Hiragino Mincho
 *            ProN, Hiragino Kaku Gothic ProN, YuMincho, YuGothic, BIZ UDMincho, BIZ UDGothic, Noto Serif
 *            CJK JP, Noto Sans CJK JP, Source Han Serif, IPAexMincho, IPAexGothic, Klee, Toppan Bunkyu
 *            Mincho, Shippori Mincho...) filtered by probe(), plus a final 「名前を入力…」 Prompt for any
 *            family name.
 * probe(family): canvas measureText("あ漢永Aa") in `"${family}", monospace` vs `monospace` and in
 *   `"${family}", serif` vs `serif`; present iff either width differs. It works in WebKit where
 *   document.fonts.check() returns true for any local name.
 */
export interface FontCatalog {
  list(): Promise<{ readonly families: readonly FontFamily[]; readonly source: "system" | "probed" }>;
}

/* ============================================================================================
 * Tauri shell (src-tauri/src/lib.rs), described here because it constrains the frontend.
 * ============================================================================================
 *
 * macOS: WKWebView receives Cmd+C/V/X/Z/A through the responder chain only if a main menu has items
 * with those key equivalents. Without an Edit menu they never reach the WebView. So on macOS ONLY we
 * install the minimal menu with PredefinedMenuItem (outside the window, in the OS menu bar, so the
 * sheet stays blank):
 *   App: About, Hide, Hide Others, Quit
 *   Edit: Undo, Redo, Cut, Copy, Paste, Select All
 * Undo/Redo send undo:/redo: to the first responder. That is the focused textarea's native undo
 * manager, the same stack SheetHandle.edit feeds, so there is still exactly one undo stack. When the
 * palette's <input> is focused, Cmd+Z undoes inside the filter field instead, which is the expected
 * behaviour.
 * App commands (Mod+K, Mod+S, ...) are NOT menu items. They reach JS as keydown, so the command tree
 * stays the only registry.
 * Linux: no menu at all (a GTK menubar would draw inside the window). WebKitGTK handles Ctrl+C/V/X/Z
 * itself through its editing key bindings.
 */
declare function installMinimalMacMenu(): void;

/* ============================================================================================
 * Draft (src/draft/draft.ts): low priority
 * ============================================================================================ */

export interface Draft {
  readonly text: string;
  readonly fileName: string | null;
  readonly updatedAt: number;
}
/** One IndexedDB record "current"; put() is idempotent; debounce 1 s. */
export declare function restoreDraft(): Promise<Draft | null>;
export declare function scheduleDraftSave(text: string, fileName?: string | null): void;
export declare function clearDraft(): Promise<void>;
