import type { SheetHandle } from "@memo/sheet";
import type { Appearance } from "./appearance";

export interface Info {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly composing: boolean;
}

/**
 * The core's handle as the app sees it. Until the core drops `paper` and adds `align`, this differs from
 * SheetHandle in the appearance and info members, and src/dev/core-adapter.ts bridges it.
 * At integration this becomes `export type { SheetHandle as Sheet } from "@memo/sheet"`.
 */
export type Sheet = Omit<SheetHandle, "appearance" | "setAppearance" | "info"> & {
  appearance(): Appearance;
  setAppearance(appearance: Appearance): void;
  info(): Info;
};
