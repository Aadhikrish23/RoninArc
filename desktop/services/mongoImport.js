// desktop/services/mongoImport.js
//
// First start of 3.0.0 on a PC that has a library in the old bundled MongoDB (<userData>/mongodb-data): the library is moved
// into Postgres once. main.js starts the bundled mongod, hands the backend its address, and the backend does the move
// (backend/src/db/importMongo.ts) in one transaction. This file holds the decisions around it.
//
// The old folder is never opened by mongod: it is COPIED to <userData>/mongo-import-copy and mongod runs on the copy. A
// mongod that was killed (Windows has no SIGTERM: Node's kill() is TerminateProcess, so 2.3.0 ended mongod that way on every
// quit) leaves a journal to replay on the next start, which writes into the folder; the copy takes those writes. The old
// folder stays exactly as 2.3.0 left it, so a reinstall of 2.3.0 finds the library untouched. It is never deleted here
// (3.1.0 decides that). The copy is removed as soon as the import is over, or at the next start if a quit left it behind.
//
// "Already imported" has two witnesses. The truth is the database: the backend checks the marker row `mongo_import` before
// it reads anything, so no start can ever import twice. The file <userData>/pgdata/.imported only spares a start the cost of
// running mongod. It lives INSIDE pgdata on purpose: it describes that database and has to share its fate. If pgdata is
// replaced by a restored backup, the flag comes with the state it describes; if pgdata is cleared (an initdb that never
// finished, see postgres.js), the flag goes with it and the library is imported again from the old folder, which is right.
// postgres.js only looks at PG_VERSION, postmaster.opts and its own marker, so an extra file is never misread, and a missing
// flag over a database that is already imported costs one mongod start and is then rewritten.
const fs = require("node:fs");
const path = require("node:path");

const OLD_DIR = "mongodb-data";
const COPY_DIR = "mongo-import-copy";
const FLAG = ".imported";

/** Where things are, for a userData folder. */
function paths(userData) {
  return { oldDir: path.join(userData, OLD_DIR), copyDir: path.join(userData, COPY_DIR), pgdata: path.join(userData, "pgdata"), flag: path.join(userData, "pgdata", FLAG) };
}

/** Is there an old library to move? (An old folder, and no flag saying it was moved already.) */
function needsImport(userData) {
  const p = paths(userData);
  if (!fs.existsSync(p.oldDir) || !fs.statSync(p.oldDir).isDirectory()) return false;
  return !fs.existsSync(p.flag);
}

/** Says the library has been moved. The pgdata folder exists by the time this is called (the backend ran against it). */
function markImported(userData, detail = "") {
  const p = paths(userData);
  fs.mkdirSync(p.pgdata, { recursive: true });
  fs.writeFileSync(p.flag, `${new Date().toISOString()}${detail ? ` ${detail}` : ""}\n`);
}

const sameOrInside = (inner, outer) => {
  const a = path.resolve(inner).toLowerCase();
  const b = path.resolve(outer).toLowerCase();
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
};

/** Every path under `dir` (not following links), links included. */
function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    yield full;
    if (entry.isDirectory() && !entry.isSymbolicLink()) yield* walk(full);
  }
}

/**
 * Deletes a folder without ever following a link out of it: a symlink or junction (at the top or anywhere inside) is removed as
 * the link it is, never its target. (`fs.rm` recursive is not relied on for this: what it does at a Windows junction depends on the Node version.)
 */
function removeTreeNoFollow(target, io = fs) {
  let stat;
  try {
    stat = io.lstatSync(target);
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  if (stat.isSymbolicLink()) {
    // a directory junction/symlink is removed with rmdir on Windows, a file symlink with unlink; neither touches the target
    try {
      io.rmdirSync(target);
    } catch {
      io.unlinkSync(target);
    }
    return;
  }
  if (stat.isDirectory()) {
    for (const name of io.readdirSync(target)) removeTreeNoFollow(path.join(target, name), io);
    clearingReadOnly(() => io.rmdirSync(target), target, 0o777, io);
    return;
  }
  clearingReadOnly(() => io.unlinkSync(target), target, 0o666, io);
}

/**
 * Runs a delete; if Windows refuses it because of the read-only attribute (EPERM/EACCES), clears that attribute once and tries again
 * (what `fs.rm` does). Only ever called on a real file or folder (never on a link: chmod would follow it).
 */
function clearingReadOnly(remove, target, mode, io) {
  try {
    remove();
  } catch (err) {
    if (err.code !== "EPERM" && err.code !== "EACCES") throw err;
    try {
      io.chmodSync(target, mode);
    } catch {
      throw err;
    }
    remove();
  }
}

/**
 * Copies the old folder for mongod to run on, as a real and independent copy WHATEVER `mongodb-data` is (a plain folder, a junction or
 * symlink to somewhere else, or a folder with links inside it): links are followed and their contents copied (`dereference`), because
 * a copy that is itself a link to the original would let mongod replay its journal into the user's own folder. Afterwards it checks that
 * nothing in the copy is a link and that the copy and the original do not overlap on disk; if that fails it deletes the copy and throws
 * (the caller shows the "couldn't move your library" dialog and nothing has been written to the original).
 * mongod.lock is not copied (a dead server's lock only makes the next start warn).
 */
async function copyOldFolder(userData) {
  const p = paths(userData);
  removeTreeNoFollow(p.copyDir); // a leftover (even a link) from an earlier start; only the link or the folder itself goes
  const realOld = fs.realpathSync(p.oldDir);
  await fs.promises.cp(p.oldDir, p.copyDir, { recursive: true, dereference: true, filter: (source) => path.basename(source) !== "mongod.lock" });
  try {
    if (fs.lstatSync(p.copyDir).isSymbolicLink()) throw new Error("the copy is a link");
    for (const entry of walk(p.copyDir)) if (fs.lstatSync(entry).isSymbolicLink()) throw new Error("the copy contains a link");
    const realCopy = fs.realpathSync(p.copyDir);
    if (sameOrInside(realCopy, realOld) || sameOrInside(realOld, realCopy)) throw new Error("the copy and the old folder overlap");
  } catch (err) {
    removeTreeNoFollow(p.copyDir);
    throw new Error(`The copy of the old library is not independent of the original (${err.message}); nothing was imported.`);
  }
  return p.copyDir;
}

/** Deletes the temporary copy (links inside it are removed as links, never followed). Retries for a mongod still letting go of a file. */
function removeCopy(userData, { retries = 0, delayMs = 300 } = {}) {
  const dir = paths(userData).copyDir;
  for (let attempt = 0; ; attempt++) {
    try {
      return removeTreeNoFollow(dir);
    } catch (err) {
      if (attempt >= retries) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

/**
 * removeCopy for the start-up path: the copy is housekeeping, so a copy that cannot be removed right now (a file an antivirus holds)
 * is logged and left for the next start, and never stops the app from opening. Returns true when the copy is gone.
 */
function removeCopyQuietly(userData, log = () => {}, options = {}) {
  try {
    removeCopy(userData, options);
    return true;
  } catch (err) {
    log("import: could not remove the temporary copy (it will be tried again next start):", err && err.message ? err.message : String(err));
    return false;
  }
}

/** Reads the backend's stdout in whole lines (a marker can arrive split across two chunks). */
function lineReader(onLine) {
  let rest = "";
  return (chunk) => {
    rest += chunk.toString();
    let at;
    while ((at = rest.indexOf("\n")) >= 0) {
      onLine(rest.slice(0, at));
      rest = rest.slice(at + 1);
    }
    if (rest.length > 20000) rest = rest.slice(-2000); // a line with no end: keep only the tail
  };
}

/**
 * The lines the backend prints about the import (backend/src/server.ts): "import started" | "import done" | "import skipped" |
 * "import failed". Only a line whose MESSAGE is one of those counts (console format `HH:MM:SS INFO import done`, or JSON `"msg":"import done"`),
 * so an error text that happens to contain the words cannot pass for one.
 */
function classifyLine(line) {
  const match = /^\d{2}:\d{2}:\d{2} +[A-Z]+ +import (started|done|skipped|failed)\b/.exec(line) ?? /"msg":"import (started|done|skipped|failed)\b/.exec(line);
  return match ? match[1] : null;
}

const LOG_LINE_START = /^(?:\d{2}:\d{2}:\d{2} |\{)/;
const FAILURE_MAX_LINES = 20;
const FAILURE_MAX_CHARS = 3000;

/**
 * Collects what the backend printed about WHY the import failed: the `import failed: <message>` line and, when the message runs over
 * several lines (a database error does), the lines after it, up to the next log line. Feed it every stdout line with its
 * `classifyLine` result. `text()` is raw: crashReporter.scrub() runs over it before anything leaves the PC.
 */
function createFailureCapture() {
  let lines = [];
  let collecting = false;
  return {
    line(line, kind) {
      if (kind === "failed") {
        let text = line;
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed.msg === "string") text = parsed.msg;
        } catch {
          /* the console format: HH:MM:SS ERROR import failed: <message> */
        }
        const at = text.indexOf("import failed");
        lines = [text.slice(at + "import failed".length).replace(/^:\s*/, "")];
        collecting = true;
      } else if (collecting) {
        if (LOG_LINE_START.test(line) || lines.length >= FAILURE_MAX_LINES) collecting = false;
        else if (line.trim()) lines.push(line.trim());
      }
    },
    text: () => lines.join(" | ").slice(0, FAILURE_MAX_CHARS),
  };
}

/**
 * What goes to crashReporter.capture() when the library move fails: the importer's own error text (for example `coll.field (document <_id>)`
 * from the backend), the stage it failed in (copy | mongod-start | import) and the app version, so a developer can fix it from the report alone.
 * Nothing here is private by itself, and crashReporter scrubs every string (emails, user names, tokens, `Key (...)=(...)` values) on the way out.
 */
function importFailureReport({ error, importError = "", stage, version }) {
  const startError = String(error && error.message ? error.message : error ?? "");
  return {
    message: `Library import failed (${stage}): ${importError || startError}`.slice(0, 1000),
    where: "import.failed",
    level: "fatal",
    tags: { import_stage: stage, app_version: version },
    extra: { stage, appVersion: version, importError, startError },
  };
}

module.exports = { createFailureCapture, importFailureReport, paths, needsImport, markImported, copyOldFolder, removeCopy, removeCopyQuietly, removeTreeNoFollow, lineReader, classifyLine, OLD_DIR, COPY_DIR, FLAG };
