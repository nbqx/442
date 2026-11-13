import { createBrowserFiles } from "./browser";
import { createBrowserFonts } from "./fonts";
import { createBrowserFullscreen, createTauriFullscreen } from "./fullscreen";
import { createTauriFiles, createTauriFonts, isTauri } from "./tauri";
import type { Host } from "./types";

/** The one place a Host implementation is chosen. */
export function createHost(): Host {
  if (isTauri()) return { kind: "tauri", files: createTauriFiles(), fonts: createTauriFonts(), fullscreen: createTauriFullscreen() };
  return { kind: "browser", files: createBrowserFiles(), fonts: createBrowserFonts(), fullscreen: createBrowserFullscreen() };
}

export type { Host } from "./types";
