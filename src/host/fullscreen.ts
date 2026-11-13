import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { FullscreenControl } from "./types";

type Listener = (on: boolean) => void;

/** The part of Document that full screen needs. */
export interface FullscreenDocument {
  readonly fullscreenElement: object | null;
  readonly documentElement: { requestFullscreen(): Promise<void> };
  exitFullscreen(): Promise<void>;
  addEventListener(type: "fullscreenchange", listener: () => void): void;
  removeEventListener(type: "fullscreenchange", listener: () => void): void;
}

export function createBrowserFullscreen(doc: FullscreenDocument = document): FullscreenControl {
  return {
    isOn: () => doc.fullscreenElement !== null,
    async set(on) {
      try {
        if (on) await doc.documentElement.requestFullscreen();
        else if (doc.fullscreenElement !== null) await doc.exitFullscreen();
      } catch {
        // The browser refused, or has no Fullscreen API: the row does nothing.
      }
    },
    onChange(listener) {
      const forward = (): void => listener(doc.fullscreenElement !== null);
      doc.addEventListener("fullscreenchange", forward);
      return () => doc.removeEventListener("fullscreenchange", forward);
    },
  };
}

/** The shell's full screen: its commands and the event it sends whenever the state changes. */
export interface FullscreenShell {
  isOn(): Promise<boolean>;
  set(on: boolean): Promise<boolean>;
  onChange(handler: (on: boolean) => void): Promise<() => void>;
}

function parseState(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  throw new Error(`unexpected full screen state from the shell: ${JSON.stringify(value)}`);
}

export const FULLSCREEN_CHANGED = "fullscreen-changed";

export const tauriFullscreenShell: FullscreenShell = {
  isOn: async () => parseState(await invoke("is_sheet_fullscreen")),
  set: async (on) => parseState(await invoke("set_sheet_fullscreen", { on })),
  onChange: (handler) => listen(FULLSCREEN_CHANGED, (event) => handler(parseState(event.payload))),
};

/** The shell owns the state and announces every change, so every control in the page agrees. */
export function createTauriFullscreen(shell: FullscreenShell = tauriFullscreenShell): FullscreenControl {
  let on = false;
  const listeners = new Set<Listener>();
  const take = (now: boolean): void => {
    if (now === on) return;
    on = now;
    for (const listener of [...listeners]) listener(on);
  };
  void shell.onChange(take).catch(() => undefined);
  void shell.isOn().then(take, () => undefined);
  return {
    isOn: () => on,
    async set(next) {
      try {
        take(await shell.set(next));
      } catch {
        // The shell refused: the state stays what it last announced.
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
