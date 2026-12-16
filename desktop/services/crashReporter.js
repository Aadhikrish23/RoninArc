// desktop/services/crashReporter.js
//
// Automatic crash reports. When the app, its window or its background services crash, one scrubbed
// report goes to Sentry by itself; nothing to click and no zip to send. It uses Sentry's plain
// HTTP "envelope" endpoint, so there is no extra library inside the installer.
//
// The DSN comes from release.json ("sentryDsn", written at build time, never committed) or the
// SENTRY_DSN environment variable. Without one this does nothing.
//
// What is sent: the error type/message/stack, app and Windows version, and a short tag saying where
// it happened. What is never sent: passwords, tokens, API keys, email addresses, your Windows user
// name (paths become C:\Users\<user>), IP address, library or game data. Reports that can't be
// delivered (offline) wait in a small folder and go out on the next launch.

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

const QUEUE_DIR = "crash-queue";
const MAX_QUEUED = 20;
const MAX_PER_MINUTE = 10;
const SEND_TIMEOUT_MS = 8000;

/** "https://<key>@<host>/<project>" -> where to POST and the key to send. */
function parseDsn(dsn) {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, "").split("/").pop();
    if (!url.username || !projectId || !/^https?:$/.test(url.protocol)) return undefined;
    return { key: url.username, endpoint: `${url.protocol}//${url.host}/api/${projectId}/envelope/` };
  } catch {
    return undefined;
  }
}

/** This Windows account's names: the sign-in name and the profile folder's, which can differ and can hold spaces. Longest first. */
function userNames() {
  const names = [];
  for (const read of [() => os.userInfo().username, () => path.basename(os.homedir())]) {
    try {
      names.push(read());
    } catch {
      // no such account information: the path rules below still apply
    }
  }
  return [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
}

/**
 * Takes the Windows user name out wherever it stands, not only inside a path (initdb prints `owned by user "<name>"`).
 * Whole words only (no letter or digit on either side), so a short name does not eat parts of other words.
 */
function scrubUserNames(text) {
  let out = text.replace(/(owned by user )"[^"\n]*"/gi, '$1"<user>"');
  for (const name of userNames()) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"), "<user>");
  }
  return out;
}

/** Every string inside a value passed through `change`; nothing is cut or left out. */
const mapStrings = (value, change) => {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, change));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, change)]));
  return value;
};

/** Secrets, emails and the Windows user name never leave the PC. */
function scrub(text) {
  if (typeof text !== "string") return text;
  // Names first: the path rule at the end stops at a space and would leave the rest of "John Smith" behind.
  return scrubUserNames(text)
    // Account password hashes (bcrypt) can show up in a database error's row dump; anywhere they appear they go.
    .replace(/\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{20,}/g, "[hash redacted]")
    // Database errors name columns, constraints and tables (a developer needs those) but also echo the offending VALUES back: a whole row
    // ("Failing row contains (...)": user names, hashes, game titles), the text that did not parse as a number or date, ...
    .replace(/(Failing row contains )\(.*$/gim, "$1([redacted])")
    .replace(/(invalid input (?:syntax|value) for [^:\n]*:\s*).*$/gim, "$1[redacted]")
    .replace(/(malformed (?:array|record|range|multirange) literal:\s*).*$/gim, "$1[redacted]")
    .replace(/(date\/time field value out of range:\s*).*$/gim, "$1[redacted]")
    .replace(/(invalid byte sequence for encoding "[^"\n]*":\s*).*$/gim, "$1[redacted]")
    .replace(/(\bvalue )"[^"\n]*"( is out of range for type)/gi, '$1"[redacted]"$2')
    // Any other DETAIL line: every parenthesised group (except the column list after "Key ") and every 'single-quoted' text is a value.
    .replace(/(DETAIL:\s*)(.*)$/gim, (_m, label, rest) => label + rest.replace(/=\((?:[^()]|\([^()]*\))*\)/g, "=([redacted])").replace(/(?<!\bKey )\((?:[^()]|\([^()]*\))*\)/g, "([redacted])").replace(/'[^'\n]*'/g, "'[redacted]'"))
    .replace(/kg_[A-Za-z0-9_-]{8,}/g, "kg_[redacted]")
    .replace(/nvapi-[A-Za-z0-9_-]{8,}/g, "nvapi-[redacted]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[jwt redacted]")
    .replace(/([?&](?:key|api_key|token)=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/("(?:password|newPassword|currentPassword|token|accessToken|refreshToken|jwt|authorization|enrollKey)"\s*:\s*")[^"]*(")/gi, "$1[redacted]$2")
    // Postgres' own error detail ("Key (username)=(Bob) already exists."): the column stays, the value (an email, a username) goes.
    .replace(/(Key \([^)\n]*\)=)\(.*?\)(?=\s+(?:already exists|is not present|is still referenced)|\.?\s*$)/gim, "$1([redacted])")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"']+/gi, "$1<user>")
    .replace(/(\/home\/|\/Users\/)[^/\s"']+/g, "$1<user>");
}

function scrubDeep(value, depth = 0) {
  if (depth > 4) return undefined;
  if (typeof value === "string") return scrub(value).slice(0, 2000);
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrubDeep(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) out[k] = /pass|token|secret|key|auth/i.test(k) ? "[redacted]" : scrubDeep(v, depth + 1);
    return out;
  }
  return value;
}

/** Short searchable labels (for example the stage of a failed library move): a few strings, scrubbed. */
function scrubTags(tags) {
  const out = {};
  if (tags && typeof tags === "object") {
    for (const [k, v] of Object.entries(tags).slice(0, 8)) {
      if (/^[a-z_]{1,32}$/.test(k) && !/pass|token|secret|key|auth/i.test(k) && (typeof v === "string" || typeof v === "number")) out[k] = scrub(String(v)).slice(0, 200);
    }
  }
  return out;
}

/** A Sentry event from an Error (or any thrown value). */
function buildEvent({ error, message, level = "error", where = "main", extra, tags, release, environment }) {
  const err = error instanceof Error ? error : undefined;
  const text = scrub(err ? err.message : String(message ?? error ?? "Unknown error")).slice(0, 1000);
  const event = {
    event_id: crypto.randomUUID().replace(/-/g, ""),
    timestamp: Date.now() / 1000,
    platform: "node",
    level,
    release,
    environment,
    server_name: "redacted",
    tags: { ...scrubTags(tags), where, os: `${os.platform()} ${os.release()}` },
    extra: scrubDeep(extra),
    // No user, no IP: Sentry is told not to infer one.
    user: { ip_address: null },
  };
  if (err || (typeof error === "object" && error?.stack)) {
    event.exception = {
      values: [
        {
          type: scrub(String(err?.name ?? error?.name ?? "Error")).slice(0, 200),
          value: text,
          stacktrace: { frames: scrub(String(err?.stack ?? error?.stack ?? "")).split("\n").slice(1, 40).map((line) => ({ filename: line.trim().slice(0, 300) })).reverse() },
        },
      ],
    };
  } else {
    event.message = text;
  }
  return event;
}

function envelope(event, dsn) {
  const header = JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString(), dsn: undefined });
  const item = JSON.stringify(event);
  return `${header}\n${JSON.stringify({ type: "event", length: Buffer.byteLength(item) })}\n${item}\n`;
}

function post(endpoint, key, body) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(endpoint);
    } catch {
      return resolve(false);
    }
    const lib = target.protocol === "http:" ? http : https;
    const req = lib.request(
      target,
      {
        method: "POST",
        timeout: SEND_TIMEOUT_MS,
        headers: {
          "Content-Type": "application/x-sentry-envelope",
          "Content-Length": Buffer.byteLength(body),
          "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=roninarc-desktop/1, sentry_key=${key}`,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 300);
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
    req.end(body);
  });
}

/**
 * Starts the reporter. `capture(...)` is safe to call anywhere, any time: it never throws, never
 * blocks, and does nothing without a DSN.
 */
function createCrashReporter({ dsn, userDataDir, release, environment = "desktop", log = () => {}, sender = post, sendTimeoutMs = SEND_TIMEOUT_MS + 2000 }) {
  const target = dsn ? parseDsn(dsn) : undefined;
  const queueDir = path.join(userDataDir, QUEUE_DIR);
  const recent = new Map(); // message -> last sent, so a crash loop is one report
  let sentThisMinute = [];

  const enabled = () => !!target;

  const queue = (event) => {
    try {
      fs.mkdirSync(queueDir, { recursive: true });
      const files = fs.readdirSync(queueDir).sort();
      for (const old of files.slice(0, Math.max(0, files.length - MAX_QUEUED + 1))) fs.rmSync(path.join(queueDir, old), { force: true });
      fs.writeFileSync(path.join(queueDir, `${Date.now()}-${event.event_id}.json`), JSON.stringify(event));
    } catch {
      /* a full disk must not make a crash worse */
    }
  };

  // A hard cap on top of the request's own 8 s timeout: a report that is awaited before the app quits (see main.js) must never hang it.
  const deliver = async (event) => {
    let timer;
    const cap = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), sendTimeoutMs);
    });
    try {
      return (await Promise.race([sender(target.endpoint, target.key, envelope(event)), cap])) === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  /** Sends reports that were waiting from an offline launch. */
  const flushQueue = async () => {
    if (!enabled() || !fs.existsSync(queueDir)) return 0;
    let sent = 0;
    for (const name of fs.readdirSync(queueDir).sort()) {
      const file = path.join(queueDir, name);
      try {
        // Scrubbed again: a report may have been queued by a version that let the user name through.
        const event = mapStrings(JSON.parse(fs.readFileSync(file, "utf8")), scrubUserNames);
        if (!(await deliver(event))) break; // still offline: keep the rest
        fs.rmSync(file, { force: true });
        sent++;
      } catch {
        fs.rmSync(file, { force: true });
      }
    }
    return sent;
  };

  const capture = async (input) => {
    try {
      if (!enabled()) return false;
      const event = buildEvent({ ...input, release, environment });
      const sig = `${event.tags.where}:${event.exception?.values[0]?.value ?? event.message}`;
      const now = Date.now();
      if (now - (recent.get(sig) ?? 0) < 60_000) return false;
      recent.set(sig, now);
      sentThisMinute = sentThisMinute.filter((t) => now - t < 60_000);
      if (sentThisMinute.length >= MAX_PER_MINUTE) return false;
      sentThisMinute.push(now);
      log("crash report:", event.tags.where, event.exception?.values[0]?.value ?? event.message);
      if (!(await deliver(event))) queue(event);
      return true;
    } catch {
      return false;
    }
  };

  return { enabled, capture, flushQueue };
}

module.exports = { createCrashReporter, parseDsn, scrub, buildEvent, envelope };
