// desktop/services/hinaMode.js
//
// The one place RoninArc decides, at launch, between its own server and the Hina installed on this PC.
// Nothing here moves data: the person runs `hina module import` themselves, after being asked once.
//
// State in <userData>/hina.json:
//   refreshToken  the Hina sign-in, encrypted by Windows (safeStorage)
//   choice        "local" (stay on this PC's library) or "moving" (said yes; waiting for the import)

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { resolveMode } = require("./hinaLaunch");

const CLIENT_ID = "roninarc-desktop";
// Nothing listens here: the sign-in window is stopped on its way to this address and the code is read from it.
const REDIRECT_URI = "http://127.0.0.1:47615/hina/callback";
const UNAVAILABLE = "Hina unavailable, using the local library";

/**
 * @param userData      RoninArc's data folder
 * @param signInWindow  (url, redirectUri) => Promise<callback address; null when the person closed the window;
 *                      undefined when the app is quitting>
 * @param cipher        { encrypt(text) => string, decrypt(string) => text }
 */
function createHinaMode({ userData, signInWindow, cipher, log = () => {}, resolve = resolveMode, onSignedOut = () => {} }) {
  const stateFile = path.join(userData, "hina.json");
  const sourceFile = path.join(userData, "hina-import-source.json");
  let accessToken = null;
  let hinaBase = null; // where the tokens come from, for renewing them later
  let renewing = null;
  let signedOut = false; // logged out here, or Hina ended the sign-in (a password change): the app stays on Hina and asks again

  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch {
      return {};
    }
  };
  const save = (patch) => fs.writeFileSync(stateFile, JSON.stringify({ ...read(), ...patch }));

  async function tokens(baseUrl, form) {
    hinaBase = baseUrl;
    const res = await fetch(`${baseUrl}/hina/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...form }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token || !body.refresh_token) {
      // Hina answered and said no (4xx): the sign-in is over. No answer, or a 5xx, is only trouble reaching Hina.
      throw Object.assign(new Error(`Hina sign-in failed: ${body.error ?? res.status}`), { rejected: res.status >= 400 && res.status < 500 });
    }
    accessToken = body.access_token;
    signedOut = false;
    // Refresh tokens rotate: the new one replaces the old one at once.
    save({ refreshToken: cipher.encrypt(body.refresh_token) });
  }

  async function signIn(baseUrl) {
    const { refreshToken } = read();
    if (refreshToken) {
      try {
        await tokens(baseUrl, { grant_type: "refresh_token", refresh_token: cipher.decrypt(refreshToken) });
        return true;
      } catch (err) {
        log("hina: the saved sign-in no longer works:", err.message);
      }
    }
    // Said "keep my library on this PC", or closed the sign-in before: not asked again.
    if (read().choice === "local") return false;
    const outcome = await authorize(baseUrl);
    if (outcome === "closed") save({ choice: "local" });
    return outcome === "ok";
  }

  /** The sign-in page of Hina: "ok" once the person has signed in, "closed" when they closed it, "quit" when RoninArc is closing. */
  async function authorize(baseUrl) {
    const verifier = randomBytes(48).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state,
    });
    const back = await signInWindow(`${baseUrl}/hina/oauth/authorize?${query}`, REDIRECT_URI);
    if (back === undefined) return "quit";
    const params = back ? new URL(back).searchParams : null;
    const code = params && params.get("state") === state ? params.get("code") : null;
    if (!code) return "closed";
    await tokens(baseUrl, { grant_type: "authorization_code", redirect_uri: REDIRECT_URI, code, code_verifier: verifier });
    return "ok";
  }

  /** Forgets the sign-in on this PC: both tokens. */
  function forget() {
    accessToken = null;
    save({ refreshToken: null });
  }

  /** Log out of this app only: Hina is told to end this sign-in (best effort), then both tokens are dropped. */
  async function logOut() {
    const { refreshToken } = read();
    if (refreshToken && hinaBase) {
      try {
        const res = await fetch(`${hinaBase}/hina/oauth/revoke`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: cipher.decrypt(refreshToken) }).toString(),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) log("hina: sign-out was not accepted:", res.status);
      } catch (err) {
        log("hina: could not tell Hina about the sign-out:", err.message);
      }
    }
    forget();
    signedOut = true;
  }

  /** The Hina sign-in page again, after a log out or after Hina ended the sign-in. true once signed in. Never switches the app to the local library. */
  async function signInAgain() {
    if (!hinaBase) throw new Error("not using Hina");
    const outcome = await authorize(hinaBase);
    return outcome === "ok";
  }

  /** Hina's access tokens last 10 minutes: a new one from the saved sign-in. Callers asking at the same time share one renewal. */
  function renew() {
    renewing ??= (async () => {
      const { refreshToken } = read();
      if (!refreshToken || !hinaBase) throw new Error("not signed in to Hina");
      try {
        await tokens(hinaBase, { grant_type: "refresh_token", refresh_token: cipher.decrypt(refreshToken) });
      } catch (err) {
        if (err.rejected) {
          // Hina ended this sign-in (for instance after the password was changed): ask again, stay on Hina.
          forget();
          if (!signedOut) {
            signedOut = true;
            onSignedOut();
          }
        }
        throw err;
      }
    })().finally(() => {
      renewing = null;
    });
    return renewing;
  }
  const expiresSoon = (jwt) => {
    try {
      const { exp } = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));
      return typeof exp === "number" && exp * 1000 - Date.now() < 60_000;
    } catch {
      return false;
    }
  };
  /** The access token to send to Hina now, renewed first when it is about to run out. */
  async function token() {
    if (!accessToken || expiresSoon(accessToken)) await renew();
    return accessToken;
  }

  /**
   * Hands Hina the settings its module needs (the game database, AI and Steam keys). The values are never logged.
   * Resolves with what happened: "applied", "old-hina" (404: that Hina cannot take settings), or "refused:<status>".
   */
  async function putSettings(settings) {
    const send = async () =>
      fetch(`${hinaBase}/hina/modules/roninarc/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ settings }),
        signal: AbortSignal.timeout(10_000),
      });
    let res = await send();
    if (res.status === 401) {
      await renew();
      res = await send();
    }
    if (res.status === 204 || res.ok) return "applied";
    if (res.status === 404) return "old-hina";
    return `refused:${res.status}`;
  }

  async function hinaLibraryIsEmpty(baseUrl) {
    const res = await fetch(`${baseUrl}/m/roninarc/game`, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Hina's library answered ${res.status}`);
    const { Data } = await res.json();
    return !Array.isArray(Data) || Data.length === 0;
  }

  /**
   * { mode: "hina", baseUrl }
   * { mode: "standalone", notice?: text to show, move?: "ask" | "waiting" }
   * `hasLibrary`: this PC already has its own RoninArc library.
   */
  async function choose({ hasLibrary, onWaking }) {
    const result = await resolve({ moduleId: "roninarc", signedIn: signIn, onWaking });
    if (result.mode === "standalone") {
      if (result.reason !== "not_installed") log("hina: standalone,", result.reason);
      // Someone who chose the local library is not told every time that Hina was passed over.
      const quiet = result.reason === "not_installed" || read().choice === "local";
      return quiet ? { mode: "standalone" } : { mode: "standalone", notice: UNAVAILABLE };
    }
    if (!hasLibrary) return result;
    try {
      if (!(await hinaLibraryIsEmpty(result.baseUrl))) {
        clearSource();
        return result;
      }
    } catch (err) {
      log("hina:", err.message);
      return { mode: "standalone", notice: UNAVAILABLE };
    }
    const { choice } = read();
    if (choice === "local") return { mode: "standalone" };
    return { mode: "standalone", move: choice === "moving" ? "waiting" : "ask" };
  }

  /** The PC database's address for the import command. It holds the password, so it goes in a file, not on a command line. */
  function writeSource(url) {
    fs.writeFileSync(sourceFile, JSON.stringify({ url }), { mode: 0o600 });
    return sourceFile;
  }
  /** Removed when RoninArc quits: the address dies with the database. */
  function clearSource() {
    fs.rmSync(sourceFile, { force: true });
  }
  const setChoice = (choice) => save({ choice });
  /** The account signed in on RoninArc's own screens; null when nobody is, or the address is not safe to paste into a terminal. */
  async function signedInEmail(webContents) {
    try {
      const stored = await webContents.executeJavaScript('localStorage.getItem("roninarc_user") || sessionStorage.getItem("roninarc_user")');
      const { email } = JSON.parse(stored);
      return /^[\w.+-]+@[\w.-]+$/.test(email) ? email : null;
    } catch {
      return null;
    }
  }
  // --account: the PC database may hold more than one account, and the import refuses to guess.
  const importCommand = (email) =>
    `hina module import roninarc --source "${sourceFile}" --user <your Hina email> --account ${email ? `"${email}"` : "<your RoninArc email>"}`;

  const isSignedOut = () => signedOut;
  return { choose, writeSource, clearSource, setChoice, signedInEmail, importCommand, token, renew, logOut, signInAgain, isSignedOut, putSettings };
}

module.exports = { createHinaMode, CLIENT_ID, REDIRECT_URI };
