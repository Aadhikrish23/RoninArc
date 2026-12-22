// desktop/services/sessionWatch.js
//
// The games RoninArc launched and whose play session is still to be ended, kept in a file: closing
// RoninArc (or a save that fails) must not lose the session. An entry is "running" until the game is
// gone, then holds the time it ended until the app's window says that was saved.

const fs = require("node:fs");
const tracker = require("./gameTracker");

/** How long to wait for the window to say an end was saved before sending it again. */
const RESEND_MS = 15_000;

function read(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    return new Map(Object.entries(saved).map(([id, e]) => [id, { ...e, beforePaths: new Set(e.beforePaths || []), misses: 0, sentAt: 0 }]));
  } catch {
    return new Map(); // no file yet, or a damaged one
  }
}

function createSessionWatch({ file, log = () => {}, now = Date.now }) {
  const entries = read(file);
  let listFailed = false;

  const save = () => {
    const plain = {};
    for (const [id, { sentAt, matched, misses, beforePaths, ...rest }] of entries) plain[id] = { ...rest, beforePaths: [...beforePaths] };
    try {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(plain));
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
      log("[game-tracker] could not save the watch file:", err.message);
    }
  };

  const close = (id, entry, at) => {
    entry.endedAt = new Date(at).toISOString();
    entry.sentAt = now();
    return { gameId: id, endedAt: entry.endedAt };
  };

  /** One game: is it still running? */
  function look(id, entry, processes) {
    const folder = entry.gameDir;
    const state = tracker.check(entry, processes, now());
    if (entry.gameDir && entry.gameDir !== folder) log(`[game-tracker] ${id} found its folder: ${entry.gameDir}`);
    // What keeps the session open, whenever that changes: the first thing to look at when one doesn't end.
    const matched = processes ? tracker.matching(entry, processes).join(", ") : entry.matched;
    if (matched && matched !== entry.matched) log(`[game-tracker] ${id} running: ${matched}`);
    entry.matched = matched;
    if (state !== "closed") return null;
    log(`[game-tracker] ${id} closed; ${entry.seen ? `last seen ${new Date(entry.lastSeen).toISOString()}` : "never seen running"}`);
    // The session ends when the game was last seen, not when this check noticed it was gone.
    return close(id, entry, entry.lastSeen);
  }

  return {
    get size() {
      return entries.size;
    },
    needsProcessList: () => [...entries.values()].some((e) => !e.endedAt),

    start(gameId, tracking) {
      entries.set(gameId, tracking);
      save();
    },

    /** Returns the ends to (re)send to the window. `processes` null: the list couldn't be read. */
    check(processes) {
      const ended = [];
      if (this.needsProcessList()) {
        if (!processes && !listFailed) log("[game-tracker] couldn't read the running programs; trying again");
        listFailed = !processes;
      }
      for (const [id, entry] of entries) {
        if (!entry.endedAt) {
          const end = look(id, entry, processes);
          if (end) ended.push(end);
        } else if (now() - entry.sentAt >= RESEND_MS) {
          entry.sentAt = now();
          ended.push({ gameId: id, endedAt: entry.endedAt });
        }
      }
      save();
      return ended;
    },

    has: (gameId) => entries.has(gameId),

    /**
     * The game is being started again: if it is no longer running, its session ends now (at the time it was last seen) instead of
     * after the usual run of checks, which a game closed while RoninArc was shut can still be waiting out. A game started a moment
     * ago and not yet seen is left alone. `processes` null: the list couldn't be read, nothing changes. Returns the end, or null.
     */
    releaseIfGone(gameId, processes) {
      const entry = entries.get(gameId);
      if (!entry || entry.endedAt || !processes) return null;
      const state = tracker.check(entry, processes, now());
      if (state === "running" || (state === "waiting" && !entry.seen)) return null;
      log(`[game-tracker] ${gameId} closed (asked to start again); ${entry.seen ? `last seen ${new Date(entry.lastSeen).toISOString()}` : "never seen running"}`);
      const end = close(gameId, entry, entry.lastSeen);
      save();
      return end;
    },

    /** "End session": the player says the game is over, whatever the process list says. */
    finish(gameId) {
      const entry = entries.get(gameId);
      if (!entry) return null;
      if (entry.endedAt) return { gameId, endedAt: entry.endedAt };
      log(`[game-tracker] ${gameId} ended by hand`);
      const end = close(gameId, entry, now());
      save();
      return end;
    },

    /** The window saved this end (or there was nothing to save). */
    saved(gameId, endedAt) {
      if (entries.get(gameId)?.endedAt !== endedAt) return;
      entries.delete(gameId);
      save();
    },

    status() {
      const all = [...entries];
      return {
        running: all.filter(([, e]) => !e.endedAt).map(([id]) => id),
        ended: all.filter(([, e]) => e.endedAt).map(([gameId, e]) => ({ gameId, endedAt: e.endedAt })),
      };
    },
  };
}

module.exports = { createSessionWatch, RESEND_MS };
