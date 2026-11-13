import { FixedMeasurer, type Direction } from "@non-standardworld/stone-engine.js";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/appearance";
import { LayoutStore, type DocLayout } from "../src/layout-store";
import { resolveLayout, type ResolvedLayout } from "../src/resolve-layout";

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];

export const real = new FixedMeasurer();

/** 10 px em with a 0.5 em gap, so a line pitch is 15 px. */
export function appearance(direction: Direction): Appearance {
  return { ...DEFAULT_APPEARANCE, direction, size: 10, lineGap: 0.5 };
}

/** The viewport leaves 12 em per line. */
export function resolve(direction: Direction): ResolvedLayout {
  return resolveLayout(appearance(direction), { width: 160, height: 160 }, 0);
}

export function place(text: string, direction: Direction): DocLayout {
  return new LayoutStore(real).place(text, resolve(direction));
}
