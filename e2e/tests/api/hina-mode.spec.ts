import { test, expect } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

// desktop/services/hinaLaunch.js + hinaMode.js: whether the app starts its own server or uses the Hina on this PC.
const { createHinaMode, REDIRECT_URI } = require("../../../desktop/services/hinaMode.js");
const { resolveMode, registerApp, launchIdFromArgs } = require("../../../desktop/services/hinaLaunch.js");

/** The parts of Hina the launcher talks to. */
async function fakeHina() {
  const hina = { module: true, games: [] as unknown[], refresh: "r0", grants: [] as string[], libraryStatus: 200, revoked: [] as string[], settings: null as null | Record<string, string>, settingsStatus: 204, settingsCalls: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const send = (status: number, body: unknown = {}) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname.startsWith("/hina/supervisor/")) return send(200);
    if (url.pathname === "/m/roninarc/_web/plugin.js") return send(hina.module ? 200 : 404);
    if (url.pathname === "/m/roninarc/game") return send(req.headers.authorization === "Bearer access" ? hina.libraryStatus : 401, { Data: hina.games });
    if (url.pathname === "/hina/oauth/revoke") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      hina.revoked.push(new URLSearchParams(raw).get("token")!);
      return send(200);
    }
    if (url.pathname === "/hina/modules/roninarc/settings" && req.method === "PUT") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      hina.settingsCalls++;
      if (req.headers.authorization !== "Bearer access") return send(401);
      if (hina.settingsStatus === 204) hina.settings = JSON.parse(raw).settings;
      res.writeHead(hina.settingsStatus).end();
      return;
    }
    if (url.pathname === "/hina/oauth/token") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      hina.grants.push(form.get("grant_type")!);
      if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") !== hina.refresh) return send(400, { error: "invalid_grant" });
      hina.refresh = `r${hina.grants.length}`;
      return send(200, { access_token: "access", refresh_token: hina.refresh });
    }
    return send(404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ra-hina-"));
  fs.writeFileSync(path.join(dataDir, "runtime.json"), JSON.stringify({ hostPort: port, state: "running" }));
  return { hina, dataDir, baseUrl: `http://127.0.0.1:${port}`, stop: () => server.close() };
}

const approve = async (url: string) => `${REDIRECT_URI}?code=c1&state=${new URL(url).searchParams.get("state")}`;

function launcher(dataDir: string, window: (url: string) => Promise<string | null> = approve) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ra-user-"));
  const opened: string[] = [];
  const mode = createHinaMode({
    userData,
    signInWindow: (url: string) => (opened.push(url), window(url)),
    cipher: { encrypt: (t: string) => `enc:${t}`, decrypt: (t: string) => t.slice(4) },
    resolve: (options: object) => resolveMode({ ...options, dataDir, timeoutMs: 3000 }),
  });
  const state = () => JSON.parse(fs.readFileSync(path.join(userData, "hina.json"), "utf8"));
  return { mode, userData, opened, state };
}

test.describe("Choosing between Hina and RoninArc's own server", () => {
  let fake: Awaited<ReturnType<typeof fakeHina>>;
  test.beforeEach(async () => (fake = await fakeHina()));
  test.afterEach(() => fake.stop());

  test("a PC without Hina starts as before, with no notice @negative", async () => {
    const { mode, opened } = launcher(fs.mkdtempSync(path.join(os.tmpdir(), "ra-no-hina-")));
    expect(await mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone" });
    expect(opened).toEqual([]);
  });

  test("a new person is signed in once and uses Hina; the next start needs no window @positive", async () => {
    const { mode, opened, state } = launcher(fake.dataDir);
    expect(await mode.choose({ hasLibrary: false })).toEqual({ mode: "hina", baseUrl: fake.baseUrl });
    expect(new URL(opened[0]).searchParams.get("client_id")).toBe("roninarc-desktop");
    expect(state().refreshToken).toMatch(/^enc:r/);
    expect(await mode.choose({ hasLibrary: false })).toEqual({ mode: "hina", baseUrl: fake.baseUrl });
    expect(opened).toHaveLength(1);
    expect(fake.hina.grants).toEqual(["authorization_code", "refresh_token"]);
  });

  test("closing the sign-in keeps the local library and is not asked again @negative", async () => {
    const { mode, opened } = launcher(fake.dataDir, async () => null);
    expect(await mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone" });
    expect(await mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone" });
    expect(opened).toHaveLength(1);
  });

  test("quitting while the sign-in is open is not a no @negative", async () => {
    const { mode, opened } = launcher(fake.dataDir, async () => undefined as unknown as null);
    await mode.choose({ hasLibrary: true });
    await mode.choose({ hasLibrary: true });
    expect(opened).toHaveLength(2);
  });

  test("an answer with the wrong state is not exchanged @negative", async () => {
    const { mode } = launcher(fake.dataDir, async () => `${REDIRECT_URI}?code=c1&state=other`);
    expect((await mode.choose({ hasLibrary: true })).mode).toBe("standalone");
    expect(fake.hina.grants).toEqual([]);
  });

  test("an old library and an empty Hina: asked, then waiting, then Hina once the library is there @positive", async () => {
    const { mode, userData } = launcher(fake.dataDir);
    expect(await mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone", move: "ask" });
    mode.setChoice("moving");
    const source = mode.writeSource("postgres://u:secret@127.0.0.1:1/db");
    expect(mode.importCommand()).toContain(source);
    expect(mode.importCommand()).not.toContain("secret");
    expect(await mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone", move: "waiting" });
    fake.hina.games = [{ title: "Hades" }];
    expect((await mode.choose({ hasLibrary: true })).mode).toBe("hina");
    expect(fs.existsSync(path.join(userData, "hina-import-source.json"))).toBe(false);
  });

  test("the import command names the account signed in here, and only an address that is safe to paste @positive", async () => {
    const { mode } = launcher(fake.dataDir);
    // What the page holds after signing in, read by running the launcher's own script against it.
    const page = (stored: string | null) => ({
      executeJavaScript: async (script: string) => new Function("localStorage", "sessionStorage", `return ${script}`)({ getItem: () => stored }, { getItem: () => null }),
    });
    const email = await mode.signedInEmail(page(JSON.stringify({ name: "R", email: "ronin+1@example.com" })));
    expect(email).toBe("ronin+1@example.com");
    expect(mode.importCommand(email)).toContain('--account "ronin+1@example.com"');
    for (const stored of [null, "not json", JSON.stringify({ name: "R" }), JSON.stringify({ email: 'a@b.c" & calc "' }), JSON.stringify({ email: "a$(x)@b.c" })]) {
      expect(await mode.signedInEmail(page(stored))).toBeNull();
    }
    expect(mode.importCommand(null)).toContain("--account <your RoninArc email>");
  });

  test("said no to the move: stays local without being asked again @negative", async () => {
    const { mode } = launcher(fake.dataDir);
    await mode.choose({ hasLibrary: true });
    mode.setChoice("local");
    expect(await mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone" });
  });

  test("Hina without the module, or a library that can't be read, says Hina is unavailable @negative", async () => {
    const notice = "Hina unavailable, using the local library";
    fake.hina.module = false;
    expect(await launcher(fake.dataDir).mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone", notice });
    fake.hina.module = true;
    fake.hina.libraryStatus = 500;
    expect(await launcher(fake.dataDir).mode.choose({ hasLibrary: true })).toEqual({ mode: "standalone", notice });
  });
});

test.describe("Hina starting RoninArc and a game (registerApp, launchIdFromArgs)", () => {
  test("RoninArc tells the installed Hina where its program is, every time @positive", async () => {
    const f = await fakeHina();
    try {
      expect(await registerApp("roninarc", String.raw`D:\games\RoninArc\RoninArc.exe`, f.dataDir)).toBe(true);
      const file = path.join(f.dataDir, "apps", "roninarc.json");
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ exe: String.raw`D:\games\RoninArc\RoninArc.exe` });
      // a moved install is written over, not added to
      expect(await registerApp("roninarc", String.raw`E:\new\RoninArc.exe`, f.dataDir)).toBe(true);
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ exe: String.raw`E:\new\RoninArc.exe` });
      expect(fs.readdirSync(path.join(f.dataDir, "apps"))).toEqual(["roninarc.json"]);
    } finally {
      f.stop();
    }
  });

  test("a PC without Hina is left alone @negative", async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ra-nohina-"));
    expect(await registerApp("roninarc", String.raw`D:\x\RoninArc.exe`, empty)).toBe(false);
    expect(fs.existsSync(path.join(empty, "apps"))).toBe(false);
  });

  test("only a plain game id in --hina-launch is acted on @positive @negative", () => {
    expect(launchIdFromArgs(["RoninArc.exe", "--hina-launch=3f2b8c1e-1111-4222-8333-444455556666"])).toBe("3f2b8c1e-1111-4222-8333-444455556666");
    expect(launchIdFromArgs(["--hina-launch=abc_DEF-123"])).toBe("abc_DEF-123");
    expect(launchIdFromArgs(["--hina-launch=" + "a".repeat(64)])).toBe("a".repeat(64));
    for (const bad of [
      "--hina-launch=",
      "--hina-launch=" + "a".repeat(65),
      "--hina-launch=a b",
      "--hina-launch=a;b",
      "--hina-launch=../x",
      "--hina-launch=C:\\x.exe",
      "--hina-launch=a\nb",
      "--hina-launch=%20",
      "--hina-launch=a/b",
      "--hina-launch=ü",
    ]) {
      expect(launchIdFromArgs(["RoninArc.exe", bad]), bad).toBeNull();
    }
    expect(launchIdFromArgs(["RoninArc.exe"])).toBeNull();
    expect(launchIdFromArgs(["--hina-launch"])).toBeNull();
    expect(launchIdFromArgs(undefined)).toBeNull();
    expect(launchIdFromArgs("--hina-launch=abc")).toBeNull();
  });
});


test.describe("Account actions on Hina (logOut, signInAgain, putSettings)", () => {
  let fake: Awaited<ReturnType<typeof fakeHina>>;
  test.beforeEach(async () => (fake = await fakeHina()));
  test.afterEach(() => fake.stop());

  const signedInMode = async (window?: (url: string) => Promise<string | null>, onSignedOut?: () => void) => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ra-user-"));
    const opened: string[] = [];
    const mode = createHinaMode({
      userData,
      signInWindow: (url: string) => (opened.push(url), (window ?? approve)(url)),
      cipher: { encrypt: (t: string) => `enc:${t}`, decrypt: (t: string) => t.slice(4) },
      resolve: (options: object) => resolveMode({ ...options, dataDir: fake.dataDir, timeoutMs: 3000 }),
      onSignedOut,
    });
    await mode.choose({ hasLibrary: false });
    return { mode, opened, state: () => JSON.parse(fs.readFileSync(path.join(userData, "hina.json"), "utf8")) };
  };

  test("log out tells Hina to end this sign-in, forgets both tokens and the app stays on Hina @positive", async () => {
    const { mode, state } = await signedInMode();
    const refresh = fake.hina.refresh;
    await mode.logOut();
    expect(fake.hina.revoked).toEqual([refresh]);
    expect(state().refreshToken).toBeNull();
    expect(state().choice).toBeUndefined(); // never "local"
    expect(mode.isSignedOut()).toBe(true);
    await expect(mode.token()).rejects.toThrow();
  });

  test("closing the sign-in window after a log out does not switch to the local library @negative", async () => {
    let answer: string | null = "approve";
    const { mode, opened, state } = await signedInMode(async (url) => (answer === "approve" ? approve(url) : answer));
    answer = null;
    await mode.logOut();
    expect(await mode.signInAgain()).toBe(false);
    expect(state().choice).toBeUndefined();
    expect(mode.isSignedOut()).toBe(true);
    answer = "approve";
    expect(await mode.signInAgain()).toBe(true);
    expect(mode.isSignedOut()).toBe(false);
    expect(opened).toHaveLength(3); // the first sign-in, the closed one, the approved one
    expect(await mode.token()).toBe("access");
  });

  test("a sign-in that Hina ended (a password change) is reported once, and the app asks again @positive", async () => {
    let told = 0;
    const { mode, state } = await signedInMode(undefined, () => told++);
    fake.hina.refresh = "changed-password";
    await expect(mode.renew()).rejects.toThrow(/invalid_grant/);
    await expect(mode.renew()).rejects.toThrow();
    expect(told).toBe(1);
    expect(mode.isSignedOut()).toBe(true);
    expect(state().refreshToken).toBeNull();
  });

  test("Hina not answering is not a sign-out @negative", async () => {
    let told = 0;
    const { mode } = await signedInMode(undefined, () => told++);
    fake.stop();
    await expect(mode.renew()).rejects.toThrow();
    expect(told).toBe(0);
    expect(mode.isSignedOut()).toBe(false);
  });

  test("the module's settings are handed to Hina, and an older Hina or a refusal is only reported @positive", async () => {
    const { mode } = await signedInMode();
    expect(await mode.putSettings({ IGDB_BASE_URL: "http://gate/igdb", IGDB_API_KEY: "k" })).toBe("applied");
    expect(fake.hina.settings).toEqual({ IGDB_BASE_URL: "http://gate/igdb", IGDB_API_KEY: "k" });
    fake.hina.settingsStatus = 404;
    expect(await mode.putSettings({ IGDB_API_KEY: "k" })).toBe("old-hina");
    fake.hina.settingsStatus = 400;
    expect(await mode.putSettings({ NOT_DECLARED: "x" })).toBe("refused:400");
    fake.hina.settingsStatus = 403;
    expect(await mode.putSettings({ IGDB_API_KEY: "k" })).toBe("refused:403");
  });

  test("every setting the key gateway gives the app is declared by the module, or Hina refuses the whole request @positive", async () => {
    const { backendEnv } = require("../../../desktop/services/keygate.js");
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../backend/hina.module.json"), "utf8"));
    const declared = new Set(manifest.config.map((entry: { key: string }) => entry.key));
    const given = Object.keys(backendEnv({ url: "https://gate.example", project: "p" }, "token"));
    expect(given.length).toBeGreaterThan(5);
    expect(given.filter((key) => !declared.has(key))).toEqual([]);
    // the tokens are secrets
    for (const key of manifest.config.filter((entry: { key: string; secret: boolean }) => /API_KEY$/.test(entry.key))) expect(key.secret, key.key).toBe(true);
  });
});
