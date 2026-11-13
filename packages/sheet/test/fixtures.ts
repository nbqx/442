import { FixedMeasurer, type Direction } from "@non-standardworld/stone-engine.js";
import { DEFAULT_APPEARANCE, type Align, type Appearance } from "../src/appearance";
import { LayoutStore, type DocLayout } from "../src/layout-store";
import { resolveLayout, type ResolvedLayout } from "../src/resolve-layout";

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];
export const ALIGNS: readonly Align[] = ["justify", "start", "center", "end"];

export const real = new FixedMeasurer();

/** 10 px em with a 0.5 em gap, so a line pitch is 15 px. */
export function appearance(direction: Direction, align: Align = "justify"): Appearance {
  return { ...DEFAULT_APPEARANCE, direction, align, size: 10, lineGap: 0.5 };
}

/** The viewport leaves 12 em per line. */
export function resolve(direction: Direction, align: Align = "justify"): ResolvedLayout {
  return resolveLayout(appearance(direction, align), { width: 160, height: 160 }, 0);
}

export function place(text: string, direction: Direction, align: Align = "justify"): DocLayout {
  return new LayoutStore(real).place(text, resolve(direction, align));
}
