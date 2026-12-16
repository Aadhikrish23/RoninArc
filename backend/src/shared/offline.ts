import net from "node:net";

/**
 * Test-only switch (RONINARC_OFFLINE=1), honoured only when set: this process makes no connection except to this PC.
 * Used to run the packaged app on a copy of the owner's real data (which holds a working link to RoninArc Cloud and its
 * tokens) without any chance of reaching the live cloud, the game database, the key proxy or the error tracker.
 * Normal use never sets it, so nothing changes.
 *
 * Two layers: the callers that would start talking at startup check `isOffline()` and stay quiet (sync scheduler,
 * metadata enrichment, Sentry, the cloud address); and `installOfflineGuard()` refuses every TCP connection to a
 * non-loopback address at the socket, so a call nobody thought of (http, https, fetch, axios, the driver) fails with
 * ENETUNREACH instead of leaving the machine. A refused attempt is counted and logged (host only, never a URL).
 */
export const isOffline = () => process.env.RONINARC_OFFLINE === "1";

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\]|::ffff:127(\.\d{1,3}){3})$/i;
export const isLoopbackHost = (host: unknown) => typeof host === "string" && LOOPBACK.test(host);

const blocked: string[] = [];
/** Hosts a connection was refused for since the guard was installed (host names or addresses only, in order). */
export const refusedConnections = () => [...blocked];

let installed = false;

/** The host a `socket.connect(...)` call is for, or null for a local pipe/socket path. */
function hostOf(args: unknown[]): string | null {
  // net.connect() hands its arguments over already normalised, as [options, callback]
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object") {
    const options = first as { host?: string; path?: string; port?: unknown };
    if (options.path && options.port === undefined) return null;
    return options.host ?? "localhost";
  }
  // connect(port[, host]) or connect(path)
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) return typeof args[1] === "string" ? args[1] : "localhost";
  return null; // a pipe or socket path
}

export function installOfflineGuard(): void {
  if (installed || !isOffline()) return;
  installed = true;
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: unknown[]) {
    const host = hostOf(args);
    if (host === null || isLoopbackHost(host)) return (original as (...a: unknown[]) => net.Socket).apply(this, args);
    blocked.push(host);
    process.stderr.write(`[offline] refused a connection to ${host}\n`);
    const error = Object.assign(new Error(`RONINARC_OFFLINE: connection to ${host} refused`), { code: "ENETUNREACH" });
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof net.Socket.prototype.connect;
}
