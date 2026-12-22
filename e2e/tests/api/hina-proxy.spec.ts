import { test, expect } from "@playwright/test";
import http from "node:http";
import type { AddressInfo } from "node:net";

// desktop/services/hinaProxy.js: RoninArc's own screens with Hina as the backend. It must carry the Hina sign-in to the module,
// and nothing else on this PC (other programs, web pages) may use it.
const { createHinaProxy } = require("../../../desktop/services/hinaProxy.js");

interface Seen {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

async function setup(handler?: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void) {
  const seen: Seen[] = [];
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      if (handler) return handler(req, res, entry);
      res.writeHead(200, { "content-type": "application/json", "set-cookie": "a=b", "access-control-allow-origin": "https://evil.example" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  const upPort = (upstream.address() as AddressInfo).port;
  const state = { token: "token-1", renews: 0, renewFails: false };
  const proxy = createHinaProxy({
    baseUrl: `http://127.0.0.1:${upPort}`,
    moduleId: "roninarc",
    token: async () => state.token,
    renew: async () => {
      state.renews += 1;
      if (state.renewFails) throw new Error("no");
      state.token = `token-${state.renews + 1}`;
    },
  });
  const { url, port } = await proxy.start();
  const close = async () => {
    await proxy.close();
    upstream.closeAllConnections();
    await new Promise((r) => upstream.close(r));
  };
  return { seen, state, url, port, close };
}

/** A raw request, so the Host header and the path can be set as a hostile page or program might. */
function raw(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

test.describe("RoninArc on Hina: the forwarder (hinaProxy)", () => {
  test("a request goes to the module with the Hina sign-in, and nothing of the page's own @positive", async () => {
    const t = await setup();
    try {
      const secretPath = new URL(t.url).pathname;
      const res = await raw(t.port, `${secretPath}/game?status=plan`, {
        headers: { authorization: "Bearer roninarc-old", origin: "null", referer: "file:///x", cookie: "s=1", "x-request-id": "r1", accept: "application/json" },
      });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ ok: true });
      const got = t.seen[0];
      expect(got.url).toBe("/m/roninarc/game?status=plan");
      expect(got.headers.authorization).toBe("Bearer token-1");
      expect(got.headers.origin).toBeUndefined();
      expect(got.headers.referer).toBeUndefined();
      expect(got.headers.cookie).toBeUndefined();
      expect(got.headers["x-request-id"]).toBe("r1");
      // what comes back: the module's answer, no cookies, and the app's own page may read it
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.headers["access-control-allow-origin"]).toBe("*");
    } finally {
      await t.close();
    }
  });

  test("a body is passed on whole, and a preflight is answered without reaching Hina @positive", async () => {
    const t = await setup();
    try {
      const secretPath = new URL(t.url).pathname;
      const pre = await raw(t.port, `${secretPath}/game`, { method: "OPTIONS", headers: { "access-control-request-headers": "authorization,content-type" } });
      expect(pre.status).toBe(204);
      expect(pre.headers["access-control-allow-headers"]).toBe("authorization,content-type");
      expect(t.seen).toHaveLength(0);
      const body = JSON.stringify({ title: "Elden Ring" });
      const res = await raw(t.port, `${secretPath}/game/add`, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(res.status).toBe(200);
      expect(t.seen[0].method).toBe("POST");
      expect(t.seen[0].body).toBe(body);
    } finally {
      await t.close();
    }
  });

  test("without the secret, with a wrong one, or under another name, nothing is sent on @negative", async () => {
    const t = await setup();
    try {
      const secret = new URL(t.url).pathname.slice(1);
      expect((await raw(t.port, "/game")).status).toBe(403);
      expect((await raw(t.port, `/${secret.slice(0, -1)}x/game`)).status).toBe(403);
      expect((await raw(t.port, `/${secret}x/game`)).status).toBe(403);
      expect((await raw(t.port, "/")).status).toBe(403);
      // a page that reached it through another name (DNS rebinding) is refused even with the secret
      expect((await raw(t.port, `/${secret}/game`, { headers: { host: `evil.example:${t.port}` } })).status).toBe(403);
      expect((await raw(t.port, `/${secret}/game`, { headers: { host: "localhost" } })).status).toBe(403);
      expect(t.seen).toHaveLength(0);
      // a refusal says nothing a page could read
      expect((await raw(t.port, "/game", { headers: { origin: "https://evil.example" } })).headers["access-control-allow-origin"]).toBeUndefined();
    } finally {
      await t.close();
    }
  });

  test("only the module's own path can be reached, never Hina's other pages @negative", async () => {
    const t = await setup();
    try {
      const secret = new URL(t.url).pathname.slice(1);
      for (const rest of ["/../../hina/auth/me", "/%2e%2e/%2e%2e/hina/auth/me", "/..%2f..%2fhina"]) {
        const res = await raw(t.port, `/${secret}${rest}`);
        expect([400, 200]).toContain(res.status);
      }
      // whatever was sent on stayed under /m/roninarc
      expect(t.seen.every((s) => s.url?.startsWith("/m/roninarc"))).toBe(true);
      expect((await raw(t.port, `/${secret}//evil.example/x`)).status).toBeLessThan(500);
      expect(t.seen.every((s) => s.url?.startsWith("/m/roninarc"))).toBe(true);
    } finally {
      await t.close();
    }
  });

  test("a 401 renews the sign-in once and repeats the request with its body; a failed renewal says signed out @negative", async () => {
    let calls = 0;
    const t = await setup((_req, res, seen) => {
      calls += 1;
      if (seen.headers.authorization === "Bearer token-1") {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end("{}");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ got: seen.body }));
    });
    try {
      const secretPath = new URL(t.url).pathname;
      const res = await raw(t.port, `${secretPath}/game/add`, { method: "POST", body: "hello" });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ got: "hello" });
      expect(t.state.renews).toBe(1);
      expect(calls).toBe(2);
      // an expired sign-in that cannot be renewed
      t.state.token = "token-1";
      t.state.renewFails = true;
      const out = await raw(t.port, `${secretPath}/game`);
      expect(out.status).toBe(401);
      expect(calls).toBe(3); // asked once, no repeat
    } finally {
      await t.close();
    }
  });

  test("a reply that is still being written reaches the page as it is written (the assistant) @positive", async () => {
    const t = await setup((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: one\n\n");
      setTimeout(() => {
        res.write("data: two\n\n");
        res.end();
      }, 600);
    });
    try {
      const secretPath = new URL(t.url).pathname;
      const times: number[] = [];
      const start = Date.now();
      await new Promise<void>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: t.port, path: `${secretPath}/ai/chat`, headers: { host: `127.0.0.1:${t.port}` } }, (res) => {
          res.on("data", () => times.push(Date.now() - start));
          res.on("end", () => resolve());
        });
        req.on("error", reject);
        req.end();
      });
      expect(times.length).toBeGreaterThanOrEqual(2);
      expect(times[0]).toBeLessThan(450); // the first part did not wait for the end
    } finally {
      await t.close();
    }
  });

  test("when Hina does not answer, the page gets a plain error @negative", async () => {
    const t = await setup();
    const secretPath = new URL(t.url).pathname;
    // stop Hina, keep the forwarder
    const down = createHinaProxy({ baseUrl: "http://127.0.0.1:9", moduleId: "roninarc", token: async () => "x", renew: async () => {} });
    const { url, port } = await down.start();
    try {
      const res = await raw(port, `${new URL(url).pathname}/game`);
      expect(res.status).toBe(502);
      expect(JSON.parse(res.body).error).toMatch(/Hina/);
    } finally {
      await down.close();
      await t.close();
    }
    expect(secretPath).toBeTruthy();
  });
});
