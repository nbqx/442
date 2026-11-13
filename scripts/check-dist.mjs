import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
};

const entries = readdirSync(dist, { recursive: true });
check(entries.length === 1 && entries[0] === "index.html", `dist holds exactly index.html (found: ${entries.join(", ")})`);

const html = readFileSync(join(dist, "index.html"), "utf8");
check(!/<script[^>]*\ssrc=/i.test(html), "no script tag loads a file");
check(!/<link[^>]*\shref=/i.test(html), "no link tag loads a file");
check(!/https?:\/\//.test(html.replace(/<script[\s\S]*?<\/script>/gi, "")), "no remote URL outside the inlined script");
check(/<script type="module">/.test(html), "the script is inlined");
check(/<style>/.test(html), "the stylesheet is inlined");

const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? "";
check(csp !== "", "a Content-Security-Policy meta tag is present");
check(/default-src 'none'/.test(csp) && !/unsafe-eval|https?:|\*/.test(csp), "the policy names no remote origin and no eval");
const hash = /script-src 'sha256-([^']+)'/.exec(csp)?.[1];
const script = /<script type="module">([\s\S]*)<\/script>\s*<\/body>/.exec(html)?.[1] ?? "";
const { createHash } = await import("node:crypto");
check(hash !== undefined && createHash("sha256").update(script).digest("base64") === hash, "the script-src hash matches the inlined script");

if (failures.length > 0) process.exit(1);
