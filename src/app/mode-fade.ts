import type { Appearance, SheetHandle } from "@memo/sheet";

export type AppearanceTarget = Pick<SheetHandle, "appearance" | "setAppearance">;

const FADE_MS = 200;

/**
 * A change of writing direction fades the sheet out, applies the latest requested appearance, and
 * fades it back in. Every other change goes straight through. The fade is a CSS transition on the
 * element, so the sheet itself is never rotated or moved.
 */
export function fadingDirection(sheet: AppearanceTarget, element: HTMLElement): AppearanceTarget {
  let pending: Appearance | null = null;
  return {
    appearance: () => pending ?? sheet.appearance(),
    setAppearance(a) {
      if (pending !== null) {
        pending = a;
        return;
      }
      if (a.direction === sheet.appearance().direction) {
        sheet.setAppearance(a);
        return;
      }
      pending = a;
      element.classList.add("turning");
      window.setTimeout(() => {
        if (pending !== null) sheet.setAppearance(pending);
        pending = null;
        element.classList.remove("turning");
      }, FADE_MS);
    },
  };
}
