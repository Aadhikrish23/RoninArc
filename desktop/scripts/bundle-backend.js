// desktop/scripts/bundle-backend.js
//
// Packs the backend into ONE file (desktop/backend-bundle/server.js) for the installer. The old
// install shipped backend/dist (hundreds of files) plus all of backend/node_modules (thousands);
// every launch read and virus-scanned them one by one before the first line of the server ran
// (~20 of the ~30 seconds of start-up). One file reads once.
//
// esbuild comes from the frontend's node_modules (already installed for the UI build).
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const outDir = path.join(__dirname, "..", "backend-bundle");

function loadEsbuild() {
  return require(require.resolve("esbuild", { paths: [path.join(root, "frontend"), path.join(root, "backend"), root] }));
}

// Only what PGlite needs to start and run (the CommonJS entry, the Postgres wasm and its data files, the initdb wasm):
// without the ESM copies, source maps, type files and the ~20 optional extension archives (27 MB -> ~16 MB).
const PGLITE_FILES = ["package.json", "LICENSE", "dist/index.cjs", "dist/pglite.wasm", "dist/pglite.data", "dist/initdb.wasm"];

function copyPglite() {
  const from = path.join(root, "backend", "node_modules", "@electric-sql", "pglite");
  if (!fs.existsSync(path.join(from, "package.json"))) throw new Error(`PGlite is not installed at ${from}: run npm install in backend/`);
  const to = path.join(outDir, "node_modules", "@electric-sql", "pglite");
  for (const file of PGLITE_FILES) {
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.copyFileSync(path.join(from, file), path.join(to, file));
  }
  console.log(`pglite copied next to server.js: ${PGLITE_FILES.length} files`);
}

async function main() {
  const esbuild = loadEsbuild();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const result = await esbuild.build({
    entryPoints: [path.join(root, "backend", "src", "server.ts")],
    outfile: path.join(outDir, "server.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22", // Electron 39 runs the backend as Node 22
    minify: false, // readable stack traces in crash reports
    sourcemap: "linked",
    legalComments: "none",
    logLevel: "warning",
    // Only used when the app is NOT embedded (see backend/src/app.ts): never loaded here.
    // PGlite (the PC's Postgres) cannot be inlined: it loads its .wasm and .data files relative to its own module.
    // It is copied next to server.js instead (copyPglite below).
    external: ["swagger-ui-express", "swagger-ui-dist", "@electric-sql/pglite"],
    metafile: true,
  });
  copyPglite();
  const size = fs.statSync(path.join(outDir, "server.js")).size;
  console.log(`backend bundled: server.js ${(size / 1024 / 1024).toFixed(1)} MB, ${Object.keys(result.metafile.inputs).length} source files -> 1`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
