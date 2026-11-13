import { invoke } from "@tauri-apps/api/core";
import { INK_PROPERTY, range, type Appearance, type SheetHandle } from "@memo/sheet";
import { runFontExperiment, watchFrames, type SourceRow } from "./font-experiment";
import { canvasMeasure, probeFamily } from "./fonts";
import { createTauriFullscreen } from "./fullscreen";
import { type FileEntry, type FileId, tauriFileCommands } from "./tauri";
import { createTauriFonts, desktopFonts, type FontEntry, tauriFontCommands } from "./tauri-fonts";

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
type Observation = { readonly ok: boolean } & { readonly [key: string]: Json };

interface Probe {
  readonly csp: string[];
  readonly warnings: string[];
}

declare global {
  interface Window {
    /** Defined by the shell's init script only when launched with MEMO_SELFTEST=1. */
    __MEMO_SELFTEST__?: Probe;
    /** Set only if the CSP let an injected inline script run. */
    __memoInlineRan?: boolean;
  }
}

interface Context {
  readonly sheet: SheetHandle;
  readonly container: HTMLElement;
  readonly probe: Probe;
}

interface Check {
  readonly name: string;
  run(ctx: Context): Promise<Observation>;
}

const DEFAULT_MINCHO = "Hiragino Mincho ProN";
const FRAMES = 90;
const LONG_FRAME_MS = 17.5;
/** WebKit rounds performance.now() to whole milliseconds, so a 60 Hz interval reads 16, 17 or 18. Above 25 a frame was missed. */
const DROPPED_FRAME_MS = 25;
const KEYSTROKE_SIZES = [1_000, 20_000, 100_000] as const;
const KEYSTROKE_REPS = 20;

const nextFrame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));
async function frames(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await nextFrame();
}
const round = (n: number): number => Math.round(n * 100) / 100;

function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  return round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN);
}
const summary = (values: readonly number[]): Json => ({ median: quantile(values, 0.5), p90: quantile(values, 0.9), max: quantile(values, 1) });

function document20k(length: number): string {
  const paragraph = "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。";
  const lines: string[] = [];
  let total = 0;
  while (total < length) {
    const line = paragraph.repeat(1 + (lines.length % 4));
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join("\n").slice(0, length);
}

function resolvedColor(value: string): string {
  const probe = document.createElement("span");
  probe.style.color = value;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

const sinkOf = (container: HTMLElement): HTMLTextAreaElement => {
  const sink = container.querySelector(".mms-sink");
  if (!(sink instanceof HTMLTextAreaElement)) throw new Error("the sheet has no hidden textarea");
  return sink;
};
const scrollerOf = (container: HTMLElement): HTMLElement => {
  const scroller = container.querySelector(".mms-scroller");
  if (!(scroller instanceof HTMLElement)) throw new Error("the sheet has no scroller");
  return scroller;
};

function withAppearance(sheet: SheetHandle, change: Partial<Appearance>): void {
  sheet.setAppearance({ ...sheet.appearance(), ...change });
}

async function rejects(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return String(e);
  }
}

const CHECKS: readonly Check[] = [
  {
    name: "mount",
    async run({ sheet, container }) {
      withAppearance(sheet, { direction: "lrTb", size: 18 });
      sheet.setText("");
      const typed = "一枚の紙に書く。";
      for (const ch of typed) sheet.edit(range(sheet.text().length, sheet.text().length), ch);
      sheet.focus();
      await frames(3);
      const glyphs = container.querySelectorAll(".mms-para svg tspan[data-run]").length;
      const drawn = [...container.querySelectorAll(".mms-para")].map((p) => p.textContent).join("");
      const svg = container.querySelector(".mms-svg");
      const caret = container.querySelector(".mms-caret");
      const ink = resolvedColor(getComputedStyle(document.documentElement).getPropertyValue(INK_PROPERTY).trim());
      const fill = svg === null ? null : getComputedStyle(svg).fill;
      const caretColor = caret === null ? null : getComputedStyle(caret).backgroundColor;
      return {
        ok: sheet.text() === typed && drawn.includes(typed) && glyphs > 0 && fill === ink && caretColor === ink,
        text: sheet.text(),
        drawn,
        glyphRuns: glyphs,
        ink,
        fill,
        caretColor,
      };
    },
  },
  {
    name: "csp_and_invoke",
    async run({ probe }) {
      const before = probe.csp.length;
      const inline = document.createElement("script");
      inline.textContent = "window.__memoInlineRan = true;";
      document.body.append(inline);
      inline.remove();
      let evalBlocked: string | null = null;
      try {
        new Function("return 1")();
      } catch (e) {
        evalBlocked = String(e);
      }
      await frames(1);
      const provoked = probe.csp.splice(before);
      const inlineRan = window.__memoInlineRan === true;
      const started = performance.now();
      const families = await invoke<unknown[]>("list_fonts");
      const elapsed = round(performance.now() - started);
      const metaCsp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null;
      return {
        ok:
          probe.csp.length === 0 &&
          !inlineRan &&
          evalBlocked !== null &&
          provoked.some((v) => v.startsWith("script-src")) &&
          Array.isArray(families) &&
          !probe.warnings.some((w) => w.includes("IPC custom protocol failed")),
        violations: probe.csp,
        provoked,
        inlineRan,
        evalBlocked,
        warnings: probe.warnings,
        invokeMs: elapsed,
        metaCsp,
        indexedDB: typeof window.indexedDB,
      };
    },
  },
  {
    name: "undo",
    async run({ sheet, container }) {
      sheet.setText("");
      for (const ch of "abc") sheet.edit(range(sheet.text().length, sheet.text().length), ch);
      const steps = [sheet.text()];
      for (let i = 0; i < 3; i++) {
        sheet.undo();
        steps.push(sheet.text());
      }
      const redone = sheet.redo();
      steps.push(sheet.text());
      sheet.focus();
      await frames(1);
      const sink = sinkOf(container);
      const historyEvents: string[] = [];
      const record = (e: Event): void => void historyEvents.push(e instanceof InputEvent ? e.inputType : e.type);
      sink.addEventListener("beforeinput", record);
      const before = sheet.text();
      const returned = document.execCommand("undo");
      await frames(1);
      sink.removeEventListener("beforeinput", record);
      const after = sheet.text();
      return {
        ok: JSON.stringify(steps) === JSON.stringify(["abc", "ab", "a", "", "a"]) && redone && after === before,
        steps,
        execCommandUndo: { returned, before, after, beforeinput: historyEvents, focused: document.activeElement === sink },
      };
    },
  },
  {
    name: "files",
    async run() {
      const entry = await invoke<FileEntry>("selftest_register_temp");
      const bytes = new TextEncoder().encode("一行目\r\n二行目\u{1F600}\n");
      await tauriFileCommands.write(entry.id, bytes);
      const back = await tauriFileCommands.read(entry.id);
      const equal = back.length === bytes.length && back.every((b, i) => b === bytes[i]);
      const bad = (entry.id + 1000) as FileId;
      const badWrite = await rejects(tauriFileCommands.write(bad, bytes));
      const badRead = await rejects(tauriFileCommands.read(bad));
      const noHeader = await rejects(invoke("write_file_atomic", bytes));
      const pathArg = await rejects(invoke("read_file", { path: "/etc/hosts" }));
      return {
        ok: equal && badWrite !== null && badRead !== null && noHeader !== null && pathArg !== null && Object.keys(entry).sort().join() === "id,name",
        entryKeys: Object.keys(entry),
        name: entry.name,
        bytes: bytes.length,
        readBack: back.length,
        equal,
        badWrite,
        badRead,
        noHeader,
        pathArg,
      };
    },
  },
  {
    name: "font_rule",
    async run() {
      const sources = await invoke<SourceRow[]>("selftest_font_sources");
      const measure = canvasMeasure();
      const t = performance.now();
      const drawable = sources.map((s) => probeFamily(measure, s.family));
      const probeMs = round(performance.now() - t);
      const byPlace: { [place: string]: { [k: string]: number } } = {};
      const ruleSaysNameButRefused: string[] = [];
      const ruleSaysFileButDrawable: string[] = [];
      sources.forEach((s, i) => {
        const d = drawable[i] === true;
        const cell = (byPlace[s.place] ??= { families: 0, drawable: 0 });
        cell.families = (cell.families ?? 0) + 1;
        if (d) cell.drawable = (cell.drawable ?? 0) + 1;
        if (s.byName && !d) ruleSaysNameButRefused.push(s.family);
        if (!s.byName && d) ruleSaysFileButDrawable.push(s.family);
      });
      return {
        ok: ruleSaysNameButRefused.length === 0,
        families: sources.length,
        drawableByProbe: drawable.filter(Boolean).length,
        probeMs,
        byPlace,
        ruleSaysNameButRefused,
        ruleSaysFileButDrawable,
      };
    },
  },
  {
    name: "fonts",
    async run() {
      const catalog = desktopFonts();
      if (catalog === null) throw new Error("the host made no desktop font catalog");
      const t = performance.now();
      const offered = (await catalog.list()).families;
      const openMs = round(performance.now() - t);
      const t2 = performance.now();
      const entries = await tauriFontCommands.list();
      const invokeMs = round(performance.now() - t2);
      const kind = (family: string): string | null => entries.find((e) => e.family === family)?.kind ?? null;
      const byName = entries.filter((e) => e.kind === "byName");
      const fromFile = entries.filter((e) => e.kind === "fromFile");
      const label = (family: string): string | null => entries.find((e) => e.family === family)?.label ?? null;
      return {
        ok: openMs < 300 && offered.length === entries.length && kind(DEFAULT_MINCHO) === "byName" && kind("YuMincho") === "fromFile" && byName.every((e) => catalog.has(e.family)),
        openMs,
        listInvokeMs: invokeMs,
        offered: offered.length,
        byName: byName.length,
        fromFile: fromFile.length,
        defaultMincho: { kind: kind(DEFAULT_MINCHO), label: label(DEFAULT_MINCHO) },
        yuMincho: { kind: kind("YuMincho"), label: label("YuMincho") },
        offeredFirst: offered.slice(0, 6).map((f) => `${f.family} / ${f.displayName}`),
        fetchedBeforeAnyChoice: catalog.loads().length,
      };
    },
  },
  {
    name: "font_choice",
    async run({ sheet }) {
      const catalog = desktopFonts();
      if (catalog === null) throw new Error("the host made no desktop font catalog");
      const entries = await tauriFontCommands.list();
      const measure = canvasMeasure();
      const target = entries.find((e) => e.kind === "fromFile" && /Mincho|明朝/.test(e.family) && !probeFamily(measure, e.family));
      if (target === undefined) throw new Error("no file-backed Mincho to choose");
      const saved = sheet.appearance();
      const drawableBefore = probeFamily(measure, target.family);
      const stopWatch = watchFrames();
      const t = performance.now();
      withAppearance(sheet, { direction: "lrTb", size: 18, type: { ...saved.type, japanese: target.family, latin: { kind: "family", family: target.family } } });
      sheet.setText("Hamburgefonstiv 永あ");
      sheet.select(range(sheet.text().length, sheet.text().length));
      const caretBefore = round(sheet.caretRect().x);
      const latinBefore = sheet.info().latin.source;
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), 5000));
      await Promise.resolve();
      const fetchesStarted = catalog.loads().length;
      const load = await Promise.race([Promise.all(catalog.loads()).then((all) => all.find((l) => l.family === target.family) ?? null), timeout]);
      const toLoadedMs = round(performance.now() - t);
      await frames(2);
      const toRelaidMs = round(performance.now() - t);
      const longestFrameMs = stopWatch();
      const caretLoaded = round(sheet.caretRect().x);
      const latinLoaded = sheet.info().latin.source;
      withAppearance(sheet, { size: 19 });
      withAppearance(sheet, { size: 18 });
      await frames(2);
      const caretFresh = round(sheet.caretRect().x);
      sheet.setAppearance(saved);
      return {
        ok: !drawableBefore && load?.status === "loaded" && probeFamily(measure, target.family) && caretLoaded === caretFresh && caretLoaded !== caretBefore && latinLoaded === "chosen",
        family: target.family,
        label: target.label,
        drawableBefore,
        fetchesStarted,
        load: load === null ? null : { bytes: load.bytes, ms: round(load.ms), status: load.status },
        toLoadedMs,
        toRelaidMs,
        longestFrameMs,
        caretX: { beforeTheFaceArrived: caretBefore, afterItArrived: caretLoaded, freshLayout: caretFresh },
        latinSource: { beforeTheFaceArrived: latinBefore, afterItArrived: latinLoaded },
      };
    },
  },
  {
    name: "font_launch",
    async run({ sheet }) {
      const first = await desktopFonts()?.loads()[0];
      if (first === undefined) throw new Error("no face was fetched before this check");
      const saved = sheet.appearance();
      withAppearance(sheet, { type: { ...saved.type, japanese: first.family } });
      await frames(2);
      const slowList = async (): Promise<readonly FontEntry[]> => {
        const list = await tauriFontCommands.list();
        await frames(5);
        return list;
      };
      const t = performance.now();
      const relaunched = createTauriFonts({ list: slowList, face: tauriFontCommands.face }, document);
      await frames(1);
      const startedBeforeList = relaunched.loads().length;
      const loads = await Promise.race([
        (async () => {
          while (relaunched.loads().length === 0) await frames(1);
          return Promise.all(relaunched.loads());
        })(),
        new Promise<null>((r) => setTimeout(() => r(null), 5000)),
      ]);
      const ms = round(performance.now() - t);
      sheet.setAppearance(saved);
      return {
        ok: startedBeforeList === 0 && loads !== null && loads.some((l) => l.family === first.family && l.status === "loaded"),
        sheetNames: first.family,
        startedBeforeList,
        fetched: loads === null ? null : loads.map((l) => ({ family: l.family, ms: round(l.ms), status: l.status })),
        ms,
      };
    },
  },
  {
    name: "font_experiment",
    async run({ probe }) {
      const sources = await invoke<SourceRow[]>("selftest_font_sources");
      const result = await runFontExperiment(sources, probe.csp, (what) => report({ check: "font_experiment_step", at: round(performance.now()), what }));
      return { ok: true, ...result };
    },
  },
  ...(["lrTb", "tbRl"] as const).map(
    (direction): Check => ({
      name: `frames_${direction}`,
      async run({ sheet }) {
        withAppearance(sheet, { direction, size: 18 });
        sheet.setText(document20k(20_000));
        await frames(10);
        const idleStamps: number[] = [];
        for (let i = 0; i <= FRAMES; i++) idleStamps.push(await nextFrame());
        const idle = idleStamps.slice(1).map((s, i) => s - (idleStamps[i] ?? s));
        const calls: number[] = [];
        const stamps: number[] = [];
        for (let i = 0; i < FRAMES; i++) {
          stamps.push(await nextFrame());
          const t = performance.now();
          withAppearance(sheet, { size: 18 + ((i + 1) % 30) * 0.2 });
          calls.push(performance.now() - t);
        }
        stamps.push(await nextFrame());
        const intervals = stamps.slice(1).map((s, i) => s - (stamps[i] ?? s));
        withAppearance(sheet, { size: 18 });
        await frames(5);
        return {
          ok: calls.length === FRAMES,
          characters: sheet.text().length,
          callMs: summary(calls),
          intervalMs: summary(intervals),
          intervalsOver17_5: intervals.filter((v) => v > LONG_FRAME_MS).length,
          intervalsOver25: intervals.filter((v) => v > DROPPED_FRAME_MS).length,
          idleIntervalMs: summary(idle),
          idleIntervalsOver17_5: idle.filter((v) => v > LONG_FRAME_MS).length,
          idleIntervalsOver25: idle.filter((v) => v > DROPPED_FRAME_MS).length,
          frames: FRAMES,
        };
      },
    }),
  ),
  {
    name: "keystroke",
    async run({ sheet, container }) {
      withAppearance(sheet, { direction: "lrTb", size: 18 });
      const sizes: Json[] = [];
      for (const size of KEYSTROKE_SIZES) {
        sheet.setText(document20k(size));
        const middle = Math.floor(size / 2);
        sheet.select(range(middle, middle));
        sheet.focus();
        await frames(10);
        const sink = sinkOf(container);
        const handler: number[] = [];
        const toFrameEnd: number[] = [];
        for (let i = 0; i < KEYSTROKE_REPS; i++) {
          const at = sink.selectionStart;
          const t = performance.now();
          sink.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "あ", bubbles: true, cancelable: true }));
          sink.setRangeText("あ", at, sink.selectionEnd, "end");
          sink.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "あ", bubbles: true }));
          handler.push(performance.now() - t);
          await nextFrame();
          toFrameEnd.push(performance.now() - t);
          await nextFrame();
        }
        sizes.push({ characters: size, inserted: sheet.text().length - size, handlerMs: summary(handler), throughNextFrameMs: summary(toFrameEnd) });
      }
      const allInserted = sizes.every((s) => typeof s === "object" && s !== null && "inserted" in s && s.inserted === KEYSTROKE_REPS);
      return { ok: allInserted, reps: KEYSTROKE_REPS, sizes };
    },
  },
  {
    name: "vertical",
    async run({ sheet, container }) {
      withAppearance(sheet, { direction: "tbRl", size: 18 });
      sheet.setText(document20k(5_000));
      sheet.select(range(0, 0));
      await frames(5);
      const scroller = scrollerOf(container);
      const initial = scroller.scrollLeft;
      scroller.scrollLeft = -200;
      await frames(2);
      const afterNegative = scroller.scrollLeft;
      scroller.scrollLeft = 0;
      await frames(2);
      const box = scroller.getBoundingClientRect();
      const columns = [...container.querySelectorAll(".mms-para")].map((p) => p.getBoundingClientRect());
      const rightmost = columns.reduce<DOMRect | null>((best, r) => (best === null || r.right > best.right ? r : best), null);
      const caret = sheet.caretRect();
      const rightGap = rightmost === null ? null : round(box.right - rightmost.right);
      const caretInRightmost = rightmost !== null && caret.x >= rightmost.left - 1 && caret.x <= rightmost.right + 1;
      return {
        ok: initial <= 0 && afterNegative < 0 && rightGap !== null && rightGap >= 0 && rightGap < box.width / 8 && caretInRightmost,
        scrollLeftInitial: initial,
        scrollLeftAfterSettingMinus200: afterNegative,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
        scrollerRight: round(box.right),
        rightmostColumn: rightmost === null ? null : [round(rightmost.left), round(rightmost.right)],
        rightGap,
        caretAtStartX: round(caret.x),
        caretInRightmost,
      };
    },
  },
  {
    name: "fullscreen",
    async run({ sheet, container }) {
      const control = createTauriFullscreen();
      const mac = /Mac/.test(navigator.platform);
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2500));
      const events: boolean[] = [];
      control.onChange((on) => events.push(on));
      const look = async () => ({
        on: control.isOn(),
        shell: await invoke<Json>("is_sheet_fullscreen"),
        page: [innerWidth, innerHeight],
        caret: sheet.selection().head,
        sinkFocused: document.activeElement === sinkOf(container),
        windowFocused: document.hasFocus(),
        window: await invoke<Json>("selftest_window_probe"),
      });
      sheet.setText("全画面表示");
      sheet.select(range(2, 2));
      sheet.focus();
      await frames(2);
      const windowed = await look();
      await control.set(true);
      await settle();
      const entered = await look();
      await report({ check: "fullscreen_entered", on: entered.on });
      sinkOf(container).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
      await settle();
      const afterEscape = { on: control.isOn(), shell: await invoke<Json>("is_sheet_fullscreen"), caret: sheet.selection().head };
      await control.set(false);
      await settle();
      const left = await look();
      const kept = [windowed, entered, left].every((step) => step.caret === 2 && step.sinkFocused);
      const common = !windowed.on && entered.on && entered.shell === true && afterEscape.on && !left.on && left.shell === false && events.join() === "true,false" && kept;
      const verdict = mac ? macFullscreenVerdict(windowed.window, entered.window, left.window, entered.page, windowed.page, left.page) : { ok: left.page.join() === windowed.page.join() };
      return { ok: common && verdict.ok, verdict, screen: [screen.width, screen.height], windowed, entered, afterSyntheticEscape: afterEscape, left, events };
    },
  },
];

interface WindowProbe {
  readonly screen: { readonly frame: readonly number[]; readonly notchInset: number };
  readonly windowFrame: readonly number[];
  readonly contentBounds: readonly number[];
  readonly pageFrames: readonly (readonly number[])[];
  readonly titled: boolean;
  readonly nativeFullscreenOff: boolean;
  readonly appActive: boolean;
  readonly appPresentation: readonly string[];
  readonly systemPresentation: readonly string[];
}

/** What the full screen check requires of AppKit's own answers on macOS. */
function macFullscreenVerdict(before: Json, during: Json, after: Json, pageDuring: readonly number[], pageBefore: readonly number[], pageAfter: readonly number[]): { readonly ok: boolean } & { readonly [key: string]: Json } {
  const [b, d, a] = [before, during, after] as unknown as WindowProbe[];
  if (b === undefined || d === undefined || a === undefined) return { ok: false };
  const hidden = (options: readonly string[]): boolean => options.includes("hideMenuBar") && options.includes("hideDock") && !options.includes("autoHideMenuBar") && !options.includes("autoHideDock");
  const pageHeight = d.pageFrames[0]?.[3];
  const facts = {
    nativeFullscreenOff: b.nativeFullscreenOff,
    appActiveDuring: d.appActive,
    appHidesBarsDuring: hidden(d.appPresentation),
    systemHidesBarsDuring: hidden(d.systemPresentation),
    windowCoversScreen: d.windowFrame.join() === d.screen.frame.join() && !d.titled,
    pageBelowNotch: pageHeight === (d.contentBounds[3] ?? 0) - d.screen.notchInset && pageDuring[1] === pageHeight,
    presentationRestored: a.appPresentation.join() === b.appPresentation.join(),
    frameRestored: a.windowFrame.join() === b.windowFrame.join() && a.titled && pageAfter.join() === pageBefore.join(),
  };
  return { ok: Object.values(facts).every(Boolean), ...facts };
}

async function report(line: Json): Promise<void> {
  await invoke("selftest_report", { line: JSON.stringify(line) });
}

/** Runs only when the shell defined the flag; otherwise returns at once and nothing else here runs. */
export async function runSelfTestIfAsked(sheet: SheetHandle, container: HTMLElement): Promise<void> {
  const probe = window.__MEMO_SELFTEST__;
  if (probe === undefined) return;
  await frames(5);
  const ctx: Context = { sheet, container, probe };
  await report({ check: "start", userAgent: navigator.userAgent, devicePixelRatio: window.devicePixelRatio, visibility: document.visibilityState, focused: document.hasFocus(), window: [innerWidth, innerHeight] });
  let failed = 0;
  for (const check of CHECKS) {
    let observation: Observation;
    try {
      observation = await check.run(ctx);
    } catch (e) {
      observation = { ok: false, threw: String(e) };
    }
    if (!observation.ok) failed += 1;
    await report({ check: check.name, ...observation });
  }
  sheet.setText("");
  await invoke("selftest_finish", { failed });
}
