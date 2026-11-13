import { isSheetKey, type KeyStroke } from "@memo/sheet";
import type { AppContext, Branch, CommandNode, Leaf } from "./command-types";

export interface Shortcut {
  readonly chord: string;
  readonly node: CommandNode;
}

const MODIFIER_ORDER = ["Mod", "Ctrl", "Alt", "Shift"] as const;

export function canonicalChord(chord: string): string {
  const parts = chord.split(/\+(?=.)/);
  const key = parts.pop() ?? "";
  const mods = MODIFIER_ORDER.filter((m) => parts.includes(m));
  return [...mods, key].join("+");
}

/** The keys a chord stands for on a platform: Mod is Meta on macOS and Ctrl elsewhere. */
function strokeOf(chord: string, isMac: boolean): KeyStroke {
  const parts = chord.split(/\+(?=.)/);
  const key = parts.pop() ?? "";
  const mod = parts.includes("Mod");
  return {
    key,
    ctrlKey: parts.includes("Ctrl") || (mod && !isMac),
    altKey: parts.includes("Alt"),
    shiftKey: parts.includes("Shift"),
    metaKey: parts.includes("Meta") || (mod && isMac),
  };
}

/**
 * Every chord in the tree that this platform can give the app. A chord the sheet owns on this
 * platform stays with the sheet, and its node is reached through the menu only.
 */
export function deriveShortcuts(root: Branch, isMac: boolean): readonly Shortcut[] {
  const table = new Map<string, Shortcut>();
  const visit = (node: CommandNode): void => {
    if (node.shortcut !== undefined) {
      const chord = canonicalChord(node.shortcut);
      const existing = table.get(chord);
      if (existing !== undefined) throw new Error(`duplicate shortcut ${chord}: ${existing.node.id} and ${node.id}`);
      table.set(chord, { chord, node });
    }
    if (node.kind === "branch" && Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(root);
  const platform = isMac ? "mac" : "other";
  return [...table.values()].filter((s) => !isSheetKey(strokeOf(s.chord, isMac), platform));
}

export interface KeyLike {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

function keyName(e: KeyLike): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter?.[1] !== undefined && e.key.length === 1 && e.altKey) return letter[1];
  if (e.key === "+" || e.key === "=") return "=";
  return e.key;
}

export function chordOf(e: KeyLike, isMac: boolean): string {
  const parts: string[] = [];
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod) parts.push("Mod");
  if (isMac && e.ctrlKey) parts.push("Ctrl");
  if (!isMac && e.metaKey) parts.push("Meta");
  if (e.altKey) parts.push("Alt");
  const key = keyName(e);
  const plusLikeKey = key === "=";
  if (e.shiftKey && !plusLikeKey) parts.push("Shift");
  parts.push(key);
  return canonicalChord(parts.join("+"));
}

export function formatChord(chord: string, isMac: boolean): string {
  const parts = chord.split(/\+(?=.)/);
  const key = parts.pop() ?? "";
  const names = parts.map((p) => {
    if (p === "Mod") return isMac ? "⌘" : "Ctrl+";
    if (p === "Shift") return isMac ? "⇧" : "Shift+";
    if (p === "Alt") return isMac ? "⌥" : "Alt+";
    return isMac ? "⌃" : `${p}+`;
  });
  return `${names.join("")}${key}`;
}

export interface ShortcutHost {
  readonly isMac: boolean;
  composing(): boolean;
  menuOpenAt(node: CommandNode): boolean;
  closeMenu(): void;
  openMenu(node: CommandNode & { readonly kind: "branch" | "prompt" }): void;
}

export function installShortcuts(
  target: Window,
  shortcuts: readonly Shortcut[],
  host: ShortcutHost,
  app: AppContext,
  onError: (e: unknown) => void,
): () => void {
  const table = new Map(shortcuts.map((s) => [s.chord, s.node]));
  const listener = (e: KeyboardEvent): void => {
    if (e.isComposing || e.keyCode === 229 || host.composing()) return;
    const node = table.get(chordOf(e, host.isMac));
    if (node === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (node.kind === "leaf") {
      host.closeMenu();
      runLeaf(node, app, onError);
    } else if (host.menuOpenAt(node)) {
      host.closeMenu();
    } else {
      host.openMenu(node);
    }
  };
  target.addEventListener("keydown", listener, { capture: true });
  return () => target.removeEventListener("keydown", listener, { capture: true });
}

export function runLeaf(leaf: Leaf, app: AppContext, onError: (e: unknown) => void): void {
  try {
    void Promise.resolve(leaf.run(app)).catch(onError);
  } catch (e) {
    onError(e);
  }
}
