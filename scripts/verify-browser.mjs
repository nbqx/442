import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9333;
const root = new URL("..", import.meta.url).pathname;
const page = `${pathToFileURL(join(root, "dist/index.html")).href}?fake=1`;
const shots = join(root, "scripts/shots");
mkdirSync(shots, { recursive: true });

const results = [];
const check = (ok, what, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${ok || detail === "" ? "" : ` (${detail})`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = mkdtempSync(join(tmpdir(), "memo-verify-"));
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--window-size=900,700", "about:blank"],
  { stdio: "ignore" },
);
const chromeExited = new Promise((resolve) => chrome.once("exit", resolve));
const cleanup = async () => {
  chrome.kill();
  await chromeExited;
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
};

async function targetUrl() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const tab = list.find((t) => t.type === "page");
      if (tab) return tab.webSocketDebuggerUrl;
    } catch {
      await sleep(100);
    }
  }
  throw new Error("Chrome did not expose a DevTools page target within 10 s");
}

const ws = new WebSocket(await targetUrl());
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error("DevTools WebSocket failed to open"));
});

let nextId = 1;
const pending = new Map();
const waiters = new Map();
const problems = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id !== undefined) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
    else p.resolve(msg.result);
    return;
  }
  if (msg.method === "Runtime.consoleAPICalled" && (msg.params.type === "error" || msg.params.type === "assert")) {
    problems.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  } else if (msg.method === "Runtime.exceptionThrown") {
    problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
    problems.push(`log ${msg.params.entry.source}: ${msg.params.entry.text}`);
  }
  waiters.get(msg.method)?.splice(0).forEach((fn) => fn(msg.params));
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
const once = (method) =>
  new Promise((resolve) => {
    waiters.set(method, [...(waiters.get(method) ?? []), resolve]);
  });

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
};
const waitFor = async (expression, what, timeout = 5000) => {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await evaluate(expression).catch(() => undefined);
    if (last) return last;
    await sleep(50);
  }
  check(false, what, `timed out waiting for ${expression}`);
  return undefined;
};

const platform = await (async () => {
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
             window.__ctx = []; document.addEventListener("contextmenu", (e) => window.__ctx.push(e.defaultPrevented));`,
  });
  const loaded = once("Page.loadEventFired");
  await send("Page.navigate", { url: page });
  await loaded;
  return evaluate("navigator.platform");
})();
const isMac = /Mac/.test(platform);
const MOD = isMac ? 4 : 2;
const ALT = 1;
const SHIFT = 8;
console.log(`page ${page}\nplatform ${platform}, Mod is ${isMac ? "Meta" : "Ctrl"}`);

const reload = async () => {
  const loaded = once("Page.loadEventFired");
  await send("Page.reload");
  await loaded;
  await waitFor("!!window.__fakeSheet", "sheet is mounted after load");
};
const key = async (k, { code = "", vk = 0, mods = 0, text } = {}) => {
  await send("Input.dispatchKeyEvent", { type: text === undefined ? "rawKeyDown" : "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, text });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers: mods });
};
const KEYS = {
  Enter: { code: "Enter", vk: 13 },
  Escape: { code: "Escape", vk: 27 },
  Backspace: { code: "Backspace", vk: 8 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
};
const press = (name, mods = 0) => key(name, { ...KEYS[name], mods });
const letter = (ch, mods) => key(ch, { code: `Key${ch.toUpperCase()}`, vk: ch.toUpperCase().charCodeAt(0), mods });
const typeText = (text) => send("Input.insertText", { text });
const rightClick = async (x, y) => {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "right", buttons: 2, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "right", buttons: 0, clickCount: 1 });
};

const menuOpen = "(() => { const m = document.querySelector('.menu'); return !!m && !m.hidden; })()";
const rows = () => evaluate("[...document.querySelectorAll('.menu-row .menu-label')].map((e) => e.textContent)");
const sheetState = (expr) => evaluate(`window.__fakeSheet.${expr}`);

await waitFor("!!window.__fakeSheet", "sheet is mounted");
check((await evaluate("document.title")) === "無題", "an empty document shows no dirty marker in the title", await evaluate("document.title"));

await rightClick(400, 100);
await waitFor(menuOpen, "a right click opens the menu");
const box = await evaluate("(() => { const r = document.querySelector('.menu').getBoundingClientRect(); return { x: r.x, y: r.y }; })()");
check(Math.abs(box.x - 400) <= 1 && Math.abs(box.y - 100) <= 1, "the menu opens at the pointer", JSON.stringify(box));
check((await evaluate("window.__ctx")).every((d) => d === true) && (await evaluate("window.__ctx.length")) > 0, "the browser's own context menu is suppressed on the sheet");
check((await rows()).length >= 17, "the root lists the commands", String((await rows()).length));
await typeText("書字");
await waitFor("document.querySelectorAll('.menu-row').length === 1", "typing filters the list");
check(JSON.stringify(await rows()) === JSON.stringify(["書字方向"]), "the filter leaves 書字方向", JSON.stringify(await rows()));
await press("Enter");
await waitFor("document.querySelector('.menu-crumb').textContent === '書字方向'", "Enter drills into 書字方向");
check(JSON.stringify(await rows()) === JSON.stringify(["横書き", "縦書き"]), "the branch replaces the list in place", JSON.stringify(await rows()));
await press("Escape");
await waitFor("document.querySelector('.menu-crumb').textContent === ''", "Esc goes back up to the root");
check((await rows()).length >= 17, "the root list is whole again after going up");
await press("Escape");
await waitFor(`!(${menuOpen})`, "Esc at the root closes the menu");

await rightClick(300, 200);
await waitFor(menuOpen, "the menu reopens");
await typeText("縦");
await press("Enter");
await waitFor("document.querySelector('.menu-crumb').textContent === '書字方向'", "a keyword typed at the root finds the branch");
await typeText("縦");
await press("Enter");
await waitFor(`!(${menuOpen})`, "choosing a leaf closes the menu");
check((await sheetState("appearance().direction")) === "tbRl", "choosing 縦書き changes sheet.appearance().direction", await sheetState("appearance().direction"));
await reload();
check((await sheetState("appearance().direction")) === "tbRl", "the vertical direction survives a reload", await sheetState("appearance().direction"));

await rightClick(300, 200);
await waitFor(menuOpen, "the menu opens after reload");
await typeText("揃え");
await press("Enter");
await typeText("中央");
await press("ArrowDown");
await sleep(50);
check((await sheetState("appearance().align")) === "center", "highlighting 中央揃え previews it live", await sheetState("appearance().align"));
await press("Escape");
await sleep(50);
check((await sheetState("appearance().align")) === "justify", "going up reverts the preview");
await typeText("中央");
await press("Enter");
await waitFor(`!(${menuOpen})`, "choosing 中央揃え closes the menu");
check((await sheetState("appearance().align")) === "center", "choosing 中央揃え changes sheet.appearance().align", await sheetState("appearance().align"));
await reload();
check((await sheetState("appearance().align")) === "center", "the alignment survives a reload", await sheetState("appearance().align"));

await evaluate("window.__fakeSheet.focus()");
await typeText("猫と犬と猫");
await waitFor("window.__fakeSheet.text() === '猫と犬と猫'", "text is typed into the sheet");
await waitFor("document.title.startsWith('●')", "the title shows the dirty marker after an edit");
check((await evaluate("document.title")) === "● 無題", "the dirty title is the marker plus the untitled name", await evaluate("document.title"));

await evaluate("window.__fakeSheet.select({ start: 1, end: 1 })");
await letter("f", MOD);
await waitFor(menuOpen, "Mod+F opens the find prompt");
check((await evaluate("document.querySelectorAll('.menu-field').length")) === 1, "find shows one field");
await typeText("猫");
await waitFor("window.__fakeSheet.highlights().ranges.length === 2", "typing highlights every match");
const sel = JSON.stringify(await sheetState("selection()"));
check(sel.includes('"anchor":4') && sel.includes('"head":5'), "the nearest match after the caret is selected", sel);
check((await evaluate("document.querySelector('.menu-status').textContent")) === "2 / 2", "the status counts the matches", await evaluate("document.querySelector('.menu-status').textContent"));
await press("Enter");
check(JSON.stringify(await sheetState("selection()")).includes('"anchor":0'), "Enter goes to the next match, wrapping");
await press("Enter", SHIFT);
check(JSON.stringify(await sheetState("selection()")).includes('"anchor":4'), "Shift+Enter goes to the previous match");
await press("Escape");
await waitFor(`!(${menuOpen})`, "Esc closes the find prompt");
const restored = await sheetState("selection()");
check(restored.anchor === 1 && restored.head === 1, "Esc restores the selection from before", JSON.stringify(restored));
check((await sheetState("highlights().ranges.length")) === 0, "Esc clears the highlights");

await key(isMac ? "ƒ" : "f", { code: "KeyF", vk: 70, mods: MOD | ALT });
await waitFor(menuOpen, "Mod+Alt+F opens the replace prompt");
check((await evaluate("document.querySelectorAll('.menu-field').length")) === 2, "replace shows two fields");
await typeText("猫");
await evaluate("document.querySelectorAll('.menu-field')[1].focus()");
await typeText("鳥");
await press("Enter", ALT);
await waitFor("window.__fakeSheet.text() === '鳥と犬と鳥'", "Alt+Enter replaces every match");
check(await sheetState("undo()"), "undo() succeeds once after replace all");
check((await sheetState("text()")) === "猫と犬と猫", "one undo() reverts the whole replace all", await sheetState("text()"));
check(await sheetState("info().canUndo"), "the typed text is still on the undo stack after that one undo");
await press("Escape");
await waitFor(`!(${menuOpen})`, "Esc closes the replace prompt");

await evaluate("window.__fakeSheet.focus()");
await send("Input.imeSetComposition", { text: "か", selectionStart: 1, selectionEnd: 1 });
await waitFor("window.__fakeSheet.info().composing", "an IME composition is in progress");
await letter("k", MOD);
await rightClick(200, 200);
await sleep(200);
check(!(await evaluate(menuOpen)), "no shortcut and no right click opens the menu during composition");
await send("Input.insertText", { text: "か" });
await waitFor("!window.__fakeSheet.info().composing", "the composition ends");
await evaluate("window.__fakeSheet.setText('猫と犬と猫')");

await letter("k", MOD);
await waitFor(menuOpen, "Mod+K opens the menu");
await letter("k", MOD);
await waitFor(`!(${menuOpen})`, "Mod+K again closes it");
const sizeBefore = await sheetState("appearance().size");
await key("=", { code: "Equal", vk: 187, mods: MOD });
await waitFor(`window.__fakeSheet.appearance().size > ${sizeBefore}`, "Mod+= enlarges the type");

await evaluate("window.__fakeSheet.setText('猫と犬と猫')");
await evaluate("document.querySelector('textarea').dispatchEvent(new Event('input', { bubbles: true }))");
await evaluate("window.__fakeSheet.focus()");
await typeText("。");
await sleep(1500);
await reload();
check((await sheetState("text()")) === "。猫と犬と猫", "the draft is restored after a reload", await sheetState("text()"));

const sample = "吾輩は猫である。名前はまだ無い。\\nどこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。";
await evaluate(`window.__fakeSheet.setText('${sample}')`);
await evaluate("window.__fakeSheet.focus()");
await rightClick(420, 160);
await waitFor(menuOpen, "the menu opens for the screenshot");
await sleep(150);
writeFileSync(join(shots, "menu-root.png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
await typeText("書字");
await press("Enter");
await waitFor("document.querySelector('.menu-crumb').textContent === '書字方向'", "the branch opens for the screenshot");
await sleep(150);
writeFileSync(join(shots, "menu-direction.png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
console.log(`screenshots written to ${shots}`);

check((await evaluate("window.__csp.length")) === 0, "no Content-Security-Policy violation", JSON.stringify(await evaluate("window.__csp")));
check(problems.length === 0, "no console error, exception or error log entry", problems.join(" | "));

ws.close();
await cleanup();
const failed = results.filter((r) => !r).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
