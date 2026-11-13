import { japaneseFamily } from "@memo/sheet";
import type { Appearance } from "./appearance";
import type { AppearanceTarget } from "./mode-fade";

/** The custom property every menu, panel and list reads its font-family from. */
export const MENU_TYPE_PROPERTY = "--memo-type";

/**
 * Passes every appearance on and sets the menus' typeface from it: the sheet's Japanese
 * family and its fallback chain, Latin included. A typeface previewed in 書体 reaches both at once.
 */
export function typesetMenus(sheet: AppearanceTarget, style: Pick<CSSStyleDeclaration, "setProperty">): AppearanceTarget {
  const follow = (a: Appearance): void => style.setProperty(MENU_TYPE_PROPERTY, japaneseFamily(a.type));
  follow(sheet.appearance());
  return {
    appearance: () => sheet.appearance(),
    setAppearance(a) {
      sheet.setAppearance(a);
      follow(a);
    },
  };
}
