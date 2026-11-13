import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Measures typing and scrolling in a 20,000-character document with 50 notes, in 縦組 and in なんクリ,
 * on the built page in headless Chrome. Run `pnpm build` first. The two modes alternate, each run
 * starts from the freshly opened file, and a run throws when its typing or scrolling did not happen.
 * `--profile` prints where a keystroke's time goes instead.
 */
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1200;
const HEIGHT = 800;
const CHARACTERS = 20_000;
const NOTES = 50;
const KEYS = 120;
const WHEELS = 120;
const ROUNDS = 7;
const root = new URL("..", import.meta.url).pathname;
const page = `${pathToFileURL(join(root, "dist/index.html")).href}?verify`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const js = (value) => JSON.stringify(value);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), "memo-measure-"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", `--window-size=${WIDTH},${HEIGHT}`, "about:blank"], { stdio: "ignore" });
const exited = new Promise((resolve) => chrome.once("exit", resolve));

async function socketUrl() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const tab = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
      if (tab !== undefined) return tab.webSocketDebuggerUrl;
    } catch {
      if (chrome.exitCode !== null) break;
    }
    await sleep(100);
  }
  throw new Error(`Chrome did not open a DevTools page on port ${port}`);
}

const ws = new WebSocket(await socketUrl());
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
const waiting = new Map();
const events = new Map();
let nextId = 1;
ws.addEventListener("message", (message) => {
  const data = JSON.parse(message.data);
  if (data.id !== undefined) {
    const entry = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) entry.reject(new Error(`${entry.method}: ${data.error.message}`));
    else entry.resolve(data.result);
  } else events.get(data.method)?.(data.params);
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
const once = (method) => new Promise((resolve) => events.set(method, (params) => (events.delete(method), resolve(params))));
async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(`page threw on ${expression.slice(0, 80)}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value;
}
const frames = (count = 2) => evaluate(`new Promise((done) => { let left = ${count}; const tick = () => (--left <= 0 ? done(true) : requestAnimationFrame(tick)); requestAnimationFrame(tick); })`);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (value) => Math.round(value * 100) / 100;

/** Seconds the renderer's main thread spent in tasks, in script and in layout, since the page loaded. */
async function cpu() {
  const { metrics } = await send("Performance.getMetrics");
  const of = (name) => metrics.find((m) => m.name === name)?.value ?? 0;
  return { task: of("TaskDuration"), script: of("ScriptDuration"), layout: of("LayoutDuration") };
}

function documentText() {
  const sentence = "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。";
  const paragraphs = [];
  let length = 0;
  for (let k = 0; length < CHARACTERS; k++) {
    const paragraph = `第${k}段。${sentence.repeat(3)}`;
    paragraphs.push(paragraph);
    length += paragraph.length + 1;
  }
  return paragraphs.join("\n").slice(0, CHARACTERS);
}

/** The file with a footnote marker every CHARACTERS / NOTES characters and a block of NOTES lines. */
function annotatedFile(text) {
  const step = Math.floor(text.length / NOTES);
  let body = "";
  const lines = [];
  for (let n = 0; n < NOTES; n++) {
    const from = n * step;
    let end = from + 12;
    while (text.slice(end - 2, end).includes("\n")) end += 1;
    body += `${text.slice(n === 0 ? 0 : (n - 1) * step + 12 + extra[n - 1], end)}[^${n + 1}]`;
    extra[n] = end - from - 12;
    lines.push(`[^${n + 1}]: ${text.slice(end - 2, end)}：${n % 3 === 0 ? "この語についての少し長い注釈。二行目に続くほどの長さがある。" : "短い注。"}`);
  }
  body += text.slice((NOTES - 1) * step + 12 + extra[NOTES - 1]);
  return `${body}\n\n${lines.join("\n")}`;
}
const extra = [];

async function setMode(label) {
  await evaluate(`(() => { const s = JSON.parse(localStorage.getItem("memo.settings.v1") ?? '{"version":1,"appearance":{}}'); s.appearance.mode = ${js(label)}; localStorage.setItem("memo.settings.v1", JSON.stringify(s)); })()`);
  const loaded = once("Page.loadEventFired");
  await send("Page.reload");
  await loaded;
  for (let attempt = 0; attempt < 50 && !(await evaluate("typeof window.__memoSheet === 'object'")); attempt++) await sleep(50);
  await frames(3);
}

async function open(mode, file) {
  await setMode(mode);
  await evaluate(`window.__memoFile.open(${js(file)})`);
  await sleep(500);
  await frames(3);
}

const typeKey = async () => {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "あ", text: "あ", unmodifiedText: "あ" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "あ" });
};

/** Types KEYS characters into the middle of a paragraph in view. Throws unless the text and, in なんクリ, the anchors after the caret moved by KEYS. */
async function typing(mode) {
  const at = await evaluate(`(() => { const s = window.__memoSheet; const at = s.text().indexOf("第40段。") + 30; s.focus(); s.select({ start: at, end: at }); return at; })()`);
  await frames(3);
  const start = await evaluate(`({ length: window.__memoSheet.text().length, last: window.__memoNotes().notes.at(-1)?.end ?? null, mounted: document.querySelectorAll("#notes .note").length })`);
  const before = await cpu();
  for (let i = 0; i < KEYS; i++) await typeKey();
  await frames(2);
  const after = await cpu();
  const end = await evaluate(`({ length: window.__memoSheet.text().length, last: window.__memoNotes().notes.at(-1)?.end ?? null, typed: window.__memoSheet.text().slice(${at}, ${at} + ${KEYS}) })`);
  if (end.length !== start.length + KEYS || end.typed !== "あ".repeat(KEYS)) throw new Error(`typing did not land: ${js([start, end.length])}`);
  if (mode === "nankuri" && (end.last !== start.last + KEYS || start.mounted === 0)) throw new Error(`the notes did not follow the typing: ${js([start, end])}`);
  return { task: ((after.task - before.task) * 1000) / KEYS, script: ((after.script - before.script) * 1000) / KEYS, layout: ((after.layout - before.layout) * 1000) / KEYS };
}

const toStart = async () => {
  await evaluate(`window.__memoSheet.select({ start: 0, end: 0 })`);
  await frames(3);
};
const wheel = () => send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 300, deltaX: 0, deltaY: 60 });
const scrollLeft = () => evaluate(`document.querySelector("#sheet .mms-scroller").scrollLeft`);

/** Wheels from the start of the text, one event per frame, and nothing else in the timed region. Throws unless the text scrolled. */
async function scrolling() {
  await toStart();
  await evaluate(`window.__frames = []; window.__stop = false; (function tick(t) { window.__frames.push(t); if (!window.__stop) requestAnimationFrame(tick); })(performance.now())`);
  const from = await scrollLeft();
  const before = await cpu();
  for (let i = 0; i < WHEELS; i++) {
    await wheel();
    await frames(1);
  }
  const after = await cpu();
  const stamps = await evaluate(`(window.__stop = true, window.__frames)`);
  const to = await scrollLeft();
  if (from - to < WHEELS * 20) throw new Error(`the text did not scroll: ${from} to ${to}`);
  const gaps = stamps.slice(1).map((t, i) => t - stamps[i]);
  return { task: ((after.task - before.task) * 1000) / WHEELS, script: ((after.script - before.script) * 1000) / WHEELS, longestFrame: Math.max(...gaps) };
}

/** The same scroll, untimed: in the frame after each wheel, reads where every mounted note sits against the column of its string. */
async function following() {
  await toStart();
  let off = 0;
  let mounted = 0;
  let seen = 0;
  for (let i = 0; i < WHEELS; i++) {
    await wheel();
    const state = await evaluate(`new Promise((done) => requestAnimationFrame(() => {
      const notes = window.__memoNotes().notes;
      const boxes = [...document.querySelectorAll("#notes .note")];
      const em = parseFloat(getComputedStyle(document.querySelector("#notes")).getPropertyValue("--note-em"));
      const placed = boxes.map((b) => {
        const note = notes[Number(b.querySelector(".note-number").textContent) - 1];
        const [last] = window.__memoSheet.rangeRects({ start: note.end - 1, end: note.end });
        const r = b.getBoundingClientRect();
        return { left: r.left, right: r.right, column: last.x + last.width / 2, em };
      }).sort((a, b) => b.right - a.right);
      // A note is right when its first column is centred under its string's column, or when it is pushed left and sits one gap from the note before it.
      const wrong = placed.filter((p, i) => Math.abs(p.right - p.em / 2 - p.column) > 0.6 && !(i > 0 && p.right < p.column && Math.abs(placed[i - 1].left - p.right - 1.5 * p.em) < 0.6)).length;
      done({ mounted: boxes.length, wrong });
    }))`);
    off += state.wrong;
    seen += state.mounted;
    mounted = Math.max(mounted, state.mounted);
  }
  if (seen === 0) throw new Error("no note was mounted during the scroll");
  return { mounted, off, seen };
}

const spread = (values) => `${round(median(values))} (${round(Math.min(...values))} to ${round(Math.max(...values))})`;

/** Self time by function while typing or scrolling, to name what bounds an event. Build with `vite build --minify false` to read the names. */
async function profileOf(mode, file, what) {
  await open(mode, file);
  const count = 300;
  if (what === "typing") await evaluate(`(() => { const s = window.__memoSheet; const at = s.text().indexOf("第40段。") + 30; s.focus(); s.select({ start: at, end: at }); })()`);
  else await evaluate(`window.__memoSheet.select({ start: 0, end: 0 })`);
  await frames(3);
  await send("Profiler.enable");
  await send("Profiler.setSamplingInterval", { interval: 100 });
  await send("Profiler.start");
  for (let i = 0; i < count; i++) {
    if (what === "typing") await typeKey();
    else {
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 300, deltaX: 0, deltaY: 60 });
      await frames(1);
    }
  }
  await frames(2);
  const { profile: taken } = await send("Profiler.stop");
  const self = new Map();
  const byId = new Map(taken.nodes.map((node) => [node.id, node]));
  const step = (taken.endTime - taken.startTime) / taken.samples.length / 1000;
  for (const id of taken.samples) {
    const { functionName, url } = byId.get(id).callFrame;
    const name = functionName === "" ? "(anonymous)" : functionName;
    const key = url === "" ? name : `${name} [page]`;
    self.set(key, (self.get(key) ?? 0) + step);
  }
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  console.log(`profile of ${count} ${what} events in ${mode}, self ms per event:`);
  for (const [name, ms] of top) console.log(`  ${(ms / count).toFixed(3)}  ${name}`);
}

try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Performance.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const loaded = once("Page.loadEventFired");
  await send("Page.navigate", { url: page });
  await loaded;
  await sleep(300);
  const text = documentText();
  const file = annotatedFile(text);
  console.log(`document: ${text.length} characters of text, ${NOTES} notes, file ${file.length} characters; window ${WIDTH}x${HEIGHT}; ${KEYS} keys and ${WHEELS} wheel events per run`);
  if (process.argv.includes("--profile")) {
    for (const what of ["typing", "scrolling"]) for (const mode of ["tate", "nankuri"]) await profileOf(mode, file, what);
  } else {
    const runs = { tate: { typing: [], scrolling: [] }, nankuri: { typing: [], scrolling: [] } };
    for (let r = 0; r < ROUNDS; r++) {
      for (const mode of r % 2 === 0 ? ["tate", "nankuri"] : ["nankuri", "tate"]) {
        await open(mode, file);
        runs[mode].typing.push(await typing(mode));
        await open(mode, file);
        runs[mode].scrolling.push(await scrolling());
      }
    }
    const followed = await following();
    for (const [mode, label] of [["tate", "縦組, the file with its markers and notes block as text"], ["nankuri", "なんクリ, 50 notes"]]) {
      const { typing: t, scrolling: w } = runs[mode];
      console.log(`${label}, median (range) of ${ROUNDS} runs, ms of main thread per event:`);
      console.log(`  typing     task ${spread(t.map((x) => x.task))}  script ${spread(t.map((x) => x.script))}  layout ${spread(t.map((x) => x.layout))}`);
      console.log(`  scrolling  task ${spread(w.map((x) => x.task))}  script ${spread(w.map((x) => x.script))}  longest frame ${round(Math.max(...w.map((x) => x.longestFrame)))} ms`);
    }
    console.log(`notes during one more scroll in なんクリ: at most ${followed.mounted} mounted at once; ${followed.seen} placements read in the frame after a wheel, ${followed.off} of them off their column`);
  }
} finally {
  ws.close();
  chrome.kill();
  await exited;
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
