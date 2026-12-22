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
function createHinaMode({ userData, signInWindow, cipher, log = () => {}, resolve = resolveMode }) {
  const stateFile = path.join(userData, "hina.json");
  const sourceFile = path.join(userData, "hina-import-source.json");
  let accessToken = null;
  let hinaBase = null; // where the tokens come from, for renewing them later
  let renewing = null;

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
    if (!res.ok || !body.access_token || !body.refresh_token) throw new Error(`Hina sign-in failed: ${body.error ?? res.status}`);
    accessToken = body.access_token;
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
    if (back === undefined) return false;
    const params = back ? new URL(back).searchParams : null;
    const code = params && params.get("state") === state ? params.get("code") : null;
    if (!code) {
      save({ choice: "local" });
      return false;
    }
    await tokens(baseUrl, { grant_type: "authorization_code", redirect_uri: REDIRECT_URI, code, code_verifier: verifier });
    return true;
  }

  /** Hina's access tokens last 10 minutes: a new one from the saved sign-in. Callers asking at the same time share one renewal. */
  function renew() {
    renewing ??= (async () => {
      const { refreshToken } = read();
      if (!refreshToken || !hinaBase) throw new Error("not signed in to Hina");
      await tokens(hinaBase, { grant_type: "refresh_token", refresh_token: cipher.decrypt(refreshToken) });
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

  return { choose, writeSource, clearSource, setChoice, signedInEmail, importCommand, token, renew };
}

module.exports = { createHinaMode, CLIENT_ID, REDIRECT_URI };
