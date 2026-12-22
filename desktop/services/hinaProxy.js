// desktop/services/hinaProxy.js
//
// RoninArc's own screens, with Hina as the backend. This is a small web server on this PC (127.0.0.1, a random port) that the
// screens use in place of RoninArc's own server: each request goes on to `<hina>/m/<module>/<path>` carrying the person's Hina
// sign-in. The screens never hold that sign-in.
//
// Why it is safe to have on a PC where other programs and web pages run:
//   - it listens on 127.0.0.1 only, and the Host header must be that address (a web page cannot reach it through a DNS trick);
//   - a new random secret is made at every start and is the first part of every address (`/<secret>/game`): it is given to
//     the app's own window only, and a request without it is refused before anything is read or sent on;
//   - the request's Origin, Referer and cookies are dropped, and only Hina's module path can be reached, never Hina's own pages.

const http = require("node:http");
const { randomBytes, timingSafeEqual } = require("node:crypto");

const MAX_BODY = 50 * 1024 * 1024;
// Headers that belong to one connection, or that would carry something other than the sign-in we add.
const NOT_FORWARDED = new Set(["host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "content-length", "origin", "referer", "cookie", "authorization", "te", "trailer"]);
const NOT_RETURNED = new Set(["connection", "keep-alive", "transfer-encoding", "set-cookie", "access-control-allow-origin", "access-control-allow-credentials", "access-control-expose-headers"]);

/**
 * @param baseUrl   Hina's address, e.g. http://127.0.0.1:4100
 * @param moduleId  "roninarc"
 * @param token     () => Promise<access token>
 * @param renew     () => Promise<void>: a new access token (asked after a 401, once per request)
 */
function createHinaProxy({ baseUrl, moduleId, token, renew, log = () => {} }) {
  const secret = randomBytes(24).toString("base64url");
  const upstream = new URL(baseUrl);
  const modulePath = `/m/${moduleId}`;
  let port = 0;

  const isSecret = (candidate) => {
    const a = Buffer.from(candidate);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const cors = (req) => ({
    "access-control-allow-origin": "*",
    "access-control-allow-headers": req.headers["access-control-request-headers"] || "*",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-expose-headers": "*",
    "access-control-max-age": "600",
  });

  const refuse = (res, status, text) => {
    res.writeHead(status, { "content-type": "text/plain" });
    res.end(text);
  };

  /** The address on Hina for a request, or null when it would leave the module's path. */
  function targetFor(rest) {
    let url;
    try {
      url = new URL(`${modulePath}${rest}`, upstream);
    } catch {
      return null;
    }
    if (url.origin !== upstream.origin) return null;
    if (url.pathname !== modulePath && !url.pathname.startsWith(`${modulePath}/`)) return null;
    return url;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error("too large"), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  function send(req, res, target, body, retried) {
    return token().then(
      (accessToken) =>
        new Promise((resolve) => {
          const headers = {};
          for (const [name, value] of Object.entries(req.headers)) if (!NOT_FORWARDED.has(name)) headers[name] = value;
          headers.authorization = `Bearer ${accessToken}`;
          if (body.length > 0 || !["GET", "HEAD"].includes(req.method)) headers["content-length"] = String(body.length);
          const out = http.request(
            { hostname: upstream.hostname, port: upstream.port, method: req.method, path: target.pathname + target.search, headers },
            (back) => {
              if (back.statusCode === 401 && !retried) {
                back.resume();
                renew().then(
                  () => resolve(send(req, res, target, body, true)),
                  (err) => {
                    log("hina proxy: could not renew the sign-in:", err.message);
                    answer(res, req, 401, "Signed out of Hina");
                    resolve();
                  },
                );
                return;
              }
              const returned = {};
              for (const [name, value] of Object.entries(back.headers)) if (!NOT_RETURNED.has(name)) returned[name] = value;
              res.writeHead(back.statusCode, { ...returned, ...cors(req) });
              res.flushHeaders();
              back.pipe(res); // not buffered: the assistant's reply arrives as it is written
              back.on("end", resolve);
              back.on("error", () => {
                res.destroy();
                resolve();
              });
            },
          );
          out.on("error", (err) => {
            log("hina proxy: Hina did not answer:", err.message);
            if (!res.headersSent) answer(res, req, 502, "Hina isn't answering");
            else res.destroy();
            resolve();
          });
          res.on("close", () => out.destroy());
          out.end(body);
        }),
      (err) => {
        log("hina proxy: no sign-in:", err.message);
        answer(res, req, 401, "Signed out of Hina");
      },
    );
  }

  const answer = (res, req, status, message) => {
    res.writeHead(status, { "content-type": "application/json", ...cors(req) });
    res.end(JSON.stringify({ error: message }));
  };

  const server = http.createServer(async (req, res) => {
    // Only this address, whatever name a page used to reach it.
    if (req.headers.host !== `127.0.0.1:${port}`) return refuse(res, 403, "Forbidden");
    const first = (req.url || "").split("/")[1] || "";
    if (!isSecret(first.split("?")[0])) return refuse(res, 403, "Forbidden");
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors(req));
      return res.end();
    }
    const rest = req.url.slice(first.length + 1) || "/";
    const target = targetFor(rest.startsWith("/") || rest.startsWith("?") ? rest : `/${rest}`);
    if (!target) return answer(res, req, 400, "Not a RoninArc address");
    try {
      await send(req, res, target, await readBody(req), false);
    } catch (err) {
      if (!res.headersSent) answer(res, req, err.status || 500, err.status === 413 ? "Too large" : "Could not send that to Hina");
      else res.destroy();
    }
  });

  return {
    /** Starts listening; resolves with the address the screens use (it holds the secret). */
    start: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          port = server.address().port;
          resolve({ url: `http://127.0.0.1:${port}/${secret}`, port });
        });
      }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

module.exports = { createHinaProxy };
