import type { SuspendToken } from "@memo/sheet";
import type { Branch, CommandNode, Confirmation, Leaf, Prompt, PromptSession } from "../command-types";
import type { Point } from "./dom";

/** A leaf waiting for the user to say that unsaved text may go. */
export interface Asking {
  readonly leaf: Leaf;
  readonly question: Confirmation;
}

export interface Submenu {
  readonly branch: Branch;
  /** The row the pointer or the keys are on, by index among the submenu's rows. */
  readonly highlighted: number | null;
  readonly asking: Asking | null;
}

/** Which of the two menus the arrow keys move in. */
export type MenuKeys = "root" | "sub";

export interface OpenDrop {
  readonly row: number;
  readonly highlighted: number | null;
  readonly filter: string;
}

export interface Drag {
  readonly row: number;
  readonly last: Point;
}

interface Opened {
  readonly at: Point;
  /** Taken when the surface took keyboard focus from the sheet. resume() gives it back at the caret. */
  readonly token: SuspendToken;
}

export interface MenuSurface extends Opened {
  readonly kind: "menu";
  /** The root's rows, decided by the editor state when the menu opened. */
  readonly rows: readonly CommandNode[];
  readonly highlighted: number | null;
  readonly sub: Submenu | null;
  readonly keys: MenuKeys;
}

export interface PanelSurface extends Opened {
  readonly kind: "panel";
  /** The row the keys are on, or null until a key is used. The last index past the settings is デフォルトにする. */
  readonly row: number | null;
  readonly drop: OpenDrop | null;
  readonly drag: Drag | null;
}

export interface PromptSurface extends Opened {
  readonly kind: "prompt";
  readonly node: Prompt;
  readonly session: PromptSession;
  readonly message: string;
}

export type Surface = { readonly kind: "closed" } | MenuSurface | PanelSurface | PromptSurface;
