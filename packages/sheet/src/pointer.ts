import type { Platform } from "./keys";
import type { Affinity, EditorSelection, Offset, TextRange } from "./text";
import { range } from "./text";
import { spanOfUnits, unitRangeAt, type PointerUnit } from "./units";

export interface PointerHost {
  readonly target: HTMLElement;
  readonly platform: Platform;
  text(): string;
  selection(): EditorSelection;
  hit(clientX: number, clientY: number): { readonly offset: Offset; readonly affinity: Affinity };
  select(anchor: number, head: number, affinity: Affinity): void;
  focus(): void;
}

interface Drag {
  readonly pointerId: number;
  readonly unit: PointerUnit;
  /** What the press selected. The drag extends from it. */
  readonly origin: TextRange;
}

interface Press {
  readonly at: number;
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

const MULTI_CLICK_MS = 500;
const MULTI_CLICK_PX = 5;
const UNITS: readonly PointerUnit[] = ["character", "word", "paragraph"];

/**
 * A press that opens a context menu belongs to the host page: the secondary button, and Ctrl+click
 * on macOS. The editor neither starts a selection on it nor cancels it.
 */
function startsSelection(event: MouseEvent, platform: Platform): boolean {
  return event.button === 0 && !(platform === "mac" && event.ctrlKey);
}

export function attachPointer(host: PointerHost, signal: AbortSignal): void {
  const { target, platform } = host;
  let drag: Drag | null = null;
  let lastPress: Press | null = null;

  const countPress = (event: PointerEvent): number => {
    const repeats =
      lastPress !== null &&
      event.timeStamp - lastPress.at < MULTI_CLICK_MS &&
      Math.abs(event.clientX - lastPress.x) < MULTI_CLICK_PX &&
      Math.abs(event.clientY - lastPress.y) < MULTI_CLICK_PX;
    const count = repeats && lastPress !== null ? lastPress.count + 1 : 1;
    lastPress = { at: event.timeStamp, x: event.clientX, y: event.clientY, count };
    return count;
  };

  // Focus leaves the sink on mousedown, not on pointerdown, so this is the event to cancel.
  target.addEventListener(
    "mousedown",
    (event) => {
      if (startsSelection(event, platform)) event.preventDefault();
    },
    { signal },
  );

  target.addEventListener(
    "pointerdown",
    (event) => {
      if (!startsSelection(event, platform)) return;
      host.focus();
      const hit = host.hit(event.clientX, event.clientY);
      const count = countPress(event);

      if (event.shiftKey) {
        const { anchor } = host.selection();
        drag = { pointerId: event.pointerId, unit: "character", origin: range(anchor, anchor) };
        host.select(anchor, hit.offset, hit.affinity);
      } else {
        const unit = UNITS[(count - 1) % UNITS.length];
        const origin = unitRangeAt(host.text(), hit.offset, unit);
        drag = { pointerId: event.pointerId, unit, origin };
        host.select(origin.start, origin.end, unit === "character" ? hit.affinity : "downstream");
      }
      target.setPointerCapture(event.pointerId);
    },
    { signal },
  );

  target.addEventListener(
    "pointermove",
    (event) => {
      if (drag === null || event.pointerId !== drag.pointerId) return;
      const hit = host.hit(event.clientX, event.clientY);
      const { anchor, head } = spanOfUnits(drag.origin, unitRangeAt(host.text(), hit.offset, drag.unit));
      host.select(anchor, head, hit.affinity);
    },
    { signal },
  );

  const end = (event: PointerEvent): void => {
    if (drag !== null && event.pointerId === drag.pointerId) drag = null;
  };
  target.addEventListener("pointerup", end, { signal });
  target.addEventListener("pointercancel", end, { signal });
}
