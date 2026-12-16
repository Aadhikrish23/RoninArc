// desktop/services/offline.js
//
// Test-only switch (RONINARC_OFFLINE=1), honoured only when set. With it the app makes no connection except to this PC.
// It exists so the packaged app can be run on a copy of the owner's real data, which holds a working link to RoninArc Cloud
// with its tokens, without any chance of reaching the live cloud, the key proxy (enrollment), the update server, the game
// database or the error tracker. Normal use never sets it, so nothing changes.
//
// Layers in the main process (the backend, a separate process, has its own: backend/src/shared/offline.ts):
//   - the callers that talk at startup check isOffline() and stay quiet (key-proxy enrollment, update checks, crash reports,
//     the cloud address and Sentry address handed to the backend)
//   - Chromium (the window, net.fetch): every host name resolves to "not found" except localhost, and every request to a
//     non-loopback address is cancelled before it is sent (a literal IP skips the resolver, so the resolver rule alone is not enough)
//   - Node (fetch, http in this process): a TCP connection to a non-loopback address is refused at the socket
const net = require("node:net");

const isOffline = () => process.env.RONINARC_OFFLINE === "1";

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\]|::ffff:127(\.\d{1,3}){3})$/i;
const isLoopbackHost = (host) => typeof host === "string" && LOOPBACK.test(host);

/** Requests a page may make with no network: its own files, inline data, devtools. */
const LOCAL_SCHEMES = new Set(["file:", "data:", "blob:", "devtools:", "chrome-extension:", "chrome:", "about:"]);

/** Should this URL be cancelled in offline mode? Anything that is not a local scheme or a loopback host. */
function isBlockedUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (LOCAL_SCHEMES.has(parsed.protocol)) return false;
  return !isLoopbackHost(parsed.hostname);
}

/** Chromium switches; call before app is ready. */
function applyChromiumSwitches(app) {
  if (!isOffline()) return;
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1");
  // no proxy auto-detection, no background network from the browser engine itself
  app.commandLine.appendSwitch("no-proxy-server");
  app.commandLine.appendSwitch("disable-background-networking");
}

const refused = [];
/** Hosts and URLs' hosts refused so far (hosts only, never a full URL). */
const refusedRequests = () => [...refused];

/** Cancels every non-loopback request of a session. Call after app is ready, on each session in use. */
function guardSession(session, log = () => {}) {
  if (!isOffline()) return;
  session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (isBlockedUrl(details.url)) {
      let host = "?";
      try {
        host = new URL(details.url).hostname;
      } catch {
        // keep "?"
      }
      refused.push(host);
      log("offline: cancelled a request to", host);
      callback({ cancel: true });
    } else {
      callback({});
    }
  });
}

let guarded = false;
/** Refuses non-loopback TCP connections made by Node code in this process. */
function installNetGuard(log = () => {}) {
  if (guarded || !isOffline()) return;
  guarded = true;
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function patchedConnect(...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    let host = null; // null: a pipe/socket path
    if (first && typeof first === "object") {
      if (!(first.path && first.port === undefined)) host = first.host ?? "localhost";
    } else if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
      host = typeof args[1] === "string" ? args[1] : "localhost";
    }
    if (host === null || isLoopbackHost(host)) return original.apply(this, args);
    refused.push(host);
    log("offline: refused a connection to", host);
    const error = Object.assign(new Error(`RONINARC_OFFLINE: connection to ${host} refused`), { code: "ENETUNREACH" });
    process.nextTick(() => this.destroy(error));
    return this;
  };
}

module.exports = { isOffline, isLoopbackHost, isBlockedUrl, applyChromiumSwitches, guardSession, installNetGuard, refusedRequests };
