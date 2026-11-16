import type { Host } from "../host/types";
import type { Appearance } from "./appearance";
import type { DocumentSession } from "./document";
import type { SheetHandle, TextRange } from "@memo/sheet";
import type { SettingsStore } from "./settings";

export interface Ui {
  /** Opens the settings panel where the menu stood, or next to the caret when no menu is open. */
  openSettings(): void;
}

/** What a command needs of the editor that has the caret, which is the text's sheet or a note's. */
export type ActiveEditor = Pick<SheetHandle, "text" | "edit" | "select" | "selection" | "caretRect" | "offsetAt" | "setHighlights" | "rangeRects" | "onPaint" | "suspend" | "info" | "focus">;

export interface NoteCommands {
  /** True when the mode shows notes and the text has a selection to annotate. */
  canCreate(): boolean;
  /** Attaches an empty note to the selected string and puts the caret in it. */
  create(): void;
  /** True when the caret is in a note or in an annotated string. */
  canDelete(): boolean;
  delete(): void;
}

export interface AppContext {
  /** The editor that has the caret. Its info() reports the text's layout and the editor's own composing and undo state. */
  readonly sheet: ActiveEditor;
  readonly notes: NoteCommands;
  readonly host: Host;
  readonly settings: SettingsStore;
  readonly doc: DocumentSession;
  readonly ui: Ui;
}

/** A chord written once for both platforms, with Mod for Command on macOS and Ctrl elsewhere. */
export type Chord = string;

/** A command whose key differs by platform. */
export interface PlatformChord {
  readonly mac: Chord;
  readonly other: Chord;
}

interface NodeBase {
  readonly id: string;
  readonly label: string;
  /** Registered globally by deriveShortcuts. */
  readonly shortcut?: Chord | PlatformChord;
  /** Shown as a pale hint only; the key belongs to the core. */
  readonly hint?: { readonly mac: Chord; readonly other: Chord };
  /** Reached by its shortcut only, never listed. */
  readonly hidden?: boolean;
  /** Listed when the context menu opens over a selection, which then lists nothing else. */
  readonly onSelection?: boolean;
}

export interface Leaf extends NodeBase {
  readonly kind: "leaf";
  run(app: AppContext): void | Promise<void>;
  readonly enabled?: (app: AppContext) => boolean;
  /** Read from the platform each time the menu draws, so a ✓ never outlives the state it shows. */
  readonly checked?: (app: AppContext) => boolean;
  /** The question a leaf asks before it runs when running it would replace unsaved text, or null when it needs none. */
  readonly confirm?: (app: AppContext) => string | null;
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
  /** The range the panel must not cover, or null when there is none. */
  current(): TextRange | null;
  /** Esc: undo what the session did to the sheet's view. */
  cancel(): void;
  /** Left for any other reason: keep the result, drop transient painting. */
  finish(): void;
}

export interface Prompt extends NodeBase {
  readonly kind: "prompt";
  readonly fields: readonly { readonly name: string; readonly placeholder: string }[];
  /** The keys the prompt answers to, shown on a line below the fields. */
  readonly help: string;
  start(app: AppContext): PromptSession;
}

export interface Rule {
  readonly kind: "rule";
  readonly id: string;
}

export type CommandNode = Leaf | Branch | Prompt | Rule;

export type { Appearance };
