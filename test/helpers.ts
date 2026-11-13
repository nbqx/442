import { range } from "@memo/sheet";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/app/appearance";
import type { AppContext } from "../src/app/command-types";
import type { DocumentSession } from "../src/app/document";
import { loadSettings, settingsStore, type SettingsStorage } from "../src/app/settings";
import type { SheetHandle } from "@memo/sheet";
import type { FullscreenControl, Host } from "../src/host/types";

export interface StubSheet extends SheetHandle {
  readonly edits: { start: number; end: number; replacement: string }[];
  readonly appearanceCalls: Appearance[];
}

export function stubSheet(initialText = ""): StubSheet {
  let text = initialText;
  let appearance = DEFAULT_APPEARANCE;
  const edits: StubSheet["edits"] = [];
  const appearanceCalls: Appearance[] = [];
  return {
    edits,
    appearanceCalls,
    text: () => text,
    setText: (t) => void (text = t),
    edit(r, replacement) {
      edits.push({ start: r.start, end: r.end, replacement });
      text = text.slice(0, r.start) + replacement + text.slice(r.end);
      return true;
    },
    select: () => undefined,
    selection: () => ({ anchor: range(0, 0).start, head: range(0, 0).start, affinity: "downstream" }),
    caretRect: () => ({ x: 0, y: 0, width: 1, height: 18 }),
    offsetAt: () => range(0, 0).start,
    setHighlights: () => undefined,
    appearance: () => appearance,
    setAppearance(a) {
      appearance = a;
      appearanceCalls.push(a);
    },
    undo: () => false,
    redo: () => false,
    suspend: () => ({ start: range(0, 0).start, end: range(0, 0).end, resume: () => undefined }),
    info: () => ({ canUndo: false, canRedo: false, composing: false, effectiveSize: appearance.size, charsPerLine: 40, reduced: { size: false, chars: false }, latin: { family: null, scale: 0.9, source: "auto" } }),
    onChange: () => () => undefined,
    focus: () => undefined,
    destroy: () => undefined,
  };
}

export function memoryStorage(): SettingsStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

export function stubFullscreen(initial = false): FullscreenControl & { readonly calls: boolean[]; report(on: boolean): void } {
  let on = initial;
  const listeners = new Set<(on: boolean) => void>();
  const calls: boolean[] = [];
  return {
    calls,
    isOn: () => on,
    set: async (next) => void calls.push(next),
    onChange: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    report(next) {
      on = next;
      for (const listener of listeners) listener(next);
    },
  };
}

export function stubApp(host: Partial<Host> = {}): { app: AppContext; sheet: StubSheet; storage: ReturnType<typeof memoryStorage> } {
  const sheet = stubSheet();
  const storage = memoryStorage();
  const settings = settingsStore(loadSettings(storage), sheet, storage);
  const doc: DocumentSession = {
    newDoc: () => undefined,
    open: async () => undefined,
    save: async () => undefined,
    saveAs: async () => undefined,
    isDirty: () => false,
    adoptUnsaved: () => undefined,
    title: () => "",
  };
  const fullHost: Host = {
    kind: "browser",
    files: { open: async () => null, save: async () => null, saveAs: async () => null },
    fonts: { list: async () => ({ families: [], source: "system" }), has: () => false, labelOf: (family) => family },
    fullscreen: stubFullscreen(),
    ...host,
  };
  return { app: { sheet, host: fullHost, settings, doc, ui: { openSettings: () => undefined } }, sheet, storage };
}
