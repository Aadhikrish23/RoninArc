import react from "@vitejs/plugin-react";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * Builds the screens for Hina's shell: `backend/web/dist/plugin.js` (a classic script that reuses the shell's React
 * and router through `window.HinaShared`) and `plugin.css` next to it, for the module in `backend/`.
 * Run with `npm run build:hina`. The standalone app is built by vite.config.ts and is not touched by this file.
 */
const ROOT = "#roninarc-root";

interface Rule {
  selectors: string[];
  parent?: { type: string; name?: string; parent?: Rule["parent"] };
  source?: { input: { file?: string } };
}

/** `html`, `body` and `:root` mean the plugin's own root. Resets count as one element selector, components keep their weight. */
function scopeSelector(selector: string, reset: boolean): string {
  let sel = selector.trim();
  if (sel.includes(ROOT)) return sel;
  if (/^(:root|:host|html|body)$/.test(sel)) return `:where(${ROOT})`;
  sel = sel.replace(/^(:root|html|body)\s+/, "");
  // A pseudo-element can't go inside :where().
  const pseudo = /(::?(?:before|after|placeholder|backdrop|-[a-z-]+))+$/.exec(sel)?.[0] ?? "";
  const base = sel.slice(0, sel.length - pseudo.length) || "*";
  return reset ? `:where(${ROOT} ${base}):not(z)${pseudo}` : `:where(${ROOT}) ${base}${pseudo}`;
}

const scopeToRoot = {
  postcssPlugin: "roninarc-scope-to-root",
  OnceExit(input: unknown) {
    (input as { walkRules: (callback: (rule: Rule) => void) => void }).walkRules((rule) => {
      for (let p = rule.parent; p; p = p.parent) if (p.type === "atrule" && /keyframes$/i.test(p.name ?? "")) return;
      const reset = /[\\/](index|hina)\.css$/.test(rule.source?.input.file ?? "");
      rule.selectors = [...new Set(rule.selectors.map((s) => scopeSelector(s, reset)))];
    });
  },
};

export default defineConfig({
  plugins: [react()],
  base: "./",
  // No .env: an address or a key meant for the standalone build must not end up in the plugin.
  envDir: fileURLToPath(new URL("./src/hina", import.meta.url)),
  publicDir: false,
  define: { "process.env.NODE_ENV": '"production"' },
  css: { postcss: { plugins: [tailwindcss(), autoprefixer(), scopeToRoot] } },
  build: {
    outDir: "../backend/web/dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    // Fonts stay files (found relative to plugin.css), as in the standalone app.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    rollupOptions: {
      input: "src/hina/plugin-entry.ts",
      external: ["react", "react-dom", "react/jsx-runtime", "react-router-dom", "react-router"],
      output: {
        format: "iife",
        name: "HinaPluginRoninArc",
        entryFileNames: "plugin.js",
        assetFileNames: (asset) => (asset.names.some((n) => n.endsWith(".css")) ? "plugin.css" : "assets/[name]-[hash][extname]"),
        globals: {
          react: "HinaShared.React",
          "react-dom": "HinaShared.ReactDOM",
          "react/jsx-runtime": "HinaShared.ReactJSXRuntime",
          "react-router-dom": "HinaShared.ReactRouterDOM",
          // The shell's react-router-dom re-exports everything from react-router.
          "react-router": "HinaShared.ReactRouterDOM",
        },
      },
    },
  },
});
