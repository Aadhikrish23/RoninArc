// desktop/preload.js
const { contextBridge, ipcRenderer } = require("electron");

console.log("🔌 preload.js loaded in", process.type); // debug log

// main.js passes --roninarc-backend-port=N only when RONINARC_BACKEND_PORT overrides the default 5000.
const backendPortArg = process.argv.find((arg) => arg.startsWith("--roninarc-backend-port="));
const backendPort = backendPortArg ? Number(backendPortArg.split("=")[1]) : undefined;
// On Hina, main.js gives this window the address of its forwarder (it holds a secret) and says the screens run on Hina.
const hinaUrlArg = process.argv.find((arg) => arg.startsWith("--roninarc-backend-url="));
const hinaUrl = hinaUrlArg ? hinaUrlArg.slice("--roninarc-backend-url=".length) : undefined;
const hinaScreen = process.argv.includes("--roninarc-hina-screen");

contextBridge.exposeInMainWorld("electronAPI", {
  /** Set only when the backend is not on the default port (test copies running beside the installed app). */
  backendUrl: hinaUrl || (Number.isInteger(backendPort) ? `http://localhost:${backendPort}` : undefined),
  /** True when this window's library is Hina's (the screens then have no sign-in or sync of their own). */
  hinaScreen,
  selectExePath: async () => {
    return await ipcRenderer.invoke("select-exe-path");
  },
  selectGameFolder: (title) => ipcRenderer.invoke("select-game-folder", title),
  pcScanFolders: () => ipcRenderer.invoke("pc-scan-folders"),
  pcScanAddFolder: () => ipcRenderer.invoke("pc-scan-add-folder"),
  pcScanRemoveFolder: (folder) => ipcRenderer.invoke("pc-scan-remove-folder", folder),
  pcScanRun: () => ipcRenderer.invoke("pc-scan-run"),
  launchGame: async (gameId, exePath) => {
    return await ipcRenderer.invoke("launch-game", gameId, exePath);
  },

  /** Opens a game's page in Steam or Epic; false if that didn't work. */
  openGamePage: (game) => ipcRenderer.invoke("open-game-page", game),

  /**
   * Hina asked for a game to be started (`--hina-launch=<gameId>`). `takeHinaLaunch` returns one that arrived before this screen
   * was ready (or null), and from then on `onHinaLaunch` is called as they arrive. Both only answer on RoninArc's own page.
   */
  takeHinaLaunch: () => ipcRenderer.invoke("hina:take-launch"),
  onHinaLaunch: (callback) => {
    const listener = (_event, gameId) => callback(gameId);
    ipcRenderer.on("hina-launch", listener);
    return () => {
      ipcRenderer.removeListener("hina-launch", listener);
    };
  },

  /**
   * Account actions on Hina (only answer on RoninArc's own page, only when the screens run on Hina). `hinaLogOut` ends this app's
   * sign-in, then opens Hina's sign-in page; it resolves { signedIn } (false: that page was closed). `onHinaSignedOut` is called
   * when Hina ended the sign-in itself (the password was changed there).
   */
  hinaLogOut: () => ipcRenderer.invoke("hina:log-out"),
  hinaSignIn: () => ipcRenderer.invoke("hina:sign-in"),
  hinaSignedOut: () => ipcRenderer.invoke("hina:signed-out"),
  onHinaSignedOut: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("hina-signed-out", listener);
    return () => {
      ipcRenderer.removeListener("hina-signed-out", listener);
    };
  },

  onGameExited: (callback) => {
    // endedAt: when the game was last seen running (ISO), so a slow check doesn't add minutes.
    const listener = (_event, gameId, endedAt) => callback(gameId, endedAt);

    ipcRenderer.on("game-exited", listener);

    return () => {
      ipcRenderer.removeListener("game-exited", listener);
    };
  },

  /** { running: [gameId], ended: [{ gameId, endedAt }] }: launched games whose session isn't saved yet. */
  getGameSessions: () => ipcRenderer.invoke("sessions:status"),
  /** The end of this session is saved; stop sending it. */
  gameEndSaved: (gameId, endedAt) => ipcRenderer.invoke("sessions:saved", gameId, endedAt),
  /** Before starting a game again: is it really still running? A game that has closed has its session ended now. */
  checkGameRunning: (gameId) => ipcRenderer.invoke("sessions:check-running", gameId),
  /** "End session": the game is over even if it still looks like it is running. */
  finishGameSession: (gameId) => ipcRenderer.invoke("sessions:finish", gameId),

  scanEpicGames: async () => {
    return await ipcRenderer.invoke("epic:scan");
  },

  scanSteamGames: async () => {
    return await ipcRenderer.invoke("steam:scan");
  },

  /** Every app id the signed-in Steam store session says the account owns ([] if not signed in). */
  getSteamOwnedAppIds: async () => {
    return await ipcRenderer.invoke("steam:owned-apps");
  },

  /**
   * Opens a child BrowserWindow for Epic OAuth.
   * Returns:
   *   string  → authorization code (success)
   *   null    → user cancelled / closed the window
   *   "ERROR:<message>" → failure during the flow
   */
  epicLogin: async (loginUrl) => {
    return await ipcRenderer.invoke("epic:login", loginUrl);
  },

  /**
   * Opens a child BrowserWindow for Steam's "Sign in through Steam" (OpenID).
   * Returns:
   *   string  → raw openid.* query string from our backend's return_to hit (success)
   *   null    → user cancelled / closed the window
   *   "ERROR:<message>" → failure during the flow
   */
  steamLogin: async (loginUrl) => {
    return await ipcRenderer.invoke("steam:login", loginUrl);
  },

  /** Does this launch path still exist? Launcher links (steam://, ...) count as existing. */
  pathExists: (p) => ipcRenderer.invoke("path:exists", p),

  /** { version, packaged } */
  getAppInfo: () => ipcRenderer.invoke("app:info"),
  /** { state: "disabled" | "idle" | "checking" | "up-to-date" | "downloading" | "ready" | "error", current, required, version?, percent?, message? } */
  getUpdateStatus: () => ipcRenderer.invoke("updates:status"),
  checkForUpdates: () => ipcRenderer.invoke("updates:check"),
  /** Restarts into a downloaded update. */
  installUpdate: () => ipcRenderer.invoke("updates:install"),
  /** Sends a UI error to the automatic crash reports (no-op without a Sentry DSN). */
  reportError: (payload) => ipcRenderer.invoke("crash:report", payload),
});
