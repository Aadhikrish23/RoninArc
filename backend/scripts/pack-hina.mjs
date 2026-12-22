// Builds the folder `hina module pack` turns into roninarc-<version>.hinapkg:
//   release/hina/roninarc/{hina.module.json, server/, migrations, web/dist, node_modules/@electric-sql/pglite}
// Then: (from E:\Hina\apps\runtime) corepack pnpm start module pack <that folder> <out folder>
// Needs `npm run db:generate` in backend/ and the frontend's dependencies (esbuild comes from there).
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(backend, "..");
const stage = path.join(root, "release", "hina", "roninarc");
const require = createRequire(import.meta.url);
const esbuild = require(require.resolve("esbuild", { paths: [path.join(root, "frontend"), backend] }));

execSync("npm run build:hina", { cwd: path.join(root, "frontend"), stdio: "inherit" });

rmSync(stage, { recursive: true, force: true });
mkdirSync(path.join(stage, "server"), { recursive: true });

await esbuild.build({
  entryPoints: { index: path.join(backend, "src", "hina.ts"), import: path.join(backend, "src", "hina", "importEntry.ts") },
  outdir: path.join(stage, "server"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  minify: false,
  legalComments: "none",
  logLevel: "warning",
  // PGlite carries its own wasm and data files, so it ships as a real folder. The rest is never loaded inside Hina.
  external: ["@electric-sql/pglite", "pglite-prisma-adapter", "swagger-ui-express", "swagger-ui-dist"],
});

const pglite = path.dirname(require.resolve("@electric-sql/pglite", { paths: [backend] }));
cpSync(path.resolve(pglite, ".."), path.join(stage, "node_modules", "@electric-sql", "pglite"), { recursive: true, dereference: true });

const manifest = JSON.parse(readFileSync(path.join(backend, "hina.module.json"), "utf8"));
manifest.version = JSON.parse(readFileSync(path.join(backend, "package.json"), "utf8")).version;
manifest.server.entry = "server/index.js";
manifest.import.entry = "server/import.js";
writeFileSync(path.join(stage, "hina.module.json"), JSON.stringify(manifest, null, 2));
writeFileSync(path.join(stage, "package.json"), JSON.stringify({ type: "commonjs" }));
for (const part of [manifest.database.migrations, "web/dist"]) cpSync(path.join(backend, part), path.join(stage, part), { recursive: true });

console.log(`staged ${manifest.id} ${manifest.version} in ${stage}`);
