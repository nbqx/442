import {
  ALIGNS,
  DEFAULT_APPEARANCE,
  DEFAULT_TYPE,
  FONT_CLASSES,
  LATIN_SIZINGS,
  PUNCTUATIONS,
  WAOU_GAPS,
  isValidFamilyName,
  sameAppearance,
  type Appearance,
  type TypeChoice,
} from "./appearance";
import { MODES, modeOfDirection, previewMode } from "./mode";
import type { AppearanceTarget } from "./mode-fade";
import { KINSOKU_VALUES, LINE_PITCH, MEASURE, SIZE, clampTo, type ContinuousSetting } from "./settings-table";

export const SETTINGS_KEY = "memo.settings.v1";

export interface Settings {
  readonly version: 1;
  readonly appearance: Appearance;
}

export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function clampedNumber(v: unknown, setting: ContinuousSetting, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? clampTo(setting, v) : fallback;
}

/** A value between two whole characters is a line length being dragged; the core lays out whole characters. */
function parseMeasure(v: unknown, fallback: number): number | null {
  if (v === null) return null;
  const { min, max } = MEASURE.range;
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

function parseFamily(v: unknown): string | null {
  return typeof v === "string" && isValidFamilyName(v) ? v : null;
}

function parseType(v: unknown): TypeChoice {
  if (!isRecord(v)) return DEFAULT_TYPE;
  const latin = v["latin"];
  const family = isRecord(latin) && latin["kind"] === "family" ? parseFamily(latin["family"]) : null;
  return {
    japanese: v["japanese"] === null ? null : (parseFamily(v["japanese"]) ?? DEFAULT_TYPE.japanese),
    fallback: FONT_CLASSES.find((x) => x === v["fallback"]) ?? DEFAULT_TYPE.fallback,
    latin: family === null ? { kind: "auto" } : { kind: "family", family },
  };
}

export function parseSettings(raw: unknown): Settings {
  const d = DEFAULT_APPEARANCE;
  const a = isRecord(raw) && isRecord(raw["appearance"]) ? raw["appearance"] : {};
  const mode = MODES.find((x) => x === a["mode"]) ?? modeOfDirection(a["direction"]) ?? d.mode;
  const punctuation = PUNCTUATIONS.find((x) => x === a["punctuation"]) ?? d.punctuation;
  const align = ALIGNS.find((x) => x === a["align"]) ?? d.align;
  return {
    version: 1,
    appearance: {
      mode,
      type: parseType(a["type"]),
      size: clampedNumber(a["size"], SIZE, d.size),
      linePitch: clampedNumber(a["linePitch"], LINE_PITCH, d.linePitch),
      align,
      kinsoku: KINSOKU_VALUES.find((x) => x === a["kinsoku"]) ?? d.kinsoku,
      punctuation,
      maxInlineEm: parseMeasure(a["maxInlineEm"], d.maxInlineEm ?? 40),
      maxColumnEm: parseMeasure(a["maxColumnEm"], d.maxColumnEm ?? 30),
      preferLineLength: typeof a["preferLineLength"] === "boolean" ? a["preferLineLength"] : d.preferLineLength,
      latinSizing: LATIN_SIZINGS.find((x) => x === a["latinSizing"]) ?? d.latinSizing,
      waou: WAOU_GAPS.find((x) => x === a["waou"]) ?? d.waou,
    },
  };
}

export function loadSettings(storage: SettingsStorage): Settings {
  try {
    const text = storage.getItem(SETTINGS_KEY);
    return parseSettings(text === null ? null : JSON.parse(text));
  } catch {
    return parseSettings(null);
  }
}

export interface SettingsStore {
  get(): Settings;
  /** Persists and shows the result. */
  update(f: (s: Settings) => Settings): void;
  /** Persists without touching the sheet, for a caller whose previews are easing toward this value. */
  settle(a: Appearance): void;
  /** Shows a value without persisting it. The mode it shows is previewMode()'s. */
  preview(a: Appearance): void;
  /** Shows the persisted value again. */
  revert(): void;
}

export function settingsStore(initial: Settings, sheet: AppearanceTarget, storage: SettingsStorage): SettingsStore {
  let current = initial;
  const apply = (a: Appearance): void => {
    if (!sameAppearance(a, sheet.appearance())) sheet.setAppearance(a);
  };
  const persist = (next: Settings): void => {
    current = next;
    try {
      storage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Persistence is a convenience; the in-memory value still applies.
    }
  };
  return {
    get: () => current,
    update(f) {
      persist(parseSettings(f(current)));
      apply(current.appearance);
    },
    settle: (a) => persist(parseSettings({ ...current, appearance: a })),
    preview: (a) => apply(parseSettings({ appearance: { ...a, mode: previewMode(current.appearance.mode, a.mode) } }).appearance),
    revert: () => apply(current.appearance),
  };
}
