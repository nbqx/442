import type { FullscreenControl } from "../host/types";

export interface EscapeFullscreenHost {
  readonly fullscreen: FullscreenControl;
  composing(): boolean;
  /** true while a menu, the settings panel or a prompt is open: Esc belongs to it. */
  surfaceOpen(): boolean;
}

export type PressedKey = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode" | "preventDefault">;

/** Esc with nothing open leaves full screen. Returns whether the key was taken. */
export function escapeLeavesFullscreen(e: PressedKey, host: EscapeFullscreenHost): boolean {
  if (e.key !== "Escape" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  if (e.isComposing || e.keyCode === 229 || host.composing()) return false;
  if (host.surfaceOpen() || !host.fullscreen.isOn()) return false;
  e.preventDefault();
  void host.fullscreen.set(false);
  return true;
}

export function installEscapeFullscreen(target: Window, host: EscapeFullscreenHost): () => void {
  const listener = (e: KeyboardEvent): void => void escapeLeavesFullscreen(e, host);
  target.addEventListener("keydown", listener, { capture: true });
  return () => target.removeEventListener("keydown", listener, { capture: true });
}
