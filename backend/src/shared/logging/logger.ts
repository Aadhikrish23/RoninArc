import path from "node:path";
import util from "node:util";
import pino from "pino";
import { get } from "../config";
import { DailyFileStream } from "./dailyFileStream";
import { requestContext } from "./requestContext";

// backend/logs both from src/ (ts-node) and dist/ (compiled) -- the packaged
// desktop app overrides this with a folder under the user's app-data dir.
export const logDir = () => get("LOG_DIR") || path.resolve(__dirname, "../../../logs");

// Built on first use (as is the logger below), so the configuration source is in place before anything is read or created.
let file: DailyFileStream | null = null;
const logFile = () => (file ??= new DailyFileStream(logDir(), "app", Number(get("LOG_RETENTION_DAYS")) || 14));

export const appLogFile = {
  write: (line: string) => logFile().write(line),
  currentFile: () => logFile().currentFile(),
  end: () => file?.end(),
};

const LEVEL_LABEL: Record<number, string> = { 10: "TRACE", 20: "DEBUG", 30: "INFO", 40: "WARN", 50: "ERROR", 60: "FATAL" };
const OMIT_FROM_CONSOLE = new Set(["level", "time", "msg", "service", "pid", "hostname"]);

// Human-readable single line on stdout (or raw JSON with LOG_FORMAT=json).
// Either way it contains the message text, which the desktop app relies on
// to detect "Server is up and running".
const consoleStream = {
  write(line: string) {
    if (get("LOG_FORMAT") === "json") {
      process.stdout.write(line);
      return;
    }
    try {
      const entry = JSON.parse(line);
      const extras = Object.fromEntries(Object.entries(entry).filter(([k]) => !OMIT_FROM_CONSOLE.has(k)));
      const time = String(entry.time ?? "").slice(11, 19);
      const label = (LEVEL_LABEL[entry.level] ?? String(entry.level).toUpperCase()).padEnd(5);
      const tail = Object.keys(extras).length > 0 ? ` ${JSON.stringify(extras)}` : "";
      process.stdout.write(`${time} ${label} ${entry.msg ?? ""}${tail}\n`);
    } catch {
      process.stdout.write(line);
    }
  },
};

export const REDACT_PATHS = [
  "password",
  "*.password",
  "currentPassword",
  "*.currentPassword",
  "newPassword",
  "*.newPassword",
  "token",
  "*.token",
  "accessToken",
  "*.accessToken",
  "refreshToken",
  "*.refreshToken",
  "authorization",
  "*.authorization",
  "headers.authorization",
  "*.headers.authorization",
  "authorizationCode",
  "*.authorizationCode",
  "openIdParams",
  "*.openIdParams",
  "access_token",
  "*.access_token",
  "refresh_token",
  "*.refresh_token",
  "id_token",
  "*.id_token",
  "client_secret",
  "*.client_secret",
  "secret",
  "*.secret",
  "apiKey",
  "*.apiKey",
  "cookie",
  "*.cookie",
  "headers.cookie",
  "*.headers.cookie",
  "code",
  "*.code",
];

/**
 * Console output is formatted into one string before it reaches the structured log, so path
 * redaction can't see inside it. Mask the usual shapes of a secret in that text: JSON or
 * key=value pairs for token/secret/password-like names, bearer headers and long JWTs.
 */
const NAME = /(?:access_?token|refresh_?token|id_?token|token|client_?secret|secret|password|passwd|authorization(?:_?code)?|api_?key|set-cookie|cookie)/.source;
// "name": "value" / name='value' (quoted), then name: value / name=value (bare).
const QUOTED = new RegExp("([\"']?" + NAME + "[\"']?\\s*[:=]\\s*)([\"'])(?:(?!\\2).)*\\2", "gi");
const BARE = new RegExp("([\"']?" + NAME + "[\"']?\\s*[:=]\\s*)(?![\"'\\[])[^\\s,;}&]+", "gi");
export function scrubSecrets(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(QUOTED, "$1$2[REDACTED]$2")
    .replace(BARE, "$1[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[REDACTED-JWT]");
}

function buildPino() {
  const level = get("LOG_LEVEL") || (get("NODE_ENV") === "production" ? "info" : "debug");
  return pino(
    {
      level,
      base: { service: "roninarc-backend" },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
      mixin() {
        const ctx = requestContext.getStore();
        return ctx ? { requestId: ctx.requestId, ...(ctx.userId ? { userId: ctx.userId } : {}) } : {};
      },
    },
    pino.multistream([
      { level: level as pino.Level, stream: appLogFile },
      { level: level as pino.Level, stream: consoleStream },
    ]),
  );
}

const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
type Level = (typeof LEVELS)[number];
type Sink = Record<Level, (...args: any[]) => void> & { child(bindings: Record<string, unknown>): Sink };
export type AppLogger = Record<Level, pino.LogFn> & { child(bindings: Record<string, unknown>): AppLogger };

/** The host's logger, as the Hina module contract gives it (message first, then fields). */
export interface HostLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): HostLogger;
}

/** pino-style calls (`(fields, message)` or `(message)`) on a host logger. Debug lines are dropped; messages are scrubbed. */
function hostSink(host: HostLogger): Sink {
  const forward = (method: "info" | "warn" | "error") => (first: unknown, second?: string) => {
    if (typeof first === "string") return host[method](scrubSecrets(first));
    const { err, ...fields } = (first ?? {}) as Record<string, unknown>;
    if (err) fields.error = scrubSecrets(err instanceof Error ? err.message : String(err));
    host[method](scrubSecrets(second ?? ""), fields);
  };
  const silent = () => undefined;
  return {
    trace: silent,
    debug: silent,
    info: forward("info"),
    warn: forward("warn"),
    error: forward("error"),
    fatal: forward("error"),
    child: (bindings) => hostSink(host.child(bindings)),
  };
}

let root: Sink | null = null;
const rootSink = () => (root ??= buildPino() as unknown as Sink);

/** Sends everything the backend logs to the host's logger instead of this app's own files and console. */
export function useHostLogger(host: HostLogger): void {
  root = hostSink(host);
}

/** A logger that looks up where it writes when it is used, so loggers made at import time follow `useHostLogger`. */
function lazyLogger(sink: () => Sink): AppLogger {
  const facade = Object.fromEntries(
    LEVELS.map((level) => [
      level,
      (...args: unknown[]) => {
        const target = sink();
        target[level](...args);
      },
    ]),
  ) as unknown as AppLogger;
  facade.child = (bindings) => {
    let made: { from: Sink; child: Sink } | null = null;
    return lazyLogger(() => {
      const from = sink();
      if (made?.from !== from) made = { from, child: from.child(bindings) };
      return made.child;
    });
  };
  return facade;
}

export const logger = lazyLogger(rootSink);

export const moduleLogger = (module: string) => logger.child({ module });

/**
 * Routes legacy console.* calls (still used across older modules) into the
 * structured log, so nothing printed by the app is lost from the JSON files.
 */
export function bridgeConsole() {
  const consoleLogger = logger.child({ source: "console" });
  const forward = (method: "debug" | "info" | "warn" | "error") => (...args: unknown[]) =>
    consoleLogger[method](scrubSecrets(util.format(...args)));
  console.log = forward("info");
  console.info = forward("info");
  console.debug = forward("debug");
  console.warn = forward("warn");
  console.error = forward("error");
  // console.dir/trace print straight to stdout and skip the log files: route them through the same scrubbing.
  console.dir = (value: unknown, options?: util.InspectOptions) => consoleLogger.info(scrubSecrets(util.inspect(value, options)));
}
