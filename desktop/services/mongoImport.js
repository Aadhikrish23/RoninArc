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

/** Copies the old folder for mongod to run on. mongod.lock is not copied (a dead server's lock only makes the next start warn). */
async function copyOldFolder(userData) {
  const p = paths(userData);
  await fs.promises.rm(p.copyDir, { recursive: true, force: true });
  await fs.promises.cp(p.oldDir, p.copyDir, { recursive: true, filter: (source) => path.basename(source) !== "mongod.lock" });
  return p.copyDir;
}

function removeCopy(userData) {
  fs.rmSync(paths(userData).copyDir, { recursive: true, force: true });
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

module.exports = { paths, needsImport, markImported, copyOldFolder, removeCopy, lineReader, classifyLine, OLD_DIR, COPY_DIR, FLAG };
