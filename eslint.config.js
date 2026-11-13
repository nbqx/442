import js from "@eslint/js";
import tseslint from "typescript-eslint";

const coreInternals = {
  group: ["**/packages/sheet/src/**", "@memo/sheet/*", "../packages/**", "../../packages/**"],
  message: "Import from @memo/sheet only. Never reach into the core's files.",
};
const tauri = { group: ["@tauri-apps/*"], message: "Tauri code belongs in src/host only." };

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "packages/**", "docs/**", "scripts/shots/**", "src-tauri/target/**", "src-tauri/gen/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [coreInternals, tauri] }] },
  },
  {
    files: ["src/host/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [coreInternals] }] },
  },
  { files: ["scripts/**/*.mjs"], languageOptions: { globals: { process: "readonly", Buffer: "readonly", console: "readonly", fetch: "readonly", WebSocket: "readonly", setTimeout: "readonly", clearTimeout: "readonly", URL: "readonly" } } },
);
