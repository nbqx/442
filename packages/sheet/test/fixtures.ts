import { FixedMeasurer, type Direction } from "@non-standardworld/stone-engine.js";
import { DEFAULT_APPEARANCE, type Appearance, type Paper } from "../src/appearance";
import { LayoutStore, type DocLayout } from "../src/layout-store";
import { resolveLayout, type ResolvedLayout } from "../src/paper";

export const DIRECTIONS: readonly Direction[] = ["lrTb", "tbRl"];

export const PLAIN = { kind: "plain", maxInlineEm: 40, maxColumnEm: 30 } satisfies Paper;
export const GENKO = { kind: "genko", cellsPerLine: 20, linesPerSheet: 20 } satisfies Paper;

export const real = new FixedMeasurer();

/** 10 px em with a 0.5 em gap, so a line pitch is 15 px. The viewport leaves 12 em per plain line. */
export function appearance(direction: Direction, paper: Paper): Appearance {
  return { ...DEFAULT_APPEARANCE, direction, paper, size: 10, lineGap: 0.5 };
}

export function resolve(direction: Direction, paper: Paper): ResolvedLayout {
  const side = paper.kind === "plain" ? 160 : 240;
  return resolveLayout(appearance(direction, paper), { width: side, height: side }, 0);
}

export function place(text: string, direction: Direction, paper: Paper = PLAIN): DocLayout {
  return new LayoutStore(real).place(text, resolve(direction, paper));
}
