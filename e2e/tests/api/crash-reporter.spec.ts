import { test, expect } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createCrashReporter, parseDsn, scrub } = require("../../../desktop/services/crashReporter");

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
});
