import { DEFAULT_INK, INK_PROPERTY, mount, type SheetHandle } from "@memo/sheet";
import "./style.css";
import { COMMANDS } from "./app/commands";
import type { AppContext } from "./app/command-types";
import { createDocumentSession } from "./app/document";
import { createMenu } from "./app/menu";
import type { Point } from "./app/menu-state";
import { loadSettings, settingsStore, type SettingsStorage } from "./app/settings";
import { deriveShortcuts, installShortcuts } from "./app/shortcuts";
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
const settings = settingsStore(initial, sheet, storage);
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

const shortcuts = deriveShortcuts(COMMANDS, isMac);
const menuRef: { current: ReturnType<typeof createMenu> | null } = { current: null };
const app: AppContext = {
  sheet,
  host,
  settings,
  doc,
  ui: { openMenu: (node) => menuRef.current?.open(node ?? COMMANDS, nearCaret()) },
};
const menu = createMenu({ parent: document.body, app, root: COMMANDS, isMac, shortcuts, onError: reportError });
menuRef.current = menu;

installShortcuts(
  window,
  shortcuts,
  {
    isMac,
    composing: () => sheet.info().composing,
    menuOpenAt: (node) => menu.isOpenAt(node),
    closeMenu: () => menu.close(),
    openMenu: (node) => menu.open(node, nearCaret()),
  },
  app,
  reportError,
);

const openAt = (at: Point): void => {
  if (!sheet.info().composing) menu.open(COMMANDS, at);
};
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
