import { createBrowserFiles } from "./browser";
import { createBrowserFonts } from "./fonts";
import { createTauriFiles, isTauri } from "./tauri";
import { createTauriFonts } from "./tauri-fonts";
import type { Host } from "./types";

/** The one place a Host implementation is chosen. */
export function createHost(): Host {
  if (isTauri()) return { kind: "tauri", files: createTauriFiles(), fonts: createTauriFonts() };
  return { kind: "browser", files: createBrowserFiles(), fonts: createBrowserFonts() };
}

export type { Host } from "./types";
