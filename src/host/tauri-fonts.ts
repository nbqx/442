import { invoke } from "@tauri-apps/api/core";
import { CURATED_JAPANESE_FAMILIES, canvasMeasure, probeFamily, type MeasureText } from "./fonts";
import type { FontCatalog, FontFamily } from "./types";

/** Rust's row in its font table. The WebView never holds a font path. */
export type FaceId = number & { readonly __brand: "FaceId" };

/**
 * One installed family. WebKit's canvas draws a `byName` family as is. A `fromFile` family it
 * refuses by name, so its face is fetched by id and registered with `document.fonts` first.
 */
export type FontEntry =
  | { readonly kind: "byName"; readonly family: string; readonly label: string }
  | { readonly kind: "fromFile"; readonly family: string; readonly label: string; readonly id: FaceId };

export function parseFontEntries(value: unknown): FontEntry[] {
  if (!Array.isArray(value)) throw new Error("the font list from the shell is not a list");
  return value.map((item: unknown): FontEntry => {
    if (typeof item === "object" && item !== null && "kind" in item && "family" in item && "label" in item) {
      const { kind, family, label } = item;
      if (typeof family === "string" && typeof label === "string") {
        if (kind === "byName") return { kind, family, label };
        const id = "id" in item ? item.id : undefined;
        if (kind === "fromFile" && typeof id === "number" && Number.isInteger(id)) return { kind, family, label, id: id as FaceId };
      }
    }
    throw new Error(`unexpected font entry from the shell: ${JSON.stringify(item)}`);
  });
}

export interface TauriFontCommands {
  list(): Promise<readonly FontEntry[]>;
  face(id: FaceId): Promise<ArrayBuffer>;
}

export const tauriFontCommands: TauriFontCommands = {
  list: async () => parseFontEntries(await invoke("list_fonts")),
  face: (id) => invoke<ArrayBuffer>("read_font_face", { id }),
};

/** The families a CSS font-family list names, in order, without quotes. */
export function familiesIn(list: string): string[] {
  return list
    .split(",")
    .map((name) => name.trim().replace(/^["']|["']$/g, ""))
    .filter((name) => name !== "");
}

/**
 * The face a font-family list needs fetched: its first listed family, if that one is file-backed.
 * The families after it are reached only for glyphs it lacks, so their faces are not fetched.
 */
export function faceNeeded(list: string, entries: ReadonlyMap<string, FontEntry>): Extract<FontEntry, { kind: "fromFile" }> | null {
  for (const name of familiesIn(list)) {
    const entry = entries.get(name);
    if (entry !== undefined) return entry.kind === "fromFile" ? entry : null;
  }
  return null;
}

/** Curated Japanese families first, then the rest by the name shown, in Japanese collation. */
export function orderEntries(entries: readonly FontEntry[]): FontFamily[] {
  const curated = new Set(CURATED_JAPANESE_FAMILIES);
  return [...entries]
    .sort((a, b) => Number(curated.has(b.family)) - Number(curated.has(a.family)) || a.label.localeCompare(b.label, "ja"))
    .map((e) => ({ family: e.family, displayName: e.label }));
}

const FONT_FAMILY = "font-family";

/** Every font-family list the document sets as an SVG attribute, now and as nodes are added. */
function watchFontFamilies(root: Document, seen: (list: string) => void): MutationObserver {
  const scan = (node: Element): void => {
    const own = node.getAttribute(FONT_FAMILY);
    if (own !== null) seen(own);
    for (const el of node.querySelectorAll(`[${FONT_FAMILY}]`)) seen(el.getAttribute(FONT_FAMILY) ?? "");
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof Element) scan(record.target);
      for (const node of record.addedNodes) if (node instanceof Element) scan(node);
    }
  });
  observer.observe(root.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: [FONT_FAMILY] });
  scan(root.documentElement);
  return observer;
}

export interface FaceLoad {
  readonly family: string;
  readonly bytes: number;
  readonly ms: number;
  readonly status: FontFaceLoadStatus | "failed";
}

export interface TauriFonts extends FontCatalog {
  /** Faces fetched so far, in the order they were asked for. */
  loads(): readonly Promise<FaceLoad>[];
}

let created: TauriFonts | null = null;

/** The catalog the app's host made, for the self-test. */
export function desktopFonts(): TauriFonts | null {
  return created;
}

/**
 * The catalog for the desktop shell. The list comes from Rust's scan and is never probed. A
 * file-backed family is fetched the first time the document names it in a font-family list, at
 * launch for the saved choice and later for a preview, and registered under its own name. The
 * sheet draws the fallback until then. WebKit fires no `loadingdone` for a face made from bytes
 * (measured in the self-test) and has no `FontFaceSetLoadEvent`, so the catalog fires a plain
 * `loadingdone`, and the sheet lays out again on it.
 */
export function createTauriFonts(commands: TauriFontCommands = tauriFontCommands, root: Document = document, measure: MeasureText = canvasMeasure()): TauriFonts {
  const has = (family: string): boolean => probeFamily(measure, family);
  const requested = new Set<string>();
  const loads: Promise<FaceLoad>[] = [];
  const pending: string[] = [];
  let byFamily: ReadonlyMap<string, FontEntry> | null = null;

  const fetchFace = (entry: Extract<FontEntry, { kind: "fromFile" }>): Promise<FaceLoad> => {
    const t = performance.now();
    return commands.face(entry.id).then(
      async (bytes) => {
        const face = new FontFace(entry.family, bytes);
        root.fonts.add(face);
        await face.loaded.catch(() => undefined);
        if (face.status === "loaded") root.fonts.dispatchEvent(new Event("loadingdone"));
        return { family: entry.family, bytes: bytes.byteLength, ms: performance.now() - t, status: face.status };
      },
      (e: unknown) => {
        console.error(e);
        return { family: entry.family, bytes: 0, ms: performance.now() - t, status: "failed" as const };
      },
    );
  };

  const need = (list: string): void => {
    if (byFamily === null) {
      pending.push(list);
      return;
    }
    const entry = faceNeeded(list, byFamily);
    if (entry === null || requested.has(entry.family)) return;
    requested.add(entry.family);
    loads.push(fetchFace(entry));
  };

  const seenLists = new Set<string>();
  watchFontFamilies(root, (list) => {
    if (seenLists.has(list)) return;
    seenLists.add(list);
    need(list);
  });

  let entries: Promise<readonly FontEntry[]> = commands.list();
  const ready = (): Promise<readonly FontEntry[]> =>
    entries.then((list) => {
      if (byFamily === null) {
        byFamily = new Map(list.map((e) => [e.family, e]));
        for (const waiting of pending.splice(0)) need(waiting);
      }
      return list;
    });
  void ready().catch((e: unknown) => console.error(e));

  const catalog: TauriFonts = {
    has,
    loads: () => loads,
    async list() {
      try {
        return { families: orderEntries(await ready()), source: "system" };
      } catch (e) {
        entries = commands.list();
        throw e;
      }
    },
  };
  created ??= catalog;
  return catalog;
}
