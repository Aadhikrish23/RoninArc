// RONINARC_OFFLINE=1 (test runs on real data): nothing leaves this PC. Each test file runs in its own process, so patching `net` here is safe.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { installOfflineGuard, isLoopbackHost, isOffline, refusedConnections } from "../src/shared/offline";
import { cloudApiUrl } from "../src/shared/runtimeMode";
import { sentryEnabled } from "../src/shared/logging/errorReporter";

test("without the switch nothing is touched", () => {
  delete process.env.RONINARC_OFFLINE;
  process.env.CLOUD_API_URL = "https://cloud.example.test/";
  process.env.SENTRY_DSN = "https://key@sentry.example.test/1";
  const original = net.Socket.prototype.connect;
  installOfflineGuard();
  assert.equal(net.Socket.prototype.connect, original);
  assert.equal(isOffline(), false);
  assert.equal(cloudApiUrl(), "https://cloud.example.test");
  assert.equal(sentryEnabled(), true);
});

test("with the switch: no cloud address, no Sentry, and every non-loopback connection is refused @negative", async () => {
  process.env.RONINARC_OFFLINE = "1";
  assert.equal(cloudApiUrl(), undefined);
  assert.equal(sentryEnabled(), false);
  installOfflineGuard();

  // an address (TEST-NET-3, never routable) and a name: both refused before anything is sent or looked up
  for (const target of [{ host: "203.0.113.7", port: 443 }, { host: "roninarc-cloud.example.test", port: 443 }]) {
    const error = await new Promise<NodeJS.ErrnoException>((resolve, reject) => {
      const socket = net.connect(target);
      socket.once("error", resolve);
      socket.once("connect", () => reject(new Error("connected")));
    });
    assert.equal(error.code, "ENETUNREACH");
  }
  // the same through http and fetch
  await assert.rejects(new Promise((resolve, reject) => http.get("http://203.0.113.7/", resolve).on("error", reject)), /ENETUNREACH|refused/);
  await assert.rejects(fetch("http://203.0.113.7/"));
  assert.deepEqual([...new Set(refusedConnections())].sort(), ["203.0.113.7", "roninarc-cloud.example.test"]);
});

test("with the switch, loopback still works (the app's own backend and databases) @positive", async () => {
  process.env.RONINARC_OFFLINE = "1";
  installOfflineGuard();
  const server = http.createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as net.AddressInfo;
    for (const host of ["127.0.0.1", "localhost"]) {
      const body = await new Promise<string>((resolve, reject) =>
        http.get({ host, port }, (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve(text));
        }).on("error", reject),
      );
      assert.equal(body, "ok", host);
    }
  } finally {
    server.close();
  }
});

test("what counts as loopback", () => {
  for (const host of ["localhost", "127.0.0.1", "127.9.9.9", "::1", "[::1]", "::ffff:127.0.0.1"]) assert.equal(isLoopbackHost(host), true, host);
  for (const host of ["10.0.0.1", "192.168.1.5", "8.8.8.8", "127.0.0.1.evil.test", "localhost.evil.test", "", undefined]) assert.equal(isLoopbackHost(host), false, String(host));
});
