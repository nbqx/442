import { invoke } from "@tauri-apps/api/core";

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export interface SourceRow {
  readonly row: number;
  readonly family: string;
  readonly place: "system" | "asset" | "library" | "user" | "other";
  readonly byName: boolean;
  readonly ext: string;
  readonly index: number;
  readonly fileBytes: number;
}

const JA = "永あ漢字のテキスト";
const LATIN = "Hamburgefonstiv 0123";
const FALLBACK = "serif";
const round = (n: number): number => Math.round(n * 100) / 100;
const nextFrame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));

const canvas = document.createElement("canvas");
canvas.width = 900;
canvas.height = 100;
const ctx = canvas.getContext("2d", { willReadFrequently: true });

function width(family: string | null, text: string): number {
  if (ctx === null) return Number.NaN;
  ctx.font = family === null ? `72px ${FALLBACK}` : `72px "${family}", ${FALLBACK}`;
  return round(ctx.measureText(text).width);
}

/** A digest of the pixels fillText draws, so two faces with equal advances still differ. */
function pixels(family: string | null, text: string): number {
  if (ctx === null) return Number.NaN;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = family === null ? `72px ${FALLBACK}` : `72px "${family}", ${FALLBACK}`;
  ctx.fillText(text, 0, 80);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let digest = 0;
  for (let i = 3; i < data.length; i += 4) digest = (digest * 31 + (data[i] ?? 0) * (i % 997)) % 1_000_000_007;
  return digest;
}

function svgWidth(family: string | null, text: string, palt = false): number {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "900");
  svg.setAttribute("height", "100");
  svg.style.cssText = "position:fixed;left:-2000px;top:0";
  const t = document.createElementNS(ns, "text");
  t.setAttribute("x", "0");
  t.setAttribute("y", "80");
  t.setAttribute("font-size", "72");
  t.setAttribute("font-family", family === null ? FALLBACK : `"${family}", ${FALLBACK}`);
  if (palt) t.style.fontFeatureSettings = '"palt"';
  t.textContent = text;
  svg.append(t);
  document.body.append(svg);
  const box = t.getBBox();
  const w = round(t.getComputedTextLength() + box.y * 1000 + box.height * 1_000_000);
  svg.remove();
  return w;
}

/** Whether `family` draws differently from the fallback in canvas widths, canvas pixels and SVG widths, for Japanese and Latin. */
export function drawn(family: string): { [key: string]: Json } {
  const one = (text: string): { [key: string]: Json } => ({
    canvasWidth: width(family, text) !== width(null, text),
    canvasPixels: pixels(family, text) !== pixels(null, text),
    svgWidth: svgWidth(family, text) !== svgWidth(null, text),
    svgPaltWidth: svgWidth(family, text, true) !== svgWidth(null, text, true),
  });
  return { ja: one(JA), latin: one(LATIN) };
}

function domWidth(family: string | null, text: string): number {
  const span = document.createElement("span");
  span.style.cssText = `position:fixed;left:-4000px;top:0;white-space:pre;font-size:72px;font-family:${family === null ? FALLBACK : `"${family}", ${FALLBACK}`}`;
  span.textContent = text;
  document.body.append(span);
  const w = round(span.getBoundingClientRect().width * 1000 + span.getBoundingClientRect().height);
  span.remove();
  return w;
}

const domWidths = (family: string | null): Json => [domWidth(family, JA), domWidth(family, LATIN), svgWidth(family, JA), svgWidth(family, LATIN)];

/** Starts timing frames; the returned function stops and gives the longest gap in ms. */
export function watchFrames(): () => number {
  let longest = 0;
  let last = performance.now();
  let on = true;
  const tick = (now: number): void => {
    longest = Math.max(longest, now - last);
    last = now;
    if (on) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    on = false;
    return round(longest);
  };
}

async function bytesOf(row: number, wholeFile: boolean, index: number | null = null): Promise<{ bytes: ArrayBuffer; ms: number }> {
  const t = performance.now();
  const bytes = await invoke<ArrayBuffer>("selftest_font_bytes", { row, wholeFile, index });
  return { bytes, ms: round(performance.now() - t) };
}

async function registerBytes(alias: string, bytes: ArrayBuffer): Promise<{ status: string; ms: number; error: string | null }> {
  const t = performance.now();
  try {
    const face = new FontFace(alias, bytes);
    document.fonts.add(face);
    await face.load();
    return { status: face.status, ms: round(performance.now() - t), error: null };
  } catch (e) {
    return { status: "error", ms: round(performance.now() - t), error: String(e) };
  }
}

/** One family WebKit refuses by name: is it drawable once its bytes are registered, under its own name and under an alias? */
async function fromBytes(source: SourceRow, n: number): Promise<{ [key: string]: Json }> {
  const before = drawn(source.family);
  const domByName = JSON.stringify(domWidths(source.family));
  const domFallback = JSON.stringify(domWidths(null));
  const stop = watchFrames();
  const t0 = performance.now();
  const { bytes, ms: ipcMs } = await bytesOf(source.row, false);
  const alias = `memo-exp-${n}`;
  const asAlias = await registerBytes(alias, bytes);
  const own = await registerBytes(source.family, bytes);
  const toDrawableMs = round(performance.now() - t0);
  await nextFrame();
  const longestFrameMs = stop();
  return {
    family: source.family,
    place: source.place,
    ext: source.ext,
    index: source.index,
    fileBytes: source.fileBytes,
    faceBytes: bytes.byteLength,
    ipcMs,
    registerAliasMs: asAlias.ms,
    registerOwnNameMs: own.ms,
    toDrawableMs,
    longestFrameMs,
    status: [asAlias.status, own.status],
    errors: [asAlias.error, own.error],
    byNameBefore: before,
    domAndSvgByNameEqualFallback: domByName === domFallback,
    domAndSvgByNameEqualRegisteredFace: domByName === JSON.stringify(domWidths(alias)),
    aliasDrawn: drawn(alias),
    ownNameAfter: drawn(source.family),
  };
}

/** What `FontFace` does with a whole collection file: which face it draws, compared with the faces cut out of it. */
async function collection(source: SourceRow): Promise<{ [key: string]: Json }> {
  const whole = await bytesOf(source.row, true);
  const wholeReg = await registerBytes("memo-ttc-whole", whole.bytes);
  const cut0 = await bytesOf(source.row, false, 0);
  await registerBytes("memo-ttc-cut0", cut0.bytes);
  const cut1 = await bytesOf(source.row, false, 1);
  await registerBytes("memo-ttc-cut1", cut1.bytes);
  const sig = (f: string): string => JSON.stringify([pixels(f, JA), pixels(f, LATIN)]);
  return {
    family: source.family,
    chosenIndex: source.index,
    wholeBytes: whole.bytes.byteLength,
    cut0Bytes: cut0.bytes.byteLength,
    cut1Bytes: cut1.bytes.byteLength,
    wholeStatus: wholeReg.status,
    wholeError: wholeReg.error,
    wholeDrawn: drawn("memo-ttc-whole"),
    cut1Drawn: drawn("memo-ttc-cut1"),
    wholeEqualsCut0: sig("memo-ttc-whole") === sig("memo-ttc-cut0"),
    wholeEqualsCut1: sig("memo-ttc-whole") === sig("memo-ttc-cut1"),
    cut0EqualsCut1: sig("memo-ttc-cut0") === sig("memo-ttc-cut1"),
  };
}

function pick(sources: readonly SourceRow[], test: (s: SourceRow) => boolean): SourceRow | null {
  return sources.find(test) ?? null;
}

export async function runFontExperiment(sources: readonly SourceRow[], csp: string[], step: (what: string) => Promise<void>): Promise<{ [key: string]: Json }> {
  const refused = (s: SourceRow): boolean => {
    const d = drawn(s.family) as { ja: { canvasWidth: boolean; canvasPixels: boolean }; latin: { canvasWidth: boolean; canvasPixels: boolean } };
    return !d.ja.canvasWidth && !d.ja.canvasPixels && !d.latin.canvasWidth && !d.latin.canvasPixels;
  };
  const user = pick(sources, (s) => s.place === "user" && s.ext === "otf" && /明朝|Mincho/i.test(s.family) && refused(s));
  const yu = pick(sources, (s) => s.family === "YuMincho");
  const assetOtf = pick(sources, (s) => s.place === "asset" && s.ext === "otf" && refused(s));
  const userTtc = pick(sources, (s) => s.place === "user" && s.ext === "ttc" && refused(s));
  const largest = [...sources]
    .filter((s) => !s.byName && s.ext !== "ttc" && s.fileBytes < 64 * 1024 * 1024 && s !== user && s !== assetOtf)
    .sort((a, b) => b.fileBytes - a.fileBytes)[0];
  const cspBefore = csp.length;
  const tried = [user, yu, assetOtf, userTtc, largest ?? null].filter((s): s is SourceRow => s !== null);
  const results: Json[] = [];
  await step(`picked ${tried.map((s) => s.family).join(" | ")}`);
  for (const [n, s] of tried.entries()) {
    await step(`bytes ${s.family}`);
    results.push(await fromBytes(s, n));
  }
  const collections: Json[] = [];
  for (const s of [yu, userTtc]) {
    if (s === null) continue;
    await step(`collection ${s.family}`);
    collections.push(await collection(s));
  }
  return { bytes: results, collections, cspViolations: csp.slice(cspBefore) };
}
