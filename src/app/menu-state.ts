import type { SuspendToken } from "@memo/sheet";
import type { AppContext, Branch, CommandNode, Prompt, PromptSession } from "./command-types";
import { matchesFilter } from "./match";

export type Items =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly nodes: readonly CommandNode[] }
  | { readonly kind: "failed" };

export interface ListLevel {
  readonly kind: "list";
  readonly id: number;
  readonly node: Branch;
  readonly filter: string;
  readonly items: Items;
  readonly highlighted: number;
}

export interface PromptLevel {
  readonly kind: "prompt";
  readonly id: number;
  readonly node: Prompt;
  readonly session: PromptSession;
  readonly values: Readonly<Record<string, string>>;
  readonly message: string;
}

export type Level = ListLevel | PromptLevel;
export type NonEmpty<T> = readonly [T, ...T[]];

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type MenuState =
  | { readonly kind: "closed" }
  | {
      readonly kind: "open";
      readonly at: Point;
      readonly token: SuspendToken;
      readonly levels: NonEmpty<Level>;
    };

export function visibleNodes(level: ListLevel): readonly CommandNode[] {
  if (level.items.kind !== "ready") return [];
  return level.items.nodes.filter((n) => n.hidden !== true && matchesFilter(n, level.filter));
}

export function withItems(level: ListLevel, items: Items, app: AppContext): ListLevel {
  const next = { ...level, items };
  const checked = visibleNodes(next).findIndex((n) => n.checked?.(app) === true);
  return { ...next, highlighted: Math.max(0, checked) };
}

export function withFilter(level: ListLevel, filter: string): ListLevel {
  return { ...level, filter, highlighted: 0 };
}

export function moveHighlight(level: ListLevel, delta: 1 | -1): ListLevel {
  const n = visibleNodes(level).length;
  return n === 0 ? level : { ...level, highlighted: (level.highlighted + delta + n) % n };
}

export function highlightedNode(level: ListLevel): CommandNode | undefined {
  return visibleNodes(level)[level.highlighted];
}

export function pushLevel(levels: NonEmpty<Level>, next: Level): NonEmpty<Level> {
  const [first, ...rest] = levels;
  const top = rest.at(-1) ?? first;
  const cleared: Level = top.kind === "list" ? { ...top, filter: "" } : top;
  return rest.length === 0 ? [cleared, next] : [first, ...rest.slice(0, -1), cleared, next];
}

export function popLevel(levels: NonEmpty<Level>): NonEmpty<Level> | null {
  const [first, ...rest] = levels;
  return rest.length === 0 ? null : [first, ...rest.slice(0, -1)];
}

export function replaceTop(levels: NonEmpty<Level>, next: Level): NonEmpty<Level> {
  const [first, ...rest] = levels;
  return rest.length === 0 ? [next] : [first, ...rest.slice(0, -1), next];
}

export function topOf(levels: NonEmpty<Level>): Level {
  return levels.at(-1) ?? levels[0];
}

export function breadcrumb(levels: NonEmpty<Level>, rootLabel: string): string {
  return levels.map((l) => l.node.label).filter((label, i) => i > 0 || label !== rootLabel).join(" › ");
}
