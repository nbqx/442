import { spawn } from "node:child_process";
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
const KEYS = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ArrowDown: 40, ArrowUp: 38, "=": 187, 0: 48 };
async function press(key, ...modifiers) {
  const mask = modifiers.reduce((sum, name) => sum + MODIFIER[name], 0);
  const letter = /^[a-z]$/i.test(key);
  const code = letter ? `Key${key.toUpperCase()}` : key === "=" ? "Equal" : key === "0" ? "Digit0" : key;
  const base = { key, code, windowsVirtualKeyCode: letter ? key.toUpperCase().charCodeAt(0) : KEYS[key], modifiers: mask };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
const typeText = (text) => send("Input.insertText", { text });
async function rightClick(x, y) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "right", buttons: 2, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "right", buttons: 0, clickCount: 1 });
}
async function capture(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot  scripts/shots/${name}.png`);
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
const menuOpen = "(() => { const m = document.querySelector('.menu'); return !!m && !m.hidden; })()";
const menuClosed = `!(${menuOpen})`;
const crumbIs = (text) => `document.querySelector('.menu-crumb').textContent === ${js(text)}`;
const rows = () => evaluate("[...document.querySelectorAll('.menu-row .menu-label')].map((e) => e.textContent)");
const menuBox = () => evaluate("(() => { const r = document.querySelector('.menu').getBoundingClientRect(); return { x: r.x, y: r.y }; })()");
const focusInMenu = () => evaluate("document.querySelector('.menu').contains(document.activeElement)");
const focusOnSink = () => evaluate("document.activeElement === document.querySelector('.mms-sink')");
const caretLook = () => evaluate("document.querySelector('.mms-caret').dataset.look");
const layout = () =>
  evaluate(`JSON.stringify([...document.querySelectorAll(".mms-para")].map((p) => [p.style.left, p.style.top, [...p.querySelectorAll("tspan[data-run]")].map((t) => t.getAttribute("x") + "," + t.getAttribute("y")).join(" ")]))`);
const glyphText = () => evaluate(`[...document.querySelectorAll(".mms-para")].map((p) => [...p.querySelectorAll("tspan[data-run]")].map((t) => t.textContent).join("")).join("\\n")`);
const caretStep = () =>
  evaluate(`(() => { const s = window.__memoSheet; s.select({ start: 1, end: 1 }); const a = s.caretRect(); s.select({ start: 2, end: 2 }); const b = s.caretRect(); return { dx: b.x - a.x, dy: b.y - a.y, width: a.width, height: a.height }; })()`);

async function choose(branch, leaf) {
  await sheet("focus()");
  await rightClick(450, 350);
  await waitFor(menuOpen, `the menu opens to choose ${branch} › ${leaf}`);
  await typeText(branch);
  await press("Enter");
  await waitFor(crumbIs(branch), `Enter drills into ${branch}`);
  await typeText(leaf);
  await press("Enter");
  await waitFor(menuClosed, `choosing ${leaf} closes the menu`);
  await frames();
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
    check(js(type) === js({ japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "followJapanese" } }), "the default type passed to the core is Hiragino Mincho with the serif fallback class", type);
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
    await rightClick(400, 100);
    await waitFor(menuOpen, "a right click on the sheet opens the menu");
    const box = await menuBox();
    check(Math.abs(box.x - 400) <= 1 && Math.abs(box.y - 100) <= 1, "the menu opens at the pointer", box);
    const ctx = await evaluate("window.__ctx");
    check(ctx.length > 0 && ctx.every((prevented) => prevented), "the browser's own context menu is suppressed on the sheet", ctx);
    check((await focusInMenu()) && (await caretLook()) === "steady", "the open menu holds focus while the sheet is suspended with a steady caret");
    check((await rows()).length >= 17, "the root lists the commands", (await rows()).length);
    await typeText("書字");
    await waitFor("document.querySelectorAll('.menu-row').length === 1", "typing filters the list");
    check(js(await rows()) === js(["書字方向"]), "the filter leaves 書字方向", await rows());
    await press("Enter");
    await waitFor(crumbIs("書字方向"), "Enter drills into 書字方向");
    check(js(await rows()) === js(["横書き", "縦書き"]), "the branch replaces the list in place", await rows());
    await press("Escape");
    await waitFor(crumbIs(""), "Esc goes back up to the root");
    await press("Escape");
    await waitFor(menuClosed, "Esc at the root closes the menu");
    check((await focusOnSink()) && (await caretLook()) === "blinking", "closing the menu resumes the sheet: focus is back and the caret blinks");
  }

  {
    await select(2);
    await rightClick(600, 300);
    await waitFor(menuOpen, "the menu opens over text with the caret at offset 2");
    await press("Escape");
    await waitFor(menuClosed, "Esc closes it");
    await typeText("X");
    check((await sheet("text()")) === "吾輩Xは猫である。", "after the menu closes, typing goes to the sheet at the restored caret", await sheet("text()"));
    await sheet("undo()");
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await select(0);
    await shotWithCaretShown("horizontal");
    const horizontal = await layout();
    const lrTb = await caretStep();
    check(lrTb.dx > 10 && lrTb.dy === 0, "in horizontal writing the next character is to the right", lrTb);

    await choose("書字方向", "縦書き");
    check((await appearance()).direction === "tbRl", "choosing 縦書き changes the appearance's direction", (await appearance()).direction);
    check((await evaluate("document.querySelector('.mms-root').dataset.direction")) === "tbRl", "the sheet is drawn in vertical writing");
    const tbRl = await caretStep();
    check(tbRl.dx === 0 && tbRl.dy > 10 && tbRl.width > tbRl.height, "in vertical writing the next character is below and the caret is a horizontal bar", tbRl);
    check((await layout()) !== horizontal, "the vertical layout places the glyphs differently");
    await select(0);
    await shotWithCaretShown("vertical");
    await reload();
    check((await appearance()).direction === "tbRl", "the vertical direction survives a reload", (await appearance()).direction);
    check((await evaluate("document.querySelector('.mms-root').dataset.direction")) === "tbRl", "the reloaded sheet is drawn vertically");
    await choose("書字方向", "横書き");
  }

  {
    const settings = [
      ["揃え", "中央揃え", "了。", (a) => a.align === "center", "align is center"],
      ["禁則", "しない", `${"あ".repeat(39)}い。`, (a) => a.kinsoku === false, "kinsoku is off"],
      ["約物の詰め", "常に全角", "「あ」、「い」。（う）", (a) => a.punctuation === "full", "punctuation is full"],
      ["行の長さ", "20字", "あ".repeat(30), (a) => a.maxInlineEm === 20, "maxInlineEm is 20"],
    ];
    for (const [branch, leaf, text, holds, what] of settings) {
      await sheet(`setText(${js(text)})`);
      await frames();
      const before = await layout();
      await choose(branch, leaf);
      check(holds(await appearance()), `choosing ${branch} › ${leaf} changes the appearance: ${what}`, await appearance());
      check((await layout()) !== before, `choosing ${branch} › ${leaf} changes where the glyphs are drawn`, [before, await layout()]);
    }
    await reload();
    const kept = await appearance();
    check(kept.align === "center" && !kept.kinsoku && kept.punctuation === "full" && kept.maxInlineEm === 20, "every chosen setting survives a reload", kept);
    await choose("揃え", "両端揃え");
    await choose("禁則", "する");
    await choose("約物の詰め", "前後を見て詰める");
    await choose("行の長さ", "40字");
  }

  {
    await sheet(`setText(${js(SAMPLE)})`);
    await frames();
    const before = await layout();
    await press("=", "meta");
    await frames();
    check((await appearance()).size === 20, "Mod+= enlarges the type from 18 to the next step, 20", (await appearance()).size);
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
    await waitFor(menuOpen, "Mod+F opens the find prompt");
    const box = await menuBox();
    check(Math.abs(box.x - caret.x) <= 1 && box.y >= caret.y + caret.height && box.y <= caret.y + caret.height + 8, "the find prompt opens just below the caret", { box, caret });
    await typeText("猫");
    await waitFor("document.querySelectorAll('.mms-highlight, .mms-highlight-current').length === 2", "typing in find highlights both matches on the sheet");
    const found = await sheet("selection()");
    check(found.anchor === 4 && found.head === 5 && (await focusInMenu()), "select() works while suspended: the next match is selected with focus still in the prompt", found);
    check((await evaluate("document.querySelectorAll('.mms-selection').length")) === 1, "the selected match is painted while the menu has focus");
    check((await evaluate("document.querySelector('.menu-status').textContent")) === "2 / 2", "the status counts the matches", await evaluate("document.querySelector('.menu-status').textContent"));
    await press("Enter");
    check((await sheet("selection()")).anchor === 0, "Enter goes to the next match, wrapping", await sheet("selection()"));
    await press("Escape");
    await waitFor(menuClosed, "Esc closes the find prompt");
    const restored = await sheet("selection()");
    check(restored.anchor === 1 && restored.head === 1, "Esc restores the selection from before the search", restored);
    check((await evaluate("document.querySelectorAll('.mms-highlight, .mms-highlight-current').length")) === 0, "Esc clears the highlights");
    check(await focusOnSink(), "the sheet has focus again after find");
  }

  {
    await press("k", "meta");
    await waitFor(menuOpen, "Mod+K opens the menu");
    const caret = await sheet("caretRect()");
    const box = await menuBox();
    check(Math.abs(box.x - caret.x) <= 1 && box.y >= caret.y + caret.height && box.y <= caret.y + caret.height + 8, "Mod+K opens the menu just below the caret", { box, caret });
    await press("k", "meta");
    await waitFor(menuClosed, "Mod+K again closes it");
  }

  {
    await sheet("setText('')");
    await typeText("猫と犬と猫");
    await press("f", "meta", "alt");
    await waitFor(menuOpen, "Mod+Alt+F opens the replace prompt");
    check((await evaluate("document.querySelectorAll('.menu-field').length")) === 2, "replace shows two fields");
    await typeText("猫");
    await press("Tab");
    check(await evaluate("document.activeElement === document.querySelectorAll('.menu-field')[1]"), "Tab moves to the replacement field");
    await typeText("鳥");
    await press("Enter");
    check((await sheet("text()")) === "鳥と犬と猫" && (await focusInMenu()), "edit() works while suspended: Enter replaces the current match with focus in the prompt", await sheet("text()"));
    await press("Enter", "alt");
    await waitFor("window.__memoSheet.text() === '鳥と犬と鳥'", "Alt+Enter replaces every remaining match");
    await press("Escape");
    await waitFor(menuClosed, "Esc closes the replace prompt");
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
    await sheet("setText('前後')");
    await select(1);
    const sizeBefore = (await appearance()).size;
    await send("Input.imeSetComposition", { text: "ねこ", selectionStart: 2, selectionEnd: 2 });
    check((await sheet("info().composing")) && (await sheet("text()")) === "前ねこ後", "Input.imeSetComposition starts a composition shown in the sheet", await sheet("text()"));
    await press("k", "meta");
    await press("=", "meta");
    await press("f", "meta");
    await rightClick(300, 300);
    await sleep(100);
    check(await focusOnSink(), "a right click during a composition leaves focus in the sheet, so the composition is not committed by a blur");
    check(!(await evaluate(menuOpen)), "no shortcut and no right click opens the menu during a composition");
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
    check(all.anchor === 0 && all.head === 11 && (await evaluate(menuClosed)), "Mod+A selects all in the sheet and opens nothing", all);
    await select(0);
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
    await sheet(`setText(${js(SAMPLE)})`);
    await select(SAMPLE.indexOf("書生"));
    await frames();
    await rightClick(470, 140);
    await waitFor(menuOpen, "the menu opens over a page of text for the screenshot");
    await shot("menu");
    await press("Escape");
    await waitFor(menuClosed, "Esc closes the menu after the screenshot");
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
    await waitFor(menuOpen, "off macOS Ctrl+K opens the menu");
    await typeText("新規");
    const hint = await evaluate("document.querySelector('.menu-row .menu-hint').textContent");
    check(hint === "", "off macOS the 新規 row shows no shortcut, since Ctrl+N belongs to the sheet", hint);
    await press("Escape");
    await press("Escape");
    await waitFor(menuClosed, "Esc closes the menu off macOS");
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
