// desktop/services/hinaLaunch.js
//
// Is there a Hina on this PC that can serve RoninArc? A CommonJS copy of E:\Hina\packages\local-launch\src\index.ts
// (2026-12-21): keep the two in step. It never hangs, and a PC without Hina is answered at once.

const { spawn } = require("node:child_process");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");

const hinaDir = (env) => env.HINA_DATA_DIR || path.join(env.LOCALAPPDATA || path.join(env.HOME || ".", ".local", "share"), "Hina");

async function readInfo(dir) {
  try {
    const info = JSON.parse(await readFile(path.join(dir, "runtime.json"), "utf8"));
    return Number.isInteger(info.hostPort) && info.hostPort > 0 && info.hostPort < 65536 ? info : null;
  } catch {
    return null;
  }
}

async function call(url, method, ms) {
  try {
    return (await fetch(url, { method, signal: AbortSignal.timeout(ms) })).ok;
  } catch {
    return false;
  }
}

/**
 * Tells the installed Hina where this app's program is, so it can open it (and start games through it). Call at every
 * start; false when there is no Hina. CommonJS copy of `registerApp` in E:\Hina\packages\local-launch\src\index.ts.
 */
async function registerApp(moduleId, exe, dataDir) {
  const dir = dataDir ?? hinaDir(process.env);
  if (!(await readInfo(dir))) return false;
  await mkdir(path.join(dir, "apps"), { recursive: true });
  await writeFile(path.join(dir, "apps", `${moduleId}.json`), JSON.stringify({ exe }));
  return true;
}

/** What Hina may ask RoninArc to start: letters, digits, "-" and "_" only, 64 at most. */
const LAUNCH_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LAUNCH_FLAG = "--hina-launch=";

/** The game id in `--hina-launch=<id>`, or null when there is none or it is not a plain id (nothing else is ever acted on). */
function launchIdFromArgs(argv) {
  if (!Array.isArray(argv)) return null;
  const flag = argv.find((arg) => typeof arg === "string" && arg.startsWith(LAUNCH_FLAG));
  const id = flag ? flag.slice(LAUNCH_FLAG.length) : "";
  return LAUNCH_ID.test(id) ? id : null;
}

/**
 * { mode: "hina", baseUrl } or { mode: "standalone", reason: "not_installed" | "module_missing" | "unreachable" | "not_signed_in" }.
 * `signedIn(baseUrl)` says whether this person is signed in with Hina; false, or a throw, keeps the app standalone.
 */
async function resolveMode({ moduleId, signedIn, dataDir, timeoutMs = 90_000, onWaking }) {
  const standalone = (reason) => ({ mode: "standalone", reason });
  const dir = dataDir ?? hinaDir(process.env);
  const end = Date.now() + timeoutMs;
  let info = await readInfo(dir);
  if (!info) return standalone("not_installed");
  onWaking?.();

  const base = () => `http://127.0.0.1:${info.hostPort}`;
  if (!(await call(`${base()}/hina/supervisor/status`, "GET", 2000))) {
    const launch = info.launcher;
    if (!launch) return standalone("unreachable");
    const child = spawn(launch.command, launch.args, { cwd: launch.cwd, detached: true, windowsHide: true, stdio: "ignore", env: { ...process.env, HINA_DATA_DIR: dir } });
    child.on("error", () => {});
    child.unref();
    do {
      if (Date.now() >= end) return standalone("unreachable");
      await new Promise((r) => setTimeout(r, 300));
      info = (await readInfo(dir)) ?? info;
    } while (!(await call(`${base()}/hina/supervisor/status`, "GET", 1000)));
  }
  if (!(await call(`${base()}/hina/supervisor/wake`, "POST", Math.max(1000, end - Date.now())))) return standalone("unreachable");
  // The module's screen code is public static files, so this says whether the module is installed without signing in.
  if (!(await call(`${base()}/m/${encodeURIComponent(moduleId)}/_web/plugin.js`, "GET", 5000))) return standalone("module_missing");
  const ok = await Promise.resolve()
    .then(() => signedIn(base()))
    .catch(() => false);
  return ok ? { mode: "hina", baseUrl: base() } : standalone("not_signed_in");
}

module.exports = { resolveMode, registerApp, launchIdFromArgs };
