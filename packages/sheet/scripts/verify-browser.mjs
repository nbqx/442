import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const HERE = dirname(fileURLToPath(import.meta.url));
const DEMO = pathToFileURL(join(HERE, "..", "demo", "index.html")).href;
const SHOTS = join(HERE, "..", "demo", "shots");
const WIDTH = 900;
const HEIGHT = 700;
const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const KEYS = {
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Backspace: 8,
  Delete: 46,
  a: 65,
  e: 69,
  z: 90,
};

const failures = [];
let passed = 0;

function check(ok, proves, detail) {
  if (ok) {
    passed += 1;
    console.log(`ok    ${proves}`);
  } else {
    failures.push(proves);
    console.log(`FAIL  ${proves}${detail === undefined ? "" : `\n      got ${JSON.stringify(detail)}`}`);
  }
}

const near = (a, b, tolerance = 0.6) => Math.abs(a - b) <= tolerance;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function launch() {
  const port = await freePort();
  const profile = await mkdtemp(join(tmpdir(), "memo-sheet-verify-"));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      `--window-size=${WIDTH},${HEIGHT}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  const close = async () => {
    chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true });
  };

  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find((target) => target.type === "page");
      if (page !== undefined) return { socketUrl: page.webSocketDebuggerUrl, close };
    } catch {
      if (chrome.exitCode !== null) break;
    }
    await sleep(100);
  }
  await close();
  throw new Error(`Chrome did not open a DevTools page on port ${port} (exit code ${chrome.exitCode})`);
}

function connect(socketUrl) {
  const socket = new WebSocket(socketUrl);
  const waiting = new Map();
  const pageErrors = [];
  let nextId = 1;

  socket.addEventListener("message", (message) => {
    const data = JSON.parse(message.data);
    if (data.id !== undefined) {
      const { resolve, reject, method } = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) reject(new Error(`${method} was refused: ${data.error.message}`));
      else resolve(data.result);
      return;
    }
    if (data.method === "Runtime.exceptionThrown") {
      const { exceptionDetails } = data.params;
      pageErrors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    if (data.method === "Runtime.consoleAPICalled" && data.params.type === "error") {
      pageErrors.push(data.params.args.map((arg) => arg.value ?? arg.description).join(" "));
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject, method });
      socket.send(JSON.stringify({ id, method, params }));
    });

  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("the DevTools socket failed to open")), { once: true });
  });

  return { send, opened, pageErrors, close: () => socket.close() };
}

const { socketUrl, close: closeChrome } = await launch();
const cdp = connect(socketUrl);
await cdp.opened;
const { send } = cdp;

async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error(`page threw on ${expression.slice(0, 80)}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  }
  return result.value;
}

const frames = (count = 2) =>
  evaluate(`new Promise((done) => { let left = ${count}; const tick = () => (--left <= 0 ? done(true) : requestAnimationFrame(tick)); requestAnimationFrame(tick); })`);

const STATE = `(() => {
  const s = sheet.selection();
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const caret = document.querySelector(".mms-caret");
  const sink = document.querySelector(".mms-sink");
  const scroller = document.querySelector(".mms-scroller");
  return {
    text: sheet.text(),
    anchor: s.anchor,
    head: s.head,
    caret: box(caret),
    look: caret.dataset.look,
    sink: box(sink),
    info: sheet.info(),
    direction: document.querySelector(".mms-root").dataset.direction,
    paragraphs: document.querySelectorAll(".mms-para").length,
    selectionRects: document.querySelectorAll(".mms-selection").length,
    underlines: document.querySelectorAll(".mms-composition").length,
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
    focusOnSink: document.activeElement === sink,
  };
})()`;
const state = () => evaluate(STATE);
const sameBox = (rect, box) => near(rect.x, box.x, 0.01) && near(rect.y, box.y, 0.01) && near(rect.width, box.w, 0.01) && near(rect.height, box.h, 0.01);
const caretRectMatches = async () => {
  const [rect, { caret }] = [await evaluate("sheet.caretRect()"), await state()];
  return { ok: sameBox(rect, caret), rect, caret };
};

const js = (value) => JSON.stringify(value);
const setText = (text) => evaluate(`sheet.setText(${js(text)})`);
const select = (start, end = start) => evaluate(`sheet.select(sheetApi.range(${start}, ${end}))`);
const appear = (overrides) =>
  evaluate(`sheet.setAppearance({ ...sheetApi.DEFAULT_APPEARANCE, ...${js(overrides)} })`);

async function press(key, ...modifiers) {
  const mask = modifiers.reduce((sum, name) => sum + MODIFIER[name], 0);
  const base = {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    windowsVirtualKeyCode: KEYS[key],
    modifiers: mask,
  };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function typeCharacter(character) {
  const base = { key: character, text: character, unmodifiedText: character };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: character });
}

async function pressEnter() {
  const base = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function mouse(type, point, options = {}) {
  await send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1, ...options });
}

async function click(point, options = {}) {
  await mouse("mousePressed", point, options);
  await mouse("mouseReleased", point, options);
}

/** Where the caret is drawn for an offset, as a point just inside its line box. */
async function pointOf(at) {
  await select(at);
  const { caret } = await state();
  return { x: caret.x + caret.w / 2, y: caret.y + caret.h / 2 };
}

async function shot(name) {
  await frames();
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot  ${name}.png`);
}

const paste = (text) =>
  evaluate(`(() => {
    const data = new DataTransfer();
    data.setData("text/plain", ${js(text)});
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    document.querySelector(".mms-sink").dispatchEvent(event);
    return event.defaultPrevented;
  })()`);

try {
  await mkdir(SHOTS, { recursive: true });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Page.navigate", { url: DEMO });
  for (let attempt = 0; attempt < 50 && !(await evaluate("typeof window.sheet === 'object'")); attempt++) await sleep(100);
  await frames();

  const LINE = 40;
  const EM = 18;
  const PITCH = EM * 1.9;
  const TEXT_LEFT = (WIDTH - LINE * EM) / 2;

  {
    const first = await state();
    check(first.focusOnSink && first.look === "blinking", "after focus() the hidden textarea has focus and the caret blinks", first);
    check(first.paragraphs === 2, "the demo text mounts one element per non-empty paragraph", first.paragraphs);
    check(near(first.caret.x, TEXT_LEFT) && near(first.caret.y, 2 * EM), "a 40 em line is centred in a 900 px window and starts under a 2 em margin", first.caret);
    check(first.caret.w < first.caret.h, "the caret is a vertical bar in horizontal writing", first.caret);
    const paper = await evaluate(`(() => { const s = getComputedStyle(document.querySelector(".mms-root")); return [s.backgroundColor, s.color, s.borderTopWidth, s.boxShadow]; })()`);
    check(js(paper) === js(["rgb(255, 255, 255)", "rgb(128, 128, 128)", "0px", "none"]), "the sheet is white paper with the default #808080 ink and no border or shadow", paper);
    check(first.caret.w >= 1.5, "the caret is at least 1.5 px wide, so it stays easy to find at a pale ink", first.caret);
    const inked = await evaluate(`(() => {
      const root = document.querySelector(".mms-root");
      root.parentElement.style.setProperty("--memo-ink", "#336699");
      const read = () => [getComputedStyle(document.querySelector(".mms-svg")).fill, getComputedStyle(document.querySelector(".mms-caret")).backgroundColor];
      const set = read();
      root.parentElement.style.removeProperty("--memo-ink");
      return { set, reset: read() };
    })()`);
    check(js(inked.set) === js(["rgb(51, 102, 153)", "rgb(51, 102, 153)"]), "a host that sets --memo-ink on the container recolours the glyphs and the caret", inked);
    check(js(inked.reset) === js(["rgb(128, 128, 128)", "rgb(128, 128, 128)"]), "without the override the glyphs and caret are the default ink", inked);
    const fills = await evaluate(`(() => { const r = document.querySelector(".mms-root").getBoundingClientRect(); return [r.width, r.height, document.documentElement.scrollWidth, document.documentElement.scrollHeight]; })()`);
    check(js(fills) === js([WIDTH, HEIGHT, WIDTH, HEIGHT]), "the sheet fills its container and does not make the host page scroll", fills);
  }

  await setText("");
  {
    const before = await state();
    await send("Input.insertText", { text: "あいう" });
    const typed = await state();
    check(typed.text === "あいう" && typed.head === 3, "Input.insertText changes handle.text() and leaves the caret after the text", typed);
    check(near(typed.caret.x - before.caret.x, 3 * EM, 1.5) && near(typed.caret.y, before.caret.y), "the caret element moves three em along the line after three characters", [before.caret, typed.caret]);
    check(near(typed.sink.x, typed.caret.x) && near(typed.sink.y - typed.caret.y, 1.5 * PITCH - EM, 1.5), "the hidden textarea follows the caret, lower by one and a half line pitches less 1 em, so an IME window opens under the line with a blank between", [typed.sink, typed.caret]);
    const lrTbCaret = await caretRectMatches();
    check(lrTbCaret.ok, "caretRect() in lrTb is the drawn caret's box in viewport coordinates", lrTbCaret);
    await typeCharacter("a");
    await typeCharacter("b");
    await pressEnter();
    const keyed = await state();
    check(keyed.text === "あいうab\n" && keyed.head === 6, "Input.dispatchKeyEvent types characters and Enter into handle.text()", keyed);
    check(near(keyed.caret.y - typed.caret.y, PITCH) && near(keyed.caret.x, before.caret.x), "after Enter the caret is at the start of the next line", keyed.caret);
    await press("Backspace");
    await press("Backspace");
    const erased = await state();
    check(erased.text === "あいうa" && erased.head === 4, "Backspace joins the line and then removes a character", erased);
  }

  await setText(`${"あ".repeat(100)}\n${"い".repeat(10)}`);
  {
    await select(0);
    const start = await state();
    await press("ArrowDown");
    const down = await state();
    check(down.head === LINE, "lrTb ArrowDown moves one visual line inside a wrapped paragraph, not one paragraph", down.head);
    check(near(down.caret.y - start.caret.y, PITCH) && near(down.caret.x, start.caret.x), "the caret element moves down one line pitch and keeps its column", [start.caret, down.caret]);
    await press("ArrowRight");
    check((await state()).head === LINE + 1, "lrTb ArrowRight moves one character", (await state()).head);
    await press("ArrowRight", "shift");
    await press("ArrowRight", "shift");
    await press("ArrowDown", "shift");
    const extended = await state();
    check(extended.anchor === LINE + 1 && extended.head === 2 * LINE + 3, "Shift+arrows extend the selection from a fixed anchor", extended);
    check(extended.selectionRects === 2 && extended.look === "hidden", "the selection is painted as one rect per visual line and the caret hides", extended);
    await press("ArrowLeft");
    const collapsed = await state();
    check(collapsed.anchor === LINE + 1 && collapsed.head === LINE + 1 && collapsed.selectionRects === 0, "a plain ArrowLeft with a selection collapses to its start", collapsed);
    await press("e", "ctrl");
    const lineEnd = await state();
    check(lineEnd.head === 2 * LINE && near(lineEnd.caret.y, down.caret.y) && near(lineEnd.caret.x, TEXT_LEFT + LINE * EM, 1.5), "Ctrl+E lands on the end of the visual line, drawn at the line's right end and not on the next line", lineEnd);
    await press("a", "ctrl");
    const lineStart = await state();
    check(lineStart.head === LINE && near(lineStart.caret.y, down.caret.y) && near(lineStart.caret.x, TEXT_LEFT), "Ctrl+A lands on the start of the visual line, not the paragraph", lineStart);
    await press("ArrowUp");
    check((await state()).head === 0, "lrTb ArrowUp moves back one visual line", (await state()).head);
    await press("a", "meta");
    const all = await state();
    check(all.anchor === 0 && all.head === 111, "Cmd+A selects the whole text on macOS", all);
  }

  await appear({ direction: "tbRl" });
  {
    const COLUMN = 30;
    await select(0);
    const start = await state();
    check(start.direction === "tbRl" && start.caret.w > start.caret.h, "in vertical writing the caret is a horizontal bar", start.caret);
    check(near(start.caret.x + start.caret.w, WIDTH - 2 * EM) && near(start.caret.y, (HEIGHT - COLUMN * EM) / 2), "the first column is at the right edge and a 30 em column is centred down the window", start.caret);
    const tbRlCaret = await caretRectMatches();
    check(tbRlCaret.ok && tbRlCaret.rect.width > tbRlCaret.rect.height, "caretRect() in tbRl is the drawn horizontal caret bar in viewport coordinates", tbRlCaret);
    {
      const rect = await evaluate("sheet.caretRect()");
      check(((start.sink.x > rect.x + EM - 0.01 && start.sink.x - rect.x <= 1.5 * PITCH + 0.01) || near(start.sink.x, Math.max(0, rect.x - 300 - PITCH / 2), 1)) && near(start.sink.y, rect.y) && near(start.sink.w, EM) && near(start.sink.h, EM), "in vertical writing the hidden textarea is a 1 em box at the caret's height, to the right of the caret's column by at most one and a half column pitches, or a window's width to its left when the screen has no room on the right, so an IME window does not open over the column being typed", [start.sink, rect]);
      await select(3);
      const before = await state();
      const beforeRect = await evaluate("sheet.caretRect()");
      const point = { x: beforeRect.x + beforeRect.width / 2, y: beforeRect.y };
      await send("Input.imeSetComposition", { text: "たてが", selectionStart: 3, selectionEnd: 3 });
      await send("Input.imeSetComposition", { text: "たてがき", selectionStart: 4, selectionEnd: 4 });
      const composing = await state();
      const underline = await evaluate(`(() => { const r = document.querySelector(".mms-composition").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
      check(composing.info.composing && composing.underlines === 1 && near(underline.y, before.caret.y, 1.5) && near(underline.h, 4 * EM, 2) && underline.x >= before.caret.x + EM - 1, "a vertical composition is underlined from the caret down its own column, to the right of the glyphs", [underline, before.caret]);
      check(near(composing.sink.x, before.sink.x, 0.01) && near(composing.sink.y, before.sink.y, 0.01), "the hidden textarea does not move during a vertical composition", [before.sink, composing.sink]);
      check((await evaluate(`sheet.offsetAt(${point.x}, ${point.y})`)) === 3, "offsetAt() still answers from the layout, not from where the hidden textarea sits", point);
      await send("Input.insertText", { text: "縦書" });
      await sleep(50);
      await frames();
      const committed = await state();
      check(committed.text.slice(3, 5) === "縦書" && !committed.info.composing && committed.head === 5, "the vertical composition commits at the caret", committed.text.slice(0, 8));
      check(near(before.sink.x - committed.sink.x, 0, 0.01) && near(committed.sink.y - before.sink.y, 2 * EM, 1.5), "after the composition the hidden textarea follows the caret down the column, still to the right of the column", [before.sink, committed.sink]);
      await press("z", "meta");
      const undone = await state();
      check(undone.text === start.text && undone.head === 3, "the vertical composition is one undo entry", undone.head);
      const scroll = await evaluate(`[document.documentElement.scrollLeft, document.documentElement.scrollTop, document.querySelector(".mms-root").scrollLeft]`);
      check(js(scroll) === js([0, 0, 0]), "the offset textarea does not make the page or the sheet's root scroll", scroll);
      await select(0);
    }
    await press("ArrowDown");
    const down = await state();
    check(down.head === 1 && near(down.caret.y - start.caret.y, EM, 1.5) && near(down.caret.x, start.caret.x), "tbRl ArrowDown moves one character down the column", down);
    await press("ArrowLeft");
    const left = await state();
    check(left.head === COLUMN + 1, "tbRl ArrowLeft moves to the next column at the same height", left.head);
    check(near(start.caret.x - left.caret.x, PITCH) && near(left.caret.y, down.caret.y), "the caret element moves one column pitch to the left", [down.caret, left.caret]);
    await press("ArrowRight");
    check((await state()).head === 1, "tbRl ArrowRight moves back to the previous column", (await state()).head);
    await press("ArrowDown", "shift");
    await press("ArrowLeft", "shift");
    const extended = await state();
    check(extended.anchor === 1 && extended.head === COLUMN + 2 && extended.selectionRects === 2, "tbRl Shift+arrows select across columns, one rect per column", extended);
    await press("ArrowUp");
    check((await state()).head === 1, "a plain ArrowUp with a selection collapses to its start in tbRl", (await state()).head);
    await press("e", "ctrl");
    const bottom = await state();
    check(bottom.head === COLUMN && near(bottom.caret.x, start.caret.x) && near(bottom.caret.y - start.caret.y, COLUMN * EM, 1.5), "Ctrl+E lands on the bottom of the column, drawn in that column", bottom);
    await press("a", "ctrl");
    const top = await state();
    check(top.head === 0 && near(top.caret.y, start.caret.y), "Ctrl+A lands on the top of the column", top);
    check(top.scrollLeft === 0, "a vertical document starts at scrollLeft 0, showing its right edge", top.scrollLeft);
  }
  await appear({});

  await setText("");
  {
    for (const character of "abc") await typeCharacter(character);
    await pressEnter();
    await send("Input.insertText", { text: "かき" });
    const written = await state();
    check(written.text === "abc\nかき", "typing, Enter and inserted text build the document", written.text);
    await press("z", "meta");
    const one = await state();
    check(one.text === "abc\n" && one.head === 4, "Cmd+Z undoes the last insertion and restores the caret", one);
    await press("z", "meta");
    const two = await state();
    check(two.text === "abc" && two.head === 3, "the newline is its own undo entry", two);
    await press("z", "meta");
    const three = await state();
    check(three.text === "" && !three.info.canUndo && three.info.canRedo, "three characters typed in a row undo as one entry", three);
    await press("z", "meta", "shift");
    await press("z", "meta", "shift");
    await press("z", "meta", "shift");
    const redone = await state();
    check(redone.text === "abc\nかき" && redone.head === 6 && !redone.info.canRedo, "Cmd+Shift+Z redoes every entry and restores text and caret", redone);

    await select(0, 3);
    await typeCharacter("X");
    check((await state()).text === "X\nかき", "typing over a selection replaces it", (await state()).text);
    await press("z", "meta");
    const restored = await state();
    check(restored.text === "abc\nかき" && restored.anchor === 0 && restored.head === 3, "undo restores the replaced text and the selection that was replaced", restored);

    const native = await evaluate(`(() => {
      const event = new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true });
      document.querySelector(".mms-sink").dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    check(native === true && (await state()).text === "abc\n", "a beforeinput historyUndo is cancelled and answered by the core's own undo", [native, (await state()).text]);
    check(await evaluate("sheet.redo()") === true && (await state()).text === "abc\nかき", "handle.redo() redoes it", (await state()).text);
  }

  await setText("前後");
  {
    await select(1);
    const before = await state();
    await send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
    await send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
    const composing = await state();
    check(composing.text === "前にほんご後" && composing.info.composing, "a composition shows its text in the typeset sheet and info() reports composing", composing);
    check(composing.underlines === 1, "the composing span is underlined", composing.underlines);
    const underline = await evaluate(`(() => { const r = document.querySelector(".mms-composition").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    check(near(underline.x, before.caret.x, 1.5) && near(underline.w, 4 * EM, 2) && underline.y > before.caret.y + EM - 1, "the underline spans the four composing characters under their line", underline);
    check(near(composing.sink.x, before.sink.x) && near(composing.sink.y, before.sink.y), "the hidden textarea is not moved while composing", [before.sink, composing.sink]);
    check((await evaluate("sheet.edit(sheetApi.range(0, 1), 'x')")) === false && (await state()).text === "前にほんご後", "edit() returns false and changes nothing while composing", (await state()).text);
    check((await evaluate("sheet.undo()")) === false, "undo() returns false while composing");
    await appear({ direction: "tbRl" });
    check((await state()).direction === "lrTb", "setAppearance waits while a composition is in progress", (await state()).direction);
    await evaluate(`window.duringComposition = []; document.querySelector(".mms-sink").addEventListener("keydown", (event) => queueMicrotask(() => window.duringComposition.push(event.defaultPrevented)), { once: true });`);
    await press("ArrowLeft");
    const leftToIme = await evaluate("window.duringComposition");
    check(js(leftToIme) === "[false]" && (await state()).info.composing, "an arrow key during a composition is not handled by the core and the composition goes on", leftToIme);

    await send("Input.insertText", { text: "日本語" });
    await sleep(50);
    await frames();
    const committed = await state();
    check(committed.text === "前日本語後" && !committed.info.composing && committed.underlines === 0, "committing replaces the composing text, without a newline, and clears the underline", committed);
    check(committed.direction === "tbRl", "the appearance requested during the composition is applied when it ends", committed.direction);
    await appear({});
    await press("z", "meta");
    const undone = await state();
    check(undone.text === "前後" && undone.head === 1 && !undone.info.canUndo, "the whole composition is one undo entry", undone);
  }

  await setText("あいう");
  {
    await select(1);
    const prevented = await paste("x\r\ny");
    const pasted = await state();
    check(prevented === true && pasted.text === "あx\nyいう" && pasted.head === 4, "a paste event's text lands at the caret with CRLF as LF, and the caret follows it", pasted);
    await select(0, 2);
    await paste("Z");
    check((await state()).text === "Z\nyいう", "a paste replaces the selection", (await state()).text);
    await press("z", "meta");
    await press("z", "meta");
    const undone = await state();
    check(undone.text === "あいう" && undone.head === 1, "each paste is one undo entry", undone);
  }

  await setText("今日は晴れ。hello world\n二行目のテキスト");
  {
    const SINK_EVENTS = `window.seen = []; for (const type of ["mousedown", "contextmenu"]) window.addEventListener(type, (event) => queueMicrotask(() => window.seen.push([type, event.defaultPrevented])));`;
    await evaluate(SINK_EVENTS);
    const one = await pointOf(1);
    const three = await pointOf(3);
    const seven = await pointOf(7);
    const inHello = await pointOf(8);
    await select(0);
    await click(three);
    const clicked = await state();
    check(clicked.anchor === 3 && clicked.head === 3 && clicked.focusOnSink, "a click places the caret at the nearest character edge and keeps focus in the sheet", clicked);

    await sleep(600);
    await mouse("mousePressed", three);
    await mouse("mouseMoved", seven, { buttons: 1 });
    await mouse("mouseReleased", seven);
    const dragged = await state();
    check(dragged.anchor === 3 && dragged.head === 7 && dragged.selectionRects === 1, "a drag selects from the press to the pointer", dragged);

    await click(one, { modifiers: MODIFIER.shift });
    const shifted = await state();
    check(shifted.anchor === 3 && shifted.head === 1, "Shift+click extends the selection from its anchor", shifted);

    await sleep(600);
    await select(0);
    await click(inHello);
    await click(inHello, { clickCount: 2 });
    const word = await state();
    check(word.anchor === 6 && word.head === 11, "a double click selects the word under the pointer", word);
    await click(inHello, { clickCount: 3 });
    const paragraph = await state();
    check(paragraph.anchor === 0 && paragraph.head === 17, "a triple click selects the paragraph", paragraph);

    await sleep(600);
    await select(2);
    await evaluate("window.seen = []");
    await mouse("mousePressed", seven, { button: "right" });
    await mouse("mouseReleased", seven, { button: "right" });
    await evaluate(`document.querySelector(".mms-scroller").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ${seven.x}, clientY: ${seven.y} }))`);
    await mouse("mousePressed", seven, { modifiers: MODIFIER.ctrl });
    await mouse("mouseReleased", seven, { modifiers: MODIFIER.ctrl });
    await frames();
    const seen = await evaluate("window.seen");
    const untouched = await state();
    check(seen.length >= 3 && seen.every(([, prevented]) => prevented === false), "a right click, a contextmenu event and a Ctrl+click reach the host page uncancelled", seen);
    check(untouched.anchor === 2 && untouched.head === 2, "none of them starts a selection", untouched);
    await evaluate("sheet.focus()");
  }

  {
    const text = "一二三四五六七八九十";
    await setText(text);
    for (const character of "xy") await typeCharacter(character);
    await select(2, 5);
    await frames(3);
    await evaluate("window.sheetChanges.length = 0");
    const steps = [
      ["vertical writing", { direction: "tbRl" }],
      ["centred lines", { direction: "tbRl", align: "center" }],
      ["full-width punctuation and no kinsoku", { punctuation: "full", kinsoku: false }],
      ["another size, gap and uncapped line", { size: 24, linePitch: 1.5, maxInlineEm: null }],
      ["the defaults again", {}],
    ];
    for (const [name, overrides] of steps) {
      await appear(overrides);
      const after = await state();
      check(after.text === `xy${text}` && after.anchor === 2 && after.head === 5 && after.info.canUndo, `setAppearance to ${name} keeps text, selection and history`, after);
    }
    await frames();
    const changes = await evaluate("window.sheetChanges");
    check(changes.length > 0 && changes.every((change) => change.appearance && !change.text), "onChange reports appearance changes and no text change", changes);
    await press("z", "meta");
    check((await state()).text === text, "the history from before the appearance changes still undoes", (await state()).text);

    await evaluate("window.sheetChanges.length = 0");
    await evaluate(`sheet.edit(sheetApi.range(0, 1), "A"); sheet.edit(sheetApi.range(1, 2), "B"); sheet.select(sheetApi.range(4, 4));`);
    await frames(3);
    const batched = await evaluate("window.sheetChanges");
    check(batched.length === 1 && batched[0].text && batched[0].selection, "three changes in one task reach onChange as one call", batched);
    check((await state()).text === "AB三四五六七八九十", "edit() replaces a range", (await state()).text);
    await evaluate("sheet.undo(); sheet.undo()");
    check((await state()).text === text, "each edit() is one undo entry", (await state()).text);
  }

  {
    const paragraphCount = 400;
    const text = Array.from({ length: paragraphCount }, (_, i) => `${i}`.padStart(3, "0") + "あ".repeat(47)).join("\n");
    const elapsed = await evaluate(`(() => { const t = performance.now(); sheet.setText(${js(text)}); return performance.now() - t; })()`);
    const top = await state();
    console.log(`note  setText of ${text.length} characters took ${elapsed.toFixed(0)} ms in headless Chrome`);
    check(text.length >= 20000 && top.paragraphs > 0 && top.paragraphs < paragraphCount / 4, `a ${text.length}-character document mounts ${top.paragraphs} paragraph elements for its ${paragraphCount} paragraphs`, top.paragraphs);
    await select(text.length);
    await frames();
    const end = await state();
    check(end.scrollTop > 10000 && end.caret.y > 0 && end.caret.y + end.caret.h <= HEIGHT, "moving the caret to the end scrolls it into view", end);
    const scrolledCaret = await caretRectMatches();
    check(scrolledCaret.ok && scrolledCaret.rect.y > 0 && scrolledCaret.rect.y < HEIGHT, "caretRect() after a 10,000 px scroll is still the caret's place in the viewport", scrolledCaret);
    check(end.paragraphs > 0 && end.paragraphs < paragraphCount / 4, "after the scroll only the paragraphs near the view have elements", end.paragraphs);
    const lastShown = await evaluate(`[...document.querySelectorAll(".mms-para text")].some((node) => node.textContent.includes("399"))`);
    check(lastShown, "the last paragraph is drawn where the caret went");

    await evaluate(`document.querySelector(".mms-scroller").scrollTop = 5000`);
    await frames();
    await evaluate(`window.token = sheet.suspend(); document.getElementById("elsewhere").focus(); document.querySelector(".mms-scroller").scrollTop = 0;`);
    await frames();
    const away = await state();
    check(!away.focusOnSink && away.look === "steady" && away.scrollTop === 0, "while suspended another element has focus and the caret stops blinking", away);
    await evaluate("window.token.resume()");
    const back = await state();
    check(back.focusOnSink && back.look === "blinking" && back.head === text.length && back.scrollTop === 5000, "resume() focuses the sheet and restores the captured selection and scroll", back);
    check((await evaluate("[window.token.start, window.token.end]")).join() === `${text.length},${text.length}`, "the token carries the captured selection");

    await evaluate(`sheet.select(sheetApi.range(60, 60)); document.getElementById("elsewhere").focus();`);
    await frames();
    const blurred = await state();
    check(!blurred.focusOnSink && blurred.look === "hidden", "a sheet that lost focus without being suspended draws no caret, so a page with several sheets shows one", blurred.look);
    await evaluate("sheet.focus()");
    check((await state()).look === "blinking", "focus() brings the caret back", (await state()).look);

    await evaluate(`window.token = sheet.suspend(); document.getElementById("elsewhere").focus(); sheet.select(sheetApi.range(60, 64));`);
    await evaluate("window.token.resume()");
    const newer = await state();
    check(newer.focusOnSink && newer.anchor === 60 && newer.head === 64, "a selection made while suspended stands after resume()", newer);

    await appear({ direction: "tbRl" });
    await select(0);
    await frames();
    const right = await state();
    await evaluate(`window.wheels = []; window.addEventListener("wheel", (event) => window.wheels.push(event.deltaY), { passive: true });`);
    await mouse("mouseWheel", { x: 400, y: 300 }, { deltaX: 0, deltaY: 300 });
    await frames();
    const wheeled = await state();
    const [wheelDelta] = await evaluate("window.wheels");
    console.log(`note  under direction: rtl scrollLeft went from ${right.scrollLeft} to ${wheeled.scrollLeft} for a wheel event of deltaY ${wheelDelta}`);
    check(right.scrollLeft === 0 && wheelDelta > 0 && wheeled.scrollLeft === -wheelDelta && wheeled.scrollTop === 0, "in vertical writing a vertical wheel scrolls the columns horizontally, toward the left, by the wheel's distance", [right.scrollLeft, wheeled.scrollLeft, wheelDelta]);
    check(wheeled.paragraphs > 0 && wheeled.paragraphs < paragraphCount / 4, "vertical writing also mounts only the columns near the view", wheeled.paragraphs);
    {
      const edgeOffset = await evaluate(`sheet.offsetAt(${EM + 4}, 300)`);
      await select(edgeOffset);
      await frames();
      const atEdge = await state();
      const rect = await evaluate("sheet.caretRect()");
      check(rect.x < PITCH && near(atEdge.sink.x - rect.x, 1.5 * PITCH), "with the caret in the window's leftmost column the hidden textarea is one and a half column pitches to the right", [atEdge.sink, rect]);
      await typeCharacter("x");
      await frames();
      const typedAtEdge = await state();
      check(typedAtEdge.scrollLeft === atEdge.scrollLeft && typedAtEdge.scrollTop === 0, "typing in the leftmost visible column does not make the browser scroll to the hidden textarea", [atEdge.scrollLeft, typedAtEdge.scrollLeft]);
      await press("z", "meta");
      await evaluate(`sheet.select(sheetApi.range(sheet.text().length, sheet.text().length))`);
      await frames();
      const last = await state();
      const lastRect = await evaluate("sheet.caretRect()");
      check(near(last.sink.x - lastRect.x, 1.5 * PITCH) && near(last.sink.y, lastRect.y), "in the document's last column the hidden textarea is one and a half column pitches to the right", [last.sink, lastRect]);
    }
    await appear({});
  }

  {
    await setText("あいう\nabc def ghi\n漢字かな交じり、「文」です。\n\n12345");
    for (const [direction, align] of [["lrTb", "justify"], ["lrTb", "center"], ["tbRl", "justify"], ["tbRl", "center"]]) {
      await appear({ direction, align });
      await frames(2);
      const points = await evaluate(`(() => {
        const out = [];
        for (const t of document.querySelectorAll(".mms-para tspan[data-run]")) {
          const r = t.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          for (const f of [0.2, 0.8]) out.push({ x: r.x + r.width * f, y: r.y + r.height * f });
        }
        const root = document.querySelector(".mms-root").getBoundingClientRect();
        out.push({ x: root.x + 5, y: root.y + 5 }, { x: root.right - 5, y: root.bottom - 5 }, { x: root.x + root.width / 2, y: root.y + root.height / 2 });
        return out;
      })()`);
      const disagreements = [];
      for (const point of points) {
        const offset = await evaluate(`sheet.offsetAt(${point.x}, ${point.y})`);
        await click(point);
        const { head } = await evaluate("sheet.selection()");
        if (head !== offset) disagreements.push({ point, offset, head });
      }
      check(points.length > 30 && disagreements.length === 0, `${direction} ${align}: offsetAt agrees with where a primary click puts the caret at ${points.length} points, glyphs and margins`, disagreements.slice(0, 3));
    }
    await appear({});
  }

  {
    const families = ["Hiragino Mincho ProN", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Hiragino Maru Gothic ProN", "Toppan Bunkyu Mincho", "Toppan Bunkyu Gothic", "YuMincho", "YuGothic", "Klee", "Osaka", "Tsukushi A Round Gothic"];
    const report = await evaluate(`(() => {
      const probe = sheetApi.canvasFaceProbe(document);
      return ${js(families)}.filter((f) => probe.installed(f)).map((japanese) => {
        const type = { japanese, fallback: /Mincho|明朝/.test(japanese) ? "serif" : "sans-serif", latin: { kind: "auto" } };
        const times = [];
        let auto = null;
        for (let i = 0; i < 5; i++) {
          const fresh = sheetApi.canvasFaceProbe(document);
          const t0 = performance.now();
          auto = sheetApi.autoLatin(type, fresh);
          times.push(performance.now() - t0);
        }
        times.sort((a, b) => a - b);
        sheet.setAppearance({ ...sheetApi.DEFAULT_APPEARANCE, type });
        return { japanese, family: auto.family, target: auto.target, candidates: auto.candidates.map((c) => c.family + " " + c.density.toFixed(4) + " x" + c.match.toFixed(3)), median: times[2], laidOut: sheet.info().latin.family };
      });
    })()`);
    for (const r of report) {
      console.log(`note  ${r.japanese} pairs with ${r.family ?? "its own Latin"} in a median ${r.median.toFixed(1)} ms of 5; own Latin density ${r.target?.toFixed(4) ?? "not measured"}; ${r.candidates.join(", ")}`);
    }
    check(report.length >= 3, "at least three of the listed Japanese typefaces are installed to pair", report.map((r) => r.japanese));
    check(report.every((r) => r.laidOut === r.family), "the sheet lays out each typeface with the Latin face autoLatin chose", report.map((r) => [r.japanese, r.family, r.laidOut]));
    const mincho = report.find((r) => r.japanese === "Hiragino Mincho ProN");
    check(mincho !== undefined && mincho.family !== null && mincho.candidates.length > 1, "Hiragino Mincho is paired by density among more than one installed serif", mincho);
    check(report.filter((r) => /Klee/.test(r.japanese)).every((r) => r.family === null), "Klee, a name of neither class, keeps its own Latin");
    await appear({});
  }

  {
    const SIZE = 40;
    const PITCH_40 = SIZE * 1.9;
    const PAIRS = ["11", "12", "17", "71", "20"];
    const SINGLES = ["1", "7"];
    const COLUMNS = PAIRS.length + SINGLES.length;
    const GAP_EM = 0.04;
    const RASTER = 8;
    const faces = [
      ["mincho", { japanese: "Hiragino Mincho ProN", fallback: "serif", latin: { kind: "auto" } }],
      ["gothic", { japanese: "Hiragino Sans", fallback: "sans-serif", latin: { kind: "auto" } }],
    ];
    await setText([...PAIRS, ...SINGLES].map((digits) => `あ${digits}い`).join("\n"));
    for (const [name, type] of faces) {
      await appear({ direction: "tbRl", size: SIZE, type });
      await select(0);
      await frames(3);
      const measured = await evaluate(`(() => {
        const RASTER = ${RASTER};
        const em = ${SIZE};
        const canvas = document.createElement("canvas");
        const c = canvas.getContext("2d", { willReadFrequently: true });
        const inkOf = (span, left) => {
          const group = span.parentElement;
          const size = Number(group.getAttribute("font-size"));
          canvas.width = Math.ceil(em * 3 * RASTER);
          canvas.height = Math.ceil(em * 2 * RASTER);
          c.clearRect(0, 0, canvas.width, canvas.height);
          c.font = group.getAttribute("font-style") + " " + group.getAttribute("font-weight") + " " + size * RASTER + "px " + group.getAttribute("font-family");
          c.fillText(span.textContent, (Number(span.getAttribute("x")) - left + em) * RASTER, em * 1.5 * RASTER);
          const { data } = c.getImageData(0, 0, canvas.width, canvas.height);
          let first = Infinity;
          let last = -Infinity;
          for (let col = 0; col < canvas.width; col++) {
            for (let row = 0; row < canvas.height; row++) {
              if (data[(row * canvas.width + col) * 4 + 3] > 0) {
                first = Math.min(first, col);
                last = Math.max(last, col + 1);
                break;
              }
            }
          }
          return { left: left - em + first / RASTER, right: left - em + last / RASTER, size };
        };
        return [...document.querySelectorAll(".mms-para svg")].map((svg) => {
          const spans = [...svg.querySelectorAll("tspan[data-run]")];
          const left = Number(spans.find((span) => span.textContent === "あ").getAttribute("x"));
          const digits = spans.filter((span) => /^[0-9]$/.test(span.textContent));
          const inks = digits.map((span) => inkOf(span, left));
          return {
            digits: digits.map((span) => span.textContent).join(""),
            family: digits[0].parentElement.getAttribute("font-family"),
            latinSize: inks[0].size,
            gap: inks.length === 2 ? inks[1].left - inks[0].right : null,
            leftBlank: inks[0].left - left,
            rightBlank: left + em - inks[inks.length - 1].right,
          };
        });
      })()`);
      for (const m of measured) {
        const gap = m.gap === null ? "" : `ink gap ${m.gap.toFixed(2)} px (target ${(GAP_EM * m.latinSize).toFixed(2)}), `;
        console.log(`note  ${name} ${m.digits} in ${m.family.split(",")[0]} at ${m.latinSize.toFixed(2)} px: ${gap}left blank ${m.leftBlank.toFixed(2)} px, right blank ${m.rightBlank.toFixed(2)} px`);
      }
      const pairs = measured.filter((m) => m.gap !== null);
      check(
        pairs.length === PAIRS.length && pairs.every((m) => Math.abs(m.gap - GAP_EM * m.latinSize) < 0.5),
        `${name}: the rasterised ink gap of each two-digit tate-chu-yoko (${PAIRS.join(" ")}) is ${GAP_EM} em of the Latin size within half a pixel`,
        pairs.map((m) => [m.digits, m.gap, GAP_EM * m.latinSize]),
      );
      check(
        measured.length === COLUMNS && measured.every((m) => Math.abs(m.leftBlank - m.rightBlank) < 0.5),
        `${name}: the rasterised ink of every tate-chu-yoko, pairs and single digits, has equal blanks to its column's left and right within half a pixel`,
        measured.map((m) => [m.digits, m.leftBlank, m.rightBlank]),
      );
      const kana = await evaluate(`(() => { const r = [...document.querySelectorAll(".mms-para tspan[data-run]")].find((s) => s.textContent === "あ").getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
      await evaluate(`document.getElementById("elsewhere").focus()`);
      await frames();
      const { data } = await send("Page.captureScreenshot", {
        format: "png",
        clip: { x: kana.x - (COLUMNS - 1) * PITCH_40 - SIZE / 2, y: kana.y - SIZE / 4, width: (COLUMNS - 1) * PITCH_40 + SIZE * 2, height: SIZE * 3.5, scale: 4 },
      });
      await writeFile(join(SHOTS, `tate-chu-yoko-${name}.png`), Buffer.from(data, "base64"));
      console.log(`shot  tate-chu-yoko-${name}.png`);
      await evaluate("sheet.focus()");
    }
    await appear({});
  }

  {
    const hostile = `<script>window.pwned = 1</script><img src=x onerror="window.pwned = 2">"'&amp;</text></svg><b>bold</b>`;
    const family = `x"><script>window.pwned = 3</script><i a='`;
    await setText(hostile);
    await evaluate(`sheet.setAppearance({ ...sheetApi.DEFAULT_APPEARANCE, type: { japanese: ${js(family)}, fallback: "serif", latin: { kind: "family", family: ${js(family)} } } })`);
    await frames();
    const audit = await evaluate(`(() => {
      const root = document.querySelector(".mms-root");
      const tags = [...new Set([...root.querySelectorAll(".mms-para *")].map((node) => node.tagName.toLowerCase()))].sort();
      const handlers = [...root.querySelectorAll("*")].flatMap((node) => [...node.attributes].map((a) => a.name)).filter((name) => name.startsWith("on"));
      return { tags, handlers, pwned: window.pwned ?? null, scripts: document.querySelectorAll("script").length, shown: root.querySelector(".mms-para").textContent, text: sheet.text() };
    })()`);
    check(js(audit.tags) === js(["svg", "text", "tspan"]) && audit.handlers.length === 0, "hostile text and font family names produce only the engine's svg, text and tspan elements", audit);
    check(audit.pwned === null && audit.scripts === 1, "no injected script ran or entered the page", audit);
    check(audit.text === hostile && audit.shown === hostile, "the hostile text is kept and drawn as literal characters", audit.shown);
    await appear({});
  }

  {
    const sample =
      "「吾輩は猫である。名前はまだ無い」と、彼は言った……。Hello, world を書くまで（ほぼ）3 分で、" +
      "どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。「それで？」「いや、それだけだ。」\n" +
      "吾輩はここで始めて人間というものを見た。しかもあとで聞くとそれは書生という、人間中で一番獰悪な種族であったそうだ——。\n\n" +
      "短い行。\nThe quick brown fox、すばやい茶色の狐。";
    await setText(sample);
    await select(sample.indexOf("Hello"), sample.indexOf("（ほぼ）"));
    await shot("horizontal-justify");
    await appear({ align: "center" });
    await shot("horizontal-center");
    await appear({ direction: "tbRl" });
    await shot("vertical-justify");
    await appear({ direction: "tbRl", align: "center" });
    await shot("vertical-center");
    await appear({});
    await select(sample.indexOf("」と"));
    await send("Input.imeSetComposition", { text: "へんかんちゅう", selectionStart: 7, selectionEnd: 7 });
    await shot("horizontal-composing");
    await send("Input.insertText", { text: "変換中" });
    await sleep(50);
  }

  {
    const long = Array.from({ length: 260 }, (_, k) => `第${k}段。${"吾輩は猫である。名前はまだ無い。".repeat(1 + (k % 5))}`).join("\n");
    await setText(long);
    await evaluate(`sheet.select({ start: ${Math.floor(long.length / 2)}, end: ${Math.floor(long.length / 2)} })`);
    await appear({ size: 20.5 });
    await sleep(800);
    const refined = await evaluate(`[document.querySelector(".mms-surface").getBoundingClientRect().height, [...document.querySelectorAll(".mms-para")].length]`);
    await setText(long);
    await evaluate(`sheet.select({ start: ${Math.floor(long.length / 2)}, end: ${Math.floor(long.length / 2)} })`);
    await frames();
    const full = await evaluate(`document.querySelector(".mms-surface").getBoundingClientRect().height`);
    check(refined[0] === full, "after a size change on a long document the background pass converges on the full layout's height", { refined, full });
    await appear({});
  }

  {
    const text = "吾輩は猫である。名前はまだ無い。".repeat(90);
    await setText(text);
    await appear({ direction: "tbRl" });
    await select(0);
    await frames();
    const glyphs = () => evaluate(`[...document.querySelectorAll(".mms-para")].map((p) => { const r = p.getBoundingClientRect(); return [r.x, r.y, p.innerHTML]; })`);
    const marksOf = () => evaluate(`({
      lines: [...document.querySelectorAll(".mms-mark")].map((m) => { const r = m.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, emphasis: m.dataset.emphasis }; }),
      labels: [...document.querySelectorAll(".mms-mark-label")].map((m) => { const r = m.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, text: m.textContent, emphasis: m.dataset.emphasis, size: parseFloat(getComputedStyle(m).fontSize), color: getComputedStyle(m).color }; }),
      emphases: document.querySelectorAll(".mms-emphasis").length,
    })`);
    const before = await glyphs();
    await evaluate(`sheet.setMarks([{ range: sheetApi.range(3, 4), label: "1" }, { range: sheetApi.range(28, 33), label: "2" }, { range: sheetApi.range(40, 40), label: "3" }])`);
    await frames();
    const marked = await marksOf();
    check(js(await glyphs()) === js(before), "setMarks leaves every paragraph's markup and position as it was, so no glyph moves", null);
    const [cat] = await evaluate(`sheet.rangeRects(sheetApi.range(3, 4))`);
    await select(3);
    const catTop = await evaluate("sheet.caretRect()");
    await select(4);
    const catBottom = await evaluate("sheet.caretRect()");
    await select(0);
    check(near(cat.x, catTop.x, 0.01) && near(cat.y, catTop.y, 0.01) && near(cat.width, EM, 0.01) && near(cat.y + cat.height, catBottom.y, 0.01), "rangeRects() of one character is its line box in viewport coordinates: from the caret before it to the caret after it, one em across", [cat, catTop, catBottom]);
    const side = marked.lines[0];
    check(marked.lines.length === 3 && side.w <= 1.01 && near(side.h, cat.height, 0.01) && near(side.y, cat.y, 1) && side.x >= cat.x + cat.width + 2 && side.x + side.w <= cat.x + PITCH, "a mark's side line is a hairline as long as its range, in the gap to the right of the column and clear of the next column's box", [side, cat]);
    const wrapped = marked.lines.slice(1);
    check(wrapped.length === 2 && near(wrapped[0].h + wrapped[1].h, 5 * EM, 4) && near(wrapped[0].x - wrapped[1].x, PITCH), "a range that wraps has one side line per column, a column pitch apart", wrapped);
    const label = marked.labels[0];
    check(marked.labels.map((l) => l.text).join() === "1,2,3" && label.size <= EM / 2 + 0.01 && label.x >= cat.x + cat.width && label.x + label.w <= cat.x + PITCH && label.y + label.h <= cat.y + 0.5 && label.y > cat.y - EM, "the label is a numeral no larger than half an em, in the same gap, just before the start of its range", [label, cat]);
    check(label.color !== "rgb(128, 128, 128)" && marked.emphases === 0, "an ordinary mark is paler than the ink and tints nothing", label.color);
    const [gone] = await evaluate(`sheet.rangeRects(sheetApi.range(40, 40))`);
    const goneLabel = marked.labels[2];
    check(near(gone.height, 0) && near(gone.width, EM) && goneLabel.y >= gone.y && goneLabel.y < gone.y + EM, "an empty range has a label at its position, no side line, and rangeRects() gives one box of no length there", [gone, goneLabel]);

    await evaluate(`sheet.setMarks([{ range: sheetApi.range(3, 4), label: "1", emphasis: true }])`);
    const emphasised = await marksOf();
    check(emphasised.lines.length === 1 && emphasised.lines[0].emphasis === "true" && emphasised.labels[0].color === "rgb(128, 128, 128)" && emphasised.emphases === 1 && js(await glyphs()) === js(before), "an emphasised mark is drawn in full ink over a tinted range, still without moving a glyph", emphasised);

    await evaluate(`sheet.setMarks([]); sheet.setHighlights([sheetApi.range(3, 4), sheetApi.range(200, 201)], 1); sheet.select(sheetApi.range(200, 201))`);
    await frames();
    const found = await evaluate(`[".mms-highlight", ".mms-highlight-current"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })`);
    const foundAt = await evaluate(`[sheet.rangeRects(sheetApi.range(3, 4))[0], sheet.rangeRects(sheetApi.range(200, 201))[0]]`);
    check(!near(foundAt[0].x, foundAt[1].x, EM) && found.every((r, i) => near(r.x, foundAt[i].x, 0.5) && near(r.y, foundAt[i].y, 0.5) && near(r.w, foundAt[i].width, 0.5) && near(r.h, foundAt[i].height, 0.5)), "a highlight and the current highlight each fit their own characters' line box, leaving out the gap to the line before", { found, foundAt });
    check((await evaluate(`document.querySelectorAll(".mms-selection").length`)) === 0, "a selection that is the current highlight is not painted over it", null);
    await evaluate(`sheet.setHighlights([])`);
    await frames();
    check((await evaluate(`document.querySelectorAll(".mms-selection").length`)) === 1, "the same selection is painted once there is no highlight", null);
    await select(0);


    await evaluate(`window.paints = 0; window.painted = []; window.stopPaint = sheet.onPaint(() => { window.paints += 1; window.painted.push(sheet.rangeRects(sheetApi.range(3, 4))[0].x); })`);
    await typeCharacter("x");
    const afterType = await evaluate("[window.paints, window.painted.at(-1)]");
    check(afterType[0] >= 1 && near(afterType[1], cat.x), "onPaint fires after a keystroke, and rangeRects() read inside it does not draw again or recurse", afterType);
    await press("z", "meta");
    await evaluate("window.paints = 0");
    await mouse("mouseWheel", { x: 400, y: 300 }, { deltaX: 0, deltaY: 60 });
    await frames();
    const afterWheel = await evaluate("[window.paints, window.painted.at(-1), sheet.rangeRects(sheetApi.range(3, 4))[0].x]");
    check(afterWheel[0] >= 1 && near(afterWheel[1], afterWheel[2]) && afterWheel[2] > cat.x + 10, "onPaint fires on a scroll, where rangeRects() has moved with the text", afterWheel);
    await evaluate("window.paints = 0");
    await evaluate(`sheet.scrollBy(-1000)`);
    await frames();
    const back = await state();
    check(back.scrollLeft === 0 && (await evaluate("window.paints")) >= 1, "scrollBy() with a negative distance scrolls back toward the start of the text, and is painted", back.scrollLeft);
    await evaluate(`sheet.scrollBy(120)`);
    await frames();
    check((await state()).scrollLeft === -120, "scrollBy() in vertical writing scrolls the columns left by that many px", (await state()).scrollLeft);
    await evaluate("window.paints = 0");
    await appear({ direction: "tbRl", size: 20 });
    await frames();
    check((await evaluate("window.paints")) >= 1, "onPaint fires on a change of layout", null);
    await evaluate("window.stopPaint(); window.paints = 0");
    await typeCharacter("y");
    check((await evaluate("window.paints")) === 0, "the function onPaint returned removes the listener", null);
    await press("z", "meta");
    await appear({});
    await evaluate(`sheet.scrollBy(90)`);
    await frames();
    check((await state()).scrollTop === 90, "scrollBy() in horizontal writing scrolls down", (await state()).scrollTop);
    await evaluate(`sheet.setMarks([{ range: sheetApi.range(3, 4), label: "1" }])`);
    await evaluate(`sheet.scrollBy(-90)`);
    await frames();
    const under = await marksOf();
    const [catH] = await evaluate(`sheet.rangeRects(sheetApi.range(3, 4))`);
    check(under.lines.length === 1 && under.lines[0].h <= 1.01 && near(under.lines[0].w, EM, 1) && under.lines[0].y >= catH.y + catH.height + 2 && under.lines[0].y < catH.y + PITCH, "in horizontal writing the side line runs under its range, in the gap below the line", [under.lines[0], catH]);
    await evaluate(`sheet.setMarks([])`);
    check((await marksOf()).lines.length === 0, "setMarks([]) removes every mark", null);
  }

  await setText("前後");
  {
    await evaluate(`window.edits = []; window.drawsPerEdit = []; window.stopEdit = sheet.onEdit((edit) => { window.edits.push(edit); sheet.setMarks([{ range: sheetApi.range(0, 1), label: String(window.edits.length) }]); }); window.paints = 0; window.stopPaint = sheet.onPaint(() => { window.paints += 1; })`);
    await select(1);
    await evaluate("window.paints = 0");
    await typeCharacter("a");
    const perKey = await evaluate("[window.paints, document.querySelector('.mms-mark-label').textContent]");
    check(perKey[1] === "1", "a mark set inside onEdit is on screen as soon as the keystroke is drawn", perKey);
    await typeCharacter("b");
    const typed = await evaluate("window.edits");
    check(typed.length === 2 && js(typed.map((e) => [e.start, e.removed, e.inserted, e.cause])) === js([[1, "", "a", "edit"], [2, "", "b", "edit"]]) && typed[0].entry === typed[1].entry, "onEdit reports each keystroke as its own change, and typing the history merged carries one entry id", typed);
    await press("z", "meta");
    const undone = (await evaluate("window.edits")).at(-1);
    check(js([undone.start, undone.removed, undone.inserted, undone.cause]) === js([1, "ab", "", "undo"]) && undone.entry === typed[0].entry, "an undo is reported as the entry's change reversed, with the entry's id", undone);
    await press("z", "meta", "shift");
    const redone = (await evaluate("window.edits")).at(-1);
    check(js([redone.start, redone.removed, redone.inserted, redone.cause]) === js([1, "", "ab", "redo"]) && redone.entry === typed[0].entry, "a redo is reported as the entry's change, with the same id", redone);
    await evaluate(`sheet.edit(sheetApi.range(0, 1), "まえ")`);
    const programmatic = (await evaluate("window.edits")).at(-1);
    check(js([programmatic.start, programmatic.removed, programmatic.inserted, programmatic.cause]) === js([0, "前", "まえ", "edit"]) && programmatic.entry !== typed[0].entry, "edit() is reported under an entry id of its own", programmatic);

    await evaluate("window.edits.length = 0");
    await evaluate(`sheet.select(sheetApi.range(sheet.text().length, sheet.text().length))`);
    await send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
    const during = await evaluate("window.edits");
    check(during.length >= 2 && during.every((e) => e.cause === "edit" && e.entry === during[0].entry), "each step of a composition is reported while composing, all under one entry id", during);
    await send("Input.insertText", { text: "日本" });
    await sleep(50);
    await frames();
    const composed = await evaluate("window.edits");
    const replay = composed.reduce((t, e) => t.slice(0, e.start) + e.inserted + t.slice(e.start + e.removed.length), "まえab後");
    check(replay === (await state()).text && replay === "まえab後日本" && composed.every((e) => e.entry === composed[0].entry), "the reported steps of a composition, applied in order, give the committed text, and nothing is reported twice", [replay, composed]);
    await press("z", "meta");
    const undoneComposition = (await evaluate("window.edits")).at(-1);
    check(undoneComposition.cause === "undo" && undoneComposition.entry === composed[0].entry && undoneComposition.removed === "日本", "undoing the composition names the same entry id its steps carried", undoneComposition);
    await evaluate("window.edits.length = 0");
    await evaluate(`sheet.setText("新しい")`);
    check((await evaluate("window.edits.length")) === 0, "setText() replaces the text without an edit report", null);
    await evaluate("window.stopEdit(); window.stopPaint(); sheet.setMarks([])");
    await typeCharacter("z");
    check((await evaluate("window.edits.length")) === 0, "the function onEdit returned removes the listener", null);
  }

  {
    await evaluate(`(() => {
      const box = document.createElement("div");
      box.id = "note";
      box.style.cssText = "position:fixed;left:300px;top:100px;width:1px;height:200px;z-index:5";
      document.body.appendChild(box);
      window.enters = 0;
      box.addEventListener("keydown", (event) => { if (event.key === "Enter") window.enters += 1; });
      window.inkReads = 0;
      const read = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function (...args) { window.inkReads += 1; return read.apply(this, args); };
      window.note = sheetApi.mount(box, { text: ${js("一行目\n二行目")}, appearance: { ...sheetApi.DEFAULT_APPEARANCE, direction: "tbRl", size: 14, maxColumnEm: null }, fit: "content", paragraphs: "one" });
      window.note.focus();
    })()`);
    await frames();
    const NOTE_EM = 14;
    const NOTE_PITCH = NOTE_EM * 1.9;
    const noteState = () => evaluate(`(() => {
      const box = document.getElementById("note");
      const scroller = box.querySelector(".mms-scroller");
      const caret = box.querySelector(".mms-caret").getBoundingClientRect();
      return { text: note.text(), extent: note.info().blockExtent, chars: note.info().charsPerLine, boxWidth: box.getBoundingClientRect().width, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, scrollLeft: scroller.scrollLeft, caret: { x: caret.x, y: caret.y, w: caret.width }, focus: document.activeElement === box.querySelector(".mms-sink"), paras: box.querySelectorAll(".mms-para").length };
    })()`);
    const first = await noteState();
    check(first.text === "一行目二行目" && first.focus, "a one-paragraph sheet drops the newline from the text it is mounted with", first.text);
    check((await evaluate("window.inkReads")) === 0, "a second sheet in the document reuses the Latin pairing the first one measured, and reads no ink to mount", await evaluate("window.inkReads"));
    check(near(first.extent, NOTE_EM, 0.01), "a content-fitted sheet with one column reports a block extent of exactly one em, with no margin", first.extent);
    await evaluate(`document.getElementById("note").style.width = note.info().blockExtent + "px"`);
    await frames();
    const fitted = await noteState();
    check(fitted.scrollWidth === fitted.clientWidth && near(fitted.caret.x, 300, 0.6) && near(fitted.caret.w, NOTE_EM, 0.6), "a container given that extent shows the column edge to edge and has nothing to scroll", fitted);
    const noteMargin = await evaluate("note.info().margin");
    check(noteMargin === 2 * NOTE_EM && fitted.chars === Math.floor((200 - 2 * noteMargin) / NOTE_EM), "info().margin is the 2 em the column still keeps at each end, so its length follows the container's height", [noteMargin, fitted.chars]);
    await evaluate(`note.select(sheetApi.range(6, 6))`);
    await pressEnter();
    const entered = await noteState();
    check(entered.text === "一行目二行目" && (await evaluate("window.enters")) === 1, "Enter in a one-paragraph sheet inserts nothing and reaches the host's own key listener", [entered.text, await evaluate("window.enters")]);
    const pasted = await evaluate(`(() => {
      const data = new DataTransfer();
      data.setData("text/plain", ${js("貼る\r\n付ける\n")});
      const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      document.querySelector("#note .mms-sink").dispatchEvent(event);
      return note.text();
    })()`);
    check(pasted === "一行目二行目貼る付ける", "a paste into a one-paragraph sheet loses its newlines", pasted);
    await evaluate(`note.edit(sheetApi.range(0, 0), ${js("頭\n")})`);
    const lineBreak = await evaluate(`(() => {
      const event = new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true });
      document.querySelector("#note .mms-sink").dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    check((await noteState()).text === "頭一行目二行目貼る付ける" && lineBreak === true, "edit() drops a newline too, and a line break asked for by any other input is cancelled", (await noteState()).text);
    await evaluate(`note.setText(${js("注".repeat(30))})`);
    await frames();
    const long = await noteState();
    const columns = Math.ceil(30 / long.chars);
    check(columns >= 3 && near(long.extent, (columns - 1) * NOTE_PITCH + NOTE_EM, 0.01), "the block extent grows by one line pitch per column and ends with the last column's box", [long.extent, columns]);
    await evaluate(`document.getElementById("note").style.width = note.info().blockExtent + "px"`);
    await frames();
    await evaluate(`note.select(sheetApi.range(30, 30))`);
    await frames();
    const grown = await noteState();
    check(grown.scrollWidth === grown.clientWidth && grown.scrollLeft === 0 && near(grown.caret.x, 300, 0.6), "resized to the new extent, the last column sits at the container's left edge and the sheet does not scroll to show the caret", grown);
    await send("Input.imeSetComposition", { text: "ちゅう", selectionStart: 3, selectionEnd: 3 });
    await pressEnter();
    await send("Input.insertText", { text: "注" });
    await sleep(50);
    check((await noteState()).text === "注".repeat(31), "a composition commits in a one-paragraph sheet", (await noteState()).text.length);
    await evaluate(`note.destroy(); document.getElementById("note").remove(); sheet.focus()`);
  }

  {
    const NOTE_EM = 14;
    const NOTE_PITCH = NOTE_EM * 1.9;
    const TOP = 100 + 2 * NOTE_EM;
    const HEAD = { text: "【夢の状況】", weight: 600 };
    await evaluate(`(() => {
      const box = document.createElement("div");
      box.id = "led";
      box.style.cssText = "position:fixed;left:300px;top:100px;width:200px;height:300px;z-index:5";
      document.body.appendChild(box);
      window.led = sheetApi.mount(box, { text: "ああ", appearance: { ...sheetApi.DEFAULT_APPEARANCE, direction: "tbRl", size: ${NOTE_EM}, maxColumnEm: null }, fit: "content", paragraphs: "one", lead: ${js(HEAD)} });
      window.led.focus();
      window.ledEdits = [];
      window.led.onEdit((edit) => window.ledEdits.push(edit));
    })()`);
    await frames();
    const ledState = () => evaluate(`(() => {
      const box = document.getElementById("led");
      const caret = box.querySelector(".mms-caret").getBoundingClientRect();
      const s = led.selection();
      const rects = [...box.querySelectorAll(".mms-selection")].map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
      const under = [...box.querySelectorAll(".mms-composition")].map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
      const weights = [...box.querySelectorAll("tspan[font-weight]")].map((el) => [el.getAttribute("font-weight"), el.textContent]);
      return { text: led.text(), anchor: s.anchor, head: s.head, caret: { x: caret.x, y: caret.y, w: caret.width, h: caret.height }, rects, under, weights, info: led.info() };
    })()`);
    const ledSelect = (start, end = start) => evaluate(`led.select(sheetApi.range(${start}, ${end}))`);

    await ledSelect(0);
    const start = await ledState();
    check(start.text === "ああ" && start.head === 0, "a lead is not part of text(), and the caret can stand at 0", start);
    check(start.caret.y > TOP + 4.5 * NOTE_EM && start.caret.y < TOP + 6.5 * NOTE_EM, "offset 0 is drawn right after the lead's six characters, down the same column", [start.caret, TOP]);
    const ledCaret = await evaluate("led.caretRect()");
    check(near(ledCaret.x, start.caret.x, 0.01) && near(ledCaret.y, start.caret.y, 0.01) && near(ledCaret.height, start.caret.h, 0.01), "caretRect() with a lead is the drawn caret's box", [ledCaret, start.caret]);
    check(js(start.weights) === js([["600", "【夢の状況】"], ["normal", "ああ"]]), "the lead's glyphs are set at weight 600 and the text's at the normal weight", start.weights);
    const columnX = start.caret.x + start.caret.w / 2;
    const onLead = await evaluate(`[led.offsetAt(${columnX}, ${TOP + NOTE_EM / 2}), led.offsetAt(${columnX}, ${TOP + 3 * NOTE_EM}), led.offsetAt(${columnX}, ${start.caret.y + NOTE_EM * 0.6})]`);
    check(js(onLead) === js([0, 0, 1]), "offsetAt() on the lead's glyphs gives 0, and past the lead it hits the text's own characters", onLead);
    await ledSelect(2);
    await click({ x: columnX, y: TOP + NOTE_EM });
    const clicked = await ledState();
    check(clicked.head === 0 && clicked.anchor === 0 && clicked.text === "ああ", "a click on the lead puts the caret at the text's start and selects nothing of the lead", clicked);

    await press("Backspace");
    await press("ArrowUp");
    const stopped = await ledState();
    check(stopped.text === "ああ" && stopped.head === 0 && (await evaluate("ledEdits.length")) === 0, "Backspace and ArrowUp at offset 0 do not reach into the lead", stopped);
    await press("ArrowDown", "shift");
    await press("ArrowDown", "shift");
    const extended = await ledState();
    check(extended.anchor === 0 && extended.head === 2 && extended.rects.length === 1 && near(extended.rects[0].y, start.caret.y, 1) && near(extended.rects[0].h, 2 * NOTE_EM, 1), "a selection from 0 is painted from the end of the lead, not over it", extended);
    await press("a", "meta");
    const all = await ledState();
    check(all.anchor === 0 && all.head === 2 && near(all.rects[0].y, start.caret.y, 1), "select all selects the text only", all);

    await ledSelect(0);
    await typeCharacter("x");
    const typed = await ledState();
    check(typed.text === "xああ" && typed.head === 1, "typing at 0 inserts after the lead", typed);
    await evaluate("led.undo()");
    const undone = await ledState();
    check(undone.text === "ああ" && !undone.info.canUndo, "undo removes the typed character and leaves the lead, which has no undo entry", undone);

    await ledSelect(0);
    const beforeIme = await ledState();
    await send("Input.imeSetComposition", { text: "ゆめ", selectionStart: 2, selectionEnd: 2 });
    const composing = await ledState();
    check(composing.info.composing && composing.under.length === 1 && near(composing.under[0].y, beforeIme.caret.y, 1.5) && near(composing.under[0].h, 2 * NOTE_EM, 2), "a composition at 0 is underlined from the end of the lead, not over it", [composing.under, beforeIme.caret]);
    await send("Input.insertText", { text: "夢" });
    await sleep(50);
    check((await ledState()).text === "夢ああ", "the composition commits after the lead", (await ledState()).text);

    const editsBefore = await evaluate("ledEdits.length");
    const undoBefore = (await ledState()).info.canUndo;
    await evaluate(`led.setLead({ text: "【夢】", weight: 600 })`);
    await frames();
    const followed = await ledState();
    check(followed.text === "夢ああ" && followed.head === 1 && followed.caret.y < start.caret.y, "setLead() changes the lead in place: the text and selection stay, and the caret moves with the shorter lead", [followed, start.caret]);
    await evaluate("led.undo()");
    const afterUndo = await ledState();
    check((await evaluate("ledEdits.length")) === editsBefore + 1 && undoBefore && afterUndo.text === "ああ" && afterUndo.weights[0][1] === "【夢】", "setLead() reports no edit and adds no undo entry: the next undo takes back the composition, and the lead stays", afterUndo);
    const paints = await evaluate(`(() => { window.ledPaints = 0; led.onPaint(() => { window.ledPaints += 1; }); led.setLead({ text: "【夢】", weight: 600 }); return window.ledPaints; })()`);
    check(paints === 0, "an equal lead is a no-op and draws nothing", paints);

    await evaluate(`led.setLead({ text: "【" + "長".repeat(30) + "】", weight: 600 })`);
    await frames();
    const wrapped = await ledState();
    const perColumn = wrapped.info.charsPerLine;
    check(wrapped.info.blockExtent >= NOTE_PITCH + NOTE_EM - 0.01 && wrapped.caret.x < start.caret.x - NOTE_PITCH / 2, "a lead longer than a column wraps, and the text starts in a later column", [wrapped.info.blockExtent, perColumn, wrapped.caret]);

    await evaluate(`led.setText(""); led.setLead(${js(HEAD)})`);
    await frames();
    const empty = await ledState();
    check(empty.text === "" && near(empty.caret.y, start.caret.y, 0.6), "an empty text with a lead has its caret right after the lead", [empty.caret, start.caret]);

    await evaluate("led.setLead(null)");
    await frames();
    const plain = await ledState();
    check(plain.caret.y < TOP + NOTE_EM / 2 && plain.weights.every(([weight]) => weight === "normal"),"setLead(null) removes the lead and the caret is at the column's top again", plain);
    await evaluate(`led.destroy(); document.getElementById("led").remove(); sheet.focus()`);
  }

  {
    await evaluate("sheet.destroy(); sheet.destroy()");
    const left = await evaluate(`[document.querySelectorAll("[class^='mms-']").length, document.querySelectorAll("style[data-memo-sheet]").length]`);
    check(js(left) === js([0, 0]), "destroy() removes every element and the stylesheet, and a second call does nothing", left);
  }

  check(cdp.pageErrors.length === 0, "the page logged no error and threw no exception", cdp.pageErrors);
} finally {
  cdp.close();
  await closeChrome();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const failure of failures) console.log(`  failed: ${failure}`);
  process.exit(1);
}
