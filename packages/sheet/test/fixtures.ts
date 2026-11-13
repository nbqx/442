import { FixedMeasurer, type Direction } from "@non-standardworld/stone-engine.js";
import { DEFAULT_APPEARANCE, type Align, type Appearance } from "../src/appearance";
import { LayoutStore, type DocLayout } from "../src/layout-store";
import { resolveLayout, type ResolvedLayout } from "../src/resolve-layout";

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];
export const ALIGNS: readonly Align[] = ["justify", "start", "center", "end"];

/** Every setting that changes how a line is composed, one at a time away from the defaults. */
export const COMPOSITIONS: readonly (readonly [string, Partial<Appearance>])[] = [
  ["the defaults", {}],
  ["aligned start", { align: "start" }],
  ["aligned center", { align: "center" }],
  ["aligned end", { align: "end" }],
  ["full-width punctuation", { punctuation: "full" }],
  ["half-width punctuation", { punctuation: "half" }],
  ["kinsoku off", { kinsoku: false }],
];

export const real = new FixedMeasurer();

/** 10 px em with a 0.5 em gap, so a line pitch is 15 px. */
export function appearance(direction: Direction, overrides: Partial<Appearance> = {}): Appearance {
  return { ...DEFAULT_APPEARANCE, direction, size: 10, lineGap: 0.5, ...overrides };
}

/** The viewport leaves 12 em per line. */
export function resolve(direction: Direction, overrides: Partial<Appearance> = {}): ResolvedLayout {
  return resolveLayout(appearance(direction, overrides), { width: 160, height: 160 }, 0);
}

export function place(text: string, direction: Direction, overrides: Partial<Appearance> = {}): DocLayout {
  return new LayoutStore(real).place(text, resolve(direction, overrides));
}
