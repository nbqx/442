import { JSDOM } from "jsdom";
import { describe, expect, test } from "vitest";
import { DEFAULT_APPEARANCE, type Appearance } from "../src/appearance";
import { layoutParagraph } from "../src/layout-store";
import { paragraphMarkup } from "../src/paint";
import { OWN_LATIN } from "../src/latin";
import { resolveLayout } from "../src/resolve-layout";
import { DIRECTIONS, real } from "./fixtures";

const HOSTILE_TEXT = `<script>alert(1)</script><img src=x onerror="alert(2)">"'&amp;</text></svg><b>bold</b>`;
const HOSTILE_FAMILY = `x"><script>alert(3)</script><i a='`;
const ENGINE_ELEMENTS = new Set(["svg", "text", "tspan", "g", "rect", "line", "path"]);

function parsed(direction: Appearance["direction"]): Document {
  const appearance: Appearance = {
    ...DEFAULT_APPEARANCE,
    direction,
    type: { japanese: HOSTILE_FAMILY, fallback: "serif", latin: { kind: "family", family: HOSTILE_FAMILY } },
  };
  const layout = layoutParagraph(HOSTILE_TEXT, resolveLayout(appearance, { width: 800, height: 800 }, 0, OWN_LATIN), real);
  return new JSDOM(`<!doctype html><body><div id="host">${paragraphMarkup(layout)}</div></body>`).window.document;
}

describe.each(DIRECTIONS)("a paragraph's markup with hostile text and font family names, %s", (direction) => {
  const doc = parsed(direction);
  const host = doc.getElementById("host");
  const inside = [...(host?.querySelectorAll("*") ?? [])];

  test("parses to the engine's own SVG elements and nothing else", () => {
    expect(inside.length).toBeGreaterThan(1);
    const foreign = inside.map((element) => element.localName).filter((name) => !ENGINE_ELEMENTS.has(name));
    expect(foreign).toEqual([]);
    expect(host?.children.length).toBe(1);
    expect(host?.firstElementChild?.localName).toBe("svg");
    expect(doc.body.children.length).toBe(1);
  });

  test("carries no event handler attribute", () => {
    const handlers = inside.flatMap((element) => [...element.attributes].map((a) => a.name)).filter((name) => /^on/i.test(name));
    expect(handlers).toEqual([]);
  });

  test("keeps the text as literal characters", () => {
    expect(host?.textContent).toBe(HOSTILE_TEXT);
  });

  test("keeps the family name inside the font-family attribute", () => {
    const families = inside.map((element) => element.getAttribute("font-family")).filter((family) => family !== null);
    expect(families.length).toBeGreaterThan(0);
    expect(families.some((family) => family.includes("<script>"))).toBe(true);
  });
});
