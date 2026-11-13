import { describe, expect, it } from "vitest";
import { createBrowserFullscreen, createTauriFullscreen, type FullscreenShell } from "../src/host/fullscreen";

function fakeDocument(refuse = false) {
  const events = new EventTarget();
  const listeners = new Map<() => void, EventListener>();
  const doc = {
    fullscreenElement: null as object | null,
    documentElement: { requestFullscreen: () => (refuse ? Promise.reject(new TypeError("not allowed")) : Promise.resolve()) },
    exitFullscreen: () => Promise.resolve(),
    addEventListener: (_type: "fullscreenchange", listener: () => void) => {
      const wrapped: EventListener = () => listener();
      listeners.set(listener, wrapped);
      events.addEventListener("fullscreenchange", wrapped);
    },
    removeEventListener: (_type: "fullscreenchange", listener: () => void) => {
      const wrapped = listeners.get(listener);
      if (wrapped !== undefined) events.removeEventListener("fullscreenchange", wrapped);
    },
    fire: () => events.dispatchEvent(new Event("fullscreenchange")),
  };
  return doc;
}

describe("createBrowserFullscreen", () => {
  it("reads the document's fullscreenElement and follows fullscreenchange", () => {
    const doc = fakeDocument();
    const control = createBrowserFullscreen(doc);
    const seen: boolean[] = [];
    const off = control.onChange((on) => seen.push(on));
    expect(control.isOn()).toBe(false);
    doc.fullscreenElement = {};
    doc.fire();
    expect(control.isOn()).toBe(true);
    doc.fullscreenElement = null;
    doc.fire();
    off();
    doc.fire();
    expect(seen).toEqual([true, false]);
  });

  it("swallows a refusal so nothing reaches the console", async () => {
    const control = createBrowserFullscreen(fakeDocument(true));
    await expect(control.set(true)).resolves.toBeUndefined();
  });
});

function fakeShell() {
  let full = false;
  const handlers = new Set<(on: boolean) => void>();
  const calls: boolean[] = [];
  const shell: FullscreenShell & { calls: boolean[]; refuse: boolean } = {
    calls,
    refuse: false,
    isOn: async () => full,
    set: async (on) => {
      calls.push(on);
      if (shell.refuse) throw new Error("refused");
      if (full !== on) {
        full = on;
        for (const handler of handlers) handler(on);
      }
      return full;
    },
    onChange: async (handler) => (handlers.add(handler), () => handlers.delete(handler)),
  };
  return shell;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createTauriFullscreen", () => {
  it("follows the shell's state, whichever control asked for the change", async () => {
    const shell = fakeShell();
    const menu = createTauriFullscreen(shell);
    const other = createTauriFullscreen(shell);
    const seen: boolean[] = [];
    menu.onChange((on) => seen.push(on));
    await settle();
    expect(menu.isOn()).toBe(false);
    await other.set(true);
    expect(menu.isOn()).toBe(true);
    await menu.set(false);
    expect(other.isOn()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it("resolves and keeps the last state when the shell refuses", async () => {
    const shell = fakeShell();
    const control = createTauriFullscreen(shell);
    await settle();
    shell.refuse = true;
    await expect(control.set(true)).resolves.toBeUndefined();
    expect(control.isOn()).toBe(false);
  });
});
