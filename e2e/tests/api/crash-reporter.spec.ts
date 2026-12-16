import { test, expect } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createCrashReporter, parseDsn, scrub, buildEvent } = require("../../../desktop/services/crashReporter");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { checkReleaseConfig, BYPASS_ENV } = require("../../../desktop/scripts/check-release-config");

/** A stand-in for Sentry: records the envelopes it receives, can be switched "offline" (HTTP 503). */
async function standIn() {
  const received: { path: string; auth: string; items: any[] }[] = [];
  let down = false;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (down) {
        res.statusCode = 503;
        return res.end();
      }
      const lines = body.split("\n").filter(Boolean).map((l) => JSON.parse(l));
      received.push({ path: req.url ?? "", auth: String(req.headers["x-sentry-auth"]), items: lines });
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as any).port;
  return { received, dsn: `http://publickey@127.0.0.1:${port}/42`, setDown: (v: boolean) => (down = v), close: () => server.close() };
}

const winPath = (...parts: string[]) => ["C:", "Users", ...parts].join(String.fromCharCode(92));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-crash-"));

test.describe("automatic crash reports", () => {
  test("parses a DSN into the envelope endpoint and rejects junk @negative", () => {
    expect(parseDsn("https://abc@o1.ingest.sentry.io/123")).toEqual({ key: "abc", endpoint: "https://o1.ingest.sentry.io/api/123/envelope/" });
    expect(parseDsn("not a url")).toBeUndefined();
    expect(parseDsn("https://o1.ingest.sentry.io/123")).toBeUndefined();
  });

  test("scrubs tokens, emails, JWTs and the Windows user name @positive", () => {
    const out = scrub(`Bearer abcdefghijklmnop1234 kg_abcdef123456 mail me@example.com ${winPath('aadhi','AppData','x')} eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcd1234 {"password":"hunter2"}`);
    expect(out).not.toMatch(/abcdefghijklmnop1234|kg_abcdef123456|me@example.com|aadhi|eyJhbGci|hunter2/);
    expect(out).toContain(winPath("<user>", "AppData", "x"));
  });

  test("a crash is sent to Sentry with the app version and nothing private @positive", async () => {
    const sentry = await standIn();
    try {
      const reporter = createCrashReporter({ dsn: sentry.dsn, userDataDir: tmp(), release: "roninarc@1.0.9" });
      const err = new Error(`Cannot read x for jane@example.com in ${winPath("jane", "Games")}`);
      expect(await reporter.capture({ error: err, where: "main.uncaught", extra: { password: "p4ss", note: "ok", token: "t0k" } })).toBe(true);
      expect(sentry.received).toHaveLength(1);
      const [, , event] = sentry.received[0].items;
      expect(sentry.received[0].path).toBe("/api/42/envelope/");
      expect(sentry.received[0].auth).toContain("sentry_key=publickey");
      expect(event.release).toBe("roninarc@1.0.9");
      expect(event.tags.where).toBe("main.uncaught");
      expect(event.user).toEqual({ ip_address: null });
      const text = JSON.stringify(event);
      expect(text).not.toMatch(/jane|p4ss|t0k/);
      expect(event.extra).toEqual({ password: "[redacted]", note: "ok", token: "[redacted]" });
    } finally {
      sentry.close();
    }
  });

  test("offline reports wait on disk and go out on the next launch @positive", async () => {
    const sentry = await standIn();
    const dir = tmp();
    try {
      sentry.setDown(true);
      const first = createCrashReporter({ dsn: sentry.dsn, userDataDir: dir, release: "roninarc@1.0.9" });
      await first.capture({ message: "The backend stopped unexpectedly (exit code 1).", where: "backend.exit" });
      expect(sentry.received).toHaveLength(0);
      expect(fs.readdirSync(path.join(dir, "crash-queue"))).toHaveLength(1);

      sentry.setDown(false);
      const second = createCrashReporter({ dsn: sentry.dsn, userDataDir: dir, release: "roninarc@1.0.9" });
      expect(await second.flushQueue()).toBe(1);
      expect(sentry.received).toHaveLength(1);
      expect(fs.readdirSync(path.join(dir, "crash-queue"))).toHaveLength(0);
    } finally {
      sentry.close();
    }
  });

  test("the same crash in a loop is one report @negative", async () => {
    const sentry = await standIn();
    try {
      const reporter = createCrashReporter({ dsn: sentry.dsn, userDataDir: tmp(), release: "x" });
      for (let i = 0; i < 5; i++) await reporter.capture({ message: "boom", where: "renderer" });
      expect(sentry.received).toHaveLength(1);
    } finally {
      sentry.close();
    }
  });

  test("without a DSN it does nothing and never throws @negative", async () => {
    const dir = tmp();
    const reporter = createCrashReporter({ dsn: undefined, userDataDir: dir, release: "x" });
    expect(reporter.enabled()).toBe(false);
    expect(await reporter.capture({ error: new Error("x"), where: "main" })).toBe(false);
    expect(fs.existsSync(path.join(dir, "crash-queue"))).toBe(false);
  });

  test("scrubs the values of Postgres' `Key (column)=(value)` error details, whatever the column @positive", () => {
    expect(scrub('duplicate key value violates unique constraint "users_username_key"\nKey (username)=(RealPlayer) already exists.')).toBe(
      'duplicate key value violates unique constraint "users_username_key"\nKey (username)=([redacted]) already exists.',
    );
    expect(scrub("Key (email)=(jane@example.com) already exists.")).toBe("Key (email)=([redacted]) already exists.");
    expect(scrub("Key (username)=(Bob (the) Builder) already exists.")).toBe("Key (username)=([redacted]) already exists.");
    expect(scrub('Key (user_id)=(abc) is not present in table "users".')).toBe('Key (user_id)=([redacted]) is not present in table "users".');
    expect(scrub("Key (username)=(RealPlayer).")).toBe("Key (username)=([redacted]).");
    expect(scrub("no key detail here (x)=(y)")).toBe("no key detail here (x)=(y)");
  });

  test("realistic Postgres errors keep their column, constraint and table names and lose every value, row and hash @positive", () => {
    const hash = ["$2b", "10", "N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy"].join("$");
    const cases: { name: string; error: string; keeps: string[]; secrets: string[] }[] = [
      {
        name: "not-null",
        error: `Raw query failed. Code: \`23502\`. Message: \`ERROR: null value in column "title" of relation "games" violates not-null constraint\nDETAIL: Failing row contains (5f1a2b3c4d5e6f7a8b9c0d1e, RealPlayer, ${hash}, Elden Ring (Shadow of the Erdtree), null, 2026-12-01 10:00:00+00).\``,
        keeps: ['column "title"', 'relation "games"', "not-null constraint", "DETAIL: Failing row contains"],
        secrets: ["RealPlayer", "Elden Ring", "Erdtree", "N9qo8u", "5f1a2b3c4d5e6f7a8b9c0d1e"],
      },
      {
        name: "check",
        error: `ERROR: new row for relation "games" violates check constraint "games_rating_check"\nDETAIL: Failing row contains (5f1a2b3c4d5e6f7a8b9c0d1e, Hollow Knight, 11, jane@example.com).`,
        keeps: ['relation "games"', 'check constraint "games_rating_check"'],
        secrets: ["Hollow Knight", "jane", "11,"],
      },
      {
        name: "unique",
        error: `ERROR: duplicate key value violates unique constraint "users_username_key"\nDETAIL: Key (username)=(RealPlayer) already exists.`,
        keeps: ['unique constraint "users_username_key"', "Key (username)=", "already exists"],
        secrets: ["RealPlayer"],
      },
      {
        name: "invalid input (integer)",
        error: `Raw query failed. Code: \`22P02\`. Message: \`ERROR: invalid input syntax for type integer: "Hollow Knight: Silksong"\``,
        keeps: ["invalid input syntax for type integer"],
        secrets: ["Hollow Knight", "Silksong"],
      },
      {
        name: "invalid input (timestamp, enum, array)",
        error: `invalid input syntax for type timestamp with time zone: "last tuesday, RealPlayer"\ninvalid input value for enum progress_status: "Beaten by RealPlayer"\nmalformed array literal: "{Elden Ring"`,
        keeps: ["invalid input syntax for type timestamp with time zone", "invalid input value for enum progress_status", "malformed array literal"],
        secrets: ["last tuesday", "RealPlayer", "Elden Ring"],
      },
      {
        name: "out of range",
        error: `ERROR: value "99999999999999" is out of range for type integer\nERROR: date/time field value out of range: "2026-13-45 Elden Ring"`,
        keeps: ["is out of range for type integer", "date/time field value out of range"],
        secrets: ["99999999999999", "Elden Ring"],
      },
      {
        name: "foreign key",
        error: `ERROR: insert or update on table "notes" violates foreign key constraint "notes_game_id_fkey"\nDETAIL: Key (game_id)=(5f1a2b3c4d5e6f7a8b9c0d1e) is not present in table "games".`,
        keeps: ['table "notes"', 'foreign key constraint "notes_game_id_fkey"', "Key (game_id)=", 'table "games"'],
        secrets: ["5f1a2b3c4d5e6f7a8b9c0d1e"],
      },
      {
        name: "an unknown DETAIL line",
        error: `ERROR: something new\nDETAIL: Value is 'RealPlayer' for column "title"; row (Elden Ring, ${hash}) rejected, key=(RealPlayer)`,
        keeps: ["ERROR: something new", "DETAIL:"],
        secrets: ["RealPlayer", "Elden Ring", "N9qo8u"],
      },
    ];
    for (const c of cases) {
      const out = scrub(c.error);
      for (const keep of c.keeps) expect(out, `${c.name}: keeps ${keep}`).toContain(keep);
      for (const secret of c.secrets) expect(out, `${c.name}: loses ${secret}`).not.toContain(secret);
    }
  });

  test("a bcrypt hash is redacted anywhere, and coll.field (document _id) text survives @positive", () => {
    const hash = ["$2a", "12", "abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789."].join("$");
    expect(scrub(`passwordHash is ${hash} and ${hash.replace("$2a", "$2y")}`)).toBe("passwordHash is [hash redacted] and [hash redacted]");
    const importer = "games.releaseDate (document 5f1a2b3c4d5e6f7a8b9c0d1e): not a date";
    expect(scrub(importer)).toBe(importer);
    expect(scrub("users.passwordHash (document 5f1a2b3c4d5e6f7a8b9c0d1e): missing")).toBe("users.passwordHash (document 5f1a2b3c4d5e6f7a8b9c0d1e): missing");
  });

  test("tags are searchable labels, scrubbed, and can never replace `where` @positive", () => {
    const event = buildEvent({ message: "m", where: "import.failed", tags: { import_stage: "copy", where: "x", token: "t0k", "bad key!": "v", app_version: "3.0.0 jane@example.com" }, release: "roninarc@3.0.0" });
    expect(event.tags.where).toBe("import.failed");
    expect(event.tags.import_stage).toBe("copy");
    expect(event.tags.app_version).toBe("3.0.0 [email]");
    expect(JSON.stringify(event.tags)).not.toMatch(/t0k|bad key/);
  });

  test("a send that never answers cannot hold the app: it gives up and the report waits on disk @negative", async () => {
    const dir = tmp();
    const reporter = createCrashReporter({ dsn: "https://k@o1.ingest.sentry.io/1", userDataDir: dir, release: "x", sender: () => new Promise(() => undefined), sendTimeoutMs: 150 });
    const started = Date.now();
    expect(await reporter.capture({ message: "import failed", where: "import.failed" })).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(fs.readdirSync(path.join(dir, "crash-queue"))).toHaveLength(1);
  });

  test("a sender that throws is queued, never thrown out of capture @negative", async () => {
    const dir = tmp();
    const reporter = createCrashReporter({
      dsn: "https://k@o1.ingest.sentry.io/1",
      userDataDir: dir,
      release: "x",
      sender: () => {
        throw new Error("socket exploded");
      },
    });
    expect(await reporter.capture({ message: "boom", where: "import.failed" })).toBe(true);
    expect(fs.readdirSync(path.join(dir, "crash-queue"))).toHaveLength(1);
  });
});

test.describe("release config check (predist stops a build with no Sentry DSN)", () => {
  const withRelease = (content: string | undefined) => {
    const dir = tmp();
    if (content !== undefined) fs.writeFileSync(path.join(dir, "release.json"), content);
    return dir;
  };
  const VALID = JSON.stringify({ github: { owner: "o", repo: "r" }, sentryDsn: "https://abc123@o1.ingest.sentry.io/456" });

  test("a valid https DSN passes @positive", () => {
    expect(checkReleaseConfig(withRelease(VALID), {})).toEqual({ ok: true, bypassed: false, problem: "" });
  });

  test("a missing DSN, a missing file, junk, a placeholder or a plain-http address fails with a clear reason @negative", () => {
    for (const content of [
      JSON.stringify({ github: { owner: "o", repo: "r" } }),
      JSON.stringify({ sentryDsn: "" }),
      JSON.stringify({ sentryDsn: 42 }),
      JSON.stringify({ sentryDsn: "not a dsn" }),
      JSON.stringify({ sentryDsn: "https://o1.ingest.sentry.io/456" }), // no key
      JSON.stringify({ sentryDsn: "https://<key>@<org>.ingest.sentry.io/<project id>" }), // the example file's placeholder
      JSON.stringify({ sentryDsn: "http://abc@127.0.0.1:9/1" }), // never for a release
      "{ not json",
      undefined,
    ]) {
      const result = checkReleaseConfig(withRelease(content), {});
      expect(result.ok, String(content)).toBe(false);
      expect(result.problem, String(content)).toMatch(/release\.json/);
    }
  });

  test("RONINARC_ALLOW_NO_SENTRY=1 (and only that exact value) lets a local test build through @positive", () => {
    const dir = withRelease(undefined);
    expect(checkReleaseConfig(dir, { [BYPASS_ENV]: "1" })).toMatchObject({ ok: true, bypassed: true });
    for (const value of ["0", "", "true", "yes"]) expect(checkReleaseConfig(dir, { [BYPASS_ENV]: value }).ok, value).toBe(false);
    expect(checkReleaseConfig(withRelease(VALID), { [BYPASS_ENV]: "1" })).toMatchObject({ ok: true, bypassed: false }); // a real DSN is never reported as bypassed
  });

  test("predist runs the check first, and the example file shows the key @positive", () => {
    const desktop = path.resolve(__dirname, "../../../desktop");
    const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
    expect(pkg.scripts.predist.startsWith("node scripts/check-release-config.js && ")).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(desktop, "release.example.json"), "utf8")).sentryDsn).toBe("https://<key>@<org>.ingest.sentry.io/<project id>");
  });
});

