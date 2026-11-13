import { DEFAULT_INK, INK_PROPERTY, mount, type SheetHandle } from "@memo/sheet";
import "./style.css";
import { COMMANDS, SETTINGS_COMMAND, contextMenu } from "./app/commands";
import type { AppContext } from "./app/command-types";
import { fadingDirection } from "./app/direction-fade";
import { installEscapeFullscreen } from "./app/escape-fullscreen";
import { createDocumentSession } from "./app/document";
import { typesetMenus } from "./app/menu-type";
import { loadSettings, settingsStore, type SettingsStorage } from "./app/settings";
import { BROWSER_RESERVED_CHORDS, deriveShortcuts, installShortcuts } from "./app/shortcuts";
import type { Point } from "./app/surface/dom";
import { createSurface, type SurfaceControl } from "./app/surface/surface";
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
  }
}

const reportError = (e: unknown): void => console.error(e);

const container = document.getElementById("sheet");
if (container === null) throw new Error("#sheet is missing");

document.documentElement.style.setProperty(INK_PROPERTY, DEFAULT_INK);

const storage = safeStorage();
const initial = loadSettings(storage);
const sheet = mount(container, { text: "", appearance: initial.appearance });
if (new URLSearchParams(location.search).has("verify")) window.__memoSheet = sheet;

const host = createHost();
const settings = settingsStore(initial, fadingDirection(typesetMenus(sheet, document.documentElement.style), container), storage);
const drafts = createDraftKeeper();
const isMac = /Mac/.test(navigator.platform);

const refreshState = (): void => {
  document.title = doc.title();
  drafts.schedule(doc.isDirty() ? sheet.text() : null);
};
const doc = createDocumentSession(sheet, host, refreshState);

const CARET_GAP = 4;
const nearCaret = (): Point => {
  const caret = sheet.caretRect();
  return { x: caret.x, y: caret.y + caret.height + CARET_GAP };
};

const shortcuts = deriveShortcuts(COMMANDS, isMac, __MEMO_TAURI__ ? [] : BROWSER_RESERVED_CHORDS);
const surfaceRef: { current: SurfaceControl | null } = { current: null };
const app: AppContext = { sheet, host, settings, doc, ui: { openSettings: () => surfaceRef.current?.openSettings() } };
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

installShortcuts(window, shortcuts, { isMac, composing: () => sheet.info().composing, invoke: (node) => surface.invoke(node) });
installEscapeFullscreen(window, { fullscreen: host.fullscreen, composing: () => sheet.info().composing, surfaceOpen: () => surface.state() !== "closed" });

const openAt = (at: Point): void => surface.openMenu(at);
container.addEventListener(
  "contextmenu",
  (e) => {
    e.preventDefault();
    openAt({ x: e.clientX, y: e.clientY });
  },
  { capture: true },
);
// The press that asks for the menu must not move focus off the sheet: during a composition the menu
// stays shut, and a blur would commit the composition and leave the keyboard nowhere.
container.addEventListener(
  "mousedown",
  (e) => {
    if (e.button !== 0 || e.ctrlKey) e.preventDefault();
  },
  { capture: true },
);
container.addEventListener(
  "pointerdown",
  (e) => {
    if (e.button === 0 && e.ctrlKey && !isMac) {
      e.preventDefault();
      e.stopPropagation();
      openAt({ x: e.clientX, y: e.clientY });
    }
  },
  { capture: true },
);

let touched = false;
sheet.onChange((c) => {
  if (c.text) {
    touched = true;
    refreshState();
  }
});
document.title = doc.title();
sheet.focus();

void restoreDraft().then((draft) => {
  if (draft !== null && !touched && sheet.text() === "") doc.adoptUnsaved(draft.text);
});

if (__MEMO_TAURI__) void import("./host/selftest").then((t) => t.runSelfTestIfAsked(sheet, container));
