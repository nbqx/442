import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const SOURCES = ["src", "packages/sheet/src"];
const DEFINITION = { file: "packages/sheet/src/style.ts", line: /^export const DEFAULT_INK = "#[0-9a-f]{6}";$/ };
const PAPER = /^#f{3}(?:f{3})?$/i;
const COLOUR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(?:black|gray|grey)\b/gi;

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.(ts|css|html)$/.test(entry.name) ? [path] : [];
  });
}

describe("the ink", () => {
  it("is written as a literal exactly once, in the core's DEFAULT_INK", () => {
    const literals: string[] = [];
    let definitions = 0;
    for (const file of SOURCES.flatMap(files)) {
      readFileSync(join(ROOT, file), "utf8").split("\n").forEach((text, i) => {
        if (file === DEFINITION.file && DEFINITION.line.test(text)) {
          definitions += 1;
          return;
        }
        for (const [match] of text.matchAll(COLOUR)) {
          if (!PAPER.test(match)) literals.push(`${relative(ROOT, join(ROOT, file))}:${i + 1} ${match}`);
        }
      });
    }
    expect(definitions).toBe(1);
    expect(literals).toEqual([]);
  });
});
