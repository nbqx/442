import { getCurrentWindow } from "@tauri-apps/api/window";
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

/** The part of Tauri's window that full screen needs. */
export interface FullscreenWindow {
  isFullscreen(): Promise<boolean>;
  setFullscreen(on: boolean): Promise<void>;
  onResized(handler: () => void): Promise<() => void>;
}

/**
 * Tauri answers asynchronously, so the answer is held as last read. Every resize reads it again,
 * which is how the system's own ways in and out reach the app.
 */
export function createTauriFullscreen(win: FullscreenWindow = getCurrentWindow()): FullscreenControl {
  let on = false;
  const listeners = new Set<Listener>();
  const read = async (): Promise<void> => {
    const now = await win.isFullscreen();
    if (now === on) return;
    on = now;
    for (const listener of [...listeners]) listener(on);
  };
  void win.onResized(() => void read().catch(() => undefined)).catch(() => undefined);
  void read().catch(() => undefined);
  return {
    isOn: () => on,
    async set(next) {
      await win.setFullscreen(next);
      await read();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
