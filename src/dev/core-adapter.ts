import { mount, type SheetHandle } from "@memo/sheet";
import type { Appearance } from "../app/appearance";
import type { Sheet } from "../app/sheet";

type CoreAppearance = ReturnType<SheetHandle["appearance"]>;

const UNBOUNDED_EM = 1000;

/** Exists only while the core still has `paper` and lacks align, kinsoku, punctuation and nullable line caps. */
function toCore(a: Appearance): CoreAppearance {
  return {
    direction: a.direction,
    paper: { kind: "plain", maxInlineEm: a.maxInlineEm ?? UNBOUNDED_EM, maxColumnEm: a.maxColumnEm ?? UNBOUNDED_EM },
    type: a.type,
    size: a.size,
    lineGap: a.lineGap,
  };
}

/** Exists only for the same reason as toCore: the old core cannot hold the new appearance fields, so this keeps them. */
export function mountCore(container: HTMLElement, options: { readonly text: string; readonly appearance: Appearance }): Sheet {
  const core = mount(container, { text: options.text, appearance: toCore(options.appearance) });
  let current = options.appearance;
  return {
    text: () => core.text(),
    setText: (t) => core.setText(t),
    edit: (r, s) => core.edit(r, s),
    select: (r, o) => core.select(r, o),
    selection: () => core.selection(),
    setHighlights: (r, c) => core.setHighlights(r, c),
    appearance: () => current,
    setAppearance(a) {
      current = a;
      core.setAppearance(toCore(a));
    },
    undo: () => core.undo(),
    redo: () => core.redo(),
    suspend: () => core.suspend(),
    info: () => {
      const { canUndo, canRedo, composing } = core.info();
      return { canUndo, canRedo, composing };
    },
    onChange: (l) => core.onChange(l),
    focus: () => core.focus(),
    destroy: () => core.destroy(),
  };
}
