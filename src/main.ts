import { DEFAULT_INK, INK_PROPERTY, mount, type SheetHandle } from "@memo/sheet";
import "./style.css";
import { COMMANDS, SETTINGS_COMMAND, contextMenu } from "./app/commands";
import type { AppContext } from "./app/command-types";
import { installEscapeFullscreen } from "./app/escape-fullscreen";
import { installHaze } from "./app/haze";
import { sheetAppearance } from "./app/appearance";
import { createDocumentSession } from "./app/document";
import { typesetMenus } from "./app/menu-type";
import { fadingMode } from "./app/mode-fade";
import { loadSettings, settingsStore, type SettingsStorage } from "./app/settings";
import { BROWSER_RESERVED_CHORDS, deriveShortcuts, installShortcuts } from "./app/shortcuts";
import type { Point } from "./app/surface/dom";
import { createSurface, type SurfaceControl } from "./app/surface/surface";
import { createWorkspace, type Inspection } from "./app/workspace";
import { createDraftKeeper, restoreDraft } from "./draft/draft";
import { createHost } from "./host";

function safeStorage(): SettingsStorage {
  try {
    const probe = window.localStorage;
    probe.getItem("memo.probe");
    return probe;
  } catch {
    const mem = new Map<string, string>();
    return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) };
  }
}

declare global {
  interface Window {
    /** Set only when the page is opened with ?verify, for scripts/verify-browser.mjs. */
    __memoSheet?: SheetHandle;
    /** Set with __memoSheet: the mode, the notes in reading order and the note being edited. */
    __memoNotes?: () => Inspection;
    /** Set with __memoSheet: the file's text as it would be saved, and a way to open a text as an unsaved document. */
    __memoFile?: { text(): string; open(text: string): void };
  }
}

const reportError = (e: unknown): void => console.error(e);

const container = document.getElementById("sheet");
if (container === null) throw new Error("#sheet is missing");

document.documentElement.style.setProperty(INK_PROPERTY, DEFAULT_INK);

const storage = safeStorage();
const initial = loadSettings(storage);
const notesTier = document.getElementById("notes");
if (notesTier === null) throw new Error("#notes is missing");
const sheet = mount(container, { text: "", appearance: sheetAppearance(initial.appearance) });
const workspace = createWorkspace({ body: sheet, textEl: container, notesEl: notesTier, appearance: initial.appearance });
if (new URLSearchParams(location.search).has("verify")) {
  window.__memoSheet = sheet;
  window.__memoNotes = () => workspace.inspect();
  window.__memoFile = { text: () => workspace.text(), open: (text) => doc.adoptUnsaved(text) };
}

const host = createHost();
const settings = settingsStore(initial, fadingMode(typesetMenus(workspace, document.documentElement.style), [container, notesTier]), storage);
const drafts = createDraftKeeper();
const isMac = /Mac/.test(navigator.platform);

const refreshState = (): void => {
  document.title = doc.title();
  drafts.schedule(doc.isDirty() ? workspace.text() : null);
};
const doc = createDocumentSession(workspace, host, refreshState);

const CARET_GAP = 4;
const nearCaret = (): Point => {
  const caret = workspace.active.caretRect();
  return { x: caret.x, y: caret.y + caret.height + CARET_GAP };
};

const shortcuts = deriveShortcuts(COMMANDS, isMac, __MEMO_TAURI__ ? [] : BROWSER_RESERVED_CHORDS);
const surfaceRef: { current: SurfaceControl | null } = { current: null };
const app: AppContext = { sheet: workspace.active, notes: workspace.notes, host, settings, doc, ui: { openSettings: () => surfaceRef.current?.openSettings() } };
const surface = createSurface({
  parent: document.body,
  app,
  root: COMMANDS,
  contextMenu,
  settingsCommand: SETTINGS_COMMAND,
  isMac,
  shortcuts,
  nearCaret,
  onError: reportError,
});
surfaceRef.current = surface;

installShortcuts(window, shortcuts, { isMac, composing: () => workspace.active.info().composing, invoke: (node) => surface.invoke(node) });
installEscapeFullscreen(window, { fullscreen: host.fullscreen, composing: () => workspace.active.info().composing, surfaceOpen: () => surface.state() !== "closed" });

/** A press that asks for the menu first gives the caret to the editor it landed in, so the menu is about that editor. */
const openAt = (at: Point, pressed: EventTarget | null): void => {
  if (workspace.activate(pressed)) surface.openMenu(at);
};
for (const tier of [container, notesTier]) {
  tier.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
      openAt({ x: e.clientX, y: e.clientY }, e.target);
    },
    { capture: true },
  );
  // The press that asks for the menu must not move focus off the sheet: during a composition the menu
  // stays shut, and a blur would commit the composition and leave the keyboard nowhere.
  tier.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0 || e.ctrlKey) e.preventDefault();
    },
    { capture: true },
  );
  tier.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button === 0 && e.ctrlKey && !isMac) {
        e.preventDefault();
        e.stopPropagation();
        openAt({ x: e.clientX, y: e.clientY }, e.target);
      }
    },
    { capture: true },
  );
}

installHaze(window);

let touched = false;
workspace.onChange(() => {
  touched = true;
  refreshState();
});
document.title = doc.title();
sheet.focus();

void restoreDraft().then((draft) => {
  if (draft !== null && !touched && workspace.text() === "") doc.adoptUnsaved(draft.text);
});

if (__MEMO_TAURI__) void import("./host/selftest").then((t) => t.runSelfTestIfAsked(sheet, container));
