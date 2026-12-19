import { randomBytes } from "node:crypto";

const ID_PATTERN = /^[0-9a-f]{24}$/;

/** A 24-character lowercase hex id: 8 hex of Unix seconds, then 16 random hex, so ids sort roughly by creation time like ObjectIds. */
export function newId(): string {
  const seconds = Math.floor(Date.now() / 1000) >>> 0;
  return seconds.toString(16).padStart(8, "0") + randomBytes(8).toString("hex");
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A user id: this app's own 24-hex id, or the uuid a host with its own accounts uses. Row ids are always `isId`. */
export function isUserId(value: unknown): value is string {
  return isId(value) || (typeof value === "string" && UUID_PATTERN.test(value));
}
