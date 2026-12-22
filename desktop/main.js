// desktop/main.js
const { app, BrowserWindow, ipcMain, dialog, shell, session, net, Menu, safeStorage, clipboard } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { spawn, exec } = require("node:child_process");
const gameTracker = require("./services/gameTracker");
const { createSessionWatch } = require("./services/sessionWatch");
const { scanEpicGames } = require("./services/epicScanner");
const { scanSteamGames } = require("./services/steamScanner");
const { openGamePage } = require("./services/gamePage");
const keygate = require("./services/keygate");
const { setupUpdates, loadCloudUrl, loadSentryDsn } = require("./services/updates");
const { createCrashReporter } = require("./services/crashReporter");
const ipcGuards = require("./services/ipcGuards");
const launchPolicy = require("./services/launchPolicy");
const { findGameExe } = require("./services/exeFinder");
const windowFit = require("./services/windowFit");
const pcScan = require("./services/pcScan");
const postgres = require("./services/postgres");
const offline = require("./services/offline");
const mongoImport = require("./services/mongoImport");
const { createHinaMode } = require("./services/hinaMode");
const { createHinaProxy } = require("./services/hinaProxy");
const hinaLaunch = require("./services/hinaLaunch");
const { startupFailureReport, startupFailureText } = require("./services/startupFailure");

const DEV_SERVER_URL = "http://localhost:5173";
const isDev = !app.isPackaged;
// The only pages allowed to ask the main process for anything: the packaged UI's index.html,
// or (in development) the Vite dev server. See services/ipcGuards.js.
const BASE_TRUSTED_PAGES = {
  indexHtmlPath: path.join(__dirname, "frontend", "index.html"),
  devOrigin: isDev ? DEV_SERVER_URL : undefined,
};
// With Hina serving RoninArc, its screen is one more trusted page: Hina's address, and only the path /app/roninarc and below
// (every app's screens share that one address, so the path is what keeps another app's page from asking for anything).
const trustedPages = () => BASE_TRUSTED_PAGES;

// ── Test overrides (all unset in normal use; defaults unchanged) ───────────
// RONINARC_USER_DATA moves the whole data folder (database, logs, tokens). Electron's single-instance lock is
// per data folder, so a second copy of the app with its own folder can run beside the installed one.
// It must be set BEFORE the lock below and before anything reads app.getPath("userData").
if (process.env.RONINARC_USER_DATA) app.setPath("userData", path.resolve(process.env.RONINARC_USER_DATA));
// RONINARC_OFFLINE=1: nothing leaves this PC (see services/offline.js). For running the packaged app on a copy of real data.
offline.applyChromiumSwitches(app);

// A port from the environment, or the default when it is unset or not a usable port number.
function portFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : fallback;
}

// ── Single instance lock ──────────────────────────────────────────────────
// Two RoninArc processes both spawning their own embedded mongod against the
// same data directory would corrupt it, so a second launch must never reach
// app.whenReady() at all -- it hands off to the already-running instance
// and quits immediately instead.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    // Hina starting a game: `RoninArc.exe --hina-launch=<gameId>` (see requestHinaLaunch).
    requestHinaLaunch(hinaLaunch.launchIdFromArgs(argv));
  });
}

// ── Embedded backend + local database (packaged builds only) ─────────────
// In dev, the backend and its MongoDB are started separately (npm run dev /
// .claude/launch.json) exactly as they always have been -- none of this
// runs unless the app is actually packaged.
const EMBEDDED_MONGO_PORT = portFromEnv("RONINARC_MONGO_PORT", 27018);
const BACKEND_PORT = portFromEnv("RONINARC_BACKEND_PORT", 5000);
// A warm start takes about 3s, but a cold one (first launch after installing, or after a reboot)
// took over 30s reading the backend's 9,000 files: a 20s limit reported that as a failure.
// A process that really dies is reported at once by its exit handler, so this can be generous.
const STARTUP_TIMEOUT_MS = 3 * 60 * 1000;
// From "import started" to "import done". The backend's transaction limit is 30 minutes; this is a little longer.
const IMPORT_TIMEOUT_MS = 35 * 60 * 1000;
let mongodProcess = null;
let mongodStopping = false; // the import is over and we ended mongod ourselves
let backendProcess = null;
/** The PC's own Postgres server (services/postgres.js): { port, password, pid, url(), stop() }. */
let postgresServer = null;

function resourcePath(...segments) {
  const base = isDev ? __dirname : process.resourcesPath;
  return path.join(base, ...segments);
}

// Packaged GUI-subsystem apps have no visible console, so this is the only
// way to diagnose a "won't start" report from a real installed copy -- kept
// as permanent, minimal startup logging, not a temporary dev hack. Capped
// so it can't grow unbounded across the life of an install.
const DEBUG_LOG_PATH = path.join(app.getPath("userData"), "startup.log");
const MAX_LOG_SIZE_BYTES = 1024 * 1024; // 1MB
function debugLog(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(" ")}\n`;
  try {
    if (fs.existsSync(DEBUG_LOG_PATH) && fs.statSync(DEBUG_LOG_PATH).size > MAX_LOG_SIZE_BYTES) {
      fs.writeFileSync(DEBUG_LOG_PATH, "");
    }
    fs.mkdirSync(path.dirname(DEBUG_LOG_PATH), { recursive: true });
    fs.appendFileSync(DEBUG_LOG_PATH, line);
  } catch {
    // ignore
  }
}

// Automatic crash reports (services/crashReporter.js): off unless the build has a Sentry DSN.
let crashReporter = null;
let quitting = false; // our own children exiting while we close is not a crash
// Reports still on their way (sent, or written to crash-queue when offline). A fatal start-up failure waits for all of them before the dialog and the quit.
const pendingReports = new Set();
const reportCrash = (input) => {
  if (!crashReporter) return undefined;
  const report = crashReporter.capture(input);
  pendingReports.add(report);
  const done = () => pendingReports.delete(report);
  report.then(done, done);
  return report;
};
const settleReports = () => Promise.allSettled([...pendingReports]);
// Monitors only: they report, then Electron does exactly what it did before.
process.on("uncaughtExceptionMonitor", (error) => reportCrash({ error, where: "main.uncaught" }));
process.on("unhandledRejection", (reason) => reportCrash({ error: reason instanceof Error ? reason : undefined, message: reason instanceof Error ? undefined : String(reason), where: "main.rejection" }));
app.on("render-process-gone", (_event, _contents, details) => {
  if (details.reason !== "clean-exit") reportCrash({ message: `Window process gone: ${details.reason} (exit ${details.exitCode})`, where: "renderer.gone", level: "fatal" });
});
app.on("child-process-gone", (_event, details) => {
  if (details.reason !== "clean-exit") reportCrash({ message: `${details.type} process gone: ${details.reason} (exit ${details.exitCode})`, where: "child.gone", level: "fatal" });
});

/**
 * Starts the bundled MongoDB on `dataDir`. Since 3.0.0 it exists only for the one-time move of an old library into Postgres
 * (see services/mongoImport.js), and then runs on a COPY of the old folder, never on the old folder itself.
 */
function startEmbeddedMongo(dataDir) {
  return new Promise((resolve, reject) => {

    const mongodPath = resourcePath("mongodb-bin", "mongod.exe");
    debugLog("startEmbeddedMongo: dataDir=", dataDir, "mongodPath=", mongodPath, "exists=", fs.existsSync(mongodPath));
    mongodProcess = spawn(mongodPath, [
      "--dbpath", dataDir,
      "--port", String(EMBEDDED_MONGO_PORT),
      "--bind_ip", "127.0.0.1",
    ]);
    debugLog("startEmbeddedMongo: spawned, pid=", mongodProcess.pid);

    let settled = false;
    mongodProcess.stdout.on("data", (chunk) => {
      debugLog("[mongod stdout]", chunk.toString().slice(0, 300));
      if (!settled && chunk.toString().includes("Waiting for connections")) {
        settled = true;
        resolve();
      }
    });
    mongodProcess.stderr.on("data", (chunk) => debugLog("[mongod stderr]", chunk.toString().slice(0, 300)));
    mongodProcess.on("error", (err) => {
      debugLog("startEmbeddedMongo: process error", err.message || String(err));
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    mongodProcess.on("exit", (code) => {
      debugLog("[mongod] exited with code", code);
      if (!quitting && !mongodStopping && code !== 0 && code !== null) reportCrash({ message: `The database stopped unexpectedly (exit code ${code}).`, where: "mongod.exit", level: "fatal" });
      mongodProcess = null;
      if (!settled) {
        settled = true;
        reject(new Error(`The database stopped while starting (exit code ${code}).`));
      }
    });

    setTimeout(() => {
      if (!settled) {
        settled = true;
        debugLog(`startEmbeddedMongo: TIMED OUT after ${STARTUP_TIMEOUT_MS / 1000}s`);
        reject(new Error(`The database didn't start within ${STARTUP_TIMEOUT_MS / 60000} minutes.`));
      }
    }, STARTUP_TIMEOUT_MS);
  });
}

/**
 * Starts the PC's Postgres server (first launch: makes its data folder, a few seconds). It listens on 127.0.0.1 on a
 * free port picked at each start; the backend gets the address, with this install's random password, as DATABASE_URL.
 * That address is never written to a log.
 */
async function startEmbeddedPostgres() {
  const dataDir = path.join(app.getPath("userData"), "pgdata");
  const binDir = resourcePath("postgres-bin");
  debugLog("startEmbeddedPostgres: dataDir=", dataDir, "binDir=", binDir, "exists=", fs.existsSync(path.join(binDir, "bin", "postgres.exe")));
  const started = Date.now();
  postgresServer = await postgres.startPostgres({
    dataDir,
    binDir,
    onExit: ({ code, unexpected }) => {
      debugLog("[postgres] exited with code", code);
      if (!unexpected || quitting) return;
      postgresServer = null;
      reportCrash({ message: `The database stopped unexpectedly (exit code ${code ?? "unknown"}).`, where: "postgres.exit", level: "fatal" });
    },
  });
  debugLog(`startEmbeddedPostgres: ready on port ${postgresServer.port}, pid ${postgresServer.pid}, ${postgresServer.created ? "new database folder, " : ""}${Date.now() - started} ms`);
}

// Every packaged install needs its own JWT signing secret -- shipping one
// hardcoded value baked into the installer would let anyone who extracts it
// forge auth tokens for every other install of the app. Generated once on
// first launch and persisted in the OS's per-user app data folder, not in
// the (world-readable, reinstallable) app directory itself.
function getOrCreateJwtSecret() {
  const secretPath = path.join(app.getPath("userData"), "jwt-secret");
  if (fs.existsSync(secretPath)) {
    return fs.readFileSync(secretPath, "utf8").trim();
  }
  const secret = require("node:crypto").randomBytes(48).toString("hex");
  fs.writeFileSync(secretPath, secret, "utf8");
  return secret;
}

/** Online features (search, AI, Steam) go through keygate with this install's own token. */
async function keygateBackendEnv() {
  const config = keygate.loadBuildConfig(__dirname);
  if (!config) {
    debugLog("keygate: no keygate.json in this build; search, AI and Steam sync stay off");
    return {};
  }
  const token = await keygate.ensureToken(app.getPath("userData"), config, { log: debugLog });
  if (!token) debugLog("keygate: no token this launch; search, AI and Steam sync stay off until the next launch");
  return keygate.backendEnv(config, token);
}

/**
 * `importWatch` (when an old library is to be moved): { onStarted, onDone, onFailed } called when the backend prints the
 * lines `import started` / `import done` / `import failed` (backend/src/server.ts). While the import runs the start-up
 * time limit does not apply (a big library takes as long as it takes; the backend's own transaction limit is 30 minutes).
 */
/**
 * On Hina the module has no environment of its own: it reads the settings Hina keeps for it. Hands Hina the same game
 * database, AI and Steam settings RoninArc's own server would have been given (never logged), after every sign-in and at
 * every start. An older Hina cannot take them (404); the module then works without, as before.
 */
async function handKeysToHina() {
  if (!hinaMode || offline.isOffline()) return;
  try {
    const settings = await keygateBackendEnv();
    if (Object.keys(settings).length === 0) return;
    debugLog("hina: handing over the module's settings:", await hinaMode.putSettings(settings));
  } catch (err) {
    debugLog("hina: could not hand over the module's settings:", err && err.message ? err.message : String(err));
  }
}

function startBackend(extraEnv = {}, importWatch = null) {
  return new Promise((resolve, reject) => {
    const backendEntry = resourcePath("backend", "dist", "server.js");
    debugLog("startBackend: backendEntry=", backendEntry, "exists=", fs.existsSync(backendEntry), "execPath=", process.execPath);

    // ELECTRON_RUN_AS_NODE makes Electron's own bundled binary behave as a
    // plain Node runtime for this one child process -- the end user never
    // needs Node.js installed separately.
    backendProcess = spawn(process.execPath, [backendEntry], {
      env: {
        ...process.env,
        ...extraEnv,
        ELECTRON_RUN_AS_NODE: "1",
        ELECTRON_EMBEDDED: "1",
        // The PC's own Postgres server (started above); its address holds the install's password, so it is never logged.
        DATABASE_URL: postgresServer.url(),
        PGLITE_DIR: "", // the packaged app ships no PGlite: only the server above
        PORT: String(BACKEND_PORT),
        JWT_SECRET: getOrCreateJwtSecret(),
        // Structured JSON logs (offline record) live next to the app data.
        LOG_DIR: path.join(app.getPath("userData"), "logs"),
        NODE_ENV: "production",
      },
    });
    debugLog("startBackend: spawned, pid=", backendProcess.pid);

    let settled = false;
    let timer = null;
    const armTimeout = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          debugLog(`startBackend: TIMED OUT after ${ms / 1000}s`);
          reject(new Error(`The backend didn't start within ${Math.round(ms / 60000)} minutes.`));
        }
      }, ms);
    };
    const readLines = mongoImport.lineReader((line) => {
      const kind = importWatch ? mongoImport.classifyLine(line) : null;
      if (importWatch) importWatch.failure.line(line, kind);
      if (kind === "started") {
        armTimeout(IMPORT_TIMEOUT_MS);
        importWatch.onStarted();
      } else if (kind === "done" || kind === "skipped") {
        armTimeout(STARTUP_TIMEOUT_MS);
        importWatch.onDone(kind);
      } else if (kind === "failed") {
        importWatch.onFailed(line);
      }
    });
    backendProcess.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      debugLog("[backend stdout]", text.slice(0, 300));
      readLines(chunk);
      if (!settled && text.includes("Server is up and running")) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    });
    backendProcess.stderr.on("data", (chunk) => debugLog("[backend stderr]", chunk.toString().slice(0, 300)));
    backendProcess.on("error", (err) => {
      debugLog("startBackend: process error", err.message || String(err));
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    const child = backendProcess;
    child.on("exit", (code) => {
      debugLog("[backend] exited with code", code);
      if (!quitting && code !== 0 && code !== null) reportCrash({ message: `The backend stopped unexpectedly (exit code ${code}).`, where: "backend.exit", level: "fatal" });
      backendProcess = null;
      clearTimeout(timer);
      // The last lines it printed (why the import failed) can still be on their way when "exit" fires: let the pipe drain (at most 1.5 s) before failing.
      const drained = child.stdout.destroyed || child.stdout.readableEnded ? Promise.resolve() : new Promise((resolve) => {
        child.stdout.once("close", resolve);
        setTimeout(resolve, 1500);
      });
      void drained.then(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`The backend stopped while starting (exit code ${code}).`));
        }
      });
    });

    armTimeout(STARTUP_TIMEOUT_MS);
  });
}

// Shown from the moment the app opens until the main window has loaded, so a slow cold start
// doesn't look like nothing happened.
function createSplashWindow() {
  const splash = new BrowserWindow({
    width: 420,
    height: 220,
    frame: false,
    resizable: false,
    title: "Starting RoninArc",
    backgroundColor: "#1B1B1C",
    icon: path.join(__dirname, "build", "icon.ico"),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Starting RoninArc</title><style>
    html,body{margin:0;height:100%;background:#1B1B1C;color:#fff;font-family:"Segoe UI",system-ui,sans-serif;-webkit-app-region:drag;user-select:none}
    body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;border-bottom:4px solid #E5322D;box-sizing:border-box}
    h1{margin:0;font-size:24px;font-weight:700}
    p{margin:0;font-size:13px;color:#A09D97;text-align:center;padding:0 28px}
    i{width:26px;height:26px;border-radius:50%;border:3px solid #3A3A3C;border-top-color:#E5322D;animation:s 1s linear infinite}
    @keyframes s{to{transform:rotate(360deg)}}
    @media (prefers-reduced-motion:reduce){i{animation-duration:4s}}
  </style></head><body><h1>RoninArc</h1><i></i><p id="m">Starting RoninArc…</p></body></html>`;
  splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  // Normally a few seconds. Only say "this can take a while" when it really is taking a while.
  // (Not while a message of its own is up, such as the library move: that one has its own words.)
  const slow = setTimeout(() => {
    if (!splash.isDestroyed() && !splash.customMessage) splash.webContents.executeJavaScript('document.getElementById("m").textContent="Still starting. A slow start can take up to a minute."').catch(() => {});
  }, 20_000);
  splash.once("closed", () => clearTimeout(slow));
  return splash;
}

/** Changes the splash window's line of text. */
function setSplashMessage(splash, text) {
  if (!splash || splash.isDestroyed()) return;
  splash.customMessage = true;
  const set = () => splash.webContents.executeJavaScript(`document.getElementById("m").textContent=${JSON.stringify(text)}`).catch(() => {});
  // The page may still be loading when the first start-up step already knows what it is doing.
  if (splash.webContents.isLoading()) splash.webContents.once("did-finish-load", set);
  else void set();
}

function stopChildProcesses() {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
  // `pg_ctl stop -m fast`, not kill(): on Windows kill() is a hard stop, which would make every quit a crash recovery.
  // Covers every way out of the app, including the update restart, which quits through app.quit() -> before-quit.
  // It stops everything this process started, so it also catches a server that was still starting when the app quit.
  try {
    const stopped = postgres.stopPostgres();
    if (stopped.length > 0) debugLog("[postgres] stopped", stopped.map((r) => `${r.graceful ? "cleanly" : "by force"} in ${r.ms} ms`).join(", "));
  } catch (err) {
    debugLog("[postgres] stop failed:", err.message || String(err));
  }
  postgresServer = null;
  if (mongodProcess) {
    // mongod handles SIGTERM as a clean shutdown request (flushes to disk,
    // closes its journal) -- do not force-kill it under normal shutdown.
    mongodProcess.kill();
    mongodProcess = null;
  }
}

// <webview> tags would be a second way to load pages with the app's privileges; the app has none.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function createMainWindow() {
  const { workAreaSize } = require("electron").screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    ...windowFit.windowSize(workAreaSize),
    // Still resizable by dragging an edge, but no maximize button or full screen.
    maximizable: false,
    fullscreenable: false,
    title: "RoninArc",
    // Title bar in the app's red, not the Windows accent colour.
    accentColor: "#e5322d",
    menuBarVisible: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, "build", "icon.ico"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.js"),
      // The UI is built for http://localhost:5000; the preload reads this to follow a RONINARC_BACKEND_PORT override.
      // On Hina the screens talk to the forwarder (services/hinaProxy.js): its address, which holds a secret, goes to this window only.
      additionalArguments: hinaScreen ? [`--roninarc-backend-url=${hinaScreen.backendUrl}`, "--roninarc-hina-screen"] : BACKEND_PORT === 5000 ? [] : [`--roninarc-backend-port=${BACKEND_PORT}`],
    },
  });

  windowFit.keepFitted(win);
  // No hidden menu in the installed app: its Ctrl +/- would fight the fit above.
  if (app.isPackaged) Menu.setApplicationMenu(null);

  // New windows: never created. A web link opens in the user's browser, a Steam or Epic launcher
  // link goes to that launcher, anything else is dropped.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const launcherLink = ipcGuards.validateLaunchTarget(url);
    if (launcherLink.ok && launcherLink.kind === "uri") {
      shell.openExternal(url).catch((err) => debugLog("window open: launcher link failed:", err.message));
    } else if (ipcGuards.isExternalLinkAllowed(url)) {
      shell.openExternal(url).catch((err) => debugLog("window open: link failed:", err.message));
    } else {
      debugLog("window open: refused", String(url).slice(0, 200));
    }
    return { action: "deny" };
  });
  // The main window stays on the app's own page.
  const keepOnApp = (event, url) => {
    if (ipcGuards.isAppNavigation(url, trustedPages())) return;
    event.preventDefault();
    debugLog("navigation: refused", String(url).slice(0, 200));
    if (ipcGuards.isExternalLinkAllowed(url)) shell.openExternal(url).catch(() => {});
  };
  win.webContents.on("will-navigate", keepOnApp);
  win.webContents.on("will-redirect", keepOnApp);

  if (isDev) {
    win.loadURL(DEV_SERVER_URL);
  } else {
    const indexHtml = path.join(__dirname, "frontend", "index.html");
    win.loadFile(indexHtml);
  }
  if (isDev) {
    win.loadURL(DEV_SERVER_URL);
    win.webContents.openDevTools();
  }
  if (hinaScreen) {
    // A page that has just started loading has not asked for a pending launch yet (see hina:take-launch).
    // (A change of page inside the screen, such as the hash changing, is not a load.)
    win.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) hinaScreenReady = false;
    });
    win.on("closed", () => {
      if (hinaWindow === win) hinaWindow = null;
    });
    hinaWindow = win;
  }
  return win;
}

// ── The Hina installed on this PC (services/hinaMode.js) ─────────────────
let hinaMode = null;
// Set when RoninArc's own screens run on Hina: { backendUrl } of the forwarder (services/hinaProxy.js).
let hinaScreen = null;
let hinaProxy = null;

/** A page of Hina's own, to sign in on: no preload, and closed as soon as it heads for our redirect address. */
function hinaSignInWindow(url, redirectUri) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({ width: 520, height: fitHeight(720), title: "Sign in with Hina", autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false } });
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
      if (!win.isDestroyed()) win.destroy();
    };
    const watch = (event, target) => {
      if (!String(target).startsWith(redirectUri)) return;
      event.preventDefault?.();
      done(target);
    };
    win.webContents.on("will-redirect", watch);
    win.webContents.on("will-navigate", watch);
    // Closed because RoninArc is quitting is not an answer: undefined, so it is asked again next time.
    win.on("closed", () => done(quitting ? undefined : null));
    win.loadURL(url).catch(() => {});
  });
}

// ── Started by Hina: `RoninArc.exe --hina-launch=<gameId>` ────────────────
// Hina learns where this program is from apps/roninarc.json (registerHina below) and starts it with that one argument. The
// game is then started the ordinary way, by RoninArc's own screen: its saved path, the checks on it, the question about an
// unfamiliar program and play tracking all run as when the Launch button is pressed. Hina does not hear back.
let hinaWindow = null;
let hinaScreenReady = false; // the screen has asked for a waiting launch since it last loaded
let pendingHinaLaunch = null; // asked for, not yet handed to the screen
let wantedHinaLaunch = null; // asked for before start-up had decided between Hina and the local library
let startupDecided = false;

function deliverHinaLaunch() {
  if (!pendingHinaLaunch) return;
  if (!hinaScreenReady || !hinaWindow || hinaWindow.isDestroyed()) {
    debugLog("hina launch: waiting for the screen to ask");
    return;
  }
  const id = pendingHinaLaunch;
  debugLog("hina launch: handed to the screen");
  pendingHinaLaunch = null;
  hinaWindow.webContents.send("hina-launch", id);
}

/** `id` comes from `hinaLaunch.launchIdFromArgs`: null (nothing, or not a plain id) is ignored. */
function requestHinaLaunch(id) {
  if (!id) return;
  if (!startupDecided) {
    wantedHinaLaunch = id;
    return;
  }
  if (!hinaWindow) {
    debugLog("hina launch: not using Hina, nothing started");
    dialog
      .showMessageBox({
        type: "info",
        title: "RoninArc",
        message: "RoninArc isn't using Hina right now, so it can't start that game for Hina.",
        detail: "Start the game from RoninArc itself, or sign in with Hina so your library is kept there.",
        buttons: ["OK"],
      })
      .catch(() => {});
    return;
  }
  pendingHinaLaunch = id;
  if (hinaWindow.isMinimized()) hinaWindow.restore();
  hinaWindow.focus();
  deliverHinaLaunch();
}

/** The start-up has chosen: a launch asked for while it ran is handled now. */
function startupIsDecided() {
  startupDecided = true;
  const id = wantedHinaLaunch;
  wantedHinaLaunch = null;
  requestHinaLaunch(id);
}

/** Tells the installed Hina where this program is, at every start. Never in a development build. */
function registerWithHina() {
  if (isDev) return;
  hinaLaunch.registerApp("roninarc", process.execPath).catch((err) => debugLog("hina: could not register:", err.message || String(err)));
}

/** The one question about moving the library into Hina, and the command that does it. */
async function offerHinaMove(win, move) {
  if (move === "ask") {
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      title: "Move your library into Hina?",
      message: "Hina is installed on this PC. Move your RoninArc library into it?",
      detail: "In Hina, RoninArc can't launch or find games on this PC yet, and the phone app stops following your library. Your library here is kept.",
      buttons: ["Keep it here", "Move to Hina"],
      defaultId: 0,
      cancelId: 0,
    });
    hinaMode.setChoice(response === 1 ? "moving" : "local");
    if (response !== 1) return;
  }
  hinaMode.writeSource(postgresServer.url());
  if (move !== "ask") return;
  const command = hinaMode.importCommand(await hinaMode.signedInEmail(win.webContents));
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    title: "Move your library into Hina",
    message: "Leave RoninArc open, stop Hina, then run this in a terminal:",
    detail: `hina stop\n${command}\n\nIt asks before writing anything. Open RoninArc again afterwards.`,
    buttons: ["Copy the command", "Close"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) clipboard.writeText(command);
}

// ── IPC: every handler checks who is asking first ────────────────────────
// A page that isn't the app's own (navigated away, an iframe, another window) gets an error and
// nothing happens. Each handler then checks its own arguments (services/ipcGuards.js).
function handleTrusted(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!ipcGuards.isTrustedSender(event, trustedPages())) {
      debugLog(`ipc: refused ${channel} from`, event?.senderFrame?.url ?? "(unknown sender)");
      throw new Error("RoninArc refused this request: it didn't come from the app's own window.");
    }
    return handler(event, ...args);
  });
}

// ── Version and updates (the update pop-up in the UI) ──────────────────────────
let updates = null;

// Log out and sign in again, on Hina. "Log out" ends this app's sign-in only; the Hina sign-in page then opens, and closing it
// leaves the app on Hina, signed out (the window shows that), never on the local library.
let signingInToHina = null;
function signInToHinaAgain() {
  signingInToHina ??= (async () => {
    if (!hinaScreen || !hinaMode) throw new Error("RoninArc isn't using Hina.");
    if (!(await hinaMode.signInAgain())) return false;
    await handKeysToHina();
    if (hinaWindow && !hinaWindow.isDestroyed()) hinaWindow.webContents.reload();
    return true;
  })().finally(() => {
    signingInToHina = null;
  });
  return signingInToHina;
}
handleTrusted("hina:log-out", async () => {
  if (!hinaScreen || !hinaMode) throw new Error("RoninArc isn't using Hina.");
  await hinaMode.logOut();
  return { signedIn: await signInToHinaAgain() };
});
handleTrusted("hina:sign-in", async () => ({ signedIn: await signInToHinaAgain() }));
handleTrusted("hina:signed-out", () => !!hinaMode && hinaMode.isSignedOut());

// The screen asks for a launch that Hina requested before it was ready; from then on one is pushed to it as it arrives.
handleTrusted("hina:take-launch", () => {
  hinaScreenReady = true;
  const id = pendingHinaLaunch;
  pendingHinaLaunch = null;
  return id;
});

handleTrusted("app:info", async () => ({ version: app.getVersion(), packaged: app.isPackaged }));
handleTrusted("updates:status", async () => (updates ? updates.status() : { state: "disabled", current: app.getVersion() }));
handleTrusted("updates:check", async () => (updates ? updates.check() : { state: "disabled", current: app.getVersion() }));
// The window reports its own crashes (UI errors) through here; it can't reach Sentry itself.
handleTrusted("crash:report", async (_event, payload) => {
  if (!payload || typeof payload !== "object") return false;
  return reportCrash({ message: String(payload.message ?? "UI error").slice(0, 1000), error: payload.stack ? { name: "Error", message: String(payload.message ?? ""), stack: String(payload.stack).slice(0, 8000) } : undefined, where: "renderer", extra: payload.context });
});
handleTrusted("updates:install", async () => (updates ? updates.install() : false));

handleTrusted("select-exe-path", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: "Select game executable",
    properties: ["openFile"],
    filters: [{ name: "Executable", extensions: ["exe"] }],
  });

  if (canceled || !filePaths || filePaths.length === 0) {
    return null;
  }

  const picked = filePaths[0];
  const reason = await whyNotAGame(picked);
  if (reason) {
    await dialog.showMessageBox({ type: "warning", title: "Can't use that file", message: reason, detail: picked, buttons: ["OK"] });
    return null;
  }
  approvals().add(picked); // chosen by hand, in this dialog
  return picked;
});

// Pick the game's folder instead: the program is found, or the likeliest ones are offered.
handleTrusted("select-game-folder", async (_event, title) => {
  const { canceled, filePaths } = await dialog.showOpenDialog({ title: "Pick the game's folder", properties: ["openDirectory"] });
  if (canceled || !filePaths[0]) return null;
  const found = findGameExe(filePaths[0], typeof title === "string" ? title.slice(0, 200) : "", { ownDirs: ownDirs() });
  // From a folder the user just picked by hand, so these aren't asked about again.
  for (const file of found.others) approvals().add(file);
  return found;
});

// ── Find games on this PC ───────────────────────────────────────────────────────
// The folders to look through are only ever ones the user picked in a native dialog; the page can't name one.
const scanFoldersFile = () => path.join(app.getPath("userData"), "pc-scan-folders.json");
function readScanFolders() {
  try {
    const list = JSON.parse(fs.readFileSync(scanFoldersFile(), "utf8"));
    return Array.isArray(list) ? list.filter((f) => typeof f === "string") : [];
  } catch {
    return [];
  }
}
const writeScanFolders = (list) => {
  fs.writeFileSync(scanFoldersFile(), JSON.stringify(list));
  return list;
};

handleTrusted("pc-scan-folders", () => readScanFolders());

handleTrusted("pc-scan-add-folder", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({ title: "Pick a folder where you keep games", properties: ["openDirectory"] });
  if (canceled || !filePaths[0]) return null;
  const list = readScanFolders();
  return list.includes(filePaths[0]) ? list : writeScanFolders([...list, filePaths[0]]);
});

handleTrusted("pc-scan-remove-folder", (_event, folder) => writeScanFolders(readScanFolders().filter((f) => f !== folder)));

handleTrusted("pc-scan-run", async () =>
  pcScan.scanPc({
    gameFolders: readScanFolders().filter((f) => fs.existsSync(f)),
    ownDirs: ownDirs(),
  }),
);

const ownDirs = () => [app.getPath("userData"), ...(app.isPackaged ? [path.dirname(process.execPath)] : [])];

let approvalStore;
const approvals = () => (approvalStore ??= launchPolicy.createApprovals(path.join(app.getPath("userData"), "approved-games.json")));

/** Why a file can't be run as a game, or null. */
async function whyNotAGame(file) {
  return launchPolicy.blockedReason(file, { ownDirs: ownDirs(), details: await launchPolicy.readDetails(file) });
}

/** A program RoninArc hasn't seen chosen on this PC (an older or synced path) is confirmed once. */
async function confirmUnfamiliar(file) {
  if (launchPolicy.inStoreLibrary(file) || approvals().has(file)) return true;
  const { response } = await dialog.showMessageBox(BrowserWindow.getAllWindows()[0], {
    type: "question",
    title: "Run this program?",
    message: "RoninArc hasn't run this program on this PC before. Run it only if it is your game.",
    detail: file,
    buttons: ["Cancel", "Run it"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return false;
  approvals().add(file);
  return true;
}
/** A window height that still fits the screen. */
const fitHeight = (wanted) => Math.min(wanted, require("electron").screen.getPrimaryDisplay().workAreaSize.height);

function getProcessList() {
  return new Promise((resolve) => {
    exec("tasklist /fo csv /nh", (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }

      const processes = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const parts = line.replaceAll('"', "").split(",");
          return parts[0]?.toLowerCase();
        });

      resolve(processes);
    });
  });
}

handleTrusted("open-game-page", (_event, game) => {
  const request = ipcGuards.validateGamePageRequest(game);
  if (!request) {
    debugLog("open-game-page: refused a malformed request");
    return false;
  }
  return openGamePage(request, getProcessList);
});

/** Starts an .exe directly, with no shell. Resolves the child, or null if Windows wouldn't start it that way. */
function spawnDirect(file, cwd) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, [], { cwd, detached: true, stdio: "ignore" });
    } catch {
      resolve(null);
      return;
    }
    child.once("error", (err) => {
      debugLog("[launch-game] direct start failed:", err.code || err.message);
      resolve(null);
    });
    child.once("spawn", () => {
      child.unref();
      resolve(child);
    });
  });
}

/** Through `cmd /c start`, which lets Windows ask for administrator rights or open a shortcut. Only for paths checked by ipcGuards. */
function startThroughShell(file, cwd) {
  return spawn("cmd.exe", ["/c", "start", '""', `"${file}"`], {
    cwd,
    windowsVerbatimArguments: true,
    detached: true,
  });
}

// The Launch button checks the saved path first, so a moved game gets a clear dialog instead of a silent failure.
handleTrusted("path:exists", async (_event, p) => {
  if (typeof p !== "string" || p.length === 0 || p.length > 1000) return false;
  const target = ipcGuards.validateLaunchTarget(p);
  if (!target.ok) return false;
  return target.kind === "uri" ? true : fs.existsSync(p);
});

handleTrusted("launch-game", async (_event, gameId, exePath) => {
  try {
    if (!ipcGuards.validateGameId(gameId)) {
      debugLog("[launch-game] refused: bad game id");
      return false;
    }
    const target = ipcGuards.validateLaunchTarget(exePath);
    if (!target.ok) {
      debugLog("[launch-game] refused:", target.reason, "-", String(exePath).slice(0, 200));
      return false;
    }
    console.log("[launch-game] Requested exePath:", exePath);

    if (target.kind !== "uri" && !fs.existsSync(exePath)) {
      debugLog("[launch-game] file not found:", String(exePath).slice(0, 200));
      return false;
    }

    if (target.kind !== "uri") {
      const reason = await whyNotAGame(exePath);
      if (reason) {
        debugLog("[launch-game] refused:", reason, "-", String(exePath).slice(0, 200));
        return "refused";
      }
      if (!(await confirmUnfamiliar(exePath))) return "cancelled";
    }

    const before = await gameTracker.listProcesses();
    let pid;

    if (target.kind === "uri") {
      // A Steam or Epic launcher link: handed to the system, never through a shell.
      await shell.openExternal(exePath);
    } else {
      const exeDir = path.dirname(exePath);
      console.log("[launch-game] Using cwd:", exeDir, "exe:", path.basename(exePath));
      let child = null;
      if (target.kind === "exe") child = await spawnDirect(exePath, exeDir);
      // Shortcuts need the shell; so do games that ask Windows for administrator rights.
      if (!child && target.shellSafe) child = startThroughShell(exePath, exeDir);
      if (!child) return false;
      pid = child.pid;
    }

    const tracking = gameTracker.createTracking(exePath, before);
    sessionWatch().start(gameId, tracking);
    debugLog(`[game-tracker] launched ${gameId} pid=${pid ?? "(link)"} watching ${tracking.gameDir || "(store game folder, found once it starts)"}`);

    return true;
  } catch (err) {
    console.error("[launch-game] top-level error:", err);

    return false;
  }
});

// The two texts of the library move (the first start of 3.0.0 on a PC that has an old MongoDB library).
const IMPORT_SPLASH_TEXT = "Moving your library to the new database…";
// (No "reinstall 2.3.0" advice: every 2.x build force-updates to the newest release, so a downgrade cannot hold.)
const IMPORT_FAILED_TEXT =
  "RoninArc couldn't move your library to the new database. Nothing was changed, and your library is still safe on this PC. A problem report was sent automatically (if you're offline, it goes the next time you're online), and a fix will come in an update.";

/** Ends the import-time mongod and deletes its copy of the old folder (the old folder itself is never touched). */
async function endImportMongo(userData) {
  const child = mongodProcess;
  if (child) {
    mongodStopping = true;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))]);
    mongodProcess = null;
  }
  try {
    mongoImport.removeCopy(userData, { retries: 10, delayMs: 300 });
  } catch (err) {
    debugLog("import: could not remove the temporary copy:", err.message || String(err));
  }
}

app.whenReady().then(async () => {
  // RONINARC_OFFLINE=1 only (services/offline.js): nothing but this PC is reachable, from the window or from this process.
  offline.installNetGuard(debugLog);
  offline.guardSession(session.defaultSession, debugLog);
  if (offline.isOffline()) debugLog("OFFLINE test mode: no connection leaves this PC (no sync, enrollment, updates, enrichment or crash reports)");
  crashReporter = createCrashReporter({ dsn: offline.isOffline() ? undefined : loadSentryDsn(__dirname), userDataDir: app.getPath("userData"), release: `roninarc@${app.getVersion()}`, environment: isDev ? "development" : "desktop", log: debugLog });
  void crashReporter.flushQueue();
  debugLog("app.whenReady: isDev=", isDev, "resourcesPath=", process.resourcesPath, "__dirname=", __dirname);
  let splash = null;
  let hinaPlan = { mode: "standalone" };
  wantedHinaLaunch ??= hinaLaunch.launchIdFromArgs(process.argv);
  registerWithHina();
  if (!isDev) {
    splash = createSplashWindow();
    const userData = app.getPath("userData");
    // An old library (mongodb-data) that has not been moved to Postgres yet.
    const importing = mongoImport.needsImport(userData);
    let importStage = "none"; // none -> copying/starting mongod -> started -> done
    let importPrepFailed = false;
    let prepStage = "copy"; // copy -> mongod-start: where the preparation of the old library stopped
    // An installed Hina serves RoninArc instead of its own server. Not before an old MongoDB library has been moved.
    if (!importing) {
      try {
        hinaMode = createHinaMode({
          userData,
          signInWindow: hinaSignInWindow,
          cipher: { encrypt: (text) => safeStorage.encryptString(text).toString("base64"), decrypt: (text) => safeStorage.decryptString(Buffer.from(text, "base64")) },
          log: debugLog,
          // Hina ended the sign-in (the password was changed there): the window asks the person to sign in again.
          onSignedOut: () => hinaWindow?.webContents.send("hina-signed-out"),
        });
        hinaPlan = await hinaMode.choose({
          hasLibrary: fs.existsSync(path.join(userData, "pgdata")),
          onWaking: () => setSplashMessage(splash, "Starting Hina…"),
        });
      } catch (err) {
        debugLog("hina: check failed:", err.message || String(err));
      }
      if (quitting) return;
      if (hinaPlan.mode === "hina") {
        debugLog("app.whenReady: using the Hina on this PC, no server of our own");
        // RoninArc's own screens, with Hina as the backend: the forwarder sends their requests to the module with the Hina sign-in.
        hinaProxy = createHinaProxy({ baseUrl: hinaPlan.baseUrl, moduleId: "roninarc", token: hinaMode.token, renew: hinaMode.renew, log: debugLog });
        hinaScreen = { backendUrl: (await hinaProxy.start()).url };
        // The screens' first questions (game search, assistant) need the settings, so wait for them, but not for long.
        await Promise.race([handKeysToHina(), new Promise((resolve) => setTimeout(resolve, 5000))]);
        const win = createMainWindow();
        startupIsDecided();
        // Closed only once the next window exists: with none left the app quits.
        win.webContents.once("did-finish-load", () => splash.destroy());
        win.webContents.once("did-fail-load", () => splash.destroy());
        // An update still downloads here, and installs when RoninArc is closed (the pop-up is part of RoninArc's own screens).
        if (!offline.isOffline()) updates = setupUpdates({ app, dir: __dirname, log: debugLog });
        return;
      }
      setSplashMessage(splash, "Starting RoninArc…");
    }
    const failureCapture = mongoImport.createFailureCapture(); // the backend's own words about why the import failed
    try {
      debugLog("app.whenReady: starting postgres...", importing ? "(and the old MongoDB on a copy of mongodb-data, to move the library)" : "");
      if (importing) setSplashMessage(splash, IMPORT_SPLASH_TEXT);
      else mongoImport.removeCopyQuietly(userData, debugLog); // a copy left behind by a quit during an earlier import; housekeeping, never blocks the start
      // The key-proxy enrollment is a network call; it runs while the database starts instead of after.
      const onlineEnvPromise = (offline.isOffline() ? Promise.resolve({}) : keygateBackendEnv()).catch((err) => {
        debugLog("keygate: failed", err && err.message ? err.message : String(err));
        return {};
      });
      // Postgres, and (only when there is a library to move) mongod on a copy of the old folder, start at the same time; wait
      // for both so a failure of one never leaves the other starting in the background while the app quits.
      const oldDatabase = importing
        ? mongoImport.copyOldFolder(userData).then((copyDir) => {
            prepStage = "mongod-start";
            return startEmbeddedMongo(copyDir);
          }).catch((err) => {
            importPrepFailed = true;
            throw err;
          })
        : Promise.resolve();
      const databases = await Promise.allSettled([oldDatabase, startEmbeddedPostgres()]);
      // Closed while starting: nothing failed, there is just nobody to start for. No error dialog, no crash report.
      if (quitting) return;
      const failed = databases.find((outcome) => outcome.status === "rejected");
      if (failed) throw failed.reason;
      debugLog("app.whenReady: databases ready, starting backend...");
      // Never blocks startup: offline, the library still works and enrollment is retried next launch.
      const onlineEnv = await onlineEnvPromise;
      // RoninArc Cloud: this PC's library can sync with the phone app (Settings -> RoninArc Cloud).
      const cloudUrl = loadCloudUrl(__dirname);
      if (cloudUrl && !offline.isOffline()) onlineEnv.CLOUD_API_URL = cloudUrl;
      // The backend reports its own server errors (5xx) to the same Sentry project.
      if (crashReporter.enabled() && !offline.isOffline()) {
        onlineEnv.SENTRY_DSN = loadSentryDsn(__dirname);
        onlineEnv.SENTRY_ENVIRONMENT = "desktop";
        onlineEnv.APP_VERSION = `roninarc@${app.getVersion()}`;
      }
      if (offline.isOffline()) onlineEnv.RONINARC_OFFLINE = "1";
      let importWatch = null;
      if (importing) {
        onlineEnv.MONGO_IMPORT_URI = `mongodb://127.0.0.1:${EMBEDDED_MONGO_PORT}`;
        onlineEnv.MONGO_IMPORT_DB = "RoninArc";
        importWatch = {
          failure: failureCapture,
          onStarted: () => {
            importStage = "started";
            debugLog("import: started");
          },
          onDone: (kind) => {
            importStage = "done";
            debugLog(`import: ${kind === "done" ? "done" : "skipped (the database already holds the library)"}`);
            try {
              mongoImport.markImported(userData, kind === "done" ? "imported" : "already in the database");
            } catch (err) {
              debugLog("import: could not write the flag file (the database still says it is done):", err.message || String(err));
            }
            void endImportMongo(userData);
          },
          onFailed: () => debugLog("import: failed (the backend reported it)"),
        };
      }
      await startBackend(onlineEnv, importWatch);
      debugLog("app.whenReady: backend ready");
    } catch (err) {
      if (quitting || err?.code === "ROINARC_CLOSING") {
        debugLog("app.whenReady: startup cancelled, the app is closing");
        return;
      }
      debugLog("app.whenReady: FAILED", err.message || String(err));
      // The move began (or its preparation failed) and did not finish: the library stays where it was, and so does the old folder.
      const importFailure = importing && importStage !== "done" && (importStage === "started" || importPrepFailed);
      // The report goes out (or, offline, into crash-queue to go at the next launch) BEFORE the dialog and the quit; every send has a hard time limit.
      const stage = importPrepFailed ? prepStage : "import";
      await reportCrash(
        importFailure
          ? mongoImport.importFailureReport({ error: err, importError: failureCapture.text(), stage, version: app.getVersion() })
          : startupFailureReport({ error: err, version: app.getVersion() }),
      );
      await settleReports();
      console.error("[startup] Failed to start embedded backend/database:", err);
      splash.destroy();
      if (importFailure) {
        dialog.showErrorBox("RoninArc", IMPORT_FAILED_TEXT);
      } else {
        dialog.showErrorBox("RoninArc failed to start", startupFailureText(err, DEBUG_LOG_PATH));
      }
      app.quit();
      return;
    }
  }

  const mainWindow = createMainWindow();
  startupIsDecided();
  if (splash) mainWindow.webContents.once("did-finish-load", () => splash.destroy());
  if (hinaPlan.notice) {
    mainWindow.on("page-title-updated", (event) => event.preventDefault());
    mainWindow.setTitle(`RoninArc (${hinaPlan.notice})`);
  }
  if (hinaPlan.move) {
    mainWindow.webContents.once("did-finish-load", () => void offerHinaMove(mainWindow, hinaPlan.move).catch((err) => debugLog("hina: move offer failed:", err.message)));
  }

  // (Not in RONINARC_OFFLINE test runs: the update check talks to GitHub. `updates` stays null and the pop-up reads "disabled".)
  if (!offline.isOffline()) updates = setupUpdates({ app, dir: __dirname, log: debugLog });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  quitting = true; // closing the splash while the database is still starting is a quit, not a failed start
  stopChildProcesses();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  quitting = true;
  stopChildProcesses();
});

// Last chance on every quit path (all of them are idempotent): the database server must never be left to a hard kill.
app.on("will-quit", () => {
  quitting = true;
  hinaProxy?.close().catch(() => {});
  hinaMode?.clearSource();
  stopChildProcesses();
});

// The launched games whose play session is still to be ended, kept on disk (see services/sessionWatch.js).
let watch;
const sessionWatch = () => (watch ??= createSessionWatch({ file: path.join(app.getPath("userData"), "watched-games.json"), log: debugLog }));

const sendGameExited = ({ gameId, endedAt }) => BrowserWindow.getAllWindows()[0]?.webContents.send("game-exited", gameId, endedAt);

handleTrusted("sessions:status", () => sessionWatch().status());
handleTrusted("sessions:saved", (_event, gameId, endedAt) => {
  if (ipcGuards.validateGameId(gameId) && typeof endedAt === "string") sessionWatch().saved(gameId, endedAt);
});
// "Is this game really still running?", asked before it is started again: the watch keeps a closed game as running for a few checks
// (and after a restart, until the first ones), which must not stop a new start. Looks at the programs now; a game that is gone has its
// session ended at once (sent like any other end). Answers true while it is running.
handleTrusted("sessions:check-running", async (_event, gameId) => {
  if (!ipcGuards.validateGameId(gameId) || !sessionWatch().has(gameId)) return false;
  const end = sessionWatch().releaseIfGone(gameId, await gameTracker.listProcesses());
  if (end) sendGameExited(end);
  return sessionWatch().status().running.includes(gameId);
});
handleTrusted("sessions:finish", (_event, gameId) => {
  const end = ipcGuards.validateGameId(gameId) ? sessionWatch().finish(gameId) : null;
  if (end) sendGameExited(end);
  return Boolean(end);
});

// Every 5s while there is a session to end: is the game still running, and was its end saved?
let trackerBusy = false;
setInterval(async () => {
  if (!app.isReady() || trackerBusy || sessionWatch().size === 0) return;
  trackerBusy = true;
  try {
    const processes = sessionWatch().needsProcessList() ? await gameTracker.listProcesses() : null;
    sessionWatch().check(processes).forEach(sendGameExited);
  } finally {
    trackerBusy = false;
  }
}, 5000);

handleTrusted("epic:scan", async () => {
  return scanEpicGames();
});
handleTrusted("steam:scan", async () => {
  return scanSteamGames();
});
// Steam's Web API leaves out free games, demos and playtests that were never bought. The store
// lists every app the signed-in account owns, so read that with the cookies the Steam sign-in
// window left behind. Returns [] when the store session isn't signed in (the backend then keeps
// the last list it was given).
const STEAM_LICENSES_URL = "https://store.steampowered.com/account/licenses/";
let steamStoreSignInDeclined = false;

function steamNameKey(name) {
  return String(name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

// Licenses whose Steam name differs from the game's current store name.
const STEAM_LICENSE_ALIASES = [
  [/^splitgate 2$/i, { term: "Splitgate: Arena Reloaded" }],
  [/^사화/, { term: "SaHwa" }],
  [/^counter-strike: global offensive/i, { id: 730 }],
];

// "Remove Game - Standard Edition" / "Game Limited Free Promotional Package - Sep 2026" -> "Game"
function cleanLicenseName(name) {
  return String(name)
    .replace(/^Remove\s+/, "")
    .replace(/\s*[-–:]?\s*(Limited )?Free Promotional Package.*$/i, "")
    .replace(/\s*[-–:]?\s*(Free|Standard|Deluxe|Ultimate|Gold|Premium|Complete|Definitive|Digital|Anniversary|GOTY|Collector'?s)( Deluxe)?( Edition)?$/i, "")
    .trim();
}

async function steamSearchApps(term) {
  const response = await net.fetch(
    `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=english&cc=us`,
  );
  if (!response.ok) return [];
  return ((await response.json())?.items ?? []).filter((item) => item.type === "app" && Number.isInteger(item.id));
}

async function steamAppIdForName(name) {
  const clean = cleanLicenseName(name);
  if (clean.length < 2) return null;
  const alias = STEAM_LICENSE_ALIASES.find(([pattern]) => pattern.test(clean))?.[1];
  if (alias?.id) return alias.id;
  const term = alias?.term ?? clean;
  const key = steamNameKey(term);
  const pick = (items) =>
    items.find((item) => steamNameKey(item.name) === key) ??
    (key.length >= 5 ? items.find((item) => steamNameKey(item.name).startsWith(key)) : undefined);
  let hit = pick(await steamSearchApps(term));
  if (!hit && clean.includes(" - ")) {
    // "Game - Prologue": the store lists it under the full name; search by the first part.
    const fullKey = steamNameKey(clean);
    hit = (await steamSearchApps(clean.split(" - ")[0])).find((item) => steamNameKey(item.name) === fullKey);
  }
  return hit ? hit.id : null;
}

async function steamAppIdsForNames(names) {
  const ids = new Set();
  const missed = [];
  const mapped = [];
  for (const name of names) {
    try {
      const id = await steamAppIdForName(name);
      mapped.push(`${name} => ${id ?? "none"}`);
      if (id) ids.add(id);
      else missed.push(name);
    } catch {
      missed.push(name);
    }
  }
  debugLog("steam:owned-apps: mapping:", mapped.join(" || "));
  debugLog(`steam:owned-apps: ${names.length} licenses -> ${ids.size} app ids; not matched: ${missed.join(" | ")}`);
  return [...ids];
}

// Steam's Web API leaves out free games, demos and playtests that were never bought, and its store
// "owned apps" list is now empty. The account's licenses page still lists everything, but only when
// signed in on the store (the OpenID sign-in covers steamcommunity.com only). Load it in a hidden
// window; if Steam asks for a login, show that window so the user can sign in once.
function readSteamLicenseNames() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (names) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.close();
      resolve(names);
    };
    const win = new BrowserWindow({
      width: 560,
      height: fitHeight(720),
      title: "Steam store — Sign in to import all your games",
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    win.setParentWindow(BrowserWindow.getAllWindows()[0] ?? null);
    const timer = setTimeout(() => finish([]), 5 * 60 * 1000);
    const inspect = async () => {
      if (settled || win.isDestroyed()) return;
      const url = win.webContents.getURL();
      if (url.startsWith(STEAM_LICENSES_URL)) {
        try {
          const names = await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.account_table tr')).map((tr) => { const c = tr.querySelectorAll('td'); return c.length >= 2 ? c[1].innerText.trim() : ''; }).filter(Boolean)`,
          );
          debugLog(`steam:owned-apps: licenses page lists ${names.length} items`);
          finish(Array.isArray(names) ? names : []);
        } catch (error) {
          debugLog("steam:owned-apps: reading licenses failed:", error?.message ?? error);
          finish([]);
        }
      } else if (url.startsWith("https://store.steampowered.com/login") && !win.isVisible()) {
        win.show();
      }
    };
    win.webContents.on("did-finish-load", () => void inspect());
    win.webContents.on("did-navigate", () => void inspect());
    win.on("closed", () => {
      if (!settled) steamStoreSignInDeclined = true;
      finish([]);
    });
    win.loadURL(STEAM_LICENSES_URL);
  });
}

handleTrusted("steam:owned-apps", async () => {
  try {
    if (steamStoreSignInDeclined) return [];
    const names = await readSteamLicenseNames();
    return names.length > 0 ? await steamAppIdsForNames(names) : [];
  } catch (error) {
    debugLog("steam:owned-apps: failed:", error?.message ?? error);
    return [];
  }
});

// ── Epic OAuth: BrowserWindow-based code extraction ──────────────────────
//
// Epic's OAuth flow:
//   1. User visits login URL.
//   2. After successful login, Epic redirects to:
//        https://www.epicgames.com/id/api/redirect?clientId=...&responseType=code
//      This page returns a JSON document of the form:
//        { "redirectUrl": "...", "authorizationCode": "abc123..." }
//      The code may be in the URL as a query param OR only in the JSON body.
//
// Extraction strategy (in priority order):
//   Layer 1 – URL query param ("code" or "authorizationCode") from any navigation/redirect event.
//   Layer 2 – JSON body scrape via executeJavaScript once the page finishes loading.
//   Layer 3 – 10-minute hard timeout → return null (treated as cancellation by renderer).

handleTrusted("epic:login", async (_event, loginUrl) => {
  const allowed = ipcGuards.validateLoginUrl("epic", loginUrl);
  if (!allowed.ok) {
    debugLog("epic:login: refused:", allowed.reason);
    return `ERROR:This sign-in page isn't allowed (${allowed.reason}).`;
  }
  return new Promise((resolve) => {
    const TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

    // ── Helper: extract code from a URL string ─────────────────────────
    function extractCodeFromUrl(urlString) {
      try {
        const u      = new URL(urlString);
        const code   = u.searchParams.get("authorizationCode") || u.searchParams.get("code");
        const sid    = u.searchParams.get("sid"); // Epic sometimes uses "sid" as the code
        return code || sid || null;
      } catch {
        return null;
      }
    }

    // ── Helper: is this URL Epic's redirect endpoint? ──────────────────
    function isRedirectPage(urlString) {
      try {
        const u = new URL(urlString);
        return (
          u.hostname === "www.epicgames.com" &&
          u.pathname.startsWith("/id/api/redirect")
        );
      } catch {
        return false;
      }
    }

    let settled = false;

    function settle(result) {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimeout);
      if (authWindow && !authWindow.isDestroyed()) {
        authWindow.close();
      }
      resolve(result);
    }

    // ── Hard timeout ───────────────────────────────────────────────────
    const hardTimeout = setTimeout(() => {
      settle(null); // null → renderer treats as cancellation
    }, TIMEOUT_MS);

    // ── Child BrowserWindow ────────────────────────────────────────────
    const authWindow = new BrowserWindow({
      width:  560,
      height: fitHeight(700),
      title:  "Epic Games — Sign In",
      show:   true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration:  false,
        // Do NOT attach a preload — this is an external OAuth window.
      },
    });

    // Prevent the auth window from being embedded in the main window
    authWindow.setParentWindow(BrowserWindow.getAllWindows()[0] ?? null);

    authWindow.loadURL(loginUrl);

    // ── Layer 1: URL param extraction on any navigation/redirect event ─
    function handleNavigation(url) {
      if (!url || settled) return;

      // Code in the URL of the redirect endpoint
      if (isRedirectPage(url)) {
        const code = extractCodeFromUrl(url);
        if (code) {
          settle(code);
          return;
        }
        // URL is the redirect page but code is not in URL params —
        // fall through to Layer 2 (body scrape) triggered by did-navigate.
      }
    }

    authWindow.webContents.on("will-navigate", (_e, url) => handleNavigation(url));
    authWindow.webContents.on("will-redirect", (_e, url) => handleNavigation(url));
    authWindow.webContents.on("did-navigate",  (_e, url) => {
      handleNavigation(url);

      // ── Layer 2: JSON body scrape ─────────────────────────────────
      // Triggered whenever the page finishes navigation. If we are on
      // the redirect page and Layer 1 didn't fire, scrape the body.
      if (!settled && isRedirectPage(url)) {
        authWindow.webContents
          .executeJavaScript(
            `(function() {
              try {
                var body = document.body && document.body.innerText;
                if (!body) return null;
                var parsed = JSON.parse(body.trim());
                return parsed.authorizationCode || parsed.code || parsed.sid || null;
              } catch(e) { return null; }
            })()`
          )
          .then((code) => {
            if (code && typeof code === "string" && code.length >= 20) {
              settle(code);
            }
          })
          .catch(() => {/* scrape failed, keep waiting */});
      }
    });

    // did-finish-load is an additional scrape trigger (handles SPA-style navigation)
    authWindow.webContents.on("did-finish-load", () => {
      if (settled) return;
      const url = authWindow.webContents.getURL();
      if (isRedirectPage(url)) {
        authWindow.webContents
          .executeJavaScript(
            `(function() {
              try {
                var body = document.body && document.body.innerText;
                if (!body) return null;
                var parsed = JSON.parse(body.trim());
                return parsed.authorizationCode || parsed.code || parsed.sid || null;
              } catch(e) { return null; }
            })()`
          )
          .then((code) => {
            if (code && typeof code === "string" && code.length >= 20) {
              settle(code);
            }
          })
          .catch(() => {});
      }
    });

    // ── User closed the window manually ───────────────────────────────
    authWindow.on("closed", () => {
      settle(null); // null → renderer treats as cancellation
    });
  });
});

// ── Steam OpenID: BrowserWindow-based redirect capture ───────────────────
//
// Steam's "Sign in through Steam" flow:
//   1. User visits the OpenID login URL (steamProvider.getLoginUrl()).
//   2. After successful login, Steam redirects to OUR OWN backend relay
//      route (http://localhost:<port>/provider/steam/oauth/return) with the
//      full signed OpenID response in the query string.
// Unlike Epic's redirect target, we control this URL, so a single
// interception layer (URL query params) is enough -- no JSON body scrape
// needed. Verification of the captured params happens server-side, inside
// the authenticated /connect call (see steamOpenIdService.verifyAssertion).

handleTrusted("steam:login", async (_event, loginUrl) => {
  const allowed = ipcGuards.validateLoginUrl("steam", loginUrl);
  if (!allowed.ok) {
    debugLog("steam:login: refused:", allowed.reason);
    return `ERROR:This sign-in page isn't allowed (${allowed.reason}).`;
  }
  return new Promise((resolve) => {
    const TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

    function isReturnPage(urlString) {
      try {
        const u = new URL(urlString);
        return (
          (u.hostname === "localhost" || u.hostname === "127.0.0.1") &&
          u.pathname === "/provider/steam/oauth/return"
        );
      } catch {
        return false;
      }
    }

    let settled = false;

    function settle(result) {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimeout);
      if (authWindow && !authWindow.isDestroyed()) {
        authWindow.close();
      }
      resolve(result);
    }

    const hardTimeout = setTimeout(() => {
      settle(null); // null → renderer treats as cancellation
    }, TIMEOUT_MS);

    const authWindow = new BrowserWindow({
      width: 560,
      height: 700,
      title: "Steam — Sign In",
      show: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        // Do NOT attach a preload — this is an external OpenID window.
      },
    });

    authWindow.setParentWindow(BrowserWindow.getAllWindows()[0] ?? null);

    authWindow.loadURL(loginUrl);

    function handleNavigation(url) {
      if (!url || settled) return;
      if (isReturnPage(url)) {
        // Preserve the query string exactly as Steam sent it (no
        // re-encoding) since it's part of a signature the backend verifies.
        const queryIndex = url.indexOf("?");
        const params = queryIndex >= 0 ? url.slice(queryIndex + 1) : null;
        if (params) {
          settle(params);
        }
      }
    }

    authWindow.webContents.on("will-navigate", (_e, url) => handleNavigation(url));
    authWindow.webContents.on("will-redirect", (_e, url) => handleNavigation(url));
    authWindow.webContents.on("did-navigate", (_e, url) => handleNavigation(url));

    authWindow.on("closed", () => {
      settle(null);
    });
  });
});

