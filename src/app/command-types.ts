import type { Host } from "../host/types";
import type { Appearance } from "./appearance";
import type { DocumentSession } from "./document";
import type { SheetHandle } from "@memo/sheet";
import type { SettingsStore } from "./settings";

export interface Ui {
  /** Opens the settings panel where the menu stood, or next to the caret when no menu is open. */
  openSettings(): void;
}

export interface AppContext {
  readonly sheet: SheetHandle;
  readonly host: Host;
  readonly settings: SettingsStore;
  readonly doc: DocumentSession;
  readonly ui: Ui;
}

/** A chord written once for both platforms, with Mod for Command on macOS and Ctrl elsewhere. */
export type Chord = string;

interface NodeBase {
  readonly id: string;
  readonly label: string;
  /** Registered globally by deriveShortcuts. */
  readonly shortcut?: Chord;
  /** Shown as a pale hint only; the key belongs to the core. */
  readonly hint?: { readonly mac: Chord; readonly other: Chord };
  /** Reached by its shortcut only, never listed. */
  readonly hidden?: boolean;
  /** Listed when the context menu opens over a selection, which then lists nothing else. */
  readonly onSelection?: boolean;
}

/** What a leaf asks before it runs, when running it would throw away unsaved text. */
export interface Confirmation {
  readonly proceed: string;
  readonly cancel: string;
}

export interface Leaf extends NodeBase {
  readonly kind: "leaf";
  run(app: AppContext): void | Promise<void>;
  readonly enabled?: (app: AppContext) => boolean;
  readonly confirm?: (app: AppContext) => Confirmation | null;
}

export interface Branch extends NodeBase {
  readonly kind: "branch";
  readonly children: readonly CommandNode[];
}

export interface PromptStatus {
  readonly message?: string;
}

export interface PromptSession {
  input(values: Readonly<Record<string, string>>): PromptStatus;
  submit(values: Readonly<Record<string, string>>, opts: { readonly back: boolean; readonly alt: boolean }): PromptStatus | "close";
  /** Esc: undo what the session did to the sheet's view. */
  cancel(): void;
  /** Left for any other reason: keep the result, drop transient painting. */
  finish(): void;
}

export interface Prompt extends NodeBase {
  readonly kind: "prompt";
  readonly fields: readonly { readonly name: string; readonly placeholder: string }[];
  start(app: AppContext): PromptSession;
}

export interface Rule {
  readonly kind: "rule";
  readonly id: string;
}

export type CommandNode = Leaf | Branch | Prompt | Rule;

export type { Appearance };
