// desktop/preload.js
const { contextBridge, ipcRenderer } = require("electron");

console.log("🔌 preload.js loaded in", process.type); // debug log

contextBridge.exposeInMainWorld("electronAPI", {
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

  onGameExited: (callback) => {
    // endedAt: when the game was last seen running (ISO), so a slow check doesn't add minutes.
    const listener = (_event, gameId, endedAt) => callback(gameId, endedAt);

    ipcRenderer.on("game-exited", listener);

    return () => {
      ipcRenderer.removeListener("game-exited", listener);
    };
  },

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
