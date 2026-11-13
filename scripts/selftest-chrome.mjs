// Runs the desktop self-test's page code in headless Chrome with a stand-in for Tauri's IPC, so
// frame and keystroke costs come from the same code in both engines. Shell checks (files, fonts,
// CSP) report here but only the WKWebView run speaks for them.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const root = new URL("..", import.meta.url).pathname;
if (!process.argv.includes("--no-build")) spawnSync("pnpm", ["build:tauri"], { cwd: root, stdio: "inherit" });

const port = await new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port: p } = server.address();
    server.close(() => resolve(p));
  });
});
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "memo-selftest-"))}`, "--no-first-run", "--window-size=960,768", "about:blank"],
  { stdio: "ignore" },
);

let target;
for (let i = 0; i < 100 && target === undefined; i++) {
  await new Promise((r) => setTimeout(r, 100));
  target = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json())
    .then((tabs) => tabs.find((t) => t.type === "page"))
    .catch(() => undefined);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
let finished;
const done = new Promise((r) => (finished = r));
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id !== undefined) pending.get(msg.id)?.(msg);
  if (msg.method === "Runtime.consoleAPICalled") {
    const text = msg.params.args.map((a) => a.value).join(" ");
    if (!text.startsWith("MEMO_SELFTEST ")) return;
    console.log(text);
    if (JSON.parse(text.slice(14)).check === "done") finished();
  }
};
const send = (method, params = {}) => new Promise((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));

const FAKE_SHELL = `
  window.__MEMO_SELFTEST__ = { csp: [], warnings: [], errors: [] };
  document.addEventListener("securitypolicyviolation", (e) => window.__MEMO_SELFTEST__.csp.push(e.violatedDirective));
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (cmd, args) => {
      if (cmd === "selftest_report") return void console.log("MEMO_SELFTEST " + JSON.stringify({ engine: "chrome", ...JSON.parse(args.line) }));
      if (cmd === "selftest_finish") return void console.log("MEMO_SELFTEST " + JSON.stringify({ check: "done", failed: args.failed }));
      if (cmd === "list_font_families") return [];
      throw new Error("no shell in Chrome: " + cmd);
    },
  };
`;
await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 960, height: 768, deviceScaleFactor: 2, mobile: false });
await send("Emulation.setFocusEmulationEnabled", { enabled: true });
await send("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_SHELL });
await send("Page.navigate", { url: pathToFileURL(join(root, "dist/index.html")).href });
await Promise.race([done, new Promise((r) => setTimeout(r, 120_000))]);
ws.close();
chrome.kill();
