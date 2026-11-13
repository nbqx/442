import { createHash } from "node:crypto";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const SCRIPT_TAG = /<script type="module"[^>]*\ssrc="[^"]+"[^>]*><\/script>/;
const STYLE_TAG = /<link rel="stylesheet"[^>]*\shref="[^"]+"[^>]*>/;

/**
 * The Tauri build also lets the page reach Tauri's IPC protocol. The policy stays in the page for
 * both builds because `tauri dev` serves dist over plain http, where tauri.conf.json's policy is
 * not applied.
 */
function csp(scriptHash: string, tauri: boolean): string {
  return [
    "default-src 'none'",
    `script-src 'sha256-${scriptHash}'`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    ...(tauri ? ["connect-src ipc: http://ipc.localhost"] : []),
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

function inlineSingleFile(tauri: boolean): Plugin {
  return {
    name: "inline-single-file",
    apply: "build",
    enforce: "post",
    // After Vite's own generateBundle hooks, which fill in placeholders such as __VITE_PRELOAD__.
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const page = bundle["index.html"];
        if (page === undefined || page.type !== "asset") throw new Error("index.html missing from the bundle");
        let html = String(page.source);
        let script = "";
        for (const [name, file] of Object.entries(bundle)) {
          if (file.type === "chunk" && file.isEntry) {
            script = file.code.replace(/<\/script/gi, "<\\/script");
            delete bundle[name];
          } else if (file.type === "asset" && name.endsWith(".css")) {
            const css = String(file.source);
            html = html.replace(STYLE_TAG, () => `<style>${css}</style>`);
            delete bundle[name];
          }
        }
        if (script === "") throw new Error("no entry chunk to inline");
        const hash = createHash("sha256").update(script).digest("base64");
        html = html.replace(SCRIPT_TAG, () => "");
        html = html.replace("</body>", () => `<script type="module">${script}</script>\n</body>`);
        html = html.replace("<head>", () => `<head>\n<meta http-equiv="Content-Security-Policy" content="${csp(hash, tauri)}">`);
        page.source = html;
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: "./",
  define: { __MEMO_TAURI__: JSON.stringify(mode === "tauri") },
  plugins: [inlineSingleFile(mode === "tauri")],
  build: {
    target: "es2022",
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
}));
