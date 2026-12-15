// `node reset-dir.mjs <dir>`: empties <dir> (the PC backend's PGlite folder) and recreates it, so every run starts
// from a fresh database. A script instead of a shell rm, so it works the same everywhere.
import { mkdirSync, rmSync } from "node:fs";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node reset-dir.mjs <dir>");
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
