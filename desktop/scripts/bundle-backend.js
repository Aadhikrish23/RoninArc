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
    // PGlite (and its Prisma adapter) are for unit tests and local e2e only: backend/src/db/client.ts imports them
    // lazily, when PGLITE_DIR is set. The packaged app talks to its own Postgres server through DATABASE_URL and ships neither.
    external: ["swagger-ui-express", "swagger-ui-dist", "@electric-sql/pglite", "pglite-prisma-adapter"],
    metafile: true,
  });
  const size = fs.statSync(path.join(outDir, "server.js")).size;
  console.log(`backend bundled: server.js ${(size / 1024 / 1024).toFixed(1)} MB, ${Object.keys(result.metafile.inputs).length} source files -> 1`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
