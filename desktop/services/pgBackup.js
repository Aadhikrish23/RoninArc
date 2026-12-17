// desktop/services/pgBackup.js
//
// Backup of the PC app's Postgres data by cold copy: stop the server cleanly, copy the data folder (and the install's
// password file, without which the copy cannot be opened), start the server again. The Gate A spike measured 1.7 s of
// downtime for a 49 MB folder and a restored copy identical in every table. A cold copy is what the shipped binaries allow:
// the package has no pg_dump or pg_basebackup, and an online file backup needs wal_level=replica (the app runs `minimal`).
//
// Not wired into any app feature yet: RoninArc has no backup feature today (the old one never existed in code), and the real
// switch-over, together with a version-independent logical dump for upgrades, belongs to Tasks 13 and 14.
const fs = require("node:fs");
const path = require("node:path");
const { startPostgres, INIT_DONE } = require("./postgres");

// A running server's own bookkeeping: copying it would make the copy look like a live server.
const SKIP = new Set(["postmaster.pid", "postmaster.opts"]);

function folderSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? folderSize(full) : fs.statSync(full).size;
  }
  return total;
}

// Keep the filter: on Node 22 (the app's Electron) cpSync without one garbles or crashes on non-ASCII paths.
function copyCluster(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (source) => !SKIP.has(path.basename(source)) });
}

/**
 * Backs up a running server (started with startPostgres) into `destDir` (created; must not hold a backup already):
 * destDir/pgdata and destDir/pg-password. The server is stopped for the copy and started again on the same port, so a
 * backend that reconnects on its own keeps working. Returns { backup: { dir, bytes, copyMs, downtimeMs }, instance } where
 * `instance` is the NEW handle: use it from now on (the old one is stopped).
 */
async function coldBackup(instance, destDir) {
  const options = instance.options;
  if (!options) throw new Error("coldBackup needs a handle returned by startPostgres.");
  const dest = path.resolve(destDir);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) throw new Error(`${dest} is not empty.`);
  const partial = `${dest}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: true });

  const stopped = Date.now();
  const outcome = instance.stop();
  if (!outcome.graceful) throw new Error("The database did not stop cleanly, so it was not copied. It will start again on its own the next time the app runs.");
  let copyMs = 0;
  let failure = null;
  try {
    const copyStart = Date.now();
    copyCluster(instance.realDataDir, path.join(partial, "pgdata"));
    const passwordFile = options.passwordFile ?? path.join(path.dirname(instance.realDataDir), "pg-password");
    fs.copyFileSync(passwordFile, path.join(partial, "pg-password"));
    copyMs = Date.now() - copyStart;
  } catch (err) {
    failure = err;
  }
  // Always bring the database back, even when the copy failed.
  const restarted = await startPostgres({ ...options, port: instance.port });
  const downtimeMs = Date.now() - stopped;
  if (failure) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw Object.assign(failure, { instance: restarted });
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(partial, dest);
  return { backup: { dir: dest, bytes: folderSize(dest), copyMs, downtimeMs }, instance: restarted };
}

/**
 * Puts a backup made by coldBackup in place of `dataDir` (and `passwordFile`, default next to dataDir). The server must not be
 * running. What was there is kept beside it as `<dataDir>.before-restore`, replacing an older one. Start the server afterwards.
 */
function restoreColdBackup({ backupDir, dataDir, passwordFile }) {
  const source = path.join(path.resolve(backupDir), "pgdata");
  if (!fs.existsSync(path.join(source, "PG_VERSION")) || !fs.existsSync(path.join(path.resolve(backupDir), "pg-password"))) {
    throw new Error(`${backupDir} is not a RoninArc database backup.`);
  }
  const target = path.resolve(dataDir);
  const pidFile = path.join(target, "postmaster.pid");
  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, "utf8").split(/\r?\n/)[0]);
    try {
      if (pid > 0 && process.kill(pid, 0)) throw new Error("The database is running: stop it before restoring.");
    } catch (err) {
      if (err.code !== "ESRCH") throw err;
    }
  }
  const pwFile = passwordFile ? path.resolve(passwordFile) : path.join(path.dirname(target), "pg-password");
  const aside = `${target}.before-restore`;
  fs.rmSync(aside, { recursive: true, force: true });
  if (fs.existsSync(target)) fs.renameSync(target, aside);
  copyCluster(source, target);
  // The copy leaves out postmaster.opts, and a backup of a cluster made before the completion marker existed has no marker either:
  // without one of the two, the next start would take the restored folder for a cut-short initdb and clear it. A backup holds
  // PG_VERSION (checked above), so it is a finished cluster.
  if (!fs.existsSync(path.join(target, INIT_DONE))) fs.writeFileSync(path.join(target, INIT_DONE), `${new Date().toISOString()} restored\n`);
  fs.copyFileSync(path.join(path.resolve(backupDir), "pg-password"), pwFile);
  return { dataDir: target, keptAs: fs.existsSync(aside) ? aside : null };
}

module.exports = { coldBackup, restoreColdBackup };
