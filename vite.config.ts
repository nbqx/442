import { createHash } from "node:crypto";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const SCRIPT_TAG = /<script type="module"[^>]*\ssrc="[^"]+"[^>]*><\/script>/;
const STYLE_TAG = /<link rel="stylesheet"[^>]*\shref="[^"]+"[^>]*>/;

function csp(scriptHash: string): string {
  return [
    "default-src 'none'",
    `script-src 'sha256-${scriptHash}'`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

function inlineSingleFile(): Plugin {
  return {
    name: "inline-single-file",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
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
      html = html.replace("<head>", () => `<head>\n<meta http-equiv="Content-Security-Policy" content="${csp(hash)}">`);
      page.source = html;
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [inlineSingleFile()],
  build: {
    target: "es2022",
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
