import "./style.css";
import { COMMANDS } from "./app/commands";
import type { AppContext } from "./app/command-types";
import { createDocumentSession } from "./app/document";
import { createMenu } from "./app/menu";
import type { Point } from "./app/menu-state";
import { loadSettings, settingsStore, type SettingsStorage } from "./app/settings";
import type { Sheet } from "./app/sheet";
import { deriveShortcuts, installShortcuts } from "./app/shortcuts";
import { mountCore } from "./dev/core-adapter";
import { mountFake } from "./dev/fake-sheet";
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

const reportError = (e: unknown): void => console.error(e);

const container = document.getElementById("sheet");
if (container === null) throw new Error("#sheet is missing");

const storage = safeStorage();
const initial = loadSettings(storage);
const mountOptions = { text: "", appearance: initial.appearance };
const sheet: Sheet = new URLSearchParams(location.search).has("fake") ? mountFake(container, mountOptions) : mountCore(container, mountOptions);

const host = createHost();
const settings = settingsStore(initial, sheet, storage);
const drafts = createDraftKeeper();
const isMac = /Mac/.test(navigator.platform);

const refreshState = (): void => {
  document.title = doc.title();
  drafts.schedule(doc.isDirty() ? sheet.text() : null);
};
const doc = createDocumentSession(sheet, host, refreshState);

const menuRef: { current: ReturnType<typeof createMenu> | null } = { current: null };
const app: AppContext = {
  sheet,
  host,
  settings,
  doc,
  ui: { openMenu: (node) => menuRef.current?.open(node ?? COMMANDS) },
};
const menu = createMenu({ parent: document.body, app, root: COMMANDS, isMac, onError: reportError });
menuRef.current = menu;

installShortcuts(
  window,
  deriveShortcuts(COMMANDS),
  {
    isMac,
    composing: () => sheet.info().composing,
    menuOpenAt: (node) => menu.isOpenAt(node),
    closeMenu: () => menu.close(),
    openMenu: (node) => menu.open(node),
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
