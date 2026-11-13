import { describe, expect, it } from "vitest";
import { AFTER_HOLD_MS, HOLD_LEAD_MS, HOLD_MS, KEY_LEAD_MS, QUIET, voiceReducer, voicing, type VoiceEvent } from "../src/app/haze";

const after = (events: readonly VoiceEvent[]) => events.reduce(voiceReducer, QUIET);

describe("the haze's reading of voice input", () => {
  it("is quiet before anything happens", () => {
    expect(voicing(QUIET, 0)).toBe(false);
  });

  it("takes text with no key pressed just before it as voiced, and holds for a while after", () => {
    const state = after([{ type: "text", at: 1000 }]);
    expect(voicing(state, 1000)).toBe(true);
    expect(voicing(state, 1000 + HOLD_MS)).toBe(true);
    expect(voicing(state, 1000 + HOLD_MS + 1)).toBe(false);
  });

  it("takes text that follows a key press as typed", () => {
    const state = after([{ type: "key", at: 1000 }, { type: "text", at: 1000 + KEY_LEAD_MS }]);
    expect(voicing(state, 1000 + KEY_LEAD_MS)).toBe(false);
    expect(voicing(after([{ type: "key", at: 1000 }, { type: "text", at: 1001 + KEY_LEAD_MS }]), 1001 + KEY_LEAD_MS)).toBe(true);
  });

  it("ends at once when a key is pressed", () => {
    const state = after([{ type: "text", at: 1000 }, { type: "key", at: 1100 }]);
    expect(voicing(state, 1100)).toBe(false);
  });

  it("takes a talk key held alone as voiced from HOLD_LEAD_MS on", () => {
    const state = after([{ type: "talk-down", at: 1000 }]);
    expect(voicing(state, 1000 + HOLD_LEAD_MS - 1)).toBe(false);
    expect(voicing(state, 1000 + HOLD_LEAD_MS)).toBe(true);
    expect(voicing(state, 60_000)).toBe(true);
  });

  it("waits for the spoken text after a long hold is let go", () => {
    const state = after([{ type: "talk-down", at: 1000 }, { type: "talk-up", at: 5000 }]);
    expect(voicing(state, 5000 + AFTER_HOLD_MS)).toBe(true);
    expect(voicing(state, 5000 + AFTER_HOLD_MS + 1)).toBe(false);
  });

  it("ignores a talk key that was only tapped", () => {
    const state = after([{ type: "talk-down", at: 1000 }, { type: "talk-up", at: 1000 + HOLD_LEAD_MS - 1 }]);
    expect(voicing(state, 1000 + HOLD_LEAD_MS)).toBe(false);
  });

  it("drops a hold when another key joins it, as in a chord", () => {
    const state = after([{ type: "talk-down", at: 1000 }, { type: "key", at: 1200 }]);
    expect(voicing(state, 1000 + HOLD_LEAD_MS)).toBe(false);
    expect(voicing(after([{ type: "talk-down", at: 1000 }, { type: "key", at: 1200 }, { type: "talk-up", at: 3000 }]), 3000)).toBe(false);
  });

  it("keeps the first press of a hold when the key repeats", () => {
    const state = after([{ type: "talk-down", at: 1000 }, { type: "talk-down", at: 1300 }]);
    expect(voicing(state, 1000 + HOLD_LEAD_MS)).toBe(true);
  });
});
