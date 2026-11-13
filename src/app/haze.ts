/**
 * A heat haze over the sheet while text arrives by voice. The page is not told that an input is
 * dictation, so it is inferred: text that enters through a composition or an insertion with no key
 * pressed just before it. A key press ends the haze at once, and so does a pause in the text.
 */

const FILTER_ID = "memo-haze";
const SVG_NS = "http://www.w3.org/2000/svg";

/** A key press this long before an input is taken as its cause, in ms. */
export const KEY_LEAD_MS = 250;
/** The haze outlasts the last voiced text by this long, in ms, so it does not flicker between phrases. */
export const HOLD_MS = 1400;
/** A modifier held alone this long is taken as a push-to-talk key, in ms. */
export const HOLD_LEAD_MS = 400;
/** After a push-to-talk key is let go, the haze waits this long for the spoken text to arrive, in ms. */
export const AFTER_HOLD_MS = 2500;
/** The modifiers a dictation tool is driven with when held alone. */
const TALK_KEYS = new Set(["Alt", "Fn"]);
/** How far the haze moves a glyph at full strength, in px. */
const STRENGTH = 9;
/** How long the haze takes to rise to full strength or fall from it, in ms. */
const FADE_MS = 600;

export interface VoiceState {
  /** When a key was last pressed, or -Infinity. */
  readonly lastKey: number;
  /** When voiced text last arrived, or -Infinity. */
  readonly lastVoice: number;
  /** When a talk key went down with no other key, or null. */
  readonly holdStart: number | null;
  /** When a talk key held long enough was let go, or -Infinity. */
  readonly holdEnd: number;
}

export const QUIET: VoiceState = { lastKey: -Infinity, lastVoice: -Infinity, holdStart: null, holdEnd: -Infinity };

export type VoiceEvent =
  | { readonly type: "key"; readonly at: number }
  | { readonly type: "text"; readonly at: number }
  | { readonly type: "talk-down"; readonly at: number }
  | { readonly type: "talk-up"; readonly at: number };

/**
 * Text counts as voiced when no key was pressed within KEY_LEAD_MS before it. A talk key held alone
 * counts from HOLD_LEAD_MS on, and for a while after it is let go. Any other key press ends it all:
 * the modifier was part of a chord, or the tool has started to type the text in.
 */
export function voiceReducer(state: VoiceState, event: VoiceEvent): VoiceState {
  switch (event.type) {
    case "key":
      return { ...QUIET, lastKey: event.at };
    case "text":
      return event.at - state.lastKey > KEY_LEAD_MS ? { ...state, lastVoice: event.at } : state;
    case "talk-down":
      return state.holdStart === null ? { ...state, holdStart: event.at } : state;
    case "talk-up":
      if (state.holdStart === null) return state;
      return { ...state, holdStart: null, holdEnd: event.at - state.holdStart >= HOLD_LEAD_MS ? event.at : state.holdEnd };
  }
}

export function voicing(state: VoiceState, now: number): boolean {
  const held = state.holdStart !== null && now - state.holdStart >= HOLD_LEAD_MS;
  return held || now - state.holdEnd <= AFTER_HOLD_MS || now - state.lastVoice <= HOLD_MS;
}

export interface Haze {
  /** For a host that knows better than the inference. */
  set(on: boolean): void;
  destroy(): void;
}

/** Input types that carry text into the sheet. Deletions and history steps are not speech. */
const TEXT_INPUTS = new Set(["insertText", "insertCompositionText", "insertReplacementText", "insertFromComposition"]);

/**
 * The haze is switched on by `data-haze="on"` on the root element, and the stylesheet says what it
 * covers. In WebKit a filter on the sheet's container leaves out the scrolled text, which is drawn
 * in a layer of its own, so the rule puts the filter on each paragraph instead.
 */
export function installHaze(view: Window): Haze {
  const doc = view.document;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.position = "absolute";
  const filter = doc.createElementNS(SVG_NS, "filter");
  filter.setAttribute("id", FILTER_ID);
  filter.setAttribute("x", "-2%");
  filter.setAttribute("y", "-2%");
  filter.setAttribute("width", "104%");
  filter.setAttribute("height", "104%");
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const noise = doc.createElementNS(SVG_NS, "feTurbulence");
  noise.setAttribute("type", "fractalNoise");
  noise.setAttribute("numOctaves", "2");
  noise.setAttribute("seed", "4");
  noise.setAttribute("result", "noise");
  const shift = doc.createElementNS(SVG_NS, "feDisplacementMap");
  shift.setAttribute("in", "SourceGraphic");
  shift.setAttribute("in2", "noise");
  shift.setAttribute("xChannelSelector", "R");
  shift.setAttribute("yChannelSelector", "G");
  filter.append(noise, shift);
  svg.append(filter);
  doc.body.append(svg);

  const still = view.matchMedia("(prefers-reduced-motion: reduce)");
  let state = QUIET;
  let forced = false;
  let level = 0;
  let frame = 0;
  let last = 0;

  const wanted = (now: number): boolean => !still.matches && (forced || voicing(state, now));

  const tick = (now: number): void => {
    const step = (now - last) / FADE_MS;
    last = now;
    level = wanted(now) ? Math.min(1, level + step) : Math.max(0, level - step);
    if (level === 0 && !wanted(now)) {
      delete doc.documentElement.dataset["haze"];
      frame = 0;
      return;
    }
    // Air over a hot road: slow, wide ripples across the lines that drift as their grain changes.
    const t = now / 1000;
    noise.setAttribute("baseFrequency", `${(0.011 + 0.004 * Math.sin(t * 1.4)).toFixed(5)} ${(0.04 + 0.014 * Math.sin(t * 1.9 + 1)).toFixed(5)}`);
    shift.setAttribute("scale", (STRENGTH * level).toFixed(2));
    frame = view.requestAnimationFrame(tick);
  };

  const wake = (): void => {
    if (frame !== 0) return;
    last = view.performance.now();
    doc.documentElement.dataset["haze"] = "on";
    frame = view.requestAnimationFrame(tick);
  };

  const feed = (event: VoiceEvent): void => {
    state = voiceReducer(state, event);
    if (wanted(event.at)) wake();
  };

  let talkTimer = 0;
  const onKey = (e: KeyboardEvent): void => {
    const at = view.performance.now();
    if (TALK_KEYS.has(e.key)) {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      feed({ type: "talk-down", at });
      view.clearTimeout(talkTimer);
      talkTimer = view.setTimeout(() => {
        if (wanted(view.performance.now())) wake();
      }, HOLD_LEAD_MS + 20);
      return;
    }
    if (["Meta", "Control", "Shift", "CapsLock"].includes(e.key)) return;
    feed({ type: "key", at });
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (TALK_KEYS.has(e.key)) feed({ type: "talk-up", at: view.performance.now() });
  };
  const onText = (): void => feed({ type: "text", at: view.performance.now() });
  const onInput = (e: Event): void => {
    if (e instanceof InputEvent && TEXT_INPUTS.has(e.inputType)) onText();
  };

  view.addEventListener("keydown", onKey, { capture: true });
  view.addEventListener("keyup", onKeyUp, { capture: true });
  view.addEventListener("blur", () => feed({ type: "talk-up", at: view.performance.now() }));
  view.addEventListener("compositionupdate", onText, { capture: true });
  view.addEventListener("beforeinput", onInput, { capture: true });

  return {
    set(on) {
      forced = on;
      if (on) wake();
    },
    destroy() {
      view.removeEventListener("keydown", onKey, { capture: true });
      view.removeEventListener("keyup", onKeyUp, { capture: true });
      view.clearTimeout(talkTimer);
      view.removeEventListener("compositionupdate", onText, { capture: true });
      view.removeEventListener("beforeinput", onInput, { capture: true });
      if (frame !== 0) view.cancelAnimationFrame(frame);
      delete doc.documentElement.dataset["haze"];
      svg.remove();
    },
  };
}
