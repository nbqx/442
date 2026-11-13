import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/app/commands";
import { breadcrumb, moveHighlight, popLevel, pushLevel, topOf, visibleNodes, withFilter, withItems, type ListLevel } from "../src/app/menu-state";
import { stubApp } from "./helpers";

const { app } = stubApp();
const rootLevel = (): ListLevel =>
  withItems({ kind: "list", id: 1, node: COMMANDS, filter: "", items: { kind: "loading" }, highlighted: 0 }, { kind: "ready", nodes: Array.isArray(COMMANDS.children) ? COMMANDS.children : [] }, app);

describe("menu levels", () => {
  it("hides hidden nodes and filters by keyword", () => {
    const level = rootLevel();
    expect(visibleNodes(level).some((n) => n.hidden === true)).toBe(false);
    expect(visibleNodes(withFilter(level, "tategaki")).map((n) => n.label)).toEqual(["書字方向"]);
  });

  it("wraps the highlight in both directions", () => {
    const level = rootLevel();
    const n = visibleNodes(level).length;
    expect(moveHighlight(level, -1).highlighted).toBe(n - 1);
    expect(moveHighlight({ ...level, highlighted: n - 1 }, 1).highlighted).toBe(0);
  });

  it("starts the highlight on the checked row", () => {
    const dir = COMMANDS.children;
    const branch = Array.isArray(dir) ? dir.find((n) => n.id === "align") : undefined;
    if (branch?.kind !== "branch" || !Array.isArray(branch.children)) throw new Error("align branch missing");
    const level = withItems({ kind: "list", id: 2, node: branch, filter: "", items: { kind: "loading" }, highlighted: 0 }, { kind: "ready", nodes: branch.children }, app);
    expect(visibleNodes(level)[level.highlighted]?.id).toBe("align.justify");
  });

  it("pushes with the parent filter cleared and pops back down to the root", () => {
    const root = withFilter(rootLevel(), "書");
    const child: ListLevel = { ...rootLevel(), id: 2 };
    const pushed = pushLevel([root], child);
    expect(pushed).toHaveLength(2);
    expect(pushed[0].kind === "list" && pushed[0].filter).toBe("");
    const popped = popLevel(pushed);
    expect(popped).not.toBeNull();
    expect(popped && topOf(popped).id).toBe(1);
    expect(popLevel([root])).toBeNull();
  });

  it("builds a breadcrumb without the root label", () => {
    const child: ListLevel = { ...rootLevel(), id: 2, node: { kind: "branch", id: "x", label: "書字方向", children: [] } };
    expect(breadcrumb([rootLevel(), child], COMMANDS.label)).toBe("書字方向");
  });
});
