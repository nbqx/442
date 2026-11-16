import { spawn } from "node:child_process";
import { inflateSync } from "node:zlib";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 900;
const HEIGHT = 700;
const root = new URL("..", import.meta.url).pathname;
const page = `${pathToFileURL(join(root, "dist/index.html")).href}?verify`;
const shots = join(root, "scripts/shots");
mkdirSync(shots, { recursive: true });

const failures = [];
let passed = 0;
const check = (ok, proves, detail) => {
  if (ok) passed += 1;
  else failures.push(proves);
  console.log(`${ok ? "ok  " : "FAIL"}  ${proves}${ok || detail === undefined ? "" : `\n      got ${JSON.stringify(detail)}`}`);
};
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
const profile = mkdtempSync(join(tmpdir(), "memo-verify-"));
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", `--window-size=${WIDTH},${HEIGHT}`, "about:blank"],
  { stdio: "ignore" },
);
const chromeExited = new Promise((resolve) => chrome.once("exit", resolve));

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
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error("the DevTools socket failed to open"));
});

let nextId = 1;
const waiting = new Map();
const waiters = new Map();
const problems = [];
ws.onmessage = (message) => {
  const msg = JSON.parse(message.data);
  if (msg.id !== undefined) {
    const { resolve, reject, method } = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) reject(new Error(`${method} was refused: ${msg.error.message}`));
    else resolve(msg.result);
    return;
  }
  if (msg.method === "Runtime.consoleAPICalled" && ["error", "assert", "warning"].includes(msg.params.type)) {
    problems.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  } else if (msg.method === "Runtime.exceptionThrown") {
    problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  } else if (msg.method === "Log.entryAdded" && ["error", "warning"].includes(msg.params.entry.level)) {
    problems.push(`log ${msg.params.entry.source} ${msg.params.entry.level}: ${msg.params.entry.text}`);
  }
  waiters.get(msg.method)?.splice(0).forEach((fn) => fn(msg.params));
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
const once = (method) => new Promise((resolve) => waiters.set(method, [...(waiters.get(method) ?? []), resolve]));

async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(`page threw on ${expression.slice(0, 80)}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value;
}
const frames = (count = 2) =>
  evaluate(`new Promise((done) => { let left = ${count}; const tick = () => (--left <= 0 ? done(true) : requestAnimationFrame(tick)); requestAnimationFrame(tick); })`);
async function waitFor(expression, proves, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression).catch(() => false)) {
      check(true, proves);
      return true;
    }
    await sleep(25);
  }
  check(false, proves, `timed out waiting for ${expression}`);
  return false;
}

const GUARDS = `
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI + " " + e.sample));
  window.__ctx = [];
  // queryLocalFonts never settles for a file:// page in headless Chrome, so the page takes the WebKit path: probing a curated list.
  window.queryLocalFonts = undefined;
  window.addEventListener("contextmenu", (e) => window.__ctx.push(e.defaultPrevented));
`;

async function load(navigate) {
  const loaded = once("Page.loadEventFired");
  await navigate();
  await loaded;
  for (let attempt = 0; attempt < 50 && !(await evaluate("typeof window.__memoSheet === 'object'")); attempt++) await sleep(50);
  await frames();
}
const reload = () => load(() => send("Page.reload"));

const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const KEYS = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, " ": 32, "=": 187, 0: 48, F11: 122 };
async function press(key, ...modifiers) {
  const mask = modifiers.reduce((sum, name) => sum + MODIFIER[name], 0);
  const letter = /^[a-z]$/i.test(key);
  const code = letter ? `Key${key.toUpperCase()}` : key === "=" ? "Equal" : key === "0" ? "Digit0" : key === " " ? "Space" : key;
  const base = { key, code, windowsVirtualKeyCode: letter ? key.toUpperCase().charCodeAt(0) : KEYS[key], modifiers: mask };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
  if (key === " ") await send("Input.dispatchKeyEvent", { type: "char", ...base, text: " " });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
const typeText = (text) => send("Input.insertText", { text });
async function rightClick(x, y) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "right", buttons: 2, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "right", buttons: 0, clickCount: 1 });
}
async function moveTo(x, y) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
}
async function click(x, y) {
  await moveTo(x, y);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}
async function capture(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot  scripts/shots/${name}.png`);
}

/** Decodes an 8-bit RGB or RGBA PNG, as Chrome writes them, into rows of pixels. */
function decodePng(buffer) {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const chunks = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("ascii", at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") chunks.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= channels ? out[y * stride + x - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const corner = y > 0 && x >= channels ? out[(y - 1) * stride + x - channels] : 0;
      const p = left + up - corner;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - corner);
      const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter];
      out[y * stride + x] = (value + predicted) & 255;
    }
  }
  return { width, height, channels, pixel: (x, y) => [...out.subarray(y * stride + x * channels, y * stride + x * channels + 3)] };
}

/** The pixels of a CSS-pixel rectangle of the page, at the device scale factor. */
async function pixels(rect) {
  const { data } = await send("Page.captureScreenshot", { format: "png", clip: { ...rect, scale: 1 } });
  return decodePng(Buffer.from(data, "base64"));
}
async function shot(name) {
  await frames();
  await capture(name);
}
async function shotWithCaretShown(name) {
  await frames();
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await evaluate("getComputedStyle(document.querySelector('.mms-caret')).opacity")) === "1") break;
    await sleep(20);
  }
  await capture(name);
}

const sheet = (expr) => evaluate(`window.__memoSheet.${expr}`);
const select = (start, end = start) => sheet(`select({ start: ${start}, end: ${end} })`);
const appearance = () => sheet("appearance()");
const visible = (selector) => `(() => { const m = document.querySelector(${js(selector)}); return !!m && !m.hidden; })()`;
const menuOpen = visible(".menu-root");
const subOpen = visible(".menu-sub");
const panelOpen = visible(".panel");
const promptOpen = visible(".prompt");
const allClosed = `!(${menuOpen}) && !(${subOpen}) && !(${panelOpen}) && !(${promptOpen})`;
const box = (selector) => evaluate(`(() => { const r = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; })()`);
const rowsOf = (selector) => evaluate(`[...document.querySelectorAll(${js(`${selector} .menu-row`)})].map((r) => [r.querySelector(".menu-label")?.textContent ?? r.textContent, r.disabled])`);
const rowCenter = (selector, label) =>
  evaluate(`(() => { const r = [...document.querySelectorAll(${js(selector)})].find((e) => e.textContent.startsWith(${js(label)})); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.x + Math.min(30, b.width / 2), y: b.y + b.height / 2, top: b.top, right: b.right, bottom: b.bottom }; })()`);
const focusIn = (selector) => evaluate(`document.querySelector(${js(selector)}).contains(document.activeElement)`);
const focusOnSink = () => evaluate("document.activeElement === document.querySelector('.mms-sink')");
const caretLook = () => evaluate("document.querySelector('.mms-caret').dataset.look");
const layout = () =>
  evaluate(`JSON.stringify([...document.querySelectorAll(".mms-para")].map((p) => [p.style.left, p.style.top, [...p.querySelectorAll("tspan[data-run]")].map((t) => t.getAttribute("x") + "," + t.getAttribute("y")).join(" ")]))`);
const glyphText = () => evaluate(`[...document.querySelectorAll(".mms-para")].map((p) => [...p.querySelectorAll("tspan[data-run]")].map((t) => t.textContent).join("")).join("\\n")`);
const caretStep = () =>
  evaluate(`(() => { const s = window.__memoSheet; s.select({ start: 1, end: 1 }); const a = s.caretRect(); s.select({ start: 2, end: 2 }); const b = s.caretRect(); return { dx: b.x - a.x, dy: b.y - a.y, width: a.width, height: a.height }; })()`);
const stored = () => evaluate(`JSON.parse(localStorage.getItem("memo.settings.v1") ?? "null")?.appearance ?? null`);
const settingText = (id) => evaluate(`document.querySelector('.setting[data-id=${js(id)}] .setting-value').textContent`);
const firstLineChars = () => evaluate(`(() => { const ys = [...document.querySelectorAll(".mms-para")][0].querySelectorAll("tspan[data-run]"); const first = ys[0].getAttribute("y"); return [...ys].filter((t) => t.getAttribute("y") === first).length; })()`);
const glyphSize = () => evaluate(`Number(document.querySelector(".mms-para tspan[font-size]").getAttribute("font-size"))`);
/** Each drawn run with the lead family and the size of the tspan that sets it. */
const runFaces = () =>
  evaluate(`[...document.querySelectorAll(".mms-para tspan[data-run]")].map((t) => ({ text: t.textContent, family: /^"([^"]+)"/.exec(t.parentElement.getAttribute("font-family"))?.[1] ?? null, size: Number(t.parentElement.getAttribute("font-size")) }))`);
const latinRuns = async () => (await runFaces()).filter((r) => /[A-Za-z]/.test(r.text));
const japaneseRuns = async () => (await runFaces()).filter((r) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(r.text));
const faceOf = (id) =>
  evaluate(`(() => { const f = document.querySelector('.setting[data-id=${js(id)}] .drop-face'); return { name: f.firstChild?.textContent ?? "", note: f.querySelector(".setting-unit")?.textContent ?? "", title: f.title }; })()`);
/** Independent of the app's own probe: a family is installed when it changes the width of a sample against two generic faces. */
const installedInPage = (family) =>
  evaluate(`(() => { const c = document.createElement("canvas").getContext("2d"); const w = (f) => { c.font = f; return c.measureText("Hamburgefonstiv 0123").width; }; return ["monospace", "serif"].some((g) => Math.abs(w('72px "' + ${js(family)} + '", ' + g) - w("72px " + g)) > 0.5); })()`);
const SERIF_CANDIDATES = ["Baskerville", "Palatino", "Georgia", "Times New Roman", "Didot", "Hoefler Text", "Iowan Old Style", "Charter", "Noto Serif", "Liberation Serif", "DejaVu Serif"];
const SANS_CANDIDATES = ["Helvetica Neue", "Avenir Next", "Optima", "Futura", "Gill Sans", "Arial", "Noto Sans", "Liberation Sans", "DejaVu Sans"];
const MIXED = "1905年、雑誌 Hototogisu に連載。The quick brown fox jumps over 13 lazy dogs. 全11話、約 340,000 字。";
async function caretSpan(start, end) {
  await select(start);
  const a = await sheet("caretRect()");
  await select(end);
  const b = await sheet("caretRect()");
  return b.x - a.x;
}
async function chooseFamily(id, typed, label) {
  const face = await rowCenter(`.setting[data-id=${js(id)}] .drop-face`, "");
  await click(face.x, face.y);
  await waitFor(`document.activeElement === document.querySelector('.setting[data-id=${js(id)}] .drop-filter')`, `the ${id} list opens with its filter focused`);
  await typeText(typed);
  await waitFor(`[...document.querySelectorAll('.setting[data-id=${js(id)}] .drop-option')].some((o) => o.textContent === ${js(label)})`, `typing ${typed} in the ${id} filter offers ${label}`);
  const option = await rowCenter(`.setting[data-id=${js(id)}] .drop-option`, label);
  await click(option.x, option.y);
  await waitFor(`document.querySelector('.setting[data-id=${js(id)}] .drop').dataset.open === 'false'`, `choosing ${label} closes the ${id} list`);
}

/** A point inside the glyph of a character of the first paragraph, `along` of the way through its box. */
const glyphPoint = (index, along = 0.5) =>
  evaluate(`(() => { const r = document.querySelector('.mms-para tspan[data-run="${index}"]').getBoundingClientRect(); return { x: r.x + r.width * ${along}, y: r.y + r.height / 2 }; })()`);

/** The surfaces rise 3 px into place over 140 ms; positions and pixels are read after that. */
const settle = () => sleep(220);
async function openMenuAt(x, y, proves) {
  await sheet("focus()");
  await rightClick(x, y);
  await waitFor(menuOpen, proves);
  await settle();
}
async function openPanel() {
  await openMenuAt(450, 200, "the menu opens to reach 設定…");
  const row = await rowCenter(".menu-root .menu-row", "設定");
  await click(row.x, row.y);
  await waitFor(`${panelOpen} && !(${menuOpen})`, "設定… opens the settings panel and hides the menu");
  await settle();
}
async function pick(id, label) {
  const face = await rowCenter(`.setting[data-id=${js(id)}] .drop-face`, "");
  await click(face.x, face.y);
  await waitFor(`document.querySelector('.setting[data-id=${js(id)}] .drop').dataset.open === 'true'`, `the ${id} list opens under its box`);
  await waitFor(`[...document.querySelectorAll('.setting[data-id=${js(id)}] .drop-option')].some((o) => o.textContent === ${js(label)})`, `the ${id} list offers ${label}`);
  const option = await rowCenter(`.setting[data-id=${js(id)}] .drop-option`, label);
  await click(option.x, option.y);
  await waitFor(`document.querySelector('.setting[data-id=${js(id)}] .drop').dataset.open === 'false'`, `choosing ${label} closes the ${id} list`);
}
async function closeAll(proves) {
  await press("Escape");
  await waitFor(allClosed, proves);
}

async function installFullscreenStub() {
  await evaluate(`(() => {
    const stub = { requested: 0, exited: 0, element: null };
    window.__fsStub = stub;
    Element.prototype.requestFullscreen = function () { stub.requested += 1; return Promise.resolve(); };
    document.exitFullscreen = () => { stub.exited += 1; return Promise.resolve(); };
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => stub.element });
    window.__setFullscreen = (on) => { stub.element = on ? document.documentElement : null; document.dispatchEvent(new Event("fullscreenchange")); };
  })()`);
}

const SAMPLE =
  "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。" +
  "吾輩はここで始めて人間というものを見た。しかもあとで聞くとそれは書生という人間中で一番獰悪な種族であったそうだ。" +
  "この書生というのは時々我々を捕えて煮て食うという話である。しかしその当時は何という考もなかったから別段恐しいとも思わなかった。\n" +
  "「ただ彼の掌に載せられてスーと持ち上げられた時、何だかフワフワした感じがあったばかりである。」掌の上で少し落ちついて書生の顔を見たのがいわゆる人間というものの見始であろう。" +
  "この時妙なものだと思った感じが今でも残っている。第一毛をもって装飾されべきはずの顔がつるつるしてまるで薬缶だ。\n" +
  "その後猫にもだいぶ逢ったがこんな片輪には一度も出会わした事がない。のみならず顔の真中があまりに突起している。そうしてその穴の中から時々ぷうぷうと煙を吹く。" +
  "どうも咽せぽくて実に弱った。これが人間の飲む煙草というものである事はようやくこの頃知った。\n\n" +
  "「……」と、彼は言った——。Hello, world を（ほぼ）三分で書いた。";

try {
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: GUARDS });
  await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  {
    const loaded = once("Page.loadEventFired");
    await send("Page.navigate", { url: page.replace("?verify", "") });
    await loaded;
    await frames();
    const plain = await evaluate("[typeof window.__memoSheet, !!document.querySelector('.mms-root')]");
    check(js(plain) === js(["undefined", true]), "without ?verify the app mounts and exposes no sheet handle on window", plain);
  }
  await load(() => send("Page.navigate", { url: page }));
  const platform = await evaluate("navigator.platform");
  console.log(`page  ${page}\nnote  platform ${platform}`);
  if (!/Mac/.test(platform)) throw new Error("this check drives macOS chords first and must run on macOS");

  {
    await sheet("focus()");
    check((await evaluate("document.querySelectorAll('style[data-memo-sheet]').length")) === 1, "the core's injected <style> element is in the page");
    const styled = await evaluate(`(() => { const s = getComputedStyle(document.querySelector(".mms-root")); return [s.position, s.backgroundColor, s.overflow]; })()`);
    check(js(styled) === js(["relative", "rgb(255, 255, 255)", "hidden"]), "the injected stylesheet applies under the CSP: the sheet is positioned white paper", styled);
    check((await evaluate("document.title")) === "無題", "an empty document shows no dirty marker in the title", await evaluate("document.title"));
    check(await focusOnSink(), "the sheet has focus on load");
    check((await caretLook()) === "blinking", "the caret blinks on the blank sheet");
    const type = (await appearance()).type;
    check(js(type) === js({ japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } }), "the default type passed to the core is Hiragino Mincho with the serif fallback class", type);
    check((await appearance()).preferLineLength === false, "out of the box the chosen size wins over the line's characters");
    await shotWithCaretShown("blank");
  }

  {
    await typeText("吾輩は猫である。");
    await frames();
    check((await sheet("text()")) === "吾輩は猫である。", "typed text reaches the core: text() is the typed text");
    check((await glyphText()) === "吾輩は猫である。", "the typed text is drawn as typeset SVG glyphs, one tspan per run", await glyphText());
    const svgStyle = await evaluate(`getComputedStyle(document.querySelector(".mms-svg")).display`);
    check(svgStyle === "block", "the engine's inline style attribute on the SVG applies under the CSP", svgStyle);
    const family = await evaluate(`document.querySelector(".mms-para tspan[font-family]").getAttribute("font-family")`);
    check(family.startsWith('"Hiragino Mincho ProN", "Noto Serif CJK JP"') && family.endsWith("serif"), "the glyphs are set in Hiragino Mincho, falling back to Noto Serif CJK JP and serif", family);
    await waitFor("document.title === '● 無題'", "the title shows the dirty marker after an edit");
  }

  {
    await evaluate("window.__ctx = []");
    await select(2);
    const placed = await sheet("offsetAt(400, 100)");
    await openMenuAt(400, 100, "a right click on the sheet opens the menu");
    const at = await box(".menu-root");
    check(Math.abs(at.x - 400) <= 1 && Math.abs(at.y - 100) <= 1, "the menu opens at the pointer", at);
    check(!(await evaluate(panelOpen)) && !(await evaluate(subOpen)), "a right click shows the menu alone: no settings panel and no ファイル menu");
    const ctx = await evaluate("window.__ctx");
    check(ctx.length > 0 && ctx.every((prevented) => prevented), "the browser's own context menu is suppressed on the sheet", ctx);
    check((await focusIn(".menu-root")) && (await caretLook()) === "steady", "the open menu holds focus while the sheet is suspended with a steady caret");
    const rows = await rowsOf(".menu-root");
    check(
      js(rows) === js([["ファイル", false], ["コピー", true], ["貼り付け", false], ["切り取り", true], ["すべて選択", false], ["検索…", false], ["置換…", false], ["全画面表示", false], ["設定…", false]]),
      "the root lists ファイル, the clipboard, find and replace, 全画面表示 and 設定…, with cut and copy disabled without a selection",
      rows,
    );
    check((await evaluate("document.querySelectorAll('.menu-root .menu-rule').length")) === 2, "two rules split the root into three groups");
    const keys = await evaluate(`[...document.querySelectorAll(".menu-root .menu-key")].map((k) => k.textContent)`);
    check(js(keys) === js(["›", "⌘C", "⌘V", "⌘X", "⌘A", "⌘F", "⌥⌘F", "⌃⌘F", "⌘K"]), "each row shows its shortcut, and ファイル shows ›", keys);
    await closeAll("Esc closes the menu in one press");
    check((await focusOnSink()) && (await caretLook()) === "blinking", "closing the menu resumes the sheet: focus is back and the caret blinks");
    await typeText("X");
    const expected = `${"吾輩は猫である。".slice(0, placed)}X${"吾輩は猫である。".slice(placed)}`;
    check(placed !== 2 && (await sheet("text()")) === expected, "after the menu closes, typing goes to the sheet at the caret the right click placed", [placed, await sheet("text()")]);
    await sheet("undo()");
  }

  {
    await select(0, 2);
    const onSelection = await glyphPoint(1);
    await openMenuAt(onSelection.x, onSelection.y, "a right click on a selected glyph opens the menu");
    const rows = await rowsOf(".menu-root");
    check(js(rows) === js([["コピー", false], ["貼り付け", false], ["切り取り", false]]), "over a selection the menu has exactly コピー, 貼り付け and 切り取り, all enabled", rows);
    const keys = await evaluate(`[...document.querySelectorAll(".menu-root .menu-key")].map((k) => k.textContent)`);
    check(js(keys) === js(["⌘C", "⌘V", "⌘X"]), "the selection menu shows the clipboard shortcuts", keys);
    const sel = await sheet("selection()");
    check(sel.anchor === 0 && sel.head === 2, "a right click inside the selection keeps it", sel);
    const copy = await rowCenter(".menu-root .menu-row", "コピー");
    await click(copy.x, copy.y);
    await waitFor(allClosed, "コピー closes the menu");
    await waitFor("navigator.clipboard.readText().then((t) => t === '吾輩').catch(() => false)", "コピー puts the selected text on the system clipboard");
    await select(0);
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await select(5, 12);
    const inside = await glyphPoint(8);
    await openMenuAt(inside.x, inside.y, "a right click on selected glyphs opens the menu");
    const kept = await sheet("selection()");
    check(kept.anchor === 5 && kept.head === 12 && js(await rowsOf(".menu-root")) === js([["コピー", false], ["貼り付け", false], ["切り取り", false]]), "a right click on the selected glyphs keeps the selection and shows the three clipboard rows", [kept, await rowsOf(".menu-root")]);
    await closeAll("Esc closes the selection menu");
    const outside = await glyphPoint(30, 0.25);
    const target = await sheet(`offsetAt(${outside.x}, ${outside.y})`);
    await openMenuAt(outside.x, outside.y, "a right click on other text opens the menu");
    const moved = await sheet("selection()");
    check(target === 30 && moved.anchor === 30 && moved.head === 30, "a right click on other text puts the caret where it was pressed", { target, moved });
    const rows = await rowsOf(".menu-root");
    check(rows.length === 9 && js(rows.filter(([label]) => label === "コピー" || label === "切り取り")) === js([["コピー", true], ["切り取り", true]]), "and shows the full menu with コピー and 切り取り disabled", rows);
    await closeAll("Esc closes the full menu");
    check((await sheet("selection()")).head === 30, "closing the menu keeps the caret the right click placed", await sheet("selection()"));

    await sheet("setText('前後の文章です')");
    await select(1);
    await send("Input.imeSetComposition", { text: "ねこ", selectionStart: 2, selectionEnd: 2 });
    const during = { selection: await sheet("selection()"), text: await sheet("text()") };
    const far = await glyphPoint(6);
    await rightClick(far.x, far.y);
    await sleep(100);
    check((await evaluate(allClosed)) && (await sheet("info().composing")) && js(await sheet("selection()")) === js(during.selection) && (await sheet("text()")) === during.text, "a right click on other text during a composition opens nothing and moves nothing", [during, await sheet("selection()")]);
    await send("Input.insertText", { text: "猫" });
    await sleep(50);
    await frames();
  }

  {
    await openMenuAt(400, 100, "the menu opens without a selection for the keyboard");
    await press("ArrowDown");
    await press("ArrowDown");
    check((await evaluate(`document.querySelector('.menu-root .menu-row[data-on="true"] .menu-label').textContent`)) === "貼り付け", "ArrowDown goes from ファイル to 貼り付け, skipping the disabled コピー", await evaluate(`document.querySelector('.menu-root .menu-row[data-on="true"] .menu-label')?.textContent`));
    await press("ArrowUp");
    await press("ArrowRight");
    await waitFor(subOpen, "ArrowRight on ファイル opens its menu");
    check((await evaluate(`document.querySelector('.menu-sub .menu-row[data-on="true"] .menu-label').textContent`)) === "新規", "the keys move into the ファイル menu at its first row");
    await press("ArrowLeft");
    await waitFor(`!(${subOpen}) && ${menuOpen}`, "ArrowLeft returns to the root and closes the ファイル menu");
    await closeAll("Esc closes the menu from the keyboard");
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await select(SAMPLE.indexOf("書生"));
    await frames();
    await openMenuAt(300, 160, "the menu opens over a page of text");
    const file = await rowCenter(".menu-root .menu-row", "ファイル");
    await moveTo(file.x, file.y);
    await waitFor(subOpen, "pointing at ファイル opens its menu beside the first");
    const [root, sub, firstSub] = [await box(".menu-root"), await box(".menu-sub"), await rowCenter(".menu-sub .menu-row", "新規")];
    check(Math.abs(sub.x - (root.right - 1)) <= 1 && Math.abs(firstSub.top - file.top) <= 1.5, "the ファイル menu sits to the right of the root with its first row level with ファイル", { root, sub, firstSub, file });
    check((await evaluate(`document.querySelector('.menu-root .menu-row[data-open="true"] .menu-label')?.textContent`)) === "ファイル", "the ファイル row stays tinted while its menu is open");
    check(js((await rowsOf(".menu-sub")).map(([l]) => l)) === js(["新規", "開く…", "保存", "別名で保存…"]), "the ファイル menu lists 新規, 開く…, 保存 and 別名で保存…", await rowsOf(".menu-sub"));
    await shot("menu-file");
    const ink = await evaluate(`(() => {
      const probe = (v) => { const d = document.createElement("div"); d.style.color = v; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
      const color = (sel, prop = "color") => getComputedStyle(document.querySelector(sel))[prop];
      return {
        ink: probe("var(--memo-ink)"), tone: probe("var(--tone)"), edge: probe("var(--edge)"),
        glyph: color(".mms-svg", "fill"), caret: color(".mms-caret", "backgroundColor"),
        rootRow: color(".menu-root .menu-row .menu-label"), subRow: color(".menu-sub .menu-row .menu-label"),
        border: color(".menu-root", "borderTopColor"), subBorder: color(".menu-sub", "borderTopColor"),
      };
    })()`);
    check(ink.ink === "rgb(128, 128, 128)" && ink.glyph === ink.ink && ink.caret === ink.ink, "the glyphs and the caret are the one ink property, #808080", ink);
    check(ink.rootRow === ink.tone && ink.subRow === ink.tone && ink.tone !== ink.ink, "the menu and the ファイル menu rows are the derived tone, paler than the ink", ink);
    check(ink.border === ink.edge && ink.subBorder === ink.edge, "the menus' outer borders are the derived edge colour", ink);
    const caretWidth = (await sheet("caretRect()")).width;
    check(caretWidth >= 1.5, "the caret is at least 1.5 px wide", caretWidth);

    const region = { x: root.x + 2, y: root.y + 2, width: root.width - 4, height: root.height - 4 };
    const over = await pixels(region);
    await evaluate("document.querySelector('.mms-text').style.visibility = 'hidden'");
    const bare = await pixels(region);
    await evaluate("document.querySelector('.mms-text').style.visibility = ''");
    let differing = 0;
    for (let y = 0; y < over.height; y += 2) for (let x = 0; x < over.width; x += 2) if (js(over.pixel(x, y)) !== js(bare.pixel(x, y))) differing += 1;
    check(over.width > 100 && differing === 0, "the menu is fully opaque: its pixels are the same with and without the text behind it", { differing, size: [over.width, over.height] });

    const copy = await rowCenter(".menu-root .menu-row", "コピー");
    await moveTo(copy.x, copy.y);
    await waitFor(`!(${subOpen})`, "pointing straight down at コピー closes the ファイル menu");
    await moveTo(file.x, file.y);
    await waitFor(subOpen, "pointing at ファイル again reopens it");
    const save = await rowCenter(".menu-sub .menu-row", "保存");
    const steps = 12;
    let crossedCopy = false;
    for (let i = 1; i <= steps; i++) {
      const x = file.x + ((save.x - file.x) * i) / steps;
      const y = file.y + ((save.y - file.y) * i) / steps;
      await moveTo(x, y);
      if (await evaluate(`document.elementFromPoint(${x}, ${y})?.closest('.menu-root .menu-row')?.textContent.startsWith('コピー') ?? false`)) crossedCopy = true;
      await sleep(16);
    }
    check(crossedCopy, "the diagonal path from ファイル to 保存 crosses the コピー row");
    await waitFor(`${subOpen} && document.querySelector('.menu-sub .menu-row[data-on="true"] .menu-label')?.textContent === '保存'`, "a diagonal move from ファイル reaches 保存 without the ファイル menu closing");
    await evaluate(`window.showSaveFilePicker = async (o) => { window.__saved = { name: "猫.txt", suggested: o.suggestedName }; return { name: "猫.txt", getFile: async () => new File([], "猫.txt"), createWritable: async () => ({ write: async (b) => { window.__saved.bytes = b.length; }, close: async () => {} }) }; }`);
    await click(save.x, save.y);
    await waitFor(allClosed, "choosing 保存 closes both menus");
    await waitFor("document.title === '猫.txt' && window.__saved.bytes > 0", "保存 runs from the ファイル menu: the file is written and the title names it");
  }

  {
    await openMenuAt(300, 160, "the menu opens again");
    const file = await rowCenter(".menu-root .menu-row", "ファイル");
    await moveTo(file.x, file.y);
    await waitFor(subOpen, "the ファイル menu opens");
    await closeAll("Esc from the ファイル menu closes both menus in one press");
    check(await focusOnSink(), "focus is back on the sheet after Esc from the ファイル menu");
  }

  {
    await typeText("未保存");
    const openFile = async (proves) => {
      await openMenuAt(300, 160, `the menu opens ${proves}`);
      const file = await rowCenter(".menu-root .menu-row", "ファイル");
      await moveTo(file.x, file.y);
      await waitFor(subOpen, `the ファイル menu opens ${proves}`);
    };
    const keptText = async () => (await sheet("text()")).includes("未保存") && (await evaluate("document.title")).startsWith("● ");
    const askRows = async () => (await rowsOf(".menu-sub")).map(([label]) => label);
    await openFile("over unsaved text");
    const fresh = await rowCenter(".menu-sub .menu-row", "新規");
    await click(fresh.x, fresh.y);
    await waitFor(`document.querySelector('.menu-sub .menu-row .menu-label').textContent === '新しく開きますか？'`, "新規 over unsaved text asks inside the ファイル menu instead of replacing it");
    check(js(await askRows()) === js(["新しく開きますか？"]), "the 新規 question is exactly one row", await askRows());
    await frames(3);
    check((await keptText()) && (await evaluate(subOpen)), "the click that chose 新規 did not also confirm it: the text and the unsaved mark stay and the question is still shown");
    const outside = { x: 8, y: 8 };
    await click(outside.x, outside.y);
    await waitFor(allClosed, "a click outside the menu dismisses the question");
    check(await keptText(), "a click outside keeps the text and the unsaved mark");

    await openFile("again for Esc");
    const freshEsc = await rowCenter(".menu-sub .menu-row", "新規");
    await click(freshEsc.x, freshEsc.y);
    await waitFor(`document.querySelector('.menu-sub .menu-row .menu-label').textContent === '新しく開きますか？'`, "新規 asks again");
    await closeAll("Esc dismisses the question");
    check(await keptText(), "Esc keeps the text and the unsaved mark");

    await openFile("to ask about 開く…");
    const opening = await rowCenter(".menu-sub .menu-row", "開く…");
    await click(opening.x, opening.y);
    await waitFor(`document.querySelector('.menu-sub .menu-row .menu-label').textContent === '別のファイルを開きますか？'`, "開く… over unsaved text asks inside the ファイル menu");
    check(js(await askRows()) === js(["別のファイルを開きますか？"]), "the 開く… question is exactly one row", await askRows());
    await closeAll("Esc dismisses the 開く… question");
    check(await keptText(), "the 開く… question left the text alone");

    await press("n", "meta");
    await frames(3);
    check((await evaluate(allClosed)) && (await sheet("text()")).includes("未保存"), "in the browser build Mod+N, which the browser keeps for a new window, is not registered: no menu opens and the text stays", await sheet("text()"));
    await openFile("to reach 新規 once more");
    const hints = await evaluate(`[...document.querySelectorAll(".menu-sub .menu-row")].map((r) => [r.querySelector(".menu-label")?.textContent, r.querySelector(".menu-key")?.textContent ?? ""])`);
    check(hints.find(([l]) => l === "新規")?.[1] === "" && hints.filter(([l]) => l !== "新規").every(([, k]) => k.length > 0), "in the browser build the 新規 row shows no shortcut hint and the other ファイル rows still show theirs", hints);
    const freshAgain = await rowCenter(".menu-sub .menu-row", "新規");
    await click(freshAgain.x, freshAgain.y);
    await waitFor(`document.querySelector('.menu-sub .menu-row .menu-label').textContent === '新しく開きますか？'`, "新規 from the menu asks again");
    await shot("question");
    await click(freshAgain.x, freshAgain.y);
    await waitFor("window.__memoSheet.text() === '' && document.title === '無題'", "a second click on the question row replaces the text and clears the unsaved mark");
    check(await evaluate(allClosed), "the menus close after the question is confirmed");
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await select(0);
    await shotWithCaretShown("horizontal");
    await openPanel();
    const [panel, ...rows] = [await box(".panel"), ...(await evaluate(`[...document.querySelectorAll(".setting")].map((r) => { const b = r.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; })`))];
    check(Math.abs(panel.x - 450) <= 1 && Math.abs(panel.y - 200) <= 1, "the panel opens where the menu stood", panel);
    check(rows.length === 12 && rows.every((r, i) => i === 0 || r.top >= rows[i - 1].bottom - 3.5), "the panel's twelve rows are stacked, each below the one before", rows);
    const names = await evaluate(`[...document.querySelectorAll(".setting")].map((r) => r.querySelector(".setting-name")?.textContent || r.textContent)`);
    check(js(names) === js(["文字サイズ", "行送り", "行の文字数", "行の文字数を優先", "モード", "揃え", "書体", "欧文書体", "欧文の大きさ", "和欧間", "禁則", "約物の詰め"]), "the panel lists the settings in the table's order", names);
    const values = await evaluate(`[...document.querySelectorAll(".setting-value")].map((v) => v.textContent)`);
    check(js(values) === js(["18px", "1.90字", "40字"]), "continuous values show their number with the unit, 行送り at 1.90字", values);
    const lines = await evaluate(`(() => { const ys = [...new Set([...document.querySelectorAll(".mms-para")][0].querySelectorAll("tspan[data-run]").values().map((t) => Number(t.getAttribute("y"))))]; return ys.slice(0, 2); })()`);
    check(lines.length === 2 && Math.abs(lines[1] - lines[0] - 1.9 * 18) < 0.01, "two consecutive lines on the sheet are 1.90 × 18 px apart", lines);
    const tones = await evaluate(`(() => { const c = (s) => getComputedStyle(document.querySelector(s)).color; return [c(".setting-name"), c(".setting-value"), c(".drop-face"), c(".menu-root .menu-row .menu-label")]; })()`);
    check(new Set(tones).size === 1, "a setting name, a setting value, a dropdown face and a menu row share one tone", tones);
    const face = await evaluate(`(() => { const f = document.querySelector('.setting[data-id="type"] .drop-face'); return { text: f.textContent, fits: f.scrollWidth <= f.clientWidth }; })()`);
    check(face.text === "ヒラギノ明朝 ProN" && face.fits, "the 書体 box shows the default Mincho by its Japanese name, in full", face);
    check(await focusIn(".panel"), "the panel takes keyboard focus");
    await shot("panel");

    const panelRegion = { x: panel.x + 2, y: panel.y + 2, width: panel.width - 4, height: panel.height - 4 };
    const over = await pixels(panelRegion);
    await evaluate("document.querySelector('.mms-text').style.visibility = 'hidden'");
    const bare = await pixels(panelRegion);
    await evaluate("document.querySelector('.mms-text').style.visibility = ''");
    let differing = 0;
    for (let y = 0; y < over.height; y += 2) for (let x = 0; x < over.width; x += 2) if (js(over.pixel(x, y)) !== js(bare.pixel(x, y))) differing += 1;
    check(differing === 0, "the panel is fully opaque over text", { differing });
  }

  {
    const row = await rowCenter('.setting[data-id="size"]', "文字サイズ");
    const before = await layout();
    const layouts = new Set([before]);
    const sizes = [];
    await moveTo(row.x, row.y);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: row.x, y: row.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x + i * 6, y: row.y, button: "left", buttons: 1 });
      await frames(1);
      layouts.add(await layout());
      sizes.push((await appearance()).size);
    }
    check(layouts.size >= 5, "dragging 文字サイズ changes where the glyphs are drawn across several frames", layouts.size);
    check(sizes.some((s) => !Number.isInteger(s)) && sizes.every((s, i) => i === 0 || s >= sizes[i - 1]), "while dragging, the size moves continuously, not in whole steps", sizes);
    const mid = await settingText("size");
    check(/^\d+\.\dpx$|^\d+px$/.test(mid), "the row shows the moving size with its unit", mid);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: row.x + 60, y: row.y, button: "left", buttons: 0, clickCount: 1 });
    await waitFor("Number.isInteger(window.__memoSheet.appearance().size) && window.__memoSheet.appearance().size > 18", "on release the size settles on a whole pixel above 18");
    const settledSize = (await appearance()).size;
    check((await stored())?.size === settledSize, "the release persists the settled size", { stored: await stored(), settledSize });
    await closeAll("Esc closes the panel after the drag");
    await reload();
    check((await appearance()).size === settledSize, "the settled size survives a reload", (await appearance()).size);
    await press("0", "meta");
    await waitFor("window.__memoSheet.appearance().size === 18", "Mod+0 returns to the standard size for the checks that follow");
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await openPanel();
    const name = await rowCenter('.setting[data-id="align"] .setting-name', "揃え");
    await click(name.x, name.y);
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'true'`, "clicking the 揃え name opens its list");
    await click(name.x, name.y);
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'false'`, "a second click closes it");
    const arrow = await box('.setting[data-id="align"] .drop-face');
    await click(arrow.right - 4, arrow.y + arrow.height / 2);
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'true'`, "clicking the ▾ opens the list");
    const kinsokuName = await rowCenter('.setting[data-id="kinsoku"] .setting-name', "禁則");
    await click(kinsokuName.x, kinsokuName.y);
    await waitFor(`document.querySelector('.setting[data-id="kinsoku"] .drop').dataset.open === 'true' && document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'false'`, "opening another list closes the first");
    const face = await rowCenter('.setting[data-id="align"] .drop-face', "");
    await click(face.x, face.y);
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'true'`, "clicking the 揃え box opens its list");
    const [faceBox, list] = [await box('.setting[data-id="align"] .drop-face'), await box('.setting[data-id="align"] .drop-list')];
    check(list.y >= faceBox.bottom && Math.abs(list.width - faceBox.width) <= 1, "the list opens directly under the box at the same width", { faceBox, list });
    const checked = await evaluate(`[...document.querySelectorAll('.setting[data-id="align"] .drop-option')].filter((o) => o.dataset.chosen === "true").map((o) => o.textContent)`);
    check(js(checked) === js(["両端揃え"]), "the chosen option carries the ✓", checked);
    const center = await rowCenter('.setting[data-id="align"] .drop-option', "中央揃え");
    await moveTo(center.x, center.y);
    await waitFor("window.__memoSheet.appearance().align === 'center'", "pointing at 中央揃え previews it on the sheet");
    check((await stored())?.align !== "center", "the preview is not persisted");
    await moveTo(center.x + 400, center.y + 200);
    await waitFor("window.__memoSheet.appearance().align === 'justify'", "leaving the list restores the committed alignment");
    await moveTo(center.x, center.y);
    await waitFor("window.__memoSheet.appearance().align === 'center'", "pointing again previews again");
    await closeAll("Esc closes the panel and the open list in one press");
    check((await appearance()).align === "justify", "Esc restores the alignment that was only previewed", (await appearance()).align);
  }

  {
    await openPanel();
    const face = await rowCenter('.setting[data-id="align"] .drop-face', "");
    await click(face.x, face.y);
    const [list, end] = [await box('.setting[data-id="align"] .drop-list'), await box('.setting[data-id="align"] .drop-option:last-child')];
    check(Math.abs(end.right - (list.right - 1)) <= 1 && Math.abs(end.bottom - (list.bottom - 1)) <= 1, "the last option reaches the list's right and bottom edges, so the list has no dead band", { list, end });
    await click(end.right - 1, end.bottom - 1);
    await waitFor("window.__memoSheet.appearance().align === 'end'", "a click in the far corner of a row chooses it");
    const size = await evaluate(`(() => { const o = getComputedStyle(document.querySelector('.drop-option')); const n = getComputedStyle(document.querySelector('.setting-name')); return [o.fontSize === n.fontSize, o.fontWeight]; })()`);
    check(size[0] && size[1] === "400", "options use the names' type: the same size, regular weight", size);
    await pick("align", "両端揃え");
    await closeAll("Esc closes the panel");
  }

  {
    await openPanel();
    const row = await rowCenter('.setting[data-id="linePitch"]', "行送り");
    await moveTo(row.x, row.y);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: row.x, y: row.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 4; i++) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x + i * 10, y: row.y, button: "left", buttons: 1 });
    await frames(3);
    check((await appearance()).linePitch > 1.9, "dragging 行送り widens the pitch on the sheet", (await appearance()).linePitch);
    await press("Escape");
    await waitFor(allClosed, "Esc during a drag closes the panel in one press");
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: row.x + 40, y: row.y, button: "left", buttons: 0, clickCount: 1 });
    await frames(3);
    check((await appearance()).linePitch === 1.9 && (await stored())?.linePitch === 1.9, "Esc during a drag restores the line pitch and persists nothing", [await appearance(), await stored()]);
  }

  {
    await openPanel();
    const face = await rowCenter('.setting[data-id="type"] .drop-face', "");
    await click(face.x, face.y);
    await waitFor(`document.querySelectorAll('.setting[data-id="type"] .drop-option').length > 0`, "the typeface list fills from the font catalog");
    check(await evaluate(`document.activeElement === document.querySelector('.setting[data-id="type"] .drop-filter')`), "the typeface list puts a filter input at its top and focuses it");
    await shot("panel-typeface");
    const labels = await evaluate(`[...document.querySelectorAll('.setting[data-id="type"] .drop-option')].map((o) => o.textContent)`);
    check(labels.includes("ヒラギノ明朝 ProN") && !labels.includes("Hiragino Mincho ProN"), "the typeface list shows Japanese names, not the names CSS is given", labels.slice(0, 6));
    const listWidth = await evaluate(`(() => { const l = document.querySelector('.setting[data-id="type"] .drop-list'); const cut = [...l.querySelectorAll('.drop-option')].filter((o) => o.scrollWidth > o.clientWidth).map((o) => o.textContent); return { cut, width: l.getBoundingClientRect().width }; })()`);
    check(listWidth.cut.length === 0, "no Japanese name in the typeface list is cut off", listWidth);
    await typeText("ヒラギノ");
    await waitFor(`(() => { const o = [...document.querySelectorAll('.setting[data-id="type"] .drop-option')].map((o) => o.textContent); return o.length > 0 && o.includes("ヒラギノ明朝 ProN") && o.every((t) => t.includes("ヒラギノ")); })()`, "typing a Japanese name in the filter narrows the families to it");
    await shot("panel-typeface-japanese");
    await press("Backspace");
    await press("Backspace");
    await press("Backspace");
    await press("Backspace");
    await typeText("hiragino mincho");
    await waitFor(`[...document.querySelectorAll('.setting[data-id="type"] .drop-option')].map((o) => o.textContent).includes("ヒラギノ明朝 ProN")`, "typing the name CSS is given finds the same family by its Japanese name");
    await closeAll("Esc closes the typeface list and the panel");
  }

  {
    await sheet(`setText(${js(MIXED)})`);
    await frames(3);
    await openPanel();
    const auto = await faceOf("latinType");
    const info = await sheet("info()");
    check(SERIF_CANDIDATES.includes(auto.name) && auto.note === "自動", "with Hiragino Mincho the 欧文書体 box names a serif candidate followed by a pale 自動", auto);
    check(info.latin.family === auto.name && info.latin.source === "auto", "the box names the family info() reports as paired", info.latin);
    check(await installedInPage(auto.name), `the paired ${auto.name} is installed, by a probe independent of the app's`);
    const latin = await latinRuns();
    const japanese = await japaneseRuns();
    check(latin.length > 0 && latin.every((r) => r.family === auto.name), `every Latin glyph in the SVG is set in ${auto.name}`, latin.slice(0, 3));
    check(japanese.length > 0 && japanese.every((r) => r.family === "Hiragino Mincho ProN"), "every Japanese glyph stays in Hiragino Mincho", japanese.slice(0, 3));
    check((await faceOf("latinSizing")).name === "控えめ", "欧文の大きさ is 控えめ out of the box");
    await shot("panel-latin");

    await evaluate("window.__inked = 0; { const read = CanvasRenderingContext2D.prototype.getImageData; CanvasRenderingContext2D.prototype.getImageData = function (...args) { window.__inked++; return read.apply(this, args); }; }");
    const sizeRow = await rowCenter('.setting[data-id="size"]', "文字サイズ");
    await moveTo(sizeRow.x, sizeRow.y);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: sizeRow.x, y: sizeRow.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 6; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: sizeRow.x + i * 8, y: sizeRow.y, button: "left", buttons: 1 });
      await frames(1);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: sizeRow.x + 48, y: sizeRow.y, button: "left", buttons: 0, clickCount: 1 });
    await frames(3);
    check((await appearance()).size > 18 && (await evaluate("window.__inked")) === 0, "dragging 文字サイズ relays the sheet and draws no ink sample: the pairing is not measured in a drag frame", [await appearance(), await evaluate("window.__inked")]);
    await closeAll("Esc closes the panel after the size drag");
    await press("0", "meta");
    await waitFor("window.__memoSheet.appearance().size === 18", "Mod+0 restores the size before the size policy is compared");
    await sheet("focus()");
    await select(MIXED.length);
    await typeText("abc");
    await frames(2);
    check((await evaluate("window.__inked")) === 0, "typing Latin text draws no ink sample either");
    await sheet(`setText(${js(MIXED)})`);
    await frames(3);

    const modest = { latin: await latinRuns(), japanese: await japaneseRuns(), span: await caretSpan(MIXED.indexOf("Hototogisu"), MIXED.indexOf("Hototogisu") + 10), sink: await evaluate("(Math.round(document.querySelector('.mms-sink').getBoundingClientRect().width) + 'px')") };
    await shot("mixed-modest");
    await openPanel();
    await pick("latinSizing", "高さをそろえる");
    await closeAll("Esc closes the panel after choosing 高さをそろえる");
    await frames(3);
    const match = { latin: await latinRuns(), japanese: await japaneseRuns(), span: await caretSpan(MIXED.indexOf("Hototogisu"), MIXED.indexOf("Hototogisu") + 10), sink: await evaluate("(Math.round(document.querySelector('.mms-sink').getBoundingClientRect().width) + 'px')") };
    await shot("mixed-match");
    const ratio = (match.latin[0]?.size ?? 0) / (modest.latin[0]?.size ?? 1);
    check(Math.abs(ratio - 1 / 0.9) < 0.01, "高さをそろえる sets the Latin glyphs one ninth larger than 控えめ", { modest: modest.latin[0], match: match.latin[0], ratio });
    check(match.japanese.every((r) => r.size === 18) && modest.japanese.every((r) => r.size === 18), "the Japanese glyphs stay 18 px under both policies", [modest.japanese[0], match.japanese[0]]);
    check(Math.abs(match.span / modest.span - ratio) < 0.01, "the caret moves across a Latin word by the same ratio as the glyphs, so the caret follows what is drawn", { modest: modest.span, match: match.span });
    check(modest.sink === "18px" && match.sink === "18px", "the sink keeps the 1 em box of the Japanese size under both policies", [modest.sink, match.sink]);
    check(Math.abs((await sheet("info().latin.scale")) * 18 - (match.latin[0]?.size ?? 0)) < 0.01, "info() reports the scale the Latin glyphs are drawn at", await sheet("info().latin"));

    await openPanel();
    await chooseFamily("type", "Kaku", "ヒラギノ角ゴ ProN");
    await frames(3);
    check((await stored())?.type?.japanese === "Hiragino Kaku Gothic ProN" && (await faceOf("type")).name === "ヒラギノ角ゴ ProN", "choosing ヒラギノ角ゴ ProN stores the name CSS is given and shows the Japanese one", [await stored(), await faceOf("type")]);
    const gothic = await faceOf("latinType");
    check(SANS_CANDIDATES.includes(gothic.name) && gothic.note === "自動", "switching the Japanese typeface to a Gothic pairs a sans candidate", gothic);
    check((await evaluate("window.__inked")) > 0, "a new Japanese typeface is measured: the ink counter sees the pairing");
    check((await latinRuns()).every((r) => r.family === gothic.name), `the Latin glyphs follow to ${gothic.name}`);
    await shot("panel-latin-gothic");
    await closeAll("Esc closes the panel before the reload");
    await reload();
    await openPanel();
    check((await stored())?.type?.japanese === "Hiragino Kaku Gothic ProN" && !JSON.stringify(await stored()).includes("ヒラギノ"), "after a reload the stored typeface is still the drawing name, and no label is stored", await stored());
    check((await faceOf("type")).name === "ヒラギノ角ゴ ProN", "after a reload the 書体 box shows the Japanese name", await faceOf("type"));
    await chooseFamily("type", "Mincho", "ヒラギノ明朝 ProN");

    await chooseFamily("latinType", "Georgia", "Georgia");
    await frames(3);
    const chosen = await faceOf("latinType");
    check(chosen.name === "Georgia" && chosen.note === "", "a chosen Latin family shows in the box without 自動", chosen);
    check((await latinRuns()).every((r) => r.family === "Georgia") && (await japaneseRuns()).every((r) => r.family === "Hiragino Mincho ProN"), "choosing Georgia sets the Latin glyphs in Georgia and leaves the Japanese in Hiragino Mincho");
    const chosenMatch = (await latinRuns())[0]?.size ?? 0;
    await pick("latinSizing", "控えめ");
    await frames(3);
    const chosenModest = (await latinRuns())[0]?.size ?? 0;
    check(Math.abs(chosenModest / chosenMatch - 0.9) < 0.01, "the size policy scales a chosen Latin family too", { chosenMatch, chosenModest });
    await pick("latinSizing", "高さをそろえる");
    await closeAll("Esc closes the panel after choosing Georgia");
    await reload();
    check(js((await appearance()).type.latin) === js({ kind: "family", family: "Georgia" }) && (await appearance()).latinSizing === "match", "the chosen Latin family and size policy survive a reload", await appearance());
    check((await sheet("info().latin.family")) === "Georgia", "after the reload the sheet sets the Latin in Georgia", await sheet("info().latin"));

    await evaluate(`(() => { const s = JSON.parse(localStorage.getItem("memo.settings.v1")); s.appearance.type.latin = { kind: "family", family: "No Such Latin Face" }; localStorage.setItem("memo.settings.v1", JSON.stringify(s)); })()`);
    await reload();
    const missing = await sheet("info().latin");
    check(missing.source === "missing" && missing.family === auto.name, `a stored family this machine lacks falls back to the paired ${auto.name}`, missing);
    check((await latinRuns()).every((r) => r.family === auto.name), "and the Latin glyphs are drawn in the paired family");
    await openPanel();
    const fallback = await faceOf("latinType");
    check(fallback.name === auto.name && fallback.note === "自動（代替）" && fallback.title.includes("No Such Latin Face"), "the box shows the paired family marked 自動（代替） and names the missing family on hover", fallback);
    await shot("panel-latin-missing");
    const reset = await rowCenter(".panel-reset", "デフォルト");
    await click(reset.x, reset.y);
    await waitFor(`window.__memoSheet.appearance().type.latin.kind === "auto" && window.__memoSheet.appearance().latinSizing === "modest"`, "デフォルトにする returns 欧文書体 to 自動 and 欧文の大きさ to 控えめ", 4000);
    await waitFor(`(() => { const f = document.querySelector('.setting[data-id="latinSizing"] .drop-face'); return f.textContent === "控えめ"; })()`, "the 欧文の大きさ box reads 控えめ after the reset");
    await closeAll("Esc closes the panel after the reset");
    await reload();
  }

  {
    const WAOU = "漢A字、a字 a";
    await sheet(`setText(${js(WAOU)})`);
    await frames(3);
    const lefts = () => evaluate(`[...document.querySelectorAll(".mms-para tspan[data-run]")].map((t) => t.getBoundingClientRect().left)`);
    check((await appearance()).waou === "quarter", "the appearance carries 和欧間 四分 out of the box", await appearance());
    const quarter = await lefts();
    await openPanel();
    check((await faceOf("waou")).name === "四分", "the 和欧間 box reads 四分 out of the box");
    await pick("waou", "なし");
    await frames(3);
    const none = await lefts();
    await pick("waou", "八分");
    await frames(3);
    const eighth = await lefts();
    await closeAll("Esc closes the panel after choosing 八分");
    const size = (await appearance()).size;
    const added = (lefts) => lefts.map((x, i) => Number((x - none[i]).toFixed(2)));
    const expected = (gap) => [0, 1, 2, 2, 2, 3, 3, 3].map((n) => Number((n * gap).toFixed(2)));
    check(none.length === 8 && js(added(quarter)) === js(expected(size / 4)), `四分 moves each glyph by a quarter of ${size} px per kanji-Latin boundary before it, and none after 、 or around the typed space`, { none, quarter: added(quarter) });
    check(js(added(eighth)) === js(expected(size / 8)), `八分 moves each glyph by an eighth of ${size} px per boundary`, added(eighth));
    check(quarter[1] - quarter[0] - (none[1] - none[0]) === size / 4 && quarter[4] - quarter[3] === none[4] - none[3] && quarter[6] - quarter[5] === none[6] - none[5], "the distance from 漢 to A grows by a quarter em, and neither a after 、 nor the typed space before a moves apart", [quarter.slice(0, 2), none.slice(0, 2)]);
    await reload();
    check((await appearance()).waou === "eighth" && (await stored())?.waou === "eighth", "八分 survives a reload", [await appearance(), await stored()]);
    await sheet(`setText(${js(WAOU)})`);
    await frames(3);
    check(js(added(await lefts())) === js(expected(size / 8)), "after the reload the sheet is laid out with 八分", added(await lefts()));
    await openPanel();
    await pick("waou", "四分");
    await closeAll("Esc closes the panel after returning to 四分");
  }

  {
    await sheet(`setText(${js("東京Tokyoで2024年にAPIを公開した。macOSとWindowsで動く。")})`);
    const before = await appearance();
    const GLYPHS = `[...document.querySelectorAll(".mms-para tspan[data-run]")].map((t) => {
      const r = t.getBoundingClientRect();
      const p = t.ownerSVGElement.createSVGPoint();
      p.x = Number(t.getAttribute("x"));
      p.y = Number(t.getAttribute("y"));
      return { text: t.textContent, rotated: t.getAttribute("rotate") === "90", left: r.left, originX: p.matrixTransform(t.ownerSVGElement.getScreenCTM()).x };
    })`;
    const offsets = [];
    for (const latin of [{ kind: "auto" }, { kind: "family", family: "Georgia" }, { kind: "family", family: "Helvetica Neue" }]) {
      for (const latinSizing of ["modest", "match"]) {
        await sheet(`setAppearance(${js({ ...before, direction: "tbRl", size: 28, latinSizing, type: { ...before.type, latin } })})`);
        await frames(3);
        const glyphs = await evaluate(GLYPHS);
        const lefts = glyphs.filter((g) => !g.rotated && /[\u3040-\u30ff\u4e00-\u9fff]/.test(g.text)).map((g) => g.left);
        const rotated = glyphs.filter((g) => g.rotated);
        const columnLeft = (g) => Math.max(...lefts.filter((l) => l <= g.originX + 1));
        const em = rotated.map((g) => (g.originX - columnLeft(g)) / 28);
        offsets.push({ latin: (await sheet("info().latin")).family, latinSizing, em: [Math.min(...em), Math.max(...em)] });
      }
    }
    console.log(`note  rotated Latin baselines from the column's left edge, in em: ${offsets.map((o) => `${o.latin} ${o.latinSizing} ${o.em.map((e) => e.toFixed(4)).join("..")}`).join("; ")}`);
    check(offsets.length === 6 && new Set(offsets.map((o) => o.latin)).size === 3 && offsets.every((o) => Math.abs(o.em[0] - 0.12) * 28 < 0.5 && Math.abs(o.em[1] - 0.12) * 28 < 0.5), "in vertical writing every rotated Latin baseline is 0.12 em of 28 px from its column's left edge, for three Latin faces under both size policies", offsets);
    await sheet(`setAppearance(${js(before)})`);
    await frames(2);
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    const horizontal = await layout();
    const lrTb = await caretStep();
    check(lrTb.dx > 10 && lrTb.dy === 0, "in horizontal writing the next character is to the right", lrTb);
    await openPanel();
    const modes = await evaluate(`(async () => { const face = document.querySelector('.setting[data-id="mode"] .drop-face'); return { name: document.querySelector('.setting[data-id="mode"] .setting-name').textContent, shown: face.firstChild.textContent, options: [...document.querySelectorAll('.setting[data-id="mode"] .drop-option')].map((o) => o.textContent) }; })()`);
    check(modes.name === "モード" && modes.shown === "横組", "the panel has モード where 組方向 was, showing 横組 out of the box", modes);
    await pick("mode", "縦組");
    const offered = await evaluate(`[...document.querySelectorAll('.setting[data-id="mode"] .drop-option')].map((o) => o.textContent)`);
    check(js(offered) === js(["横組", "縦組", "なんクリ"]), "モード offers 横組, 縦組 and なんクリ", offered);
    await waitFor("document.querySelector('#sheet').classList.contains('turning')", "switching モード fades the sheet out");
    await waitFor("window.__memoSheet.appearance().direction === 'tbRl' && document.querySelector('.mms-root').dataset.direction === 'tbRl'", "after the fade the sheet is laid out vertically");
    await waitFor("!document.querySelector('#sheet').classList.contains('turning')", "and fades back in");
    const transform = await evaluate("getComputedStyle(document.querySelector('#sheet')).transform");
    check(transform === "none", "the sheet is never rotated", transform);
    check(await evaluate(panelOpen), "the panel stays open over the vertical text");
    await frames(20);
    await shot("panel-vertical");
    await closeAll("Esc closes the panel over vertical text");
    const tbRl = await caretStep();
    check(tbRl.dx === 0 && tbRl.dy > 10 && tbRl.width > tbRl.height, "in vertical writing the next character is below and the caret is a horizontal bar", tbRl);
    check((await layout()) !== horizontal, "the vertical layout places the glyphs differently");
    await reload();
    check((await appearance()).direction === "tbRl" && (await stored()).mode === "tate" && !("direction" in (await stored())), "縦組 survives a reload, stored as the mode", [(await appearance()).direction, await stored()]);
    await openPanel();
    await pick("mode", "横組");
    await waitFor("window.__memoSheet.appearance().direction === 'lrTb'", "横組 returns to horizontal writing");
    await closeAll("Esc closes the panel");
  }

  {
    const settings = [
      ["align", "中央揃え", "了。", (a) => a.align === "center", "align is center"],
      ["kinsoku", "しない", `${"あ".repeat(39)}い。`, (a) => a.kinsoku === false, "kinsoku is off"],
      ["punctuation", "なし", "「あ」、「い」。（う）", (a) => a.punctuation === "full", "punctuation is full"],
    ];
    for (const [id, label, text, holds, what] of settings) {
      await sheet(`setText(${js(text)})`);
      await frames();
      const before = await layout();
      await openPanel();
      await pick(id, label);
      await closeAll(`Esc closes the panel after choosing ${label}`);
      check(holds(await appearance()), `choosing ${label} changes the appearance: ${what}`, await appearance());
      check((await layout()) !== before, `choosing ${label} changes where the glyphs are drawn`, [before, await layout()]);
    }
    await reload();
    const kept = await appearance();
    check(kept.align === "center" && !kept.kinsoku && kept.punctuation === "full", "every chosen setting survives a reload", kept);
    await openPanel();
    await pick("align", "両端揃え");
    await pick("kinsoku", "する");
    await pick("punctuation", "連続するときのみ");
    await closeAll("Esc closes the panel after restoring the defaults");
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await select(5, 9);
    const defaults = await appearance();
    const defaultLayout = await layout();
    const history = await sheet("info().canUndo");
    await press("k", "meta");
    await waitFor(panelOpen, "Mod+K opens the panel over a selection");
    await settle();
    await pick("align", "中央揃え");
    await pick("punctuation", "すべて");
    const check1 = await rowCenter('.setting[data-id="preferLineLength"]', "");
    await click(check1.x + 100, check1.y);
    await pick("mode", "縦組");
    await waitFor("window.__memoSheet.appearance().direction === 'tbRl'", "the direction is vertical before the reset");
    const gapRow = await rowCenter('.setting[data-id="linePitch"]', "行送り");
    await moveTo(gapRow.x, gapRow.y);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: gapRow.x, y: gapRow.y, button: "left", buttons: 1, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: gapRow.x + 40, y: gapRow.y, button: "left", buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: gapRow.x + 40, y: gapRow.y, button: "left", buttons: 0, clickCount: 1 });
    await waitFor("window.__memoSheet.appearance().linePitch > 1.9", "the line pitch is wider before the reset");
    const changed = await appearance();
    check(changed.align === "center" && changed.punctuation === "half" && changed.preferLineLength && changed.direction === "tbRl", "several settings, the box and the direction differ from the defaults", changed);
    const face = await rowCenter('.setting[data-id="align"] .drop-face', "");
    await click(face.x, face.y);
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'true'`, "a list is open before the reset");
    const reset = await rowCenter(".panel-reset", "デフォルト");
    await click(reset.x, reset.y);
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'false'`, "デフォルトにする closes the open list");
    await waitFor(`JSON.stringify(window.__memoSheet.appearance()) === ${js(JSON.stringify(defaults))}`, "デフォルトにする returns appearance() to the default value, easing and fading there", 4000);
    await sleep(300);
    await frames(3);
    check((await layout()) === defaultLayout, "the layout after the reset matches the default layout");
    const storedDefaults = { mode: "yoko", ...Object.fromEntries(Object.entries(defaults).filter(([key]) => key !== "direction")) };
    check(js(await stored()) === js(storedDefaults), "the defaults are persisted, with 横組 as the mode", await stored());
    const selection = await sheet("selection()");
    check((await sheet("text()")) === SAMPLE && selection.anchor === 5 && selection.head === 9 && (await sheet("info().canUndo")) === history, "the reset leaves the text, the selection and the undo history alone", selection);
    await closeAll("Esc closes the panel after the reset");
    await reload();
    check(js(await appearance()) === js(defaults), "the defaults survive a reload", await appearance());
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await select(10);
    await press("k", "meta");
    await waitFor(panelOpen, "Mod+K opens the settings panel");
    await settle();
    const [caret, panel] = [await sheet("caretRect()"), await box(".panel")];
    check(Math.abs(panel.x - caret.x) <= 1 && panel.y >= caret.y + caret.height && panel.y <= caret.y + caret.height + 8, "Mod+K opens the panel just below the caret", { panel, caret });
    check(await evaluate(`document.querySelector('.setting[data-id="size"]').dataset.on === 'true'`), "the keyboard starts on the first row");
    await press("ArrowDown");
    check(await evaluate(`document.querySelector('.setting[data-id="linePitch"]').dataset.on === 'true'`), "ArrowDown moves to 行送り");
    const gap = (await appearance()).linePitch;
    await press("ArrowRight");
    await waitFor(`window.__memoSheet.appearance().linePitch === ${Math.round((gap + 0.05) * 100) / 100}`, "ArrowRight on 行送り widens it by one step on the sheet");
    check((await stored()).linePitch === Math.round((gap + 0.05) * 100) / 100, "a keyboard step is persisted", await stored());
    await shot("panel-keyboard");
    await press("ArrowLeft");
    await waitFor(`window.__memoSheet.appearance().linePitch === ${gap}`, "ArrowLeft narrows it back");
    for (let i = 0; i < 4; i++) await press("ArrowDown");
    await press("Enter");
    await waitFor(`document.querySelector('.setting[data-id="align"] .drop').dataset.open === 'true'`, "Enter on 揃え opens its list");
    await press("ArrowDown");
    await waitFor("window.__memoSheet.appearance().align === 'start'", "ArrowDown in the list previews the next option");
    await press("Escape");
    await waitFor(allClosed, "Esc closes the panel from an open list");
    check((await appearance()).align === "justify", "Esc restores the previewed alignment", (await appearance()).align);
    check(await focusOnSink(), "focus returns to the sheet after the panel");
    await press("k", "meta");
    await waitFor(panelOpen, "Mod+K opens the panel again");
    await press("k", "meta");
    await waitFor(allClosed, "Mod+K again closes it");
  }

  {
    await send("Emulation.setDeviceMetricsOverride", { width: 560, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    await sheet(`setText(${js("あ".repeat(120))})`);
    await frames(3);
    const sizeFirst = { chars: await firstLineChars(), size: await glyphSize(), info: await sheet("info()") };
    check(sizeFirst.size === 18 && sizeFirst.chars < 40 && sizeFirst.info.reduced.chars, "in a narrow window with the box off, the glyphs keep 18 px and the line gets fewer than 40 characters", sizeFirst);
    await openPanel();
    check(/^\d+字 自動$/.test(await settingText("measure")), "the 行の文字数 row shows the effective count marked 自動", await settingText("measure"));
    const box = await rowCenter('.setting[data-id="preferLineLength"]', "");
    await click(box.x + 100, box.y);
    await waitFor("window.__memoSheet.appearance().preferLineLength === true", "clicking the 行の文字数を優先 row turns it on");
    await frames(3);
    const charsFirst = { chars: await firstLineChars(), size: await glyphSize(), info: await sheet("info()") };
    check(charsFirst.chars === 40 && charsFirst.size < 18 && charsFirst.info.reduced.size, "with the box on, the line keeps 40 characters at a smaller glyph size", charsFirst);
    check(/^\d+(\.\d)?px 自動$/.test(await settingText("size")), "the 文字サイズ row shows the effective size marked 自動", await settingText("size"));
    check(await evaluate(`document.querySelector('.setting[data-id="preferLineLength"] .setting-box').dataset.checked === 'true'`), "the box is filled when on");
    await shot("panel-narrow");
    await closeAll("Esc closes the panel in the narrow window");
    await reload();
    check((await appearance()).preferLineLength === true, "行の文字数を優先 survives a reload");
    await sheet("focus()");
    await press("k", "meta");
    await waitFor(panelOpen, "Mod+K opens the panel to turn the box off");
    for (let i = 0; i < 3; i++) await press("ArrowDown");
    await press(" ");
    await waitFor("window.__memoSheet.appearance().preferLineLength === false", "Space toggles the box from the keyboard");
    await closeAll("Esc closes the panel");
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await frames();
    const before = await layout();
    const size = (await appearance()).size;
    await press("=", "meta");
    await frames();
    check((await appearance()).size > size, "Mod+= enlarges the type to the next step", (await appearance()).size);
    check((await layout()) !== before, "the larger size relays the glyphs");
    await press("0", "meta");
    await frames();
    check((await appearance()).size === 18, "Mod+0 restores the standard size", (await appearance()).size);
  }

  {
    await sheet("setText('猫と犬と猫')");
    await select(1);
    await frames();
    const caret = await sheet("caretRect()");
    await press("f", "meta");
    await waitFor(promptOpen, "Mod+F opens the find panel");
    await settle();
    const corner = async () => {
      const [p, w] = await Promise.all([box(".prompt"), evaluate("[innerWidth, innerHeight]")]);
      return { left: p.x, gap: w[1] - (p.y + p.height), p, w };
    };
    const findAt = await corner();
    check(findAt.left > 0 && findAt.left <= 40 && Math.abs(findAt.gap - findAt.left) <= 1, "the find panel opens at the window's bottom left, as far from the bottom as from the left", { findAt, caret });
    const look = await evaluate(`(() => { const s = getComputedStyle(document.querySelector(".prompt")); return [s.backgroundColor, s.borderTopWidth, s.borderTopStyle, s.boxShadow, s.borderRadius]; })()`);
    check(js(look) === js(["rgb(255, 255, 255)", "1px", "dotted", "none", "0px"]), "the find panel is white paper in a 1 px dotted edge, with no shadow", look);
    const words = await evaluate(`[document.querySelector(".prompt-field").placeholder, document.querySelector(".prompt-help").textContent]`);
    check(js(words) === js(["検索する文字", "Enter 次へ　Shift+Enter 前へ"]), "the field says what to type, and the keys sit on a line of their own below it", words);
    await typeText("猫");
    await waitFor("document.querySelectorAll('.mms-highlight, .mms-highlight-current').length === 2", "typing in find highlights both matches on the sheet");
    const found = await sheet("selection()");
    check(found.anchor === 4 && found.head === 5 && (await focusIn(".prompt")), "select() works while suspended: the next match is selected with focus still in the panel", found);
    check((await evaluate("[document.querySelectorAll('.mms-highlight-current').length, document.querySelectorAll('.mms-selection').length].join()")) === "1,0", "the selected match is outlined while the panel has focus, with no selection fill over it");
    check((await evaluate("document.querySelector('.prompt-status').textContent")) === "2 / 2", "the status counts the matches", await evaluate("document.querySelector('.prompt-status').textContent"));
    const countAt = await evaluate(`(() => { const f = document.querySelector(".prompt-field").getBoundingClientRect(), c = document.querySelector(".prompt-status").getBoundingClientRect(); return { f: [f.left, f.right, f.top, f.bottom], c: [c.left, c.top, c.bottom] }; })()`);
    check(countAt.c[0] >= countAt.f[1] && countAt.c[1] >= countAt.f[2] - 2 && countAt.c[2] <= countAt.f[3] + 2, "the count sits right of the search field, on its line", countAt);
    await press("Enter");
    check((await sheet("selection()")).anchor === 0, "Enter goes to the next match, wrapping", await sheet("selection()"));
    await press("Escape");
    await waitFor(allClosed, "Esc closes the find panel");
    const restored = await sheet("selection()");
    check(restored.anchor === 1 && restored.head === 1, "Esc restores the selection from before the search", restored);
    check((await evaluate("document.querySelectorAll('.mms-highlight, .mms-highlight-current').length")) === 0, "Esc clears the highlights");
    check(await focusOnSink(), "the sheet has focus again after find");

    await openMenuAt(300, 100, "the menu opens to reach 検索…");
    const find = await rowCenter(".menu-root .menu-row", "検索");
    await click(find.x, find.y);
    await waitFor(`${promptOpen} && !(${menuOpen})`, "検索… in the menu opens the find panel in its place");
    await settle();
    const where = await corner();
    check(js(where) === js(findAt), "the find panel opened from the menu is at the same bottom left, not at the menu", where);
    await closeAll("Esc closes the find panel opened from the menu");

    await sheet(`setText("猫\\n猫")`);
    await frames();
    const [line0] = await sheet("rangeRects({ start: 0, end: 1 })");
    const [line1] = await sheet("rangeRects({ start: 2, end: 3 })");
    const pitch = line1.y - line0.y;
    const panelMiddle = findAt.p.y + findAt.p.height / 2;
    const down = Math.round((panelMiddle - line0.y - line0.height / 2) / pitch);
    await sheet(`setText("猫" + "\\n".repeat(${down}) + "猫")`);
    await select(0);
    await frames();
    await press("f", "meta");
    await waitFor(promptOpen, "Mod+F opens find over a hit at the bottom left");
    await typeText("猫");
    await waitFor("document.querySelectorAll('.mms-highlight-current').length === 1", "find highlights the first hit");
    const covering = async () => {
      await settle();
      return evaluate(`(() => { const p = document.querySelector(".prompt").getBoundingClientRect(), c = document.querySelector(".mms-highlight-current").getBoundingClientRect(); return { top: p.top, gap: innerHeight - p.bottom, left: p.left, under: c.right > p.left && c.left < p.right && c.bottom > p.top && c.top < p.bottom }; })()`);
    };
    const atFirst = await covering();
    check(!atFirst.under && Math.abs(atFirst.left - findAt.left) <= 1 && Math.abs(atFirst.gap - findAt.gap) <= 1, "with the hit at the top, the find panel stays at the bottom left", atFirst);
    await press("Enter");
    const atSecond = await covering();
    check(!atSecond.under && Math.abs(atSecond.left - findAt.left) <= 1 && Math.abs(atSecond.top - findAt.left) <= 1, "a hit that would be under the panel moves the panel to the top left", { atSecond, down });
    await press("Enter");
    const back = await covering();
    check(!back.under && Math.abs(back.gap - findAt.gap) <= 1, "the panel goes back to the bottom left once the hit is clear of it", back);
    await closeAll("Esc closes find");
  }

  {
    await sheet("setText('')");
    await typeText("猫と犬と猫");
    await press("f", "meta", "alt");
    await waitFor(promptOpen, "Mod+Alt+F opens the replace panel");
    check((await evaluate("document.querySelectorAll('.prompt-field').length")) === 2, "replace shows two fields");
    await typeText("猫");
    await press("Tab");
    check(await evaluate("document.activeElement === document.querySelectorAll('.prompt-field')[1]"), "Tab moves to the replacement field");
    const underlines = await evaluate(`[...document.querySelectorAll(".prompt-row")].map((r) => [getComputedStyle(r).borderBottomWidth, getComputedStyle(r).borderBottomColor])`);
    check(underlines.length === 2 && underlines.every(([w]) => w === "1px") && underlines[1][1] === "rgb(128, 128, 128)" && underlines[0][1] !== underlines[1][1], "each field is a 1 px underline, in full ink under the field being typed in", underlines);
    check((await evaluate(`document.querySelector(".prompt-help").textContent`)) === "Enter 1件　Alt+Enter すべて", "replace names its own keys", null);
    await typeText("鳥");
    await press("Enter");
    check((await sheet("text()")) === "鳥と犬と猫" && (await focusIn(".prompt")), "edit() works while suspended: Enter replaces the current match with focus in the panel", await sheet("text()"));
    await press("Enter", "alt");
    await waitFor("window.__memoSheet.text() === '鳥と犬と鳥'", "Alt+Enter replaces every remaining match");
    await press("Escape");
    await waitFor(allClosed, "Esc closes the replace panel");
    await press("z", "meta");
    check((await sheet("text()")) === "鳥と犬と猫", "one Mod+Z undoes the whole replace all", await sheet("text()"));
    await press("z", "meta");
    check((await sheet("text()")) === "猫と犬と猫", "a second Mod+Z undoes the single replacement", await sheet("text()"));
    await press("z", "meta", "shift");
    await press("z", "meta", "shift");
    check((await sheet("text()")) === "鳥と犬と鳥", "Mod+Shift+Z redoes both", await sheet("text()"));
    await press("z", "meta");
    await press("z", "meta");
    await press("z", "meta");
    check((await sheet("text()")) === "" && !(await sheet("info().canUndo")), "Mod+Z walks back to the empty sheet", await sheet("text()"));
  }

  {
    await sheet("setText('あい')");
    await sheet("focus()");
    await select(1);
    await press("Tab");
    await frames(2);
    check((await sheet("text()")) === "あ\tい" && (await sheet("selection()")).head === 2, "Tab inserts one tab character at the caret and puts the caret after it", [await sheet("text()"), await sheet("selection()")]);
    check(await focusOnSink(), "focus stays in the sheet after Tab");
    const x = await evaluate(`[...document.querySelectorAll(".mms-para tspan[data-run]")].map((t) => Number(t.getAttribute("x")))`);
    const em = (await sheet("info().effectiveSize"));
    check(Math.abs(x[2] - (x[0] + em) - 2 * em) < 0.01, "the glyph after the tab starts 2 em after the end of the glyph before it", { x, em });
    const caretGap = await (async () => {
      await select(1);
      const a = await sheet("caretRect()");
      await select(2);
      const b = await sheet("caretRect()");
      return b.x - a.x;
    })();
    check(Math.abs(caretGap - 2 * em) < 0.01, "the caret before and after the tab is 2 em apart", caretGap);
    await select(2);
    await press("z", "meta");
    check((await sheet("text()")) === "あい", "one undo removes the tab", await sheet("text()"));
    await select(1);
    await press("Tab");
    await typeText("う");
    check((await sheet("text()")) === "あ\tうい" && (await focusOnSink()), "typing continues after the tab", await sheet("text()"));
    await select(0, 2);
    await press("Tab");
    check((await sheet("text()")) === "\tうい", "Tab replaces a selection", await sheet("text()"));
    await press("Tab", "shift");
    check((await sheet("text()")) === "\tうい" && (await focusOnSink()), "Shift+Tab changes nothing and keeps focus in the sheet", await sheet("text()"));
    const tabbed = "\tあ\t\tい\t\n\t\n" + "あ".repeat(39) + "\t\tう";
    await sheet(`setText(${js(tabbed)})`);
    check((await sheet("text()")) === tabbed, "text with tabs, as a file brings it, comes back from the sheet unchanged");

    await openPanel();
    const onRow = () => evaluate(`document.querySelector(".setting[data-on='true']")?.dataset.id ?? (document.querySelector(".panel-reset[data-on='true']") ? "reset" : null)`);
    const inPanel = () => focusIn(".panel");
    const rowsSeen = [];
    let stayed = true;
    for (let i = 0; i < 15; i++) {
      await press("Tab");
      stayed = stayed && (await inPanel()) && (await evaluate(panelOpen));
      rowsSeen.push(await onRow());
    }
    console.log(`note  Tab in the settings panel visits ${rowsSeen.join(", ")}`);
    check(stayed, "with the panel open, 15 Tab presses keep document.activeElement inside the panel and the panel open", rowsSeen);
    check(rowsSeen[0] === "size" && rowsSeen[12] === "reset" && rowsSeen[13] === "size" && new Set(rowsSeen).size === 13, "Tab moves through every row of the panel, デフォルトにする included, and wraps to the first", rowsSeen);
    await press("Tab", "shift");
    check((await onRow()) === "size" && (await inPanel()), "Shift+Tab moves back a row and stays in the panel", await onRow());
    await press("Tab", "shift");
    check((await onRow()) === "reset" && (await inPanel()), "Shift+Tab from the first row wraps to デフォルトにする", await onRow());
    const face = await rowCenter('.setting[data-id="type"] .drop-face', "");
    await click(face.x, face.y);
    await waitFor(`document.activeElement === document.querySelector('.setting[data-id="type"] .drop-filter')`, "the typeface list focuses its filter before Tab is pressed");
    await press("Tab");
    check((await inPanel()) && (await evaluate(`document.querySelector('.setting[data-id="type"] .drop').dataset.open === 'false'`)) && (await onRow()) === "latinType", "Tab in the open 書体 list closes it and moves to the next row, 欧文書体, still inside the panel", await onRow());
    check((await sheet("text()")) === tabbed, "no Tab press typed into the sheet", await sheet("text()"));
    await press("Escape");
    await waitFor(allClosed, "Esc closes the panel after Tab");
    check(await focusOnSink(), "after Esc focus is back on the sheet");
    await select(0);
    await typeText("x");
    check((await sheet("text()")) === `x${tabbed}`, "after Esc typing goes to the sheet again", await sheet("text()"));

    await openMenuAt(450, 200, "the menu opens for Tab");
    const highlighted = () => evaluate(`[...document.querySelectorAll(".menu-root .menu-row")].findIndex((r) => r.dataset.on === "true")`);
    const menuRows = [];
    let inMenu = true;
    for (let i = 0; i < 10; i++) {
      await press("Tab");
      inMenu = inMenu && (await focusIn(".menu-root")) && (await evaluate(menuOpen));
      menuRows.push(await highlighted());
    }
    check(inMenu && menuRows[0] >= 0 && new Set(menuRows).size > 3 && menuRows.some((r, i) => i > 0 && r < menuRows[i - 1]), "with the menu open, Tab moves the highlight down its rows, wraps, and keeps focus in the menu", menuRows);
    await press("Escape");
    await waitFor(allClosed, "Esc closes the menu after Tab");
    check((await sheet("text()")) === `x${tabbed}`, "Tab in the menu typed nothing into the sheet", await sheet("text()"));
  }

  {
    const lead = (family) => /^"([^"]+)"/.exec(family)?.[1] ?? family.split(",")[0].trim();
    const menuFamilies = () => evaluate(`(() => {
      const f = (s) => { const el = document.querySelector(s); return el === null ? null : getComputedStyle(el).fontFamily; };
      return { row: f(".menu-root .menu-row"), value: f(".setting-value"), face: f('.setting[data-id="type"] .drop-face'), option: f('.setting[data-id="type"] .drop-option'), prompt: f(".prompt-field") };
    })()`);
    const truncated = () => evaluate(`[...document.querySelectorAll(".setting-value, .drop-face")].filter((el) => el.scrollWidth > el.clientWidth + 0.5).map((el) => el.closest(".setting")?.dataset.id + " " + el.textContent)`);
    await sheet(`setText(${js(MIXED)})`);
    await openMenuAt(450, 200, "the menu opens to read its typeface");
    const japanese = (await appearance()).type.japanese;
    const inMenu = await menuFamilies();
    check(lead(inMenu.row) === japanese, `a context menu row is set in the sheet's Japanese family, ${japanese}`, inMenu.row);
    check(inMenu.row.includes("Noto Serif CJK JP") && !inMenu.row.includes("Palatino"), "the menu uses the sheet's fallback chain for that family, not the paired Latin face", inMenu.row);
    await press("Escape");
    await waitFor(allClosed, "Esc closes the menu");
    await openPanel();
    const inPanel = await menuFamilies();
    check(lead(inPanel.value) === japanese && lead(inPanel.face) === japanese, "a panel value and a dropdown box are set in the sheet's Japanese family", inPanel);
    check((await truncated()).length === 0, "no value or box in the panel is cut off in the editor's Mincho", await truncated());
    await shot("panel-mincho");
    const face = await rowCenter('.setting[data-id="type"] .drop-face', "");
    await click(face.x, face.y);
    await waitFor(`document.activeElement === document.querySelector('.setting[data-id="type"] .drop-filter')`, "the typeface list opens");
    await typeText("Kaku");
    await waitFor(`[...document.querySelectorAll('.setting[data-id="type"] .drop-option')].some((o) => o.textContent === "ヒラギノ角ゴ ProN")`, "the filter offers ヒラギノ角ゴ ProN, the Japanese label of Hiragino Kaku Gothic ProN");
    const option = await rowCenter('.setting[data-id="type"] .drop-option', "ヒラギノ角ゴ ProN");
    await moveTo(option.x, option.y);
    await waitFor(`window.__memoSheet.appearance().type.japanese === "Hiragino Kaku Gothic ProN"`, "pointing at Hiragino Kaku Gothic ProN previews it on the sheet");
    const previewed = await menuFamilies();
    check(lead(previewed.value) === "Hiragino Kaku Gothic ProN" && lead(previewed.option) === "Hiragino Kaku Gothic ProN", "the panel follows the previewed typeface with the sheet, and the list's rows stay in the panel's one typeface", previewed);
    await press("Escape");
    await waitFor(allClosed, "Esc closes the list and the panel and drops the preview");
    check(lead((await menuFamilies()).value ?? "") === japanese || lead(await evaluate("getComputedStyle(document.querySelector('.setting-value')).fontFamily")) === japanese, "after Esc the panel is back in the committed family", await menuFamilies());
    const singles = await evaluate(`["Toppan Bunkyu Mincho", "Shippori Mincho", "BIZ UDMincho", "Klee"].filter((f) => document.fonts.check('12px "' + f + '"') && (() => { const c = document.createElement("canvas").getContext("2d"); const w = (font) => { c.font = font; return c.measureText("永和Hamburg").width; }; return Math.abs(w('12px "' + f + '", monospace') - w("12px monospace")) > 0.5; })())`);
    console.log(`note  installed families tried for a single weight: ${singles.join(", ") || "none"}`);
    if (singles.length > 0) {
      const single = singles[0];
      await openPanel();
      const labels = { "Toppan Bunkyu Mincho": "凸版文久明朝", "Shippori Mincho": "しっぽり明朝", "BIZ UDMincho": "BIZ UDMincho", Klee: "クレー" };
      await chooseFamily("type", single.split(" ")[0], labels[single]);
      await frames(3);
      check(lead((await menuFamilies()).value) === single, `choosing ${single} sets the panel in it`, await menuFamilies());
      check((await truncated()).length === 0, `no value or box in the panel is cut off in ${single}`, await truncated());
      await shot("panel-single-weight");
      await chooseFamily("type", "Mincho", "ヒラギノ明朝 ProN");
      await press("Escape");
      await waitFor(allClosed, "Esc closes the panel after the single-weight family");
    }
  }

  {
    await sheet("setText('前後')");
    await select(1);
    const sizeBefore = (await appearance()).size;
    await send("Input.imeSetComposition", { text: "ねこ", selectionStart: 2, selectionEnd: 2 });
    check((await sheet("info().composing")) && (await sheet("text()")) === "前ねこ後", "Input.imeSetComposition starts a composition shown in the sheet", await sheet("text()"));
    await press("k", "meta");
    await press("=", "meta");
    await press("f", "meta");
    await press("n", "meta");
    await rightClick(300, 300);
    await sleep(100);
    check(await focusOnSink(), "a right click during a composition leaves focus in the sheet, so the composition is not committed by a blur");
    check(await evaluate(allClosed), "no shortcut and no right click opens the menu, the panel or find during a composition");
    check((await appearance()).size === sizeBefore && (await sheet("info().composing")), "Mod+= does not fire during a composition, and the composition goes on");
    await send("Input.insertText", { text: "猫" });
    await sleep(50);
    await frames();
    check(!(await sheet("info().composing")) && (await sheet("text()")) === "前猫後", "committing ends the composition with the chosen text", await sheet("text()"));
    await press("z", "meta");
    check((await sheet("text()")) === "前後" && !(await sheet("info().canUndo")), "the whole composition is one undo entry", await sheet("text()"));
  }

  {
    await sheet("setText('一行目\\n二行目\\n三行目')");
    await select(1);
    await press("n", "ctrl");
    check((await sheet("selection()")).head === 5, "Ctrl+N on macOS reaches the sheet as next line, not an app shortcut", await sheet("selection()"));
    await press("p", "ctrl");
    check((await sheet("selection()")).head === 1, "Ctrl+P reaches the sheet as previous line", await sheet("selection()"));
    await press("e", "ctrl");
    check((await sheet("selection()")).head === 3, "Ctrl+E reaches the sheet as line end", await sheet("selection()"));
    await press("a", "ctrl");
    check((await sheet("selection()")).head === 0, "Ctrl+A reaches the sheet as line start", await sheet("selection()"));
    await press("a", "meta");
    const all = await sheet("selection()");
    check(all.anchor === 0 && all.head === 11 && (await evaluate(allClosed)), "Mod+A selects all in the sheet and opens nothing", all);
    await select(0);
  }

  {
    await reload();
    await sheet("setText('吾輩は猫である')");
    await select(3);
    await sheet("focus()");
    await evaluate(`window.__fs = []; document.addEventListener("fullscreenchange", () => window.__fs.push("change")); document.addEventListener("fullscreenerror", () => window.__fs.push("error"));`);
    await openMenuAt(450, 200, "headless Chrome: the menu opens to ask for full screen");
    const row = await rowCenter(".menu-root .menu-row", "全画面表示");
    await click(row.x, row.y);
    await sleep(1000);
    const real = await evaluate(`({ events: window.__fs, element: document.fullscreenElement === null ? null : document.fullscreenElement.tagName, enabled: document.fullscreenEnabled })`);
    check(real.events.length === 1 && real.events[0] === "error" && real.element === null, "headless Chrome refuses the real requestFullscreen with a fullscreenerror and enters nothing, so the checks below stub the API", real);
    check((await evaluate(allClosed)) && (await focusOnSink()), "a refused request leaves the menu closed and focus in the sheet");
  }

  {
    await reload();
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    await sheet(`setText(${js(SAMPLE.repeat(3))})`);
    await select(120);
    await sheet("focus()");
    await installFullscreenStub();
    const label = `document.querySelector('.menu-root .menu-row[data-checked="true"] .menu-label')?.textContent ?? null`;
    const caretInView = () =>
      evaluate(`(() => { const c = window.__memoSheet.caretRect(); const s = document.querySelector("#sheet").getBoundingClientRect(); return { x: Math.round(c.x - s.left), y: Math.round(c.y - s.top), inside: c.y >= s.top && c.y + c.height <= s.bottom && c.x >= s.left && c.x <= s.right }; })()`);
    const text = await sheet("text()");

    await openMenuAt(450, 200, "the menu opens with full screen off");
    check((await evaluate(label)) === null, "full screen off shows no ✓ on any row");
    const row = await rowCenter(".menu-root .menu-row", "全画面表示");
    await click(row.x, row.y);
    await waitFor(allClosed, "choosing 全画面表示 closes the menu");
    check((await evaluate("window.__fsStub.requested")) === 1, "choosing 全画面表示 calls requestFullscreen once, on the document element");
    check(await focusOnSink(), "focus is in the sheet after the choice");
    const caret = (await sheet("selection()")).head;
    const before = await caretInView();

    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 2, mobile: false });
    await evaluate("window.__setFullscreen(true)");
    await frames(4);
    const during = await caretInView();
    check((await sheet("selection()")).head === caret && (await sheet("text()")) === text, "entering full screen keeps the text and the caret offset", await sheet("selection()"));
    check(during.inside && (await focusOnSink()), "after entering full screen the sheet has laid out again with the caret in view and focus in the sheet", during);
    check((await sheet("info().charsPerLine")) > 0 && (await evaluate("document.querySelector('#sheet').getBoundingClientRect().width")) === 1400, "the sheet container fills the larger window");

    await evaluate("window.__setFullscreen(false)");
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    await frames(4);
    const after = await caretInView();
    check(js(after) === js(before) && (await focusOnSink()), "back in the window the caret sits where it did before, relative to the sheet, and focus is in the sheet", { before, after });
    await typeText("あ");
    check((await sheet("text()")) === text.slice(0, caret) + "あ" + text.slice(caret), "typing after the round trip continues at the same caret", (await sheet("text()")).slice(caret - 5, caret + 5));

    await evaluate("window.__setFullscreen(true)");
    await openMenuAt(450, 200, "the menu opens in full screen");
    check((await evaluate(label)) === "全画面表示", "once the platform reports full screen on, the row shows ✓");
    const rowOn = await rowCenter(".menu-root .menu-row", "全画面表示");
    await click(rowOn.x, rowOn.y);
    await waitFor(allClosed, "choosing it again closes the menu");
    check((await evaluate("window.__fsStub.exited")) === 1 && (await evaluate("window.__fsStub.requested")) === 1, "choosing it while on calls exitFullscreen, not requestFullscreen again");

    await openMenuAt(450, 200, "the menu opens while the system leaves full screen");
    await evaluate("window.__setFullscreen(false)");
    await waitFor(allClosed, "leaving full screen by the system's own means closes an open menu");
    await frames(4);
    check(await focusOnSink(), "focus is back in the sheet after the system left full screen");
    await openMenuAt(450, 200, "the menu opens after full screen ended");
    check((await evaluate(label)) === null, "a fullscreenchange to off clears the ✓");
    await press("Escape");
    await waitFor(allClosed, "Esc still closes the menu");

    await press("f", "ctrl", "meta");
    await waitFor("window.__fsStub.requested === 2", "Ctrl+Cmd+F asks for full screen on macOS");
    check(await focusOnSink(), "the chord leaves focus in the sheet");
  }

  {
    const TEXT = [SAMPLE, SAMPLE, SAMPLE].join("\n");
    const inspect = () => evaluate("window.__memoNotes()");
    const fileText = () => evaluate("window.__memoFile.text()");
    const rectOf = (selector) => evaluate(`(() => { const r = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; })()`);
    const rangeRects = (start, end) => sheet(`rangeRects({ start: ${start}, end: ${end} })`);
    const noteBoxes = () =>
      evaluate(`[...document.querySelectorAll("#notes .note")].map((n) => { const r = n.getBoundingClientRect(); return { id: Number(n.dataset.id), left: r.left, right: r.right, top: r.top, bottom: r.bottom, number: n.querySelector(".note-number").textContent.replace("*", ""), star: n.querySelector(".note-number").textContent.startsWith("*"), current: n.dataset.current, head: [...n.querySelectorAll("tspan[font-weight='600'] tspan[data-run]")].map((t) => t.textContent).join(""), glyphs: [...n.querySelectorAll("tspan[font-weight]:not([font-weight='600']) tspan[data-run]")].map((t) => t.textContent).join(""), headX: [...new Set([...n.querySelectorAll("tspan[font-weight='600'] tspan[data-run]")].map((t) => t.getAttribute("x")))], width: r.width, caret: (() => { const c = n.querySelector(".mms-caret").getBoundingClientRect(); return { x: c.x, y: c.y, w: c.width }; })(), size: Number(n.querySelector("tspan[font-size]")?.getAttribute("font-size") ?? 0) }; }).sort((a, b) => Number(a.number) - Number(b.number))`);
    const marks = () =>
      evaluate(`({ lines: [...document.querySelectorAll("#sheet .mms-mark")].map((m) => { const r = m.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, emphasis: m.dataset.emphasis }; }), labels: [...document.querySelectorAll("#sheet .mms-mark-label")].map((m) => { const r = m.getBoundingClientRect(); return { x: r.x, y: r.y, h: r.height, text: m.textContent, size: parseFloat(getComputedStyle(m).fontSize), emphasis: m.dataset.emphasis }; }) })`);
    const focusInNote = () => evaluate(`(() => { const a = document.activeElement; const n = a?.closest?.("#notes .note"); return n ? Number(n.dataset.id) : null; })()`);
    const focusInText = () => evaluate(`document.activeElement === document.querySelector("#sheet .mms-sink")`);
    const pickMode = async (label) => {
      await press("k", "meta");
      await waitFor(panelOpen, "Mod+K opens the panel, leaving the caret where it is");
      await settle();
      await pick("mode", label);
      await waitFor("!document.querySelector('#sheet').classList.contains('turning') && !document.querySelector('#notes').classList.contains('turning')", `the fade to ${label} ends`);
      await closeAll(`Esc closes the panel after choosing ${label}`);
      await frames(3);
    };
    const annotate = async (start, end, typed) => {
      await select(start, end);
      const [box] = await rangeRects(start, end);
      await rightClick(box.x + box.width / 2, box.y + box.height / 2);
      await waitFor(menuOpen, "a right click on the selected string opens the menu");
      await settle();
      const rows = (await rowsOf(".menu-root")).map(([label]) => label);
      const row = await rowCenter(".menu-root .menu-row", "注釈");
      await click(row.x, row.y);
      await waitFor(`${allClosed} && window.__memoNotes().editing !== null && document.activeElement?.closest?.("#notes .note") !== null`, "注釈 closes the menu and puts the caret in the new note");
      if (typed !== "") await typeText(typed);
      await frames();
      return rows;
    };

    await evaluate(`window.__memoFile.open(${js(TEXT)})`);
    await pickMode("なんクリ");
    const first = await inspect();
    check(first.mode === "nankuri" && first.notes.length === 0 && (await sheet("text()")) === TEXT && (await sheet("appearance()")).direction === "tbRl", "なんクリ sets the text vertically and a text with no notes is shown as it is", first);
    const textTier = await rectOf("#sheet");
    const notesTier = await rectOf("#notes");
    check(textTier.y === 0 && Math.abs(textTier.height - HEIGHT * 0.7) < 0.5 && Math.abs(notesTier.y - HEIGHT * 0.7) < 0.5 && Math.abs(notesTier.height - HEIGHT * 0.3) < 0.5 && textTier.width === WIDTH && notesTier.width === WIDTH, "the text takes the upper 70 % of the window's height and the notes the lower 30 %", [textTier, notesTier]);
    const rule = await evaluate(`(() => { const s = getComputedStyle(document.querySelector("#notes")); return [s.borderTopWidth, s.borderTopStyle, s.borderTopColor]; })()`);
    const edge = await evaluate(`(() => { const probe = document.createElement("div"); probe.style.color = "var(--edge)"; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; })()`);
    const lightness = (color) => Number(/[\d.]+/.exec(color)?.[0] ?? 0);
    check(rule[0] === "1px" && rule[1] === "solid" && lightness(rule[2]) > lightness(edge), "a 1 px rule paler than a menu's edge separates the tiers", [rule, edge]);
    const column = await sheet("info().charsPerLine");
    check(column === Math.floor((HEIGHT * 0.7 - 4 * 18) / 18), "the text's columns are as long as the upper tier allows", column);

    await select(5);
    await typeText("たぶん");
    await send("Input.imeSetComposition", { text: "ねこ", selectionStart: 2, selectionEnd: 2 });
    const composingInText = await evaluate(`[window.__memoSheet.info().composing, document.querySelectorAll("#sheet .mms-composition").length]`);
    await typeText("猫");
    await sleep(50);
    check(js(composingInText) === js([true, 1]) && (await sheet("text()")).startsWith("吾輩は猫でたぶん猫ある"), "typing and a composition in the upper tier edit the text as in 縦組", (await sheet("text()")).slice(0, 14));
    await press("z", "meta");
    await press("z", "meta");
    check((await sheet("text()")) === TEXT, "undo in the upper tier takes both edits back", (await sheet("text()")).slice(0, 14));
    await press("f", "meta");
    await waitFor(promptOpen, "Mod+F opens find over the upper tier");
    await typeText("書生");
    await waitFor(`document.querySelectorAll("#sheet .mms-highlight, #sheet .mms-highlight-current").length > 0`, "find highlights its hits in the upper tier");
    const clear = await evaluate(`(() => { const p = document.querySelector(".prompt").getBoundingClientRect(), c = document.querySelector("#sheet .mms-highlight-current").getBoundingClientRect(); return { p: [p.left, p.top, p.right, p.bottom], c: [c.left, c.top, c.right, c.bottom], open: !(c.right > p.left && c.left < p.right && c.bottom > p.top && c.top < p.bottom) }; })()`);
    check(clear.open, "the current hit is not under the find panel", clear);
    await closeAll("Esc closes find");

    /** Every paragraph of the text tier with its place and its glyphs' places. Paragraphs with the same text share elements, so the order in the DOM says nothing. */
    const textLayout = () =>
      evaluate(`JSON.stringify([...document.querySelectorAll("#sheet .mms-para")].map((p) => [p.style.left, p.style.top, [...p.querySelectorAll("tspan[data-run]")].map((t) => t.getAttribute("x") + "," + t.getAttribute("y")).join(" ")]).sort())`);
    const cat = TEXT.indexOf("猫");
    await select(cat, cat + 1);
    await frames();
    const before = await textLayout();
    const rows = await annotate(cat, cat + 1, "");
    check(js(rows) === js(["コピー", "貼り付け", "切り取り", "注釈"]), "over a selection in the upper tier the menu has one more row, 注釈", rows);
    const made = await inspect();
    check(made.notes.length === 1 && made.notes[0].start === cat && made.notes[0].end === cat + 1 && made.notes[0].note === "" && made.editing === made.notes[0].id && (await focusInNote()) === made.notes[0].id, "注釈 attaches an empty note to the selected string and the caret is in that note", made);
    check((await textLayout()) === before && (await sheet("text()")) === TEXT, "creating the note moved no glyph of the text and changed no character", null);
    const [catBox] = await rangeRects(cat, cat + 1);
    const drawn = await marks();
    const side = drawn.lines[0];
    check(drawn.lines.length === 1 && side.w <= 1.51 && Math.abs(side.y - catBox.y) < 1 && Math.abs(side.h - catBox.height) < 1 && side.x >= catBox.x + catBox.width && side.x < catBox.x + 34.2, "the annotated string has a hairline along it, in the gap to the right of its column", [side, catBox]);
    check(drawn.labels.length === 1 && drawn.labels[0].text === "*1" && drawn.labels[0].size <= 9.01 && drawn.labels[0].x >= catBox.x + catBox.width && drawn.labels[0].y + drawn.labels[0].h <= catBox.y + 0.5 && drawn.labels[0].y > catBox.y - 18, "a small *1 sits above the string's side line, in the same gap", drawn.labels);
    check(side.emphasis === "true", "with the caret in the note, its string in the text is emphasised", side);

    const [emptyNote] = await noteBoxes();
    check(emptyNote.head === "【猫】" && emptyNote.glyphs === "" && emptyNote.headX.length === 1, "an empty note shows only its head, the annotated string in 【】 at weight 600, in its first column", emptyNote);
    check(emptyNote.caret.y - emptyNote.top > 2 * 14.4 && Math.abs(emptyNote.caret.x - emptyNote.left) < 1, "the caret in an empty note sits after the head, down the same column", emptyNote);
    await typeText("ネコ科");
    await frames();
    const [threeTyped] = await noteBoxes();
    check(threeTyped.glyphs === "ネコ科" && threeTyped.head === "【猫】" && Math.abs(threeTyped.caret.y - emptyNote.caret.y - 3 * 14.4) < 0.6, "typed characters go after the head: the caret moves three em from where it stood in the empty note", [emptyNote.caret, threeTyped.caret]);
    await send("Input.imeSetComposition", { text: "どうぶつ", selectionStart: 4, selectionEnd: 4 });
    await frames();
    const composing = await evaluate(`({ underlines: [...document.querySelectorAll("#notes .mms-composition")].map((u) => { const r = u.getBoundingClientRect(); return { y: r.y, h: r.height }; }), note: window.__memoNotes().notes[0].note })`);
    check(composing.underlines.length === 1 && composing.note === "ネコ科どうぶつ", "a composition in the note is underlined there and the note follows it as it is typed", composing);
    check(Math.abs(composing.underlines[0].y - threeTyped.caret.y) < 1.5 && Math.abs(composing.underlines[0].h - 4 * 14.4) < 2, "in a note with a head the composition is underlined from the caret, under the composing characters only", [composing.underlines, threeTyped.caret]);
    await typeText("の動物。");
    await sleep(50);
    await frames();
    const typed = await inspect();
    const [box1] = await noteBoxes();
    check(typed.notes[0].note === "ネコ科の動物。" && box1.glyphs === "ネコ科の動物。" && box1.head === "【猫】" && (await sheet("text()")) === TEXT, "typing and the committed composition are in the note, after its head, and the text is untouched", [typed.notes[0], box1]);
    check(Math.abs(box1.size - 18 * 0.8) < 0.01 && box1.number === "1" && box1.star, "the note is set at 80 % of the text size and headed by its number after an asterisk", box1);
    check(Math.abs(box1.right - 14.4 / 2 - (catBox.x + catBox.width / 2)) < 0.6 && box1.top >= HEIGHT * 0.7 - 0.5, "the note's first column is centred under the column of its string, in the lower tier", [box1, catBox]);
    check((await evaluate("document.title")).startsWith("● "), "editing a note marks the document unsaved", await evaluate("document.title"));
    await press("z", "meta");
    check((await inspect()).notes[0].note === "ネコ科", "undo in the note takes back the note's last entry and leaves the text alone", (await inspect()).notes[0].note);
    await press("z", "meta", "shift");

    await press("Enter");
    await frames();
    const returned = await sheet("selection()");
    check((await focusInText()) && returned.anchor === cat + 1 && returned.head === cat + 1 && (await inspect()).editing === null && (await inspect()).notes[0].note === "ネコ科の動物。", "Enter in the note returns the caret to the text, just after the note's string, and adds no newline", returned);
    const calm = await marks();
    check(calm.lines[0].emphasis === "false" && (await noteBoxes())[0].current === "true", "with the caret at the annotated string, the string's line is plain and its note is emphasised", calm.lines);

    const none = TEXT.indexOf("無い");
    await annotate(none, none + 2, "この時点では。");
    await press("Enter");
    const student = TEXT.indexOf("書生");
    await annotate(student, student + 2, "学生のこと。他家に住み込んで勉強する若者。");
    await press("Enter");
    await frames(3);
    const three = await noteBoxes();
    const [noneBox] = await rangeRects(none + 1, none + 2);
    const [studentBox] = await rangeRects(student + 1, student + 2);
    check(three.length === 3 && three.map((b) => b.number).join() === "1,2,3", "three notes are numbered in the order of their strings", three.map((b) => b.number));
    check(Math.abs(noneBox.x - catBox.x) < 0.5 && three[1].right <= three[0].left - 14.4 && three[1].right < catBox.x, "a second note on a string in the same column does not overlap the first: it starts further left", [three[0], three[1]]);
    check(three.every((b, i) => i === 0 || b.right <= three[i - 1].left - 14.4), "no two notes overlap", three);
    check(Math.abs(three[2].right - 7.2 - (studentBox.x + studentBox.width / 2)) < 0.6, "a note with room starts under its own string's column", [three[2], studentBox]);
    check((await marks()).labels.map((l) => l.text).join() === "*1,*2,*3", "the numbers in the text match the notes", (await marks()).labels);
    check(js(three.map((b) => b.head)) === js(["【猫】", "【無い】", "【書生】"]) && js(three.map((b) => b.glyphs)) === js(["ネコ科の動物。", "この時点では。", "学生のこと。他家に住み込んで勉強する若者。"]), "each note is headed by its string in 【】, and the head is not part of the note", three.map((b) => [b.head, b.glyphs]));
    const perColumn = Math.floor((HEIGHT * 0.3 - 2 * 2 * 14.4) / 14.4);
    check(perColumn < "【書生】学生のこと。他家に住み込んで勉強する若者。".length && three[2].width > 14.4 * 1.9 && three[2].number === "3", "a note longer than a column wraps with its head into further columns, and its number stays", [three[2], perColumn]);
    check((await fileText()).endsWith("\n\n[^1]: 猫：ネコ科の動物。\n[^2]: 無い：この時点では。\n[^3]: 書生：学生のこと。他家に住み込んで勉強する若者。"), "the heads change nothing in the file: each note line is still string：note", (await fileText()).slice(-80));
    await select(none + 1);
    await typeText("く");
    await frames(3);
    check((await noteBoxes())[1].head === "【無くい】" && (await inspect()).notes[1].note === "この時点では。", "a head follows its string as the string is edited in the text", (await noteBoxes())[1]);
    await press("z", "meta");
    await frames(3);
    check((await noteBoxes())[1].head === "【無い】" && (await sheet("text()")) === TEXT, "and follows the undo back", (await noteBoxes())[1].head);
    await select(none + 1);
    await frames(3);
    const held = await noteBoxes();
    check(held.map((b) => b.current).join() === "false,true,false", "with the caret inside the second annotated string, only its note is emphasised", held.map((b) => b.current));
    await shotWithCaretShown("nankuri-three-notes");

    await press("=", "meta");
    await waitFor("window.__memoSheet.appearance().size === 20", "Mod+= sets the text larger in なんクリ");
    await frames(3);
    const larger = await noteBoxes();
    check(larger.length === 3 && larger.every((b) => Math.abs(b.size - 16) < 0.01), "the notes follow the text's size at 80 %", larger.map((b) => b.size));
    await press("0", "meta");
    await waitFor("window.__memoSheet.appearance().size === 18", "Mod+0 returns to the standard size");
    await frames(3);

    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 600, deviceScaleFactor: 2, mobile: false });
    await frames(4);
    const shortText = await rectOf("#sheet");
    const shortNotes = await rectOf("#notes");
    check(Math.abs(shortText.height - 420) < 0.5 && Math.abs(shortNotes.y - 420) < 0.5 && Math.abs(shortNotes.height - 180) < 0.5 && (await noteBoxes()).length === 3, "in a shorter window the tiers keep 70 % and 30 % and the notes are still shown", [shortText, shortNotes]);
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    await frames(4);

    const beforeScroll = { notes: await noteBoxes(), string: (await rangeRects(student + 1, student + 2))[0] };
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 450, y: 200, deltaX: 0, deltaY: 150 });
    await frames(3);
    const afterScroll = { notes: await noteBoxes(), string: (await rangeRects(student + 1, student + 2))[0] };
    const moved = afterScroll.string.x - beforeScroll.string.x;
    check(moved > 20 && afterScroll.notes.length === 3 && afterScroll.notes.every((b, i) => Math.abs(b.left - beforeScroll.notes[i].left - moved) < 0.6), "after a scroll of the text every note has moved as far as the text and is still under its string", [moved, beforeScroll.notes.map((b) => b.left), afterScroll.notes.map((b) => b.left)]);
    check(Math.abs(afterScroll.notes[2].right - 7.2 - (afterScroll.string.x + afterScroll.string.width / 2)) < 0.6, "the third note is still centred under its string's column after the scroll", [afterScroll.notes[2], afterScroll.string]);
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 450, y: 600, deltaX: 0, deltaY: -150 });
    await frames(3);
    const wheeledBack = (await rangeRects(student + 1, student + 2))[0];
    check(Math.abs(wheeledBack.x - beforeScroll.string.x) < 1, "a wheel over the lower tier scrolls the text back by the same distance", [wheeledBack.x, beforeScroll.string.x]);

    await select(0);
    await typeText("さて、");
    await frames();
    const shifted = await inspect();
    const shiftedText = await sheet("text()");
    check(js(shifted.notes.map((n) => shiftedText.slice(n.start, n.end))) === js(["猫", "無い", "書生"]), "after typing before them, every note is still on the same string", shifted.notes);
    const shiftedMarks = await marks();
    const [catNow] = await rangeRects(cat + 3, cat + 4);
    check(Math.abs(shiftedMarks.lines[0].y - catNow.y) < 1 && Math.abs(shiftedMarks.lines[0].h - catNow.height) < 1, "the side line is drawn on the string where it now is", [shiftedMarks.lines[0], catNow]);
    await select(cat + 4);
    await typeText("たち");
    const edged = await inspect();
    check(edged.notes[0].start === cat + 3 && edged.notes[0].end === cat + 4, "text typed at the end of an annotated string stays outside it", edged.notes[0]);
    await press("z", "meta");
    await press("a", "meta");
    await press("Backspace");
    const emptied = await inspect();
    check((await sheet("text()")) === "" && emptied.notes.length === 3 && emptied.notes.every((n) => n.start === 0 && n.end === 0), "deleting the whole text leaves every note attached, with an empty string", emptied.notes);
    check((await marks()).lines.length === 0 && (await marks()).labels.length === 3 && (await fileText()) === "[^1][^2][^3]\n\n[^1]: ：ネコ科の動物。\n[^2]: ：この時点では。\n[^3]: ：学生のこと。他家に住み込んで勉強する若者。", "the emptied strings keep their numbers in the text and their notes in the file", await fileText());
    await frames(3);
    check((await noteBoxes()).every((b) => b.head === "" && b.glyphs !== ""), "a note whose string is gone shows no head", (await noteBoxes()).map((b) => [b.head, b.glyphs]));
    await press("z", "meta");
    const restored = await inspect();
    check(js(restored.notes.map((n) => [n.start, n.end])) === js(shifted.notes.map((n) => [n.start, n.end])) && (await sheet("text()")) === shiftedText, "undoing the deletion restores the text and puts every anchor back on its string", restored.notes);
    await press("z", "meta");
    check((await sheet("text()")) === TEXT && (await inspect()).notes[0].start === cat, "undoing the typing moves the anchors back with the text", (await inspect()).notes[0]);

    const second = (await noteBoxes())[1];
    await click((second.left + second.right) / 2, HEIGHT * 0.7 + 60);
    await frames();
    const clicked = await inspect();
    check(clicked.editing === clicked.notes[1].id && (await focusInNote()) === clicked.notes[1].id, "a click on a note puts the caret in it", clicked.editing);
    const emphasisWhileEditing = await marks();
    const [noneNow] = await rangeRects(none, none + 2);
    const strong = emphasisWhileEditing.lines.filter((l) => l.emphasis === "true");
    check(strong.length === 1 && Math.abs(strong[0].y - noneNow.y) < 1 && (await evaluate(`document.querySelectorAll("#sheet .mms-emphasis").length`)) === 1, "only the string of the note being edited is emphasised in the text", [strong, noneNow]);
    await typeText("まだ");
    await frames(3);
    await shotWithCaretShown("nankuri-editing-note");
    check((await inspect()).notes[1].note.includes("まだ"), "typing lands in the clicked note", (await inspect()).notes[1].note);
    await press("z", "meta");
    const third = (await noteBoxes())[2];
    await click(third.right - 7.2, third.top + 2 * 14.4 + 7.2);
    await frames();
    await typeText("※");
    await frames();
    const onHead = await inspect();
    check(onHead.editing === onHead.notes[2].id && onHead.notes[2].note === "※学生のこと。他家に住み込んで勉強する若者。" && (await noteBoxes())[2].head === "【書生】", "a click on a note's head puts the caret at the note's start, after the head", onHead.notes[2]);
    await press("Backspace");
    await press("Backspace");
    await frames();
    check((await inspect()).notes[2].note === "学生のこと。他家に住み込んで勉強する若者。" && (await noteBoxes())[2].head === "【書生】", "Backspace at the note's start deletes nothing of the head", (await inspect()).notes[2].note);
    await press("a", "meta");
    await frames();
    const allRects = await evaluate(`[...document.querySelectorAll("#notes .mms-selection")].map((s) => { const r = s.getBoundingClientRect(); return { x: r.x, y: r.y }; }).sort((a, b) => b.x - a.x)`);
    const [firstColumn, ...laterColumns] = allRects;
    check(laterColumns.length >= 1 && laterColumns.every((r) => firstColumn.y > r.y + 2 * 14.4) && (await noteBoxes())[2].head === "【書生】", "select all in a note selects the note and not its head: the first column's selection starts below the head", allRects);
    await press("ArrowDown");

    const target = (await noteBoxes())[1];
    await rightClick((target.left + target.right) / 2, HEIGHT * 0.7 + 60);
    await waitFor(menuOpen, "a right click on a note opens the menu");
    await settle();
    const noteRows = (await rowsOf(".menu-root")).map(([label]) => label);
    check(noteRows.includes("注釈を削除") && !noteRows.includes("注釈"), "the menu on a note offers 注釈を削除 and not 注釈", noteRows);
    const remove = await rowCenter(".menu-root .menu-row", "注釈を削除");
    const beforeDelete = await textLayout();
    await click(remove.x, remove.y);
    await waitFor(`${allClosed} && window.__memoNotes().notes.length === 2`, "注釈を削除 removes the note and closes the menu");
    await frames(3);
    const left = await inspect();
    const leftMarks = await marks();
    check(js(left.notes.map((n) => n.note)) === js(["ネコ科の動物。", "学生のこと。他家に住み込んで勉強する若者。"]) && leftMarks.labels.map((l) => l.text).join() === "*1,*2" && (await noteBoxes()).map((b) => b.number).join() === "1,2", "deleting the second note removes its marks and renumbers the third as 2, in the text and in the lower tier", [left.notes, leftMarks.labels]);
    const two = await noteBoxes();
    check(js(two.map((b) => b.head)) === js(["【猫】", "【書生】"]) && two[1].width > 14.4 * 1.9, "two notes with heads, the second wrapping", two);
    await shot("nankuri-note-heads");
    check((await textLayout()) === beforeDelete, "deleting a note moves no glyph of the text", null);
    check(await focusInText(), "after deleting the note that had the caret, the caret is in the text", await evaluate("document.activeElement?.className"));

    const [catAgain] = await rangeRects(cat, cat + 1);
    await select(cat);
    await rightClick(catAgain.x + catAgain.width / 2, catAgain.y + catAgain.height / 2);
    await waitFor(menuOpen, "a right click on an annotated string opens the menu");
    await settle();
    const stringRows = (await rowsOf(".menu-root")).map(([label]) => label);
    check(stringRows.includes("注釈を削除") && stringRows.includes("設定…"), "the full menu on an annotated string also offers 注釈を削除", stringRows);
    await closeAll("Esc closes the menu on the annotated string");
    await select(TEXT.indexOf("どこで") + 5);
    await rightClick(450, 60);
    await waitFor(menuOpen, "a right click on plain text opens the menu");
    await settle();
    const plainRows = (await rowsOf(".menu-root")).map(([label]) => label);
    check(!plainRows.includes("注釈を削除") && !plainRows.includes("注釈"), "the menu on plain text with no selection has no note row", plainRows);
    await closeAll("Esc closes the menu on plain text");

    const EXPECTED = `${TEXT.slice(0, cat + 1)}[^1]${TEXT.slice(cat + 1, student + 2)}[^2]${TEXT.slice(student + 2)}\n\n[^1]: 猫：ネコ科の動物。\n[^2]: 書生：学生のこと。他家に住み込んで勉強する若者。`;
    await evaluate(`window.showSaveFilePicker = async () => ({ name: "注釈.txt", getFile: async () => new File([], "注釈.txt"), createWritable: async () => ({ write: async (b) => { window.__savedText = new TextDecoder().decode(b); }, close: async () => {} }) })`);
    await press("s", "meta", "shift");
    await waitFor("typeof window.__savedText === 'string' && document.title === '注釈.txt'", "別名で保存 writes the annotated document and clears the unsaved mark");
    const saved = await evaluate("window.__savedText");
    check(saved === EXPECTED, "the saved file has a marker after each annotated string and one line per note after a blank line", saved.slice(-80));

    await sheet("focus()");
    await select(student + 2);
    await pickMode("縦組");
    const raw = await sheet("text()");
    const rawCaret = await sheet("selection()");
    check(raw === EXPECTED && (await evaluate("document.querySelector('#notes').hidden")) && Math.abs((await rectOf("#sheet")).height - HEIGHT) < 0.5, "縦組 shows the file as it is, markers and notes block included, in one tier that fills the window", raw.slice(-60));
    check(rawCaret.head === student + 2 + 2 * "[^1]".length && (await evaluate("document.title")) === "注釈.txt", "the caret is at the same place in the text, after the string's marker, and the switch did not mark the document unsaved", rawCaret);
    check((await evaluate(`document.querySelectorAll("#sheet .mms-mark, #sheet .mms-mark-label").length`)) === 0 && (await glyphText()).includes("猫[^1]"), "in 縦組 the markers are drawn as ordinary text and nothing is drawn beside it", null);
    await frames(3);
    await shot("tate-raw-markers");

    await pickMode("なんクリ");
    const back = await inspect();
    check((await sheet("text()")) === TEXT && js(back.notes.map((n) => [n.start, n.end, n.note])) === js(left.notes.map((n) => [n.start, n.end, n.note])) && (await sheet("selection()")).head === student + 2, "switching back to なんクリ restores the text, both notes on their strings, and the caret's place", back.notes);
    await waitFor(`document.querySelectorAll("#notes .note").length === 2`, "the lower tier shows both notes again");
    check((await sheet("info().canUndo")) === false, "a switch that replaced the text cleared the undo history, as decided", null);

    await select(0);
    await typeText("改");
    await sleep(1500);
    await reload();
    await waitFor("window.__memoNotes().mode === 'nankuri' && window.__memoNotes().notes.length === 2", "a reload restores なんクリ from the settings and the notes from the draft");
    const reloaded = await inspect();
    check((await sheet("text()")) === `改${TEXT}` && js(reloaded.notes.map((n) => n.note)) === js(left.notes.map((n) => n.note)) && reloaded.notes[0].start === cat + 1 && (await evaluate("document.title")) === "● 無題", "the restored draft has the text without markers, the notes on their strings, and the unsaved mark", reloaded.notes);
    await waitFor(`document.querySelectorAll("#notes .note").length === 2 && document.querySelectorAll("#sheet .mms-mark-label").length === 2`, "after the reload the notes and their numbers are drawn");

    await evaluate(`window.__memoFile.open("")`);
    await sheet("focus()");
    await typeText("注のない文章");
    await sleep(1100);
    await typeText("。");
    await pickMode("縦組");
    check((await sheet("text()")) === "注のない文章。" && (await sheet("info().canUndo")) === true, "a document with no notes keeps its text and its undo history when it leaves なんクリ", await sheet("info()"));
    await pickMode("なんクリ");
    check((await sheet("info().canUndo")) === true, "and when it enters なんクリ again", await sheet("info()"));
    await sheet("focus()");
    await press("z", "meta");
    check((await sheet("text()")) === "注のない文章", "undo across the two switches takes back the last entry typed before them", await sheet("text()"));

    await evaluate(`window.__memoFile.open(${js("猫[^1]と書いた。\n\n[^1]: 猫：ねこ\n[^2]: 犬：いぬ")})`);
    const partial = await inspect();
    check((await sheet("text()")) === "猫と書いた。\n\n[^2]: 犬：いぬ" && partial.notes.length === 1 && (await fileText()) === "猫[^1]と書いた。\n\n[^2]: 犬：いぬ\n\n[^1]: 猫：ねこ", "opening a file in なんクリ parses it, and a note line with no marker stays in the text", [await sheet("text()"), await fileText()]);

    {
      const tail = TEXT.length - 2;
      await evaluate(`window.__memoFile.open(${js(TEXT)})`);
      await sheet("focus()");
      await annotate(tail - 40, tail - 38, "末尾の一つ前の注。これも二列になる長さにしておく。");
      await press("Enter");
      await annotate(tail, tail + 2, "文末の語に付けた長い注釈。数列にわたるので、本文の左端を越えないよう右へ寄る。");
      await sheet("scrollBy(1000)");
      await frames(3);
      const [lastString] = await rangeRects(tail + 1, tail + 2);
      const ending = await noteBoxes();
      const scrollEnd = await evaluate(`(() => { const s = document.querySelector("#sheet .mms-scroller"); return [s.scrollLeft, s.clientWidth - s.scrollWidth]; })()`);
      check(scrollEnd[0] === scrollEnd[1] && lastString.x < 60, "the text is scrolled to its left end, where its last column is", [scrollEnd, lastString]);
      check(ending.length >= 2 && ending.at(-1).left >= 7.5 && ending.at(-1).right > lastString.x + lastString.width, "a note on the text's last column does not pass the left end of the text: it is whole in the window and starts to the right of its column", [ending.at(-1), lastString]);
      check(ending.at(-2).right > ending.at(-1).right && ending.at(-2).left - ending.at(-1).right >= 14.4 * 1.5 - 0.6, "the note before it keeps its gap, moved right when it has to", [ending.at(-2), ending.at(-1)]);
      await press("Enter");

      const caretBefore = await sheet("selection()");
      await click(700, HEIGHT * 0.7 + 100);
      check((await focusInText()) && (await sheet("selection()")).head === caretBefore.head, "a click on the blank of the lower tier leaves the caret in the text where it was", await sheet("selection()"));
      await rightClick(700, HEIGHT * 0.7 + 100);
      await sleep(250);
      check((await evaluate(allClosed)) && (await sheet("selection()")).head === caretBefore.head, "a right click on the blank of the lower tier opens no menu and moves no caret", await sheet("selection()"));

      const lastNote = (await noteBoxes()).at(-1);
      await click((lastNote.left + lastNote.right) / 2, HEIGHT * 0.7 + 60);
      await waitFor("window.__memoNotes().editing !== null", "a click puts the caret in the last note before the mode is left");
      await pickMode("縦組");
      check((await focusInText()) && (await sheet("text()")).endsWith("右へ寄る。") && (await sheet("text()")).includes("[^2]"), "leaving なんクリ with the caret in a note writes the file's text into the sheet and gives the caret to the text", (await sheet("text()")).slice(-30));
      await pickMode("なんクリ");
      check((await inspect()).notes.length === 2, "and the notes come back on returning", await inspect());
    }

    await evaluate(`window.__memoFile.open("")`);
    {
      await sheet("setText('吾輩は猫である')");
      await select(3);
      await press("j", "meta");
      await frames();
      check((await inspect()).notes.length === 0, "Mod+J with no selection makes no note", await inspect());
      await select(3, 4);
      await press("j", "meta");
      await waitFor(`window.__memoNotes().notes.length === 1 && window.__memoNotes().editing !== null && document.activeElement?.closest?.("#notes .note") !== null`, "Mod+J on a selection makes a note and puts the caret in it");
      await evaluate(`window.__memoFile.open("")`);
    }
    await press("k", "meta");
    await waitFor(panelOpen, "Mod+K opens the panel in なんクリ");
    await settle();
    const modeFace = await rowCenter('.setting[data-id="mode"] .drop-face', "");
    await click(modeFace.x, modeFace.y);
    await waitFor(`document.querySelector('.setting[data-id="mode"] .drop').dataset.open === 'true'`, "the モード list opens");
    const horizontal = await rowCenter('.setting[data-id="mode"] .drop-option', "横組");
    await moveTo(horizontal.x, horizontal.y);
    await sleep(350);
    check((await inspect()).mode === "nankuri" && (await sheet("appearance()")).direction === "tbRl" && !(await evaluate("document.querySelector('#notes').hidden")), "pointing at 横組 from なんクリ previews nothing: only a click leaves the mode", await inspect());
    await closeAll("Esc closes the panel without leaving なんクリ");
    await pickMode("横組");
    check((await sheet("appearance()")).direction === "lrTb" && (await evaluate("document.querySelector('#notes').hidden")), "横組 returns to one horizontal tier", null);
  }

  {
    await sheet("setText('')");
    await typeText("下書き");
    await sleep(1500);
    await reload();
    await waitFor("window.__memoSheet.text() === '下書き'", "the draft is restored after a reload");
    await waitFor("document.title === '● 無題'", "the restored draft is shown as unsaved");
  }

  {
    const ua = await evaluate("navigator.userAgent");
    await send("Emulation.setUserAgentOverride", { userAgent: ua.replace(/\(Macintosh;[^)]*\)/, "(X11; Linux x86_64)"), platform: "Linux x86_64" });
    await reload();
    check((await evaluate("navigator.platform")) === "Linux x86_64", "the page now reports a Linux platform");
    await sheet("setText('一行目\\n二行目')");
    await select(1);
    await press("n", "ctrl");
    check((await sheet("selection()")).head === 5 && (await sheet("text()")) === "一行目\n二行目", "off macOS Ctrl+N is the sheet's next line and does not run 新規", await sheet("text()"));
    await press("a", "ctrl");
    check((await sheet("selection()")).head === 4, "off macOS Ctrl+A is line start", await sheet("selection()"));
    await press("a", "ctrl", "shift");
    const all = await sheet("selection()");
    check(all.anchor === 0 && all.head === 7, "off macOS Ctrl+Shift+A selects all", all);
    await select(7);
    await typeText("。");
    await press("z", "ctrl");
    check((await sheet("text()")) === "一行目\n二行目", "off macOS Ctrl+Z undoes in the sheet", await sheet("text()"));
    await press("y", "ctrl");
    check((await sheet("text()")) === "一行目\n二行目。", "off macOS Ctrl+Y redoes in the sheet", await sheet("text()"));
    await press("k", "ctrl");
    await waitFor(panelOpen, "off macOS Ctrl+K opens the settings panel");
    await closeAll("Esc closes the panel off macOS");
    await openMenuAt(300, 160, "off macOS a right click opens the menu");
    const keys = await evaluate(`[...document.querySelectorAll(".menu-root .menu-key")].map((k) => k.textContent)`);
    check(keys.includes("Ctrl+Shift+A") && keys.includes("Ctrl+Alt+F"), "off macOS the hints use Ctrl and name Ctrl+Shift+A for すべて選択", keys);
    const file = await rowCenter(".menu-root .menu-row", "ファイル");
    await moveTo(file.x, file.y);
    await waitFor(subOpen, "off macOS the ファイル menu opens");
    const fresh = await evaluate(`[...document.querySelectorAll(".menu-sub .menu-row")].find((r) => r.textContent.startsWith("新規")).querySelector(".menu-key").textContent`);
    check(fresh === "", "off macOS the 新規 row shows no shortcut, since Ctrl+N belongs to the sheet", fresh);
    await closeAll("Esc closes the menus off macOS");
    await installFullscreenStub();
    await press("F11");
    await waitFor("window.__fsStub.requested === 1", "off macOS F11 asks for full screen");
    await press("f", "ctrl");
    await sleep(100);
    check((await evaluate("window.__fsStub.requested")) === 1, "off macOS Ctrl+F stays the caret's and asks for nothing");
    await send("Emulation.setUserAgentOverride", { userAgent: ua, platform: "MacIntel" });
  }

  const csp = await evaluate("window.__csp");
  check(csp.length === 0, "no Content-Security-Policy violation was reported by the page", csp);
  check(problems.length === 0, "no console error or warning, exception, or error log entry (a CSP block is logged here too)", problems);
} finally {
  ws.close();
  chrome.kill();
  await chromeExited;
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const failure of failures) console.log(`  failed: ${failure}`);
  process.exit(1);
}
