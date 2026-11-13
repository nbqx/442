# Candidate 1: the textarea is the document

## Problem

We are building a Japanese plain-text memo app. Its editing surface is typeset by stone-engine.js 0.3.1, and it must run in the browser and in Tauri 2: WKWebView on macOS and WebKitGTK on Linux. The engine only displays text. `layoutText` returns one run per grapheme (`char`, `frame`, `line`), and `closestRunIndex`, `firstRunFrame` and `runFrameWithLineGap` exist. There is no caret, selection, input, IME or incremental relayout, and every call lays out the whole string. So something else has to own editing, and it has to work in WebKit. EditContext is Chromium-only, and in WebKit composition `beforeinput` cannot be cancelled.

Six later requirements raise the bar:
- vertical and horizontal writing with correct arrow semantics,
- a 原稿用紙 grid,
- OS font choice,
- a palette-only UI with no menus,
- adjustable size and line spacing,
- an editor core that other apps can reuse.

ProseMirror is excluded.

## Usage (caller's view)

```ts
import { mount, DEFAULT_APPEARANCE } from "@memo/sheet";      // the only core import, for the app or anyone else

const sheet = mount(document.getElementById("paper")!, {
  text: (await restoreDraft())?.text ?? "",
  appearance: loadSettings().appearance,                     // direction, paper, type, size, lineGap
});
sheet.onChange((c) => c.text && scheduleDraftSave(sheet.text()));

// Palette leaf "縦書き": the settings store persists, then calls sheet.setAppearance(); caret, selection and undo survive
settings.update((s) => ({ ...s, appearance: { ...s.appearance, direction: "tbRl" } }));

// Palette find prompt: live highlights, Enter selects the next match
sheet.setHighlights(findAll(sheet.text(), q), i);
sheet.select(hits[i]);
// Replace all: one native undo step
sheet.edit({ start: 0, end: sheet.text().length }, replaceAll(sheet.text(), q, "神"));

// Palette open/close hand-off
const token = sheet.suspend();   /* palette input has focus */   token.resume();
```

The core's surface is `mount()` plus 12 methods (`text`, `setText`, `edit`, `select`, `selection`, `setHighlights`, `setAppearance`, `suspend`, `info`, `onChange`, `focus`, `destroy`) and the `Appearance` data type.

## Shape

**Editing ownership.** A hidden `<textarea>` holds the whole document. It is the single source of truth for text, selection, composition, clipboard and undo. Browsers already get IME right for a textarea in every engine. stone is a pure renderer: the screen is a function of the textarea's state and `Appearance`. The core adds only what depends on stone's visual lines: hit testing, caret and selection painting, and line motions. No second copy of the text or the selection exists (per separate-before-serializing-shared-state). `edit()` is the only programmatic mutation path. It uses `execCommand("insertText")`, so native undo stays the only undo stack. State the textarea cannot hold (goal column, soft-wrap affinity, the palette's saved selection) is *stamped* with the selection and the layout key it was computed for. A mismatch reads as absent. So no "reset on event X" list exists, and a direction toggle or font change cannot leave stale motion state behind (per encode-lessons-in-structure).

**Layout.** I read `layout.ts` to confirm this. The Layouter resets line state at every newline run: kinsoku, justify, indent and word tokens all stop there. So each `\n`-separated paragraph can be laid out on its own and stacked along the block axis. `ParaLayout.runStarts` (prefix sums of `run.char.length`) is the only UTF-16↔run index, and lookups binary-search it. The cache maps paragraph text to layout for the *current* `LayoutKey` only. When the key hash changes, `place()` clears everything. That covers any `Appearance` field, a resize, or a font-load epoch. With one rule, no stale layout can survive a settings change. Off-screen paragraphs get estimated sizes and are laid out progressively in 8 ms `setTimeout` slices; WebKit has no `requestIdleCallback`. Only visible paragraphs have DOM.

**Vertical writing.** All motions run in logical (inline, block) coordinates, and motions are named in reading order (`linePrev`, `lineNext`, `lineStart`, ...). Only `motion-keys.ts` maps arrows to motions: in tbRl, ↑/↓ move within the column, ← goes to the next column and → to the previous one. Ctrl+A/E go to the top and bottom of the column. `caretRect` returns a horizontal bar in tbRl and paint draws the rect as-is. Selection is one rect per column. The scroller uses `direction: rtl`, so the document starts at the right edge and grows leftward with no scroll compensation. We never touch a raw `scrollLeft`; reveal uses `scrollIntoView`, and the wheel maps to horizontal scrolling. The paper height is the line length for tbRl: window height, capped at `maxColumnEm`, snapped to whole em. For the IME, the textarea is a 1em box at our caret with `writing-mode: vertical-rl`, so the OS sees a native vertical caret next to ours. A toggle changes only `Appearance`. Offsets in the textarea do not depend on the writing mode, so caret, selection and undo history survive, and the caret's paragraph is laid out first and scrolled back into view.

**Manuscript grid.** `resolveLayout(appearance, viewport)` is one pure function that produces both stone's options and the `GridMetrics` the grid painter uses, so the glyphs and the cells cannot disagree. On genkō paper:
- Cell = `size` = stone's em, and the line gap is the band between rows.
- `punctuationMode: "whole"` turns off squeezing.
- `textAlign: "leading"`; justify would push kinsoku-short lines off the grid.
- `dividesByWords: false`; ICU word segmentation would wrap whole 文節.
- `allowsTateChuYoko: false`.
- Line length = `cellsPerLine × pitch` (+0.5 px of slack).
- A `GridMeasurer` makes every grapheme advance exactly one cell, so every run's frame *is* a cell. Caret, selection and hit testing then land on cell edges with no special cases.

Grid alignment does not use `letterSpacing`: `letterSpacingAfter` skips the pairs in 「……」「——」, which would make the grid drift. Glyphs are drawn at 0.82 scale. A post-layout pass moves only `run.position` to center each real glyph (Latin, emoji, kana) in its cell. Kinsoku pushes characters to the next line (追い出し), which leaves empty cells, and we accept that. Hanging punctuation (ぶら下げ) is impossible: `KINSOKU_HANGING` is exported but `layout.ts` never reads it. `cellsPerLine` (default 20) is the format and wins over size: when the window is too small, cells shrink (`info().shrunk`) rather than wrap at 17. The grid is one SVG `<pattern>` under the highlight layer. Its order is grid → highlights → text → IME → caret → sink, all in one coordinate space, and it is repainted only when the key changes.

**Fonts.** `Host.fonts.list()` never returns null:
- Tauri: a Rust `list_font_families` command (fontdb + ttf-parser checks the cmap for あ and 漢, with Japanese display names).
- Chromium: `queryLocalFonts()`, triggered by the palette's Enter keystroke as user activation.
- Safari and Firefox: a curated list of Japanese families filtered by a canvas width probe (`document.fonts.check` lies for local names in WebKit), plus a 「名前を入力…」 prompt.

The user picks one Japanese family. Latin follows it by default, since Japanese fonts ship matching Latin glyphs. An override sits under 書体 › 欧文 in the palette. Emoji stays the system font. The core receives only family names. A change needs no measurer invalidation, because CanvasMeasurer keys its caches by the CSS font string. The core awaits `document.fonts.load(…, "あ")` before relayout and invalidates on `loadingdone`.

**Size and line spacing.** These are `Appearance.size` (px; the cell size on genkō paper) and `Appearance.lineGap` (em between lines or columns; on genkō paper, the band between cell rows). They mean the same on both papers. stone's `lineHeightScale` is derived as `1 + lineGap` and is never stored. The palette offers stepped values (`SIZE_STEPS`, `GAP_STEPS` with labels) plus a numeric prompt, and previews live as the highlight moves. Mod+= / Mod+- / Mod+0 step the size, and Mod+Alt+= / Mod+Alt+- step the gap. These are hidden leaves in the command tree. Matching includes `+` and the JIS `;` key.

**Settings.** `Appearance` (direction × paper × type × size × lineGap) is one value, persisted by the app (never the core) as `localStorage["memo.settings.v1"]`. It is validated field by field at the boundary. `SettingsStore` is its only writer; `preview` and `revert` exist for the palette.

**Commands and palette.** `COMMANDS` is one tree of three node shapes:
- `Leaf.run`.
- `Branch.children(app)`, which may be async (fonts) or depend on state (the size list differs by paper).
- `Prompt` with fields (find, replace, custom size).

`deriveShortcuts(COMMANDS)` produces the global key table and throws on duplicates. Editing keys (arrows, Ctrl+A/E) are a separate core table because they are not commands; a test asserts the two sets of chords do not overlap. The palette is a stack of levels. You filter by typing (NFKC, kana-folded, keywords). Esc or Backspace on an empty filter goes up one level, and Esc at the root closes it. Enter runs. A stale async result for a level that was popped is dropped.

Find and replace inputs live *inside* the palette as Prompt nodes, so there is one floating surface. The palette is placed opposite the current match.

Focus hand-off: `sheet.suspend()` captures the selection and scroll position, and the palette input takes focus. `resume()` restores them unless a command moved the selection (the stamp rule).

During IME composition, hotkeys are ignored (`isComposing || keyCode 229`), not committed by blurring. Inside the palette filter, Enter that ends a composition is also ignored. That needs a `justEndedComposition` flag, because WebKit fires that Enter keydown after `compositionend` with `isComposing === false`.

The palette is a paper-white sheet with a hairline border and an almost invisible shadow, set in the user's font, with a breadcrumb and gray shortcut hints. It has no buttons.

**No menus, but the clipboard still works in Tauri macOS.** On macOS only, `lib.rs` installs the minimum native menu from `PredefinedMenuItem`: App (About, Hide, Quit) and Edit (Undo, Redo, Cut, Copy, Paste, Select All). WKWebView receives Cmd+C/V/X/Z only through menu key equivalents. This menu sits in the OS menu bar, outside the sheet, and its Undo goes to the focused textarea's native undo, the same single stack. No app commands are added to it. Linux gets no menu (GTK would draw it inside the window); WebKitGTK handles Ctrl+C/V/X/Z itself.

**Core/app boundary.** This is a pnpm workspace from day one. `packages/sheet` (`@memo/sheet`) has one entry file, and its `"exports": {".": "./src/index.ts"}` makes deep imports fail module resolution. Its only dependency is stone-engine.js, and an eslint rule forbids `../` imports that leave the package. It contains input, IME, selection, caret, paragraph layout, both directions, the grid, and highlight painting. It does not contain the palette, file I/O, Tauri, persistence, the font catalog, or search policy. The app (`src/app`, `src/host`, `src/find`, `src/draft`) uses only the handle. Extracting the core later means publishing the folder unchanged.

**Files, build, WebKit.** `Host.files` uses File System Access or an input + download fallback in the browser. In Tauri it uses plugin-dialog plus Rust `read_file` / `write_file_atomic` (temp file, fsync, rename), so no fs-plugin scopes are needed. `decode` validates the BOM, tries fatal UTF-8 then falls back to Shift_JIS, and normalizes EOL to LF in memory; the original EOL is restored on save. The build is plain Vite + TS with no framework. `src-tauri/` sits at the repo root with `frontendDist: "../dist"`, and Linux bundles are built on Linux or in CI. We render with `svgString` per paragraph, so the engine's own WebKit path applies: `verticalForms: "auto"` becomes `"emulated"` for any UA containing `AppleWebKit/` without `Chrome/`, which covers WKWebView and WebKitGTK. System fonts mean nothing downloads before first paint.

**Interface depth.** `SheetHandle` hides the textarea, IME, undo strategy, paragraph caching, virtualization, offset mapping, both writing modes, the grid, and focus hand-off behind 12 calls that take only plain data. `Host` hides two platforms behind 4 calls. The command tree turns "add a feature" into "add a node".

## Synthesis decision

Four runners (Opus, Fable, Sonnet, Haiku) designed independently. All four chose the same skeleton: a hidden textarea owns text, selection, IME and clipboard, and stone renders per paragraph. A cross-judge on Opus scored them 29, 29, 23 and 18 and recommended this candidate as the base. The coordinator's own reading agreed.

This candidate is the base because its invariants are structural. `Stamped<T>` removes every "reset on event X" list. `resolveLayout` is the one derivation for stone options and grid metrics. `LayoutStore.reset` is the one cache rule. The `packages/sheet` exports map is the boundary.

Where this section and the rest of the document or `sketch.ts` disagree, this section wins.

**Corrections to this candidate, checked against the engine source.**

- Per-paragraph layout is not whole-text layout shifted along the block axis. In lrTb, `shiftPositionLrTb` (layout.ts:796-826) moves every run by the smallest frame top of line 0, so a paragraph whose first line has a taller ascent is shifted by itself. Each `ParaLayout` keeps a `lineOrigin` (the block offset of line 0's line box) and placement uses it. In genkō mode `GridMeasurer.metrics` returns fixed ascent and descent, so the shift is constant.
- "Every run's frame is exactly one cell" is false in lrTb at glyph scale 0.82. The frame height is `size * fontScale` (layout.ts:380-382). Caret, selection and hit rects on genkō paper come from the cell lattice (`GridMetrics`), not from `runFrameWithLineGap`.
- `getSharedCanvasMeasurer()` can return null (measure/canvas.ts:108-113). `mount` throws a clear error when it does.

**Grafts.**

- From candidate 2 (Fable): `Block.lineOrigin` as above. One idempotent `sync()` that every listener ends in. `setAppearance` is deferred until a composition ends, and the sink is not moved during a composition. `edit()` returns false during a composition. `setRangeText` is the fallback when `execCommand("insertText")` fails, and the handle reports that undo was lost.
- From candidate 3 (Sonnet): commands that preview return a revert function (`preview: (app) => () => void`), and the palette owns that lifecycle. An eslint `import/no-restricted-paths` zone forbids relative imports from the app into `packages/sheet/src`, which the exports map alone does not stop.
- From candidate 4 (Haiku): the paragraph equivalence test is the first gate, before any caret code. Latin scale is 1 in genkō mode. The boundary test asserts against the real exports of `index.ts`, not a hand-written list.

**Rejected.**

- Candidate 4's own undo history. The macOS Edit menu sends Cmd+Z to the textarea's native undo, so a second history gives undo two owners.
- Candidate 3's half-cell lattice for Latin. After an odd number of narrow characters every later kanji is half a cell off the grid, and in tbRl upright glyphs advance 1em whatever the measurer says (layout.ts:311-317).
- Candidate 3's roughly 18-member handle, where the palette coordinates seven calls to hand focus back. `suspend()` and its token do that in one call.
- Candidate 4's `onKeyIntercept` hook in the core. The app listens on `window` in the capture phase.

**Experiments that settle the open forks, run before the code that depends on them.**

1. Layout tests on `FixedMeasurer`, both directions, text `"ABC12漢字。\nAb漢"` and others: per-paragraph runs equal whole-text runs up to `lineOrigin`, every CJK origin on genkō paper is a multiple of the cell, tate-chu-yoko is off on genkō paper.
2. A spike in `tauri dev` on macOS: whether `execCommand("insertText")` replace-all is one native undo step, whether the predefined Edit menu delivers Cmd+Z/X/C/V to the hidden textarea, the sign and start position of `scrollLeft` under `direction: rtl`, and whether a blurred textarea keeps its selection. If rtl misbehaves, the scroller stores the distance from the right edge instead.
3. IME candidate window position with a `vertical-rl` sink at the caret. This needs a person at the keyboard or computer-use automation.

**Security amendments, from the automated review of the design commit.**

- File access in Tauri goes through handles, not paths. The open and save dialogs run in Rust. Rust keeps the chosen paths in a table and returns an opaque id. `read_file` and `write_file_atomic` take only that id, so the WebView cannot name an arbitrary path. This replaces "plugin-dialog for paths, then `read_file(path)`" in the Files paragraph and in `FileHost`.
- Paragraph SVG is inserted as an HTML string. The engine escapes text with `escapeText` and attribute values, including `font-family`, with `escapeAttr` (render/svg.ts:405-411, 460-472). The core keeps that as the only string path, and a test feeds `<script>`, quotes and `&` through text and through a font family name and asserts the parsed DOM has no element other than the engine's own. Font family names from settings or the typed-name prompt are validated at the settings boundary (no quotes, angle brackets, semicolons or control characters).
- `tauri.conf.json` sets a CSP with `script-src 'self'` and no inline script. The browser build sets the same policy in a meta tag.

**Undo is owned by the core, decided with the user after the first WebKit spike.** This overrides "native undo is the only undo stack", the `execCommand("insertText")` edit path, and the tradeoff bullet that accepts `execCommand`, everywhere in this document and in `sketch.ts`.

Measured in WKWebView inside `tauri dev` on macOS (spike commit `cbca1eb` on branch `shell`):
- `execCommand("insertText")` into the hidden textarea costs about 14 ms per newline inserted: 500 lines of 40 characters took 6.85 s. `setRangeText` and `.value =` of 1 MB took 1 ms.
- Programmatic `insertText` calls merge into one native undo step, across blur and across a 1.2 s pause. One native undo after a replace-all went to the empty string.

So:
- The textarea still owns text, selection, IME composition and clipboard. It no longer owns undo.
- The core keeps one history of edits (`start`, removed text, inserted text, selection before and after). `sync()` derives each edit by comparing the value before and after, using the common prefix and suffix. Typing merges into the previous entry by a grouping rule. A composition is one entry, recorded when it ends.
- `edit()` writes with `setRangeText`, records one entry, and never calls `execCommand`. Paste is taken from the `paste` event and goes through `edit()`.
- Undo and redo are core operations on that history, written back with `setRangeText`. Native undo never runs: the core cancels `beforeinput` `historyUndo` and `historyRedo`, and handles Mod+Z and Mod+Shift+Z itself. The handle gains `undo()` and `redo()`.
- The macOS Edit menu keeps cut, copy, paste and select all, and drops Undo and Redo, so Cmd+Z reaches the page.
- `setText()` clears the history.

A second spike measures the details this rests on: which textarea style causes the per-newline cost, the cost of one keystroke at 1,000 to 300,000 characters, whether `historyUndo` can be cancelled, and what `setRangeText` does to the selection.

**Genkō paper is dropped, decided by the user after seeing the rendered sample.** The app has plain white paper only. Every genkō item in this document, in `requirements.md` (追加要求 2) and in `sketch.ts` is void: `Paper`, `GridMetrics`, `GridMeasurer`, `centerGlyphsInCells`, the grid layer, the 紙 command, and the genkō look decisions below. `Appearance` is `{ direction, type, size, lineGap, maxInlineEm, maxColumnEm }`. `SheetInfo` is `{ canUndo, canRedo, composing }`. The genkō code that already landed in the layout layer is deleted, not disabled.

**Alignment, kinsoku and punctuation, from the user.** `Appearance` gains `align: "justify" | "start" | "center" | "end"`, default `"justify"`, for the whole document. Its final shape is `{ direction, type, size, lineGap, align, maxInlineEm, maxColumnEm }`. The menu has a 揃え branch with 両端揃え, 行頭揃え, 中央揃え and 行末揃え. Kinsoku stays on and punctuation uses stone's contextual squeezing on every path. Tests pin what the user sees: no line starts with 、。」） or a small kana or ー, no line ends with 「（, 「……」 and 「——」 stay together, and consecutive punctuation is squeezed. Caret and selection use the squeezed frames.

**Kinsoku and punctuation settings, decided with the user.** `Appearance` gains `kinsoku: boolean` (default true) and `punctuation: "contextual" | "full" | "half"` (default contextual), mapped to stone's `kinsoku` and `punctuationMode`. Final shape: `{ direction, type, size, lineGap, align, kinsoku, punctuation, maxInlineEm, maxColumnEm }`. The menu has 禁則 and 約物の詰め branches. `dividesByWords` stays on and is not a setting. Kinsoku strength, editable character lists and hanging punctuation are not possible from outside the engine: its character sets are fixed constants in `punctuation.ts` and `KINSOKU_HANGING` is unused. Those are a separate piece of work on stone_engine_js, not part of this app.

**Line length, from the user.** `maxInlineEm` and `maxColumnEm` are `number | null`: a cap in characters (defaults 40 and 30), or null to fill the window. The menu has one 行の長さ branch that edits the field for the direction in use, with steps from 20 to 50 characters, 窓に合わせる, and a number from 10 to 100. Text shorter than the window is centred across it.

**The desktop app is the product, decided with the user.** The standalone browser build is for checking during development. Shortcuts are not tuned per browser. The one reserved chord (Mod+N in the browser build) stays as it is and no others are added. Measured by the user in the terminal app's built-in WebKit browser, which is where a bare `open` shows files on this machine: Cmd+N, Cmd+O, Cmd+F, Opt+Cmd+F, Cmd+=, Cmd+-, Cmd+0, Ctrl+Cmd+F and Shift+Cmd+Z never reach the page. In the desktop app every shortcut does.

**モード and the なんクリ mode, from the user.** The setting 組方向 becomes モード with three options: 横組, 縦組 and なんクリ. 横組 and 縦組 are the old 横書き and 縦書き.

なんクリ is vertical writing in two tiers, the upper 70 % of the window's height and the lower 30 %. The upper tier is the text, edited as usual. With a string selected there, the context menu offers 注釈, which attaches a note to that string and puts the caret in the note in the lower tier, where it is edited.

Decided with the user:
- Storage is the same plain-text file. A marker ［注N］ follows the annotated string in the text, and the notes are listed at the end of the file after a blank line, one per line, as ［注N］string：note. Another editor reads the file as ordinary text.
- In the upper tier the annotated string carries a side line and a small number after it. Neither takes space in the line: both are drawn in the gap between columns, so adding a note never reflows the text. The markers themselves are not shown in なんクリ mode.
- In the lower tier each note starts under the column that holds its string, headed by the same number. A note that would overlap the one before it starts further left.

Decided here, each reversible:
- In 横組 and 縦組 the file is shown as it is, markers and notes block included. Entering なんクリ parses it into text and notes, and leaving なんクリ writes it back. When the document has no notes the text is the same in every mode and nothing is replaced. When it has notes, the switch replaces the sheet's text and so clears the undo history.
- A note is one paragraph. Enter in a note returns to the text at the note's string. Notes are set at 80 % of the text size in the same typeface.
- Numbers follow the order of the strings in the text and are renumbered as notes are added and removed.
- A pale rule separates the tiers. The lower tier scrolls with the upper one.
- The app's mode is `"yoko" | "tate" | "nankuri"`. The core still knows only `direction`.

**Notes are Markdown footnotes, from the user.** This overrides the ［注N］ storage in the paragraph above. In the text the marker after the annotated string is `[^N]`, as in `吾輩は猫[^1]である。`. The notes block at the end of the file is one line per note, `[^N]: string：note`, after one blank line, as in `[^1]: 猫：飼い主は苦沙弥先生。`. No other Markdown is interpreted: `#`, `**`, lists and the rest are literal characters in every mode. 横組 and 縦組 show the raw markers and the block.

**The app holds no formatting information other than notes, from the user.** No size, typeface, alignment or line pitch is kept for a range of the text, and none is to be added. The settings apply to the whole document.

**Typeface names in Japanese, from the user.** The typeface dropdowns show a font's Japanese name where it has one (ヒラギノ明朝 ProN), and the English name otherwise. A font entry has a drawing name and a label. Only the drawing name is stored. Families with a Japanese label come first in Japanese order, and the filter matches both names. This replaces the earlier decision to leave names in English.

**なんクリ in the desktop app, from the user.** The menu row that makes a note reads 注釈. The number is shown as `*N`, set horizontally, above the side line in the text and at the head of the note. A file with footnotes does not change the mode when it is opened: the mode the user chose decides how the file is shown. WebKit takes the selection out of the hidden textarea at a press that asks for a context menu, so the core puts it back as `contextmenu` starts down the tree (`packages/sheet/src/pointer.ts`); without that the menu never saw a selection in the desktop app. A sheet sized to its content (a note) cannot scroll and may place its IME anchor anywhere the window shows, so the candidate window keeps the same 1.5 pitches there.

**The hidden textarea's text takes almost no room.** It holds the whole document and does not scroll to its caret when the selection is set by script. WebKit opens the IME window where the caret is laid out inside it, so a sized text threw the window off by the stale scroll, to the top of the screen in a long document. Type of no size gives WebKit an empty rectangle and the window opens at the page's corner. The text is therefore 1px type on lines of no height, broken after every character in a 1px content box at the bottom left of the 1 em box (`packages/sheet/src/style.ts`). The user confirmed the window's place in the desktop app in 横組, 縦組 and in a note, and that 注釈 by right click and by ⌘J, the `*N` numbers, the 【string】 heads and the name 442 work there.

**A heat haze while text arrives by voice, from the user.** While the user dictates, the text and the notes waver like air over a hot road (`src/app/haze.ts`). The page is never told that an input is dictation, so it is inferred, two ways. Text that arrives with no key pressed within 250 ms before it counts as voiced. The user's dictation tool is driven by holding Option and pastes the text when the key is let go, so Alt or Fn held alone for 400 ms counts as well, and for 2.5 s after it is let go; any other key press ends it, which also covers chords. A paste by hand or the emoji palette can set it off. The haze is an SVG displacement filter whose noise changes slowly, 9 px at most, with a 0.6 s rise and fall, and it is off under `prefers-reduced-motion`. In WebKit a filter on the sheet's container leaves out the scrolled text, which is drawn in its own layer, so the stylesheet puts the filter on each paragraph and each note. The caret and the selection do not waver. The user settled the strength and the speed in the desktop app.

**The IME window opens to the left when the screen has no room to the right.** The OS moves a candidate window left when it would cross the screen's right edge, which put it back on the composing string for a column near that edge in full screen. With less than `IME_WINDOW_PX` (300) of screen to the right of the usual place, the anchor goes that width and half a pitch to the left of the caret. The anchor is placed again before each key from where the sheet is now, because a note's sheet is moved without a drawing. The user confirmed it for notes in the release build.

**A note's IME anchor takes no bound.** A note's sheet is moved by its host without a drawing of its own, so a bound measured at the last drawing goes stale and pushed the anchor back onto the caret. A sheet sized to its content places the anchor 1.5 pitches from the caret with no bound, and `#notes` clips its overflow so nothing can be scrolled to a textarea outside it. The user confirmed it in the release build.

**The app is named 442, from the user.** Asked "why 442?", the answer is "the number of notes in 『なんとなく、クリスタル』". That one line of origin is enough to explain what the app is for: plain text on one sheet, with notes beside it. The name shown to the user (product name, window title, app menu) is 442. The bundle identifier stays `dev.memo.sheet`, so settings and drafts kept in the WebView's storage survive the rename, and the crate, binary and package names stay `memo`.

**⌘J makes a note, from the user.** With a selection in なんクリ, Mod+J does what the 注釈 row does. 注釈を削除 has no shortcut, so a note is not deleted by a slip.

**No formatting information, from the user.** The app is not for making layouts. It holds no per-range or per-paragraph settings (size, typeface, alignment, line pitch): every setting applies to the whole sheet. The one thing a file holds besides its text is なんクリ's notes, written as Markdown footnotes (`[^N]` after the string, `[^N]: string：note` lines at the end). No other Markdown is interpreted. This replaces the `［注N］` spelling.

**A note is headed by its string in 【】, from the user.** In なんクリ's lower tier a note reads `【string】note`, as a printed annotated novel sets it: the head runs into the note in the same column and wraps with it, set heavier (weight 600, same typeface). `string` is the annotated string as the text reads now, so the head follows every edit of it. The head is display only. It is not part of the note: it cannot be edited, selected or deleted, the caret in an empty note sits after `】`, and the file still holds `[^N]: string：note`. A note whose string is gone has no head. The number `*N` stays above the note.

**The IME window keeps clear of the composing string, from the user.** The OS opens the candidate window under the hidden textarea and lets it run to the right. In vertical writing the textarea sits 1.5 column pitches to the right of the caret, so the window covers only written text. In horizontal writing it sits under the line, lower by the same blank (1.5 pitches less 1 em). The user tried one column to the left (still covered), one to the right, then chose 1.5 in the desktop app.

**The keyboard stays with the page across full screen.** tao makes its own view the window's first responder each time it changes the window's style mask, and simple full screen changes it on the way in and on the way out. After that no key reached the page until it was clicked, so Esc and the arrow keys did nothing. `src-tauri/src/fullscreen.rs` remembers the first responder before the change and gives it back on the main queue, behind the block tao queues when leaving. The user confirmed arrow keys and Esc right after Ctrl+Cmd+F, with no click.

**Esc leaves full screen, from the user.** In the desktop app, Esc with no menu, panel or prompt open and no composition in progress leaves full screen. An open menu or panel takes Esc first, as before. This replaces "Esc must not leave full screen in the desktop app".

**Full screen, from the user.** The app can fill the whole screen with nothing but the sheet. A row 全画面表示 sits in the context menu's last group, above 設定…, with ✓ while it is on, and the shortcut is Ctrl+Cmd+F on macOS and F11 elsewhere. The desktop app uses the window's native full screen. The browser build uses the Fullscreen API, where the browser's own Esc leaves full screen. It is one more member of the `Host` seam, and the app does not know which implementation it has.

**Tate-chu-yoko digits, from the user's review.** The position along the column after the baseline change is accepted. The two digits look apart. Measured on the real page at 40 px with Palatino: the second digit starts exactly one advance after the first (20.1 px each, 40.2 px for the pair), with no spacing added by the app or the engine. The space is inside the glyphs: the face's figures are tabular, so the narrow `1` carries wide side bearings. The fix sets the pair by ink, not by advance: each digit's ink extent plus a small fixed gap, with the pair centred on the column.

**Menu typeface, decided with the user.** The menus, the settings panel and the lists are set in the editor's current Japanese typeface, with the same fallback chain, and follow it live. This replaces "regular-weight Gothic" in the look described below.

**Japanese-Latin spacing, vertical Latin position and panel order, decided after the user's review.**

- 和欧間. JLREQ (日本語組版処理の要件) sets a quarter-em space (四分アキ) between kana or kanji and an adjacent Western letter or European numeral, allows it to shrink to an eighth (八分アキ) during line adjustment, and notes that some systems keep it fixed. stone has no such spacing. The core adds it: a setting 和欧間 with なし, 八分 and 四分, default 四分, fixed (not used for justification). No space next to Japanese punctuation or brackets, next to a space the user typed, or at the start or end of a line.
- The hook is between stone's `measureRuns` and `Layouter`: the gap is added to a run's advance before layout, so line breaking, justification, caret and selection all see it. In vertical writing an upright Japanese glyph always advances one em whatever its advance says (layout.ts:311-317), so there the gap has to sit on the rotated Latin run.
- Vertical Latin position. stone puts a rotated Latin glyph's baseline at the column's left edge plus the Latin font's own descent, so a face with a large descent (Palatino's ascent plus descent is 1.1 em) sits to the right of the column. Measured on the real page at 28 px: Japanese boxes span 816 to 844, Palatino's 816.3 to 847. The core sets the Latin descent it passes to stone so that the Latin baseline sits where the Japanese typeface's own Latin baseline sits, 0.12 em from the body's left edge, the same relation the two have in horizontal writing.
- Panel order after 行の文字数 and its checkbox: 組方向, 揃え, 書体, 欧文書体, 欧文の大きさ, 和欧間, 禁則, 約物の詰め.
- Tab inside the settings panel moves between the panel's controls and never leaves it.

**Tab, found by the user and decided here.** The Tab key inserts one tab character as one undo entry and keeps focus in the sheet. Shift+Tab does nothing there. A tab character is drawn as a blank 2 characters wide, from one constant shared by layout, caret, selection and hit testing. Tab stops that align columns are not possible with stone and are not emulated. Before this, Tab inserted nothing and a tab character in the text was about 6 px wide.

**Latin type, decided with the user from the prototype.** The Latin typeface is automatic by default and the user may pick one. 欧文書体 is a dropdown whose first option is 自動, followed by the installed families. With 自動 the box shows the paired family and 自動. The size policy below applies to a picked family as well. A Latin size number is not offered. This replaces "it cannot be changed" in the first bullet.

- The Latin typeface is chosen automatically for the Japanese typeface. Its class comes from the family name (Mincho and serif names, or Gothic, sans and round names). Among the installed candidates of that class, each is drawn at the height-matched size and its ink density measured, and the one closest to the density of the Japanese typeface's own Latin wins. A typeface of neither class keeps its own Latin. The settings panel shows the chosen name with 自動 and it cannot be changed.
- 欧文の大きさ is a pick between two policies. 高さをそろえる scales the Latin so that its capital and lowercase heights (the mean of the two ratios) equal those of the Japanese typeface's own Latin. 控えめ (the default) does the same and then reduces it by one tenth, which is about what stone's default of 0.95 for Helvetica Neue gives.
- Measured in headless Chrome on this Mac: Hiragino Mincho pairs with Palatino, Hiragino Sans with Helvetica Neue, Hiragino Maru Gothic with Arial, Toppan Bunkyu Gothic with Noto Sans.
- Known limits: the match looks only at class and density, round Gothic has no round Latin candidate, and the result depends on the fonts installed.

**行送り, decided with the user.** The setting is 行送り, not 行間: the distance from the start of one line to the start of the next, as a multiple of the type size. Default `1.90字`, range 1.20 to 3.00. In `Appearance` the field is `linePitch`, replacing `lineGap` everywhere in this document, and it is passed to stone's `lineHeightScale` directly.

**Selection menu and dropdown details, decided with the user.** With text selected, a right click shows only コピー, 貼り付け, 切り取り. With nothing selected it shows the full menu. A right click inside the selection keeps it. A right click outside it collapses the selection to the clicked position and shows the full menu, which needs an `offsetAt(x, y)` method on the handle. In the settings panel the whole row of a pick opens its list (name, box or ▾), every list row is clickable edge to edge, and the options in a list use the same small type as the setting names.

**Reset, decided with the user.** The settings panel ends with a right-aligned button, デフォルトにする, under a pale rule. A click returns every setting to its default in one step and persists it. Text, selection and undo history are untouched.

**Punctuation wording, decided with the user.** The setting is 約物の詰め and its options are 連続するときのみ (contextual, the default), なし (every mark full width) and すべて (every mark half width). The panel is 244 px wide at base size so the longest option fits.

**行の文字数 and which value wins, decided with the user.** 行の長さ is named 行の文字数. A checkbox under it, 行の文字数を優先, chooses what happens when the chosen characters per line do not fit the window. Off (the default): the chosen size is used as is and the line gets fewer characters. On: the line keeps its characters and the type shrinks, as in the next paragraph. `Appearance` gains `preferLineLength: boolean`. The panel shows the effective value with 自動 on whichever row was reduced.

**Line length wins over size, decided with the user.** When the chosen line length does not fit the window, the type shrinks so that the chosen number of characters fits, instead of the line losing characters. The effective size is fractional and never goes below 9 px, where the line shortens as before. The chosen size is kept and the settings panel shows the effective size with 自動. This replaces "a window narrower than the cap wins" in the line length paragraph below.

**Settings panel layout, decided with the user.** The settings open as a vertical panel, one row per setting, label on the left and control on the right, about as wide as the context menu. This replaces the horizontal strip, which was too wide, and it is also the keyboard view opened with Mod+K, so there is one settings view. The separate keyboard list and the Tab switch are dropped. In each row the name is small, tracked and pale (the ink mixed 72 % into white), and the value has the same pale tone at 12.5 px and weight 600, so the two are told apart by size and weight, not by colour. Every setting with options, including the two-option ones, is a dropdown whose face is a bordered box with a ▾, so it reads as something to choose from. The flip button is dropped. Continuous settings keep the number and hairline bar with no box.

**Menu structure, decided with the user.** The context menu's root, top to bottom: ファイル ›, コピー, 貼り付け, 切り取り, a rule, すべて選択, 検索…, 置換…, a rule, 設定…. Pointing at ファイル opens a second menu beside the first, level with that row: 新規, 開く…, 保存, 別名で保存…. Pointing at another root row closes it. 設定… is a click that replaces the menu with the settings strip. The file shortcuts keep working without the menu.

**Placement and names, decided with the user.** A right click opens the context menu alone. Its last row, 設定…, closes the menu and opens the settings strip where the menu was. The strip never appears on a plain right click. Mod+K opens the keyboard list. 大きさ is named 文字サイズ. This replaces "opens two pieces at the pointer" below.

**Units and scale, decided with the user.** Numbers in the strip and the list carry a unit, smaller and paler after the value: `px` for size, `字` for line gap and for line length. The whole surface is drawn at 105 % of the base sizes, which replaces the 120 % above.

**Colour, decided with the user from the prototype.** This overrides every `#1a1a1a` in this document. Ink is `#808080`, a mid grey chosen by the user for a softer page, and it is defined in exactly one place. Glyphs, caret, selection, menu text and controls all derive from it. The outer border of the menu, the strip and the dropdown lists is lighter than the ink: the ink mixed 45 % into white. Paper stays `#ffffff`. Text in every menu (context menu, ファイル menu, settings panel, dropdown lists, find panel) uses one tone, the ink mixed 72 % into white. Full ink remains on the sheet itself and on the bar fill and thumb. So three values derive from the one ink: ink, tone and edge.

**Command and settings surface, current decision.** This overrides the neo-brutalist panel, the wheel and the drill-down menu described below. The user tried each in the prototype and kept the layout while dropping the styling.

- One look for every floating element: white background, a 1 px ink border, no shadow, no rounded corners, regular-weight Gothic at about 12 px, hover as a faint grey fill, the chosen option marked with ✓. It is drawn at 120 % of those base sizes.
- A right click or Ctrl+click on the sheet opens two pieces at the pointer, in that one look. A vertical context menu holds the commands: 切り取り, コピー, 貼り付け, すべて選択, then 検索 and 置換, then 新規, 開く, 保存, 別名で保存, each with its shortcut in pale grey. A slim horizontal strip beside it holds the eight settings.
- In the strip, a continuous setting (大きさ, 行間, 行の長さ) shows its value as a number next to a hairline bar with a small thumb. Dragging anywhere in its cell, sideways or up and down, changes it, with Shift for fine control. A setting with two options (組方向, 禁則) is a button that flips. A setting with three or more (揃え, 書体, 約物) is a dropdown list, where pointing at a row previews it and a click commits.
- Values change continuously, the sheet is laid out again every frame, the shown value eases toward the target, and it settles on a round value on release.
- The direction setting is named 組方向. Switching it fades the sheet out and back in.
- Esc closes everything in one press and restores a value that was only being previewed.
- The keyboard list (Mod+K) stays as the second view of the same settings table, in the same look.
- The prototype is `asobi.html` in the session scratchpad. The app follows its behaviour, not its code.

**Settings surface, final look, decided with the user from the prototype.** This overrides the wheel in the paragraph below.

- A right click or Ctrl+click opens a small neo-brutalist panel at the pointer: monochrome only, white tiles with 2.5 px black borders and hard black offset shadows, heavy Gothic labels. One tile per setting, four per row, about 112 px wide.
- A continuous setting (size, line gap, line length) shows its current value as a large number over a bar with a square thumb. Dragging anywhere on the tile, sideways or up and down, changes it. Shift is fine control and the scroll wheel works. The held tile inverts to black and sinks by its shadow.
- A pick with four options or fewer (alignment, direction, kinsoku, punctuation) shows small square buttons, the chosen one black and pressed.
- A pick with more than four options (typeface, which lists the installed fonts) is a dropdown list in the same style: a bordered face with a ▼ that opens a scrolling list below the tile. Pointing at a row previews it on the sheet, a click commits, and leaving the list or closing it restores the committed choice.
- The sheet is laid out again every frame while a value changes, the shown value eases toward the target, and it settles on a round value on release.
- Esc closes the panel in one press from any state.
- The quiet white sheet and the loud panel are a deliberate contrast. The panel is never on screen while writing.
- The keyboard list (Mod+K, up and down for rows, left and right for values) stays as the second view of the same settings table, drawn in the same monochrome style.

**Settings surface, decided with the user from an interactive prototype.** This replaces the drill-down context menu for typography settings.

- One table of settings is the data. Each entry is either a continuous value (size, line gap, line length) or a pick from a few options (alignment, direction, typeface, kinsoku, punctuation). Two views derive from that table and nothing else lists the settings.
- The wheel is the pointer view. A right click or Ctrl+click opens a ring of the settings at the pointer, each showing its current value. Choosing a continuous setting turns the ring into a gauge with the value large in the centre, and moving the pointer up and down changes it. Choosing a pick replaces the ring with its options, and pointing at one previews it on the sheet. A click commits, Esc or the centre reverts.
- The list is the keyboard view, opened with Mod+K. Up and down choose a row, left and right change its value.
- Tab switches between the two views in place.
- Values change continuously while adjusting and the sheet is laid out again every frame. The shown value eases toward the target, and it settles on a round value when committed. No number is typed anywhere.
- The prototype is `scratchpad/asobi.html` in the session directory, built from `asobi.entry.js`. It is throwaway, and the app's implementation follows its behaviour, not its code.
- Operations (open, save, find, replace and the clipboard commands) still come from the one command tree. Where they sit in the wheel is not decided yet.

**Look, decided with the user from a rendered sample.** These override the palette and grid descriptions above.

- The sheet fills the window. No desk colour, no shadow, no border.
- One colour scheme: pure white paper (`#ffffff`) and ink (`#1a1a1a`). No tones, no dark mode.
- Default type is Mincho (the Hiragino Mincho chain, falling back to Noto Serif CJK JP and the system serif), 18 px, line gap 0.9 em on plain paper. Plain paper wraps at 40 characters at most.
- Genkō rules are green (`#5b8c6b`), thin, and nothing else is offered. The default line gap on genkō paper is 0.5 em. Latin and digits use the same 0.82 glyph scale as Japanese on genkō paper. In vertical genkō a digit stands upright in its own cell (`allowsTateChuYoko: true`; with one token per grapheme two digits never pair).
- The command surface is a context menu. Ctrl+click or a right click on the sheet opens it at the pointer, and Mod+K opens it next to the caret. It is the same drill-down list drawn from the one command tree: choosing a branch replaces the list in place, typing filters, Esc goes up one level and then closes. The browser's own context menu is suppressed on the sheet. The menu carries 切り取り, コピー and 貼り付け, since the native menu that had them is gone.
- The menu is paper white with a hairline border, no icons, and the current row marked by an ink rule on its left.

**The handle contract** is `packages/sheet/src/handle.ts`. It replaces the `SheetHandle` block in `sketch.ts`: `edit()` returns a boolean, `undo()`, `redo()`, `appearance()` are added, and `info()` reports `canUndo`, `canRedo` and `composing`.

**Build order and output, from the user.** The web build comes first and must run as a standalone `index.html`. Tauri wraps that same build afterwards. So `pnpm build` produces `dist/index.html` with its script and styles inlined into the one file, and the file works when opened directly from disk (`file://`), where browsers refuse separate ES module files. No dev server is needed to use the app. Everything that needs Tauri sits behind `Host`, and the browser `Host` is the default, so the single file is complete without it. `src-tauri` sets `frontendDist` to `../dist` and adds nothing to the web code except the Tauri `Host`.

**Defaults chosen without asking, each reversible.** Palette hotkey Mod+K. Ctrl+A and Ctrl+E go to the visual line or column. One Latin letter per cell on genkō paper, centred. Select-all on Linux is Ctrl+Shift+A and a palette row. Files are UTF-8 with a Shift_JIS read fallback.

## Tradeoffs accepted

- We accept depending on the deprecated `execCommand("insertText")` in exchange for native undo with OS-correct grouping and zero undo code.
- We accept a single underline for the whole composition (no active-clause highlight) in exchange for native IME in every engine.
- We accept splitting the whole value on `"\n"` on every input (O(n), about 1 ms per 200k characters) in exchange for having no incremental index that can drift.
- We accept estimated scroll extents for large files and a full relayout on every appearance change, including toggling back, in exchange for a constant open time and one cache-invalidation rule.
- On genkō paper, we accept one Latin letter per cell (not two) and blank cells from 追い出し in exchange for exact cell alignment with no engine changes. Two letters per cell would need half-cell advances, and an odd-length word would shift everything after it by half a cell.
- We accept that genkō cells shrink below the chosen size in small windows in exchange for keeping the 20-character format.
- We accept a minimal native Edit menu on macOS, in the OS bar and never in the sheet, in exchange for a working clipboard and undo in WKWebView.
- We accept saving Shift_JIS input back as UTF-8 in exchange for not shipping an encoder.
- We accept a two-package workspace from the first commit in exchange for a core boundary that the build enforces.

## Alternatives considered

- **Own document model + `beforeinput`/EditContext on a contenteditable sink.** EditContext is Chromium-only. On WebKit we would be reconciling uncancelable composition after the fact, and we would also need our own undo, clipboard and selection model. The interface would be no smaller, and the hidden complexity is the most bug-prone kind.
- **CodeMirror-style sink textarea holding only the selection, plus our own rope and undo.** It splits text ownership between our model and the browser's composition, so the two must be merged every keystroke. That is right for a collaborative code editor and too much for one sheet of paper.
- **contenteditable (ProseMirror is excluded) with stone only for preview.** The editing screen would not be typeset, which removes the product's reason to exist.
- **Genkō alignment via `letterSpacing` for the cell pitch.** It drifts at 「……」「——」, because stone does not add spacing between inseparable pairs.
- **The native Tauri menu as the command surface.** It is a second registry next to the palette, and on Linux it draws chrome inside the window.

## Implementation reconciliation

Recorded when the app was moved onto the real core.

- `TypeChoice` carries `fallback: "serif" | "sans-serif"` next to the family name. The core still receives family names only and appends the chain for the class: stone's Gothic chain for sans-serif, and `"Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", YuMincho, serif` for serif. The app's default type is `{ japanese: "Hiragino Mincho ProN", fallback: "serif" }`.
- `GAP_STEPS` calls 0.9 em standard, matching the default line gap.
- The handle has `caretRect()`, the drawn caret in viewport coordinates. The menu opens below it on Mod+K and Mod+F.
- The core exports `isSheetKey(stroke, platform)`. The app registers a chord only when the sheet does not act on it, so off macOS 新規 has no shortcut, because Ctrl+N is the sheet's next-line key.
- The app cancels the mousedown of a right click or Ctrl+click on the sheet, so focus never leaves the textarea for the menu's press. Without this, a right click during a composition committed it and left focus on the body.

Recorded when the command and settings surface replaced the drill-down menu.

- `Appearance` is `{ direction, type, size, linePitch, align, kinsoku, punctuation, maxInlineEm, maxColumnEm, preferLineLength }`. `linePitch` is 行送り in em and is stone's `lineHeightScale` as is. `preferLineLength` (off by default) lets a capped line keep its characters in a narrow window by setting the type smaller, down to 9 px. `info()` reports the effective size, the characters per line and which of the two was reduced.
- The ink is one custom property, `--memo-ink`, read by the core with `DEFAULT_INK` as the only literal. The app derives `--tone` and `--edge` from it. A test fails on any other colour literal.
- A change of appearance lays out only the paragraphs in the window and the caret's. The others keep their earlier layout as a stand-in for their line count until a background pass in 8 ms slices, started once the key has held for 120 ms, replaces them. The window stays on the paragraph it showed.
- One settings table (`src/app/settings-table.ts`) drives the panel, the keyboard and validation. The panel is also the keyboard view, so there is no separate list.
- The context menu's rows are a function of the editor state (`contextMenu`). A right click or Ctrl+click inside the selection, ends included, keeps it and shows the clipboard rows. Anywhere else it puts the caret where a primary click would and shows the full menu. The handle's `offsetAt(x, y)` gives that position through the pointer's own hit testing. The app decides what the press means, and nothing happens during a composition.
- The ファイル menu opens beside the root on hover. A safe triangle from the pointer's last position on ファイル to the submenu's near edge keeps it open while the pointer crosses other rows on the way, with a 350 ms limit.
- `GAP_STEPS` and the numeric prompts are deleted: only the drill-down menu used them.

Recorded when automatic Latin pairing reached the app.

- `TypeChoice.latin` is `{ kind: "auto" }` (the default) or `{ kind: "family", family }`, and `Appearance` gains `latinSizing: "modest" | "match"` (default `"modest"`). Neither the paired family nor the scale is persisted.
- The pairing lives in the core, in `latin.ts`, so another app that mounts the sheet gets it without this app. It measures through `FaceProbe` (installed, glyph heights, ink density). `canvas-probe.ts` implements it on a 2D canvas, and the tests use a fake, so `resolveLayout` stays pure and runs in node. `resolveLayout` takes the pairing as an argument.
- The editor caches pairings per type (Japanese family, fallback class, Latin choice). A change of font epoch, which `loadingdone` causes, drops the cache, so a pairing measured before a face loaded is not kept. Typing and dragging a number hit the cache. Measured in headless Chrome on this Mac: one pairing takes about 2 ms.
- The Latin chain is the paired or chosen family, then the Japanese family, then the class fallback. The scale is stone's `fonts.latin.scale`, so the caret, the selection and hit testing follow the drawn glyphs. `info().latin` reports the family (null for the Japanese typeface's own Latin), the scale and the source: `auto`, `chosen`, or `missing` when a chosen family is not installed and the pairing stands in.
- Under 控えめ the Japanese typeface's own Latin is also set at 0.9, as in the prototype. A null Japanese family keeps its own Latin, since there is no name to classify.
- The 欧文書体 box shows the face the sheet is laying out, which follows a preview while a list is pointed at. 自動（代替） marks a missing chosen family, and the box's tooltip names it.
- Measured pairings: Hiragino Mincho, Toppan Bunkyu Mincho and YuMincho with Palatino; Hiragino Sans with Helvetica Neue; Hiragino Kaku Gothic ProN, YuGothic and Toppan Bunkyu Gothic with Noto Sans; Hiragino Maru Gothic and Osaka with Arial; Tsukushi A Round Gothic with Avenir Next; Klee keeps its own Latin.

Recorded when Tab was fixed.

- Tab inserts one tab character through the typing path, replacing a selection. Shift+Tab is kept from the browser and does nothing. During a composition both belong to the IME. In the menu and the panel Tab keeps the browser's meaning. The panel's controls are not tabbable, so Tab from the font filter moves focus to the sheet's textarea while the panel stays open.
- A tab is a blank `TAB_EM` (2) em of the effective size long in both directions. The measurer handed to stone supplies the width, so layout, caret, selection and hit testing agree. stone has no tab stops, so tabs do not align columns. A tab that fits at a line end collapses to nothing under justification, as a trailing space does. One that does not fit starts the next line and keeps its 2 em.

Recorded when tate-chu-yoko was set by ink.

- `FaceProbe.figures` measures the ink of the ten numerals (`actualBoundingBoxLeft` and `Right`) in the Latin chain the sheet draws with. The result rides on `LatinPairing.figures`, so it shares the pairing's cache and is dropped with it on a font epoch change. It reaches `typeset()` through `LayoutKey.figures`, and the layout hash changes with it.
- `typeset()` rewrites each tate-chu-yoko digit's advance between `measureRuns` and `Layouter`: a digit advances to the next digit's ink less `FIGURE_GAP_EM` (0.04 em of the Latin size), and the last digit advances its ink's right edge plus the first digit's left bearing. stone draws each digit at the start of its advance and centres the advances in the column (layout.ts `applyTateChuYokoTbRl`), so the inks land 0.04 em apart and centred. No position is moved after layout.
- The proper home is stone's `applyTateChuYokoTbRl`, which centres by advances. Until stone measures ink, the app does it through the advances.
- Measured in headless Chrome at 40 px: Palatino's `11` went from an ink gap of 5.6 px to 1.5 px, and the blanks either side of each pair now agree within 0.13 px.

Recorded when モード and なんクリ were built.

- The app's `Appearance` is the sheet's with `mode: "yoko" | "tate" | "nankuri"` in place of `direction`. `MODE_SPECS` in `src/app/mode.ts` says what each mode asks of the layout: the direction, one tier or two with the text's share of the height, and whether notes are shown. Nothing else branches on a mode's name. The stored setting is `mode`. A stored `direction` from before is read as 横組 or 縦組.
- Pointing at a モード option previews 横組 and 縦組 from each other. A preview never enters or leaves なんクリ, because that switch can replace the text and its undo history. A click does.
- The file format is in `src/app/annotated.ts`. The notes block is the longest run of note lines that ends the file, and it counts only after a blank line and a body. A note line is `[^N]: string：note`, with one space after the footnote's colon. A note is recognised when its number heads exactly one line of the block and `[^N]` occurs exactly once in the body. Everything else stays in the text: a marker with no line, a line with no marker, a number used twice, a block that is not at the end, a file that is only a block. One newline after the block is dropped.
- In a note line the string ends at the first `：` that no backslash precedes. In the string `\\`, `\：` and `\n` stand for a backslash, a fullwidth colon and a newline, so a string that holds a colon or spans a paragraph break still fits one line. The note is taken as written.
- The writer numbers notes in the order of their strings and passes over any number the text itself spells as `[^N]`, so that text is never taken for a note's marker. The number shown in なんクリ is always the note's place in reading order.
- An anchor moves through an edit by `mapSpan`. Text typed at either edge of a string stays outside it, text typed inside joins it, and a deletion takes what it covers. An anchor whose string is gone is empty and stays after text typed at its place.
- A deletion loses where an anchor was. The core reports each change with the undo entry it belongs to (`onEdit`), and the app keeps the anchors as they stood before each entry and puts them back when the entry is undone, and likewise for redo.
- While なんクリ is on, the text's sheet and the app's `notes` are the document, and the file's text is written from them. In the other modes the sheet's text is the file's text. Entering なんクリ parses and leaving it writes. With no notes nothing is replaced and the undo history survives.
- Each note is its own core sheet, mounted with `fit: "content"` and `paragraphs: "one"`. One sheet for the whole tier would need the core to place paragraphs at offsets a host chooses, to draw a number it does not edit, and to keep one undo history for all notes. A sheet per note needs none of that. A note is mounted only while it is within 240 px of the window or has the caret. A note that leaves the view loses its own undo history.
- A note's first column is centred under the column that holds the end of its string. A note in the way of the one before it starts further left, 1.5 em of the note size from it. A note never passes the left end of the text, where it could not be scrolled into view: the notes of the last columns start further right instead. A note that is not mounted is sized by its character count, and by its own layout once mounted.
- The core gained: `setMarks` (a hairline beside a range and a label after it, in the gap between lines), `rangeRects`, `onPaint`, `onEdit`, `scrollBy`, `info().blockExtent` and `info().margin`, and the mount options `fit` and `paragraphs`. A sheet that is not focused and not suspended draws no caret. A sync that finds nothing changed since the last drawing draws nothing.
- Commands act on the editor that has the caret, the text's sheet or a note's (`AppContext.sheet`). Find and replace started from a note search that note.
- In vertical writing the hidden textarea sits one column to the left of the caret, so the IME's candidate window opens beside the column being typed and not over it. It never goes left of the visible part of the sheet.
- A note's head is the core's lead (`setLead`, mount option `lead`): text the layout sets in front of the first paragraph, optionally in its own weight through stone's `applyFontStyleSpans`, outside `text()`. Its runs all map to offset 0, so every offset lands at or after the lead, and hit testing and line-start motions clamp to its end. Nothing else in the core changed: the sink, undo, selection and composition never see it. Keeping the head as text in the note's sheet was rejected: undo, select all, Backspace at the boundary and an IME at offset 0 would each need a guard, and the note's text would no longer be the note.

## Open questions and risks

- Can a 1em `wrap=off` textarea at the caret keep the IME candidate window next to our caret in WKWebView and WebKitGTK (IBus, Fcitx)? In particular, does a `vertical-rl` textarea make the OS lay the window out for vertical text? I could not verify this by reading.
- Does `centerGlyphsInCells` (moving `run.position` after layout) compose with the engine's `"emulated"` WebKit vertical-form transforms, which shift punctuation such as 、。 relative to the origin? Does 、 still land in the cell's upper-right corner?
- Is per-paragraph relayout fast enough while typing in a 2,000+ character paragraph? Intl.Segmenter word and grapheme segmentation run on the whole paragraph each time. This is unmeasured.
- Does `execCommand("insertText")` over a 1 MB replace-all stay responsive in WebKit, and is it one undo step there?
- Does document `selectionchange` fire for textarea selection in WebKitGTK?
- On Linux, select-all lives only in the palette, because Ctrl+A is line start. Is that acceptable?
- Should Ctrl+A/E go to the start/end of the visual line or column (proposed) or of the paragraph, and should a second press continue to the paragraph boundary?
- On genkō paper, should Latin be one letter per cell (proposed), or should the user be told to type full-width?
- Is Mod+K right for the palette, and Mod+Shift+V for the direction toggle? On macOS, Ctrl+K stays Cocoa's kill-line in the textarea.
- Does `preventDefault` on Mod+= / Mod+- stop page zoom in Safari (the browser build)?
- Does Tauri 2 add any default menu on macOS that would duplicate ours, and is `__TAURI_INTERNALS__` stable across 2.x?
- Does fontdb's system scan of a large Linux font set finish in under about 500 ms the first time the 書体 level opens?

## Next implementation step

Scaffold the workspace with `packages/sheet` and its exports map, then build `paper.ts`, `layout-store.ts` and `geometry.ts` against `FixedMeasurer`. The tests cover offset↔run round-trips, caret rects at soft wraps in both directions, linePrev/lineNext with a goal column, and genkō frames equal to cells.
