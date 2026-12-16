import os from "node:os";

/**
 * What a problem report from somebody's PC must not carry: the Windows sign-in name, the profile folder's name (they can
 * differ and hold spaces) and the computer's name. The Sentry SDK puts them into stack frames, messages, breadcrumbs,
 * extras and `server_name` by itself. The desktop process does the same for its own reports
 * (desktop/services/crashReporter.js). Not used for RoninArc Cloud, where these name the server.
 */
function machineNames(): string[] {
  const names: string[] = [];
  for (const read of [() => os.userInfo().username, () => os.homedir().split(/[\\/]/).pop() ?? "", () => os.hostname()]) {
    try {
      names.push(read());
    } catch {
      // no such account information: the path rule below still applies
    }
  }
  const forms = names.filter(Boolean).flatMap((name) => [name, encodeURIComponent(name)]); // file:// URLs encode spaces
  return [...new Set(forms)].sort((a, b) => b.length - a.length); // longest first: a whole name before a part of it
}

/** Replaces the names (whole words only, so a short one does not eat parts of other words) and any profile folder in a path. */
export function scrubPcText(text: string, names: string[] = machineNames()): string {
  let out = text;
  for (const name of names) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"), "<user>");
  }
  // Any other account's folder: a segment followed by a separator may hold spaces; at the end of a path it may not.
  return out.replace(/([\\/]Users[\\/]+)(?:[^\\/:"'\n]+(?=[\\/])|[^\\/\s:"']+)/gi, "$1<user>");
}

/** The whole event, every string and key, with `server_name` removed. */
export function scrubPcEvent<T extends object>(event: T): T {
  const names = machineNames();
  const seen = new WeakMap<object, unknown>();
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return scrubPcText(value, names);
    if (!value || typeof value !== "object") return value;
    const done = seen.get(value);
    if (done) return done;
    const out: any = Array.isArray(value) ? [] : {};
    seen.set(value, out);
    // sdkProcessingMetadata holds the SDK's own live objects and is not sent.
    for (const [key, item] of Object.entries(value)) out[scrubPcText(key, names)] = key === "sdkProcessingMetadata" ? item : walk(item);
    return out;
  };
  const scrubbed = walk(event) as T & { server_name?: string };
  delete scrubbed.server_name;
  return scrubbed;
}
