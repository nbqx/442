import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const shell = join(root, "src-tauri");
const binary = join(shell, "target/debug/memo");
const log = process.argv[2] ?? join(root, "src-tauri/target/selftest.log");
const DEADLINE_MS = 240_000;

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

const out = createWriteStream(log);
const app = spawn(binary, [], { cwd: shell, env: { ...process.env, MEMO_SELFTEST: "1" }, stdio: ["ignore", "pipe", "pipe"] });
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
const results = lines.map((l) => JSON.parse(l.slice("MEMO_SELFTEST ".length)));
const done = results.find((r) => r.check === "done");
const failing = results.filter((r) => r.ok === false).map((r) => r.check);
console.log(`app exited with ${code}; ${results.length} lines; failing: ${failing.length === 0 ? "none" : failing.join(", ")}`);
process.exit(done !== undefined && failing.length === 0 ? 0 : 1);
