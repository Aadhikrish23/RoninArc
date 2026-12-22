export {};

interface EpicGame {
  name: string;
  installPath: string;
  executable: string;
  epicId: string;
  catalogItemId: string;
  catalogNamespace: string;
  appName: string;
}

interface UpdateStatus {
  state: "disabled" | "idle" | "checking" | "up-to-date" | "downloading" | "ready" | "error";
  current: string;
  /** A newer version exists and isn't installed yet: the app is blocked until it is. */
  required?: boolean;
  version?: string;
  percent?: number;
  message?: string;
}

/** A game found on this PC that isn't in the library yet. */
export interface PcScanCandidate {
  title: string;
  folder: string;
  exePath: string;
}

declare global {
  interface Window {
    electronAPI?: {
      /** Only when the desktop app's backend is on a non-default port (RONINARC_BACKEND_PORT). */
      backendUrl?: string;
      /** True when this window shows the library Hina holds (see desktop/services/hinaProxy.js). */
      hinaScreen?: boolean;
      selectExePath: () => Promise<string | null>;
      /** "Find games on this PC": the folders chosen to look in, and what the scan found. */
      pcScanFolders?: () => Promise<string[]>;
      pcScanAddFolder?: () => Promise<string[] | null>;
      pcScanRemoveFolder?: (folder: string) => Promise<string[]>;
      pcScanRun?: () => Promise<PcScanCandidate[]>;
      /** Pick a game's folder; `best` is its program when that's clear, else choose from `others`. */
      selectGameFolder?: (title: string) => Promise<{ best: string | null; others: string[] } | null>;

      /** Hina asked for a game to start: one that came before this screen was ready (or null), then each one as it comes. Only on RoninArc's window on Hina. */
      takeHinaLaunch?: () => Promise<string | null>;
      /** Log out of Hina (this app only) and open Hina's sign-in page; { signedIn: false } when that page was closed. Only on RoninArc's window on Hina. */
      hinaLogOut?: () => Promise<{ signedIn: boolean }>;
      hinaSignIn?: () => Promise<{ signedIn: boolean }>;
      hinaSignedOut?: () => Promise<boolean>;
      /** Hina ended the sign-in itself (the password was changed there). */
      onHinaSignedOut?: (callback: () => void) => () => void;
      onHinaLaunch?: (callback: (gameId: string) => void) => () => void;

      launchGame: (gameId: string, exePath: string) => Promise<boolean | "refused" | "cancelled">;

      /** Does the saved launch path still exist? (Launcher links count as existing.) */
      pathExists?: (path: string) => Promise<boolean>;

      /** Opens a game's page in Steam or Epic; false if that didn't work. */
      openGamePage?: (game: { provider: string; gameId: string; namespace?: string }) => Promise<boolean>;

      scanEpicGames: () => Promise<EpicGame[]>;

      /** endedAt: when the game was last seen running (ISO); older desktop builds don't send it. */
      onGameExited?: (callback: (gameId: string, endedAt?: string) => void) => () => void;

      /** Launched games whose play session isn't saved yet. Older desktop builds lack these three. */
      getGameSessions?: () => Promise<{ running: string[]; ended: { gameId: string; endedAt: string }[] }>;
      gameEndSaved?: (gameId: string, endedAt: string) => Promise<void>;
      finishGameSession?: (gameId: string) => Promise<unknown>;
      /** Is this game really still running? (Looks now; a game that has closed has its session ended.) Older desktop builds lack it. */
      checkGameRunning?: (gameId: string) => Promise<boolean>;

      /** Every app id the signed-in Steam store session says the account owns ([] if not signed in). Older desktop builds lack it. */
      getSteamOwnedAppIds?: () => Promise<number[]>;

      scanSteamGames: () => Promise<
        {
          appId: string;
          name: string;
          installPath: string;
          executable: string;
        }[]
      >;

      /**
       * Opens a child BrowserWindow for Epic OAuth, monitors navigation events,
       * extracts the authorization code from the redirect URL or JSON body, and
       * closes the window automatically.
       *
       * Returns:
       *   - string  → authorization code (success)
       *   - null    → user cancelled / closed the window
       *   - "ERROR:<message>" → an error occurred during the flow
       */
      epicLogin: (loginUrl: string) => Promise<string | null>;

      /**
       * Opens a child BrowserWindow for Steam's "Sign in through Steam"
       * (OpenID), monitors navigation until it reaches our own backend's
       * relay route, and returns that URL's raw query string.
       *
       * Returns:
       *   - string  → raw openid.* query string (success, still unverified)
       *   - null    → user cancelled / closed the window
       *   - "ERROR:<message>" → an error occurred during the flow
       */
      steamLogin: (loginUrl: string) => Promise<string | null>;

      getAppInfo?: () => Promise<{ version: string; packaged: boolean }>;
      getUpdateStatus?: () => Promise<UpdateStatus>;
      checkForUpdates?: () => Promise<UpdateStatus>;
      /** Restarts into a downloaded update; false if none is ready. */
      installUpdate?: () => Promise<boolean>;
      /** Sends a UI error to the automatic crash reports. */
      reportError?: (payload: { message: string; stack?: string; context?: Record<string, unknown> }) => Promise<boolean>;
    };
  }
}
