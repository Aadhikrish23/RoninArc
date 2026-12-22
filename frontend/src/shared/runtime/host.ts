/**
 * What the place the app runs in provides. The standalone app owns the window and has everything (these defaults);
 * another entry point (the Hina plugin, src/hina) says what differs with `configureHost`. Screens ask about a
 * capability, never about where they are.
 */
export interface Host {
  /** Where the app is mounted: "" when it owns the whole window. Screens use paths without it (see ./router). */
  basePath: string;
  /** Its own server: sign-in, account and password pages, client logs, the bundled database. */
  ownServer: boolean;
  /** Store sign-in windows, to connect Steam or Epic. */
  storeConnect: boolean;
  /** Sync with the cloud and the phone. */
  sync: boolean;
  /** This PC's games: launching them, scanning for them, knowing which are installed. */
  thisPc: boolean;
  /** Hina can ask this window to start a game (RoninArc's own window on Hina, see desktop/main.js). */
  hinaLaunch: boolean;
  /** RoninArc's own window on Hina: it can log out of Hina and sign in again (desktop/main.js). */
  hinaAccount: boolean;
  /** The address of a file from `public/`. */
  asset: (name: string) => string;
  /** The app path of the page that is open. */
  currentPath: () => string;
  /** Opens a page from outside the router (the crash screen). */
  openPath: (path: string) => void;
}

export const host: Host = {
  basePath: "",
  ownServer: true,
  storeConnect: true,
  sync: true,
  thisPc: true,
  hinaLaunch: false,
  hinaAccount: false,
  asset: (name) => `./${name}`,
  currentPath: () => window.location.hash.replace(/^#/, "").split("?")[0],
  openPath: (path) => {
    window.location.hash = `#${path}`;
  },
};

export function configureHost(changes: Partial<Host>): void {
  Object.assign(host, changes);
}
