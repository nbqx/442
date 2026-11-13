import { createBrowserFiles } from "./browser";
import { createBrowserFonts } from "./fonts";
import type { Host } from "./types";

/** The one place a Host implementation is chosen. A Tauri host will be selected here. */
export function createHost(): Host {
  return { kind: "browser", files: createBrowserFiles(), fonts: createBrowserFonts() };
}

export type { Host } from "./types";
