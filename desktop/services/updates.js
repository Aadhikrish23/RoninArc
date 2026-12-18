// desktop/services/updates.js
//
// Automatic updates, so a fix reaches friends without sending a new installer.
//
//   release.json (next to main.js, written at build time, never committed), either:
//     { "github": { "owner": "Aadhikrish23", "repo": "RoninArc" } }   GitHub releases (1.0.2 on)
//     { "updateUrl": "https://<where the release files are hosted>/" }  any static host
//
// Each release has latest.yml, RoninArc-Setup-<version>.exe and its .blockmap (see
// docs/beta/RELEASING.md). With GitHub releases, an update downloads only the parts of the
// installer that changed: electron-updater finds the installed version's blockmap in that
// version's own release (download/v<old>/RoninArc-Setup-<old>.exe.blockmap) and compares it with
// the installer copy NSIS keeps in %LOCALAPPDATA%\desktop-updater. A generic "latest/download"
// URL can't do that, because only the newest release's files are reachable there.
// The app checks right after launch, every half hour, and when its window comes to the front. A newer version downloads in the
// background and is REQUIRED: the window shows an update pop-up that can't be dismissed (see
// UpdateGate in the frontend) and the person restarts into it. Offline or a failed check never
// blocks anyone; only a version that exists and hasn't been installed does.

const fs = require("node:fs");
const path = require("node:path");

const FIRST_CHECK_MS = 2_000;
// A required update must reach an app that stays open for days, so it looks every half hour, and again when the window
// comes back to the front (at most every 5 minutes: GitHub limits anonymous requests).
const CHECK_EVERY_MS = 30 * 60 * 1000;
const FOCUS_CHECK_MIN_GAP_MS = 5 * 60 * 1000;

function readRelease(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "release.json"), "utf8"));
  } catch {
    return {};
  }
}

const isUrl = (v) => typeof v === "string" && /^https?:\/\//.test(v);

const isName = (v) => typeof v === "string" && /^[A-Za-z0-9_.-]+$/.test(v);

/** Where updates come from: a GitHub repository's releases, or a generic URL. */
function loadReleaseConfig(dir) {
  const config = readRelease(dir);
  const gh = config.github;
  if (gh && isName(gh.owner) && isName(gh.repo)) return { github: { owner: gh.owner, repo: gh.repo } };
  return isUrl(config.updateUrl) ? { updateUrl: config.updateUrl } : undefined;
}

/** electron-updater's feed for a release config. */
function feedFor(config) {
  return config.github
    ? { provider: "github", owner: config.github.owner, repo: config.github.repo }
    : { provider: "generic", url: config.updateUrl };
}

/** Where automatic crash reports go (release.json "sentryDsn" or SENTRY_DSN); undefined = off. */
function loadSentryDsn(dir) {
  const config = readRelease(dir);
  const dsn = isUrl(config.sentryDsn) ? config.sentryDsn : process.env.SENTRY_DSN;
  return isUrl(dsn) ? dsn : undefined;
}

/** RoninArc Cloud's address (release.json "cloudUrl"): where this PC's library syncs. */
function loadCloudUrl(dir) {
  const config = readRelease(dir);
  return isUrl(config.cloudUrl) ? config.cloudUrl.replace(/\/+$/, "") : undefined;
}

/**
 * Starts update checks for a packaged build with a release.json. Returns `status()` and
 * `check()` for Settings; both report "disabled" when updates aren't set up.
 */
function setupUpdates({ app, dir, log = () => {}, updaterImpl }) {
  const config = loadReleaseConfig(dir);
  if (!app.isPackaged || !config) {
    log("updates: off", !app.isPackaged ? "(not packaged)" : "(no release.json in this build)");
    const off = async () => ({ state: "disabled", current: app.getVersion() });
    return { status: off, check: off, install: () => false };
  }

  const updater = updaterImpl ?? require("electron-updater").autoUpdater;
  updater.setFeedURL(feedFor(config));
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.logger = { info: (m) => log("updates:", m), warn: (m) => log("updates: warn", m), error: (m) => log("updates: error", m), debug: () => {} };

  let state = { state: "idle", current: app.getVersion() };
  const set = (next) => {
    // Once a newer version is known it stays required until the app restarts into it.
    const required = next.required ?? (state.required === true && next.state !== "up-to-date" && next.state !== "idle");
    state = { ...next, required, current: app.getVersion() };
    log("updates: state", JSON.stringify(state));
  };

  updater.on("checking-for-update", () => set({ state: "checking" }));
  updater.on("update-not-available", () => set({ state: "up-to-date" }));
  updater.on("update-available", (info) => set({ state: "downloading", version: info?.version, required: true }));
  updater.on("download-progress", (p) => set({ state: "downloading", version: state.version, percent: Math.round(p?.percent ?? 0) }));
  updater.on("error", (err) => set({ state: "error", message: err?.message ? String(err.message).slice(0, 200) : "Update check failed." }));
  // The pop-up offers "Restart and update"; quitting any other way installs it too (autoInstallOnAppQuit).
  updater.on("update-downloaded", (info) => set({ state: "ready", version: info?.version, required: true }));

  const check = async () => {
    if (state.state === "downloading" || state.state === "ready") return state;
    try {
      // A failed download is retried from the pop-up: checking again starts it over.
      await updater.checkForUpdates();
    } catch (err) {
      set({ state: "error", message: err?.message ? String(err.message).slice(0, 200) : "Update check failed." });
    }
    return state;
  };

  let lastCheckAt = 0;
  const timed = async () => {
    lastCheckAt = Date.now();
    return check();
  };
  setTimeout(timed, FIRST_CHECK_MS);
  setInterval(timed, CHECK_EVERY_MS);
  app.on?.("browser-window-focus", () => {
    if (Date.now() - lastCheckAt >= FOCUS_CHECK_MIN_GAP_MS) void timed();
  });
  /** Restart into the downloaded update (the pop-up's button). */
  const install = () => {
    if (state.state !== "ready") return false;
    updater.quitAndInstall();
    return true;
  };

  return { status: async () => state, check, install };
}

module.exports = { setupUpdates, loadReleaseConfig, loadCloudUrl, loadSentryDsn, feedFor };
