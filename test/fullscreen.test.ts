import { describe, expect, it } from "vitest";
import { createBrowserFullscreen, createTauriFullscreen, type FullscreenWindow } from "../src/host/fullscreen";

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

function fakeWindow() {
  let full = false;
  let resized: () => void = () => undefined;
  const win: FullscreenWindow & { systemSets(on: boolean): Promise<void> } = {
    isFullscreen: async () => full,
    setFullscreen: async (on) => {
      full = on;
      resized();
    },
    onResized: async (handler) => ((resized = handler), () => undefined),
    systemSets: async (on) => {
      full = on;
      resized();
    },
  };
  return win;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createTauriFullscreen", () => {
  it("starts windowed, reports a change the app asked for, and one the system made", async () => {
    const win = fakeWindow();
    const control = createTauriFullscreen(win);
    const seen: boolean[] = [];
    control.onChange((on) => seen.push(on));
    await settle();
    expect(control.isOn()).toBe(false);
    await control.set(true);
    expect(control.isOn()).toBe(true);
    await win.systemSets(false);
    await settle();
    expect(control.isOn()).toBe(false);
    expect(seen).toEqual([true, false]);
  });
});
