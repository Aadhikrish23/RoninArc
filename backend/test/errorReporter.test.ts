import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";

// What the backend's Sentry reporter really puts on the wire. On a PC it must carry no Windows user name, profile folder
// name or computer name; RoninArc Cloud keeps its server name and paths. A stand-in on 127.0.0.1 receives everything.

/** Runs the child with a DSN pointing at a stand-in; resolves with every byte it sent. */
async function reportFrom(env: Record<string, string>) {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      bodies.push((req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(raw) : raw).toString("utf8"));
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (/proxy|^SENTRY_|^CLOUD_MODE$|^ELECTRON_EMBEDDED$|^RONINARC_OFFLINE$/i.test(key)) delete childEnv[key];
  Object.assign(childEnv, { SENTRY_DSN: `http://key@127.0.0.1:${port}/1`, LOG_DIR: path.join(os.tmpdir(), "roninarc-sentry-test-logs"), ...env });
  const child = spawn(process.execPath, ["--import", "tsx", path.join(__dirname, "fixtures", "sentry-child.ts")], { cwd: path.join(__dirname, ".."), env: childEnv, stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  server.close();
  const sent = bodies.join("\n");
  const events = sent.split("\n").flatMap((line) => {
    try {
      const value = JSON.parse(line);
      return value.exception ? [value] : [];
    } catch {
      return [];
    }
  });
  assert.equal(events.length, 1, `one error event was sent:\n${sent.slice(0, 2000)}`);
  return { sent, event: events[0] };
}

const fake = { FAKE_ACCOUNT: JSON.stringify({ username: "John Q Smith", host: "SMITHS-LAPTOP" }), USERPROFILE: "C:\\Users\\Johnny Smith", HOME: "C:\\Users\\Johnny Smith" };

for (const [where, mode] of [
  ["the packaged app", { ELECTRON_EMBEDDED: "1", SENTRY_TRACES_SAMPLE_RATE: "1" }],
  ["a PC backend that is not packaged", {}],
  ["the packaged app with CLOUD_MODE left in the environment", { ELECTRON_EMBEDDED: "1", CLOUD_MODE: "true" }],
] as const) {
  test(`${where}: no user name, profile folder name or computer name leaves`, async () => {
    const { sent, event } = await reportFrom({ ...fake, ...mode });
    assert.doesNotMatch(sent, /John|Smith|SMITHS-LAPTOP|\bperson\b/i);
    assert.equal("server_name" in event, false);
    // still useful: the error, where it happened and what it was doing
    assert.match(event.exception.values[0].value, /EPERM: operation not permitted/);
    assert.ok(event.exception.values[0].stacktrace.frames.some((f: { filename: string }) => /AppData[\\/]+Local[\\/]+Programs[\\/]+RoninArc.*server\.js$/.test(f.filename)));
    assert.equal(event.extra.phase, "test");
    assert.ok(event.breadcrumbs.length >= 2);
  });
}

test("this PC's real account and computer name do not leave", async () => {
  const { sent } = await reportFrom({ ELECTRON_EMBEDDED: "1" });
  for (const name of [os.userInfo().username, path.basename(os.homedir()), os.hostname()]) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.doesNotMatch(sent, new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu"));
  }
});

test("RoninArc Cloud keeps its server name and paths", async () => {
  const { event } = await reportFrom({ ...fake, CLOUD_MODE: "true" });
  assert.equal(event.server_name, "SMITHS-LAPTOP");
  assert.match(event.exception.values[0].value, /Johnny Smith/);
});
