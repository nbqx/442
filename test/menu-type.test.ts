import { describe, expect, it } from "vitest";
import { japaneseFamily, type Appearance } from "@memo/sheet";
import { DEFAULT_APPEARANCE } from "../src/app/appearance";
import { MENU_TYPE_PROPERTY, typesetMenus } from "../src/app/menu-type";

function fakes(initial: Appearance) {
  let shown = initial;
  const set: string[] = [];
  const sheet = { appearance: () => shown, setAppearance: (a: Appearance) => void (shown = a) };
  const style = { setProperty: (name: string, value: string | null) => void set.push(`${name}=${value}`) };
  return { sheet, style, set, shown: () => shown };
}

describe("the menus' typeface", () => {
  it("starts as the sheet's Japanese family and fallback chain", () => {
    const f = fakes(DEFAULT_APPEARANCE);
    typesetMenus(f.sheet, f.style);
    expect(f.set).toEqual([`${MENU_TYPE_PROPERTY}=${japaneseFamily(DEFAULT_APPEARANCE.type)}`]);
    expect(f.set[0]).toContain('"Hiragino Mincho ProN", "Noto Serif CJK JP"');
  });

  it("follows every appearance the sheet is given, a preview included, and passes it on unchanged", () => {
    const f = fakes(DEFAULT_APPEARANCE);
    const target = typesetMenus(f.sheet, f.style);
    const gothic: Appearance = { ...DEFAULT_APPEARANCE, type: { japanese: "Hiragino Sans", fallback: "sans-serif", latin: { kind: "family", family: "Georgia" } } };
    target.setAppearance(gothic);
    expect(f.shown()).toBe(gothic);
    expect(target.appearance()).toBe(gothic);
    expect(f.set.at(-1)).toBe(`${MENU_TYPE_PROPERTY}=${japaneseFamily(gothic.type)}`);
    expect(f.set.at(-1)).not.toContain("Georgia");
  });
});
