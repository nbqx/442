import type { Paper } from "../src/appearance";

export const PLAIN = { kind: "plain", maxInlineEm: 40, maxColumnEm: 30 } satisfies Paper;
export const GENKO = { kind: "genko", cellsPerLine: 20, linesPerSheet: 20 } satisfies Paper;
