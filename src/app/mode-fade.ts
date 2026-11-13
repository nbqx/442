import type { Appearance } from "./appearance";

/** Where the app's settings are shown. */
export interface AppearanceTarget {
  appearance(): Appearance;
  setAppearance(a: Appearance): void;
}

const FADE_MS = 200;

/**
 * A change of mode fades the sheet out, applies the latest requested appearance, and fades it back
 * in. Every other change goes straight through. The fade is a CSS transition on the elements, so
 * the sheet itself is never rotated or moved.
 */
export function fadingMode(target: AppearanceTarget, elements: readonly HTMLElement[]): AppearanceTarget {
  let pending: Appearance | null = null;
  return {
    appearance: () => pending ?? target.appearance(),
    setAppearance(a) {
      if (pending !== null) {
        pending = a;
        return;
      }
      if (a.mode === target.appearance().mode) {
        target.setAppearance(a);
        return;
      }
      pending = a;
      for (const element of elements) element.classList.add("turning");
      window.setTimeout(() => {
        if (pending !== null) target.setAppearance(pending);
        pending = null;
        for (const element of elements) element.classList.remove("turning");
      }, FADE_MS);
    },
  };
}
