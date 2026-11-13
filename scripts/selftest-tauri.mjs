import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const shell = join(root, "src-tauri");
const binary = join(shell, "target/debug/memo");
const log = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? join(root, "src-tauri/target/selftest.log");
const DEADLINE_MS = 240_000;
const killInFullscreen = process.argv.includes("--kill-in-fullscreen");
const probeBinary = join(shell, "target/system-presentation");

const run = (command, args, cwd) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`${command} ${args.join(" ")} exited with ${result.status}`);
    process.exit(1);
  }
};

if (!process.argv.includes("--no-build")) {
  run("pnpm", ["build:tauri"], root);
  run("cargo", ["build", "--features", "selftest"], shell);
}

const mac = process.platform === "darwin";
if (mac) run("swiftc", ["-O", join(root, "scripts/system-presentation.swift"), "-o", probeBinary], root);
const external = (moment) => {
  if (!mac) return;
  const result = spawnSync(probeBinary, [], { encoding: "utf8" });
  const seen = result.status === 0 ? JSON.parse(result.stdout) : { error: result.stderr };
  console.log(`MEMO_EXTERNAL ${JSON.stringify({ moment, appPid: app?.pid ?? null, ...seen })}`);
};
let app = null;
external("before launch");

const out = createWriteStream(log);
app = spawn(binary, [], { cwd: shell, env: { ...process.env, MEMO_SELFTEST: "1" }, stdio: ["ignore", "pipe", "pipe"] });
console.log(`launched ${binary} as pid ${app.pid}; stdout and stderr go to ${log}`);

const lines = [];
let pending = "";
app.stdout.on("data", (chunk) => {
  out.write(chunk);
  pending += chunk.toString();
  const parts = pending.split("\n");
  pending = parts.pop() ?? "";
  for (const line of parts) {
    if (!line.startsWith("MEMO_SELFTEST ")) continue;
    lines.push(line);
    console.log(line);
    if (line.includes('"check":"fullscreen_entered"')) {
      external("app in full screen");
      if (killInFullscreen) {
        console.log(`killing pid ${app.pid} with SIGKILL while it is in full screen`);
        app.kill("SIGKILL");
      }
    }
  }
});
app.stderr.on("data", (chunk) => out.write(chunk));

const timer = setTimeout(() => {
  console.error(`no "done" line within ${DEADLINE_MS / 1000} s; stopping pid ${app.pid}`);
  app.kill("SIGTERM");
}, DEADLINE_MS);

const code = await new Promise((resolve) => app.once("exit", (c, signal) => resolve(c ?? signal)));
clearTimeout(timer);
out.end();
await new Promise((resolve) => setTimeout(resolve, 1500));
external("after the app exited");
if (killInFullscreen) process.exit(0);
const results = lines.map((l) => JSON.parse(l.slice("MEMO_SELFTEST ".length)));
const done = results.find((r) => r.check === "done");
const failing = results.filter((r) => r.ok === false).map((r) => r.check);
console.log(`app exited with ${code}; ${results.length} lines; failing: ${failing.length === 0 ? "none" : failing.join(", ")}`);
process.exit(done !== undefined && failing.length === 0 ? 0 : 1);
