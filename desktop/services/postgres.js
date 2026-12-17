// desktop/services/postgres.js
//
// The PC app's database server: a real postgres.exe (PostgreSQL 17, trimmed copy in resources/postgres-bin, see
// scripts/fetch-postgres.js) that the Electron main process starts and stops, exactly like mongod. The backend
// connects to it with DATABASE_URL (the same code path RoninArc Cloud uses).
//
// Decisions behind this file are measured in the Gate A spike (.superpowers/sdd/2026-12-15-postgres-migration/pg-spike-report.md):
//   - loopback only, scram-sha-256 with a random per-install password kept in <userData>/pg-password
//   - the settings in SETTINGS keep the server at 5 processes and about 23 MB (fair measure) idle
//   - first start: initdb (synced to disk: a power cut right after the first start must not leave a broken cluster that is never re-made),
//     the default `postgres` database (no CREATE DATABASE)
//   - a fresh free port at every start (a fixed one can be taken; a listener on 0.0.0.0 does not block 127.0.0.1)
//   - stop with `pg_ctl stop -m fast` (0.15 s). Node's child.kill() is TerminateProcess on Windows: a crash, not a stop
//   - postgres.exe refuses to run with administrator rights ("run as administrator", or UAC switched off), unlike initdb.exe
//     which drops them itself. Then, and only then, it is started through `pg_ctl start`, which gives it a restricted token
//   - postgres.exe and initdb.exe read their command line in the ANSI code page: a data folder with other characters
//     in its name is reached through an ASCII directory junction (no admin rights needed)
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

/** `-c` flags for the postmaster, verbatim from the spike report. Durability settings (fsync etc.) stay at their defaults. */
const SETTINGS = [
  "listen_addresses=127.0.0.1",
  "shared_buffers=16MB",
  "max_connections=20",
  "work_mem=2MB",
  "maintenance_work_mem=8MB",
  "autovacuum_max_workers=1",
  "autovacuum_work_mem=8MB",
  "max_worker_processes=2",
  "max_parallel_workers=0",
  "max_parallel_workers_per_gather=0",
  "max_parallel_maintenance_workers=0",
  "max_logical_replication_workers=0",
  "max_sync_workers_per_subscription=0",
  "max_wal_senders=0",
  "wal_level=minimal",
  "wal_buffers=1MB",
  "min_wal_size=32MB",
  "max_wal_size=128MB",
  "effective_cache_size=128MB",
  "huge_pages=off",
  "jit=off",
  "track_io_timing=off",
  "log_min_messages=warning",
  "log_line_prefix=%t [%p] ",
];

const USER = "postgres";
const DATABASE = "postgres";
const MAX_ATTEMPTS = 3;
const MAX_LOG_BYTES = 2 * 1024 * 1024;
/**
 * Written into the data folder once initdb has finished. initdb creates PG_VERSION FIRST, long before global/pg_control and
 * the template databases exist, so PG_VERSION alone does not mean "a usable cluster": a cut-short initdb leaves it behind.
 */
const INIT_DONE = ".roninarc-initdb-done";

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isAscii = (text) => /^[\x00-\x7f]*$/.test(text);

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function lastLines(text, count = 12) {
  return text.trim().split(/\r?\n/).slice(-count).join("\n");
}

function readFrom(file, offset = 0) {
  try {
    return fs.readFileSync(file).subarray(offset).toString("utf8");
  } catch {
    return "";
  }
}

// ── Paths ──────────────────────────────────────────────────────────────────────

function defaultJunctionRoots() {
  return [process.env.LOCALAPPDATA, process.env.ProgramData, os.tmpdir(), "C:\\Users\\Public"].filter(Boolean);
}

/**
 * The path to hand to postgres.exe, initdb.exe and pg_ctl.exe. Those read their command line in the system ANSI code
 * page, so a name with any other character fails. A path that is plain ASCII is returned as is (the rule is stricter than
 * the code page itself: an "ä" would be fine on a Western PC, but an ASCII-only test is the same on every PC).
 *
 * Any other path is reached through an NTFS directory junction (no admin rights needed) under <root>\RoninArc\pgjunction
 * that points at the target's PARENT folder; `<junction>\<last name>` is returned. The junction must not be the data folder
 * itself: Postgres follows a junction by reading the target's name back in the ANSI code page, so a junction straight to a
 * non-ANSI folder fails with "could not access directory" (measured). Through a parent junction the operating system
 * resolves the path and Postgres never sees the foreign name. The last name must be ASCII (ours always are: pgdata,
 * postgres-bin). The folder must exist.
 */
function asciiPath(target, label, roots = defaultJunctionRoots()) {
  if (isAscii(target)) return target;
  const name = path.basename(target);
  if (!isAscii(name)) throw new Error(`Cannot reach ${target}: its own name has characters Postgres cannot read.`);
  const real = fs.realpathSync(path.dirname(target));
  const tag = crypto.createHash("sha1").update(real.toLowerCase()).digest("hex").slice(0, 10);
  for (const root of roots) {
    if (!isAscii(root)) continue;
    try {
      const dir = path.join(root, "RoninArc", "pgjunction");
      fs.mkdirSync(dir, { recursive: true });
      const link = path.join(dir, `${label}-${tag}`);
      if (fs.existsSync(link)) {
        if (fs.realpathSync(link) === real) return path.join(link, name);
        fs.rmdirSync(link); // a junction left pointing somewhere else: removes the link only
      } else if (fs.lstatSync(link, { throwIfNoEntry: false })) {
        fs.rmdirSync(link); // a dangling junction
      }
      fs.symlinkSync(real, link, "junction");
      return path.join(link, name);
    } catch {
      // try the next place
    }
  }
  throw new Error(`Cannot reach ${target}: its path has characters Postgres cannot read and no ASCII folder was available for a junction.`);
}

/** A folder with an ASCII path to hold a temporary file (initdb reads its password file in the ANSI code page too). */
function asciiTempDir(preferred, roots = defaultJunctionRoots()) {
  for (const base of [preferred, ...roots.map((r) => path.join(r, "RoninArc"))]) {
    if (!base || !isAscii(base)) continue;
    try {
      fs.mkdirSync(base, { recursive: true });
      return base;
    } catch {
      // next
    }
  }
  throw new Error("No ASCII-only folder is available for a temporary file.");
}

// ── Password ───────────────────────────────────────────────────────────────────

/** Limits a file to the current Windows user (no inherited access). Best effort: failure only means default permissions. */
function restrictToCurrentUser(file) {
  try {
    const result = spawnSync("icacls", [file, "/inheritance:r", "/grant:r", `${os.userInfo().username}:F`], { windowsHide: true, encoding: "utf8" });
    return result.status === 0;
  } catch {
    return false;
  }
}

function readPassword(file) {
  try {
    const value = fs.readFileSync(file, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function writePassword(file, password) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, password, { encoding: "utf8", mode: 0o600 });
  restrictToCurrentUser(file);
}

// ── Cluster ────────────────────────────────────────────────────────────────────

/** initdb processes this process started (stopPostgres ends them: a quit during the first start must not leave one running). */
const initdbRuns = new Set();

function runInitdb(binDir, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(binDir, "bin", "initdb.exe"), args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    initdbRuns.add(child);
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (err) => (initdbRuns.delete(child), reject(err)));
    child.on("exit", (code) => {
      initdbRuns.delete(child);
      if (code === 0) return resolve(output);
      // A program Windows could not load (a missing DLL) prints nothing at all.
      reject(Object.assign(new Error(`initdb failed (exit ${code}):\n${lastLines(output) || "it printed nothing"}`), { exitCode: code, output }));
    });
  });
}

/** Has a cluster that was finished by initdb and started at least once ever been here? (Only such a folder can hold user data.) */
function isCompleteCluster(dir) {
  if (!fs.existsSync(path.join(dir, "PG_VERSION"))) return false;
  // The marker is ours. A folder made before the marker existed has been started, which leaves postmaster.opts.
  return fs.existsSync(path.join(dir, INIT_DONE)) || fs.existsSync(path.join(dir, "postmaster.opts"));
}

/**
 * Makes sure `dataDir` holds a Postgres cluster. First run: initdb (WITH its fsync: without it a power cut or crash soon after the
 * first start could leave a corrupt cluster that INIT_DONE then keeps from ever being made again; costs about 2.3 s once) with a random superuser password written to `passwordFile` (default
 * <dataDir>/../pg-password, i.e. <userData>/pg-password). A later run reuses both. initdb ends by writing a completion
 * marker (INIT_DONE): a folder without it (or without PG_VERSION) is the leftover of an initdb that was cut short (window closed,
 * power cut, antivirus) and has never been started, so it cannot hold user data: it is cleared and made again, with a new
 * password written the same way as on a first run.
 * Returns { created, password, passwordFile, dataDir (the path to give the server tools), binDir, realDataDir }.
 */
async function ensureCluster(dataDir, { binDir, passwordFile, roots } = {}) {
  if (!binDir) throw new Error("ensureCluster needs binDir");
  const realDataDir = path.resolve(dataDir);
  const pwFile = passwordFile ? path.resolve(passwordFile) : path.join(path.dirname(realDataDir), "pg-password");
  const tools = asciiPath(path.resolve(binDir), "bin", roots);
  fs.mkdirSync(realDataDir, { recursive: true });
  const existing = isCompleteCluster(realDataDir);
  let password = readPassword(pwFile);

  if (existing) {
    if (!password) throw new Error(`The database in ${realDataDir} exists but its password file (${pwFile}) is missing, so RoninArc cannot open it.`);
    return { created: false, password, passwordFile: pwFile, dataDir: asciiPath(realDataDir, "data", roots), binDir: tools, realDataDir };
  }

  if (fs.readdirSync(realDataDir).length > 0) {
    fs.rmSync(realDataDir, { recursive: true, force: true });
    fs.mkdirSync(realDataDir, { recursive: true });
  }
  const safeData = asciiPath(realDataDir, "data", roots);
  password = crypto.randomBytes(24).toString("hex");
  writePassword(pwFile, password);

  const tempDir = asciiTempDir(path.dirname(safeData), roots); // the junction folder, or the data folder's own (ASCII) parent
  const initPw = path.join(tempDir, `.initdb-${crypto.randomBytes(6).toString("hex")}`);
  fs.writeFileSync(initPw, `${password}\n`, { mode: 0o600 });
  restrictToCurrentUser(initPw);
  try {
    await runInitdb(tools, [
      `--pgdata=${safeData}`,
      `--username=${USER}`,
      "--auth=scram-sha-256",
      `--pwfile=${initPw}`,
      "--encoding=UTF8",
      "--locale-provider=builtin",
      "--locale=C",
      "--builtin-locale=C.UTF-8",
    ]);
    fs.writeFileSync(path.join(realDataDir, INIT_DONE), `${new Date().toISOString()}\n`);
  } catch (err) {
    // Best effort: a leftover (a dying bootstrap process can still hold a file) is cleared on the next start by the marker rule.
    try {
      fs.rmSync(realDataDir, { recursive: true, force: true });
      fs.rmSync(pwFile, { force: true });
    } catch {
      // see above
    }
    throw err;
  } finally {
    fs.rmSync(initPw, { force: true });
  }
  return { created: true, password, passwordFile: pwFile, dataDir: safeData, binDir: tools, realDataDir };
}

// ── Free port ──────────────────────────────────────────────────────────────────

/** A port the OS says is free on 127.0.0.1 right now (another program can still take it before postgres binds: see the retry). */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// ── "SELECT 1": a minimal client (the main process has no database driver) ─────────────────────

/**
 * Connects to 127.0.0.1:port as postgres over scram-sha-256 and runs `select 1`. Resolves true; rejects with the server's
 * error text or a timeout. The one thing it proves is that the server accepts this install's password.
 */
function probeSelectOne({ port, password, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let buffer = Buffer.alloc(0);
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      err ? reject(err) : resolve(true);
    };
    const timer = setTimeout(() => finish(new Error("Postgres did not answer in time.")), timeoutMs);
    const nonce = crypto.randomBytes(18).toString("base64");
    const firstBare = `n=,r=${nonce}`;
    let serverFirst = "";
    let salted = null;
    let authMessage = "";
    let queried = false;
    let gotRow = false;

    const message = (type, body) => {
      const head = Buffer.alloc(type ? 5 : 4);
      let at = 0;
      if (type) head.write(type, at++);
      head.writeInt32BE(body.length + 4, at);
      return Buffer.concat([head, body]);
    };
    const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

    socket.on("error", (err) => finish(err));
    socket.on("close", () => finish(new Error("Postgres closed the connection.")));
    socket.on("connect", () => {
      const params = Buffer.from(`user\0${USER}\0database\0${DATABASE}\0\0`, "utf8");
      const protocol = Buffer.alloc(4);
      protocol.writeInt32BE(196608);
      socket.write(message(null, Buffer.concat([protocol, params])));
    });
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 5) {
        const length = buffer.readInt32BE(1);
        if (buffer.length < length + 1) return;
        const type = String.fromCharCode(buffer[0]);
        const body = buffer.subarray(5, length + 1);
        buffer = buffer.subarray(length + 1);
        try {
          if (type === "E") return finish(new Error(`Postgres refused the connection: ${body.toString("utf8").replace(/\0/g, " ").trim()}`));
          if (type === "R") {
            const code = body.readInt32BE(0);
            if (code === 10) {
              const first = Buffer.from(`n,,${firstBare}`);
              const length32 = Buffer.alloc(4);
              length32.writeInt32BE(first.length);
              socket.write(message("p", Buffer.concat([Buffer.from("SCRAM-SHA-256\0"), length32, first])));
            } else if (code === 11) {
              serverFirst = body.subarray(4).toString("utf8");
              const fields = Object.fromEntries(serverFirst.split(",").map((part) => [part[0], part.slice(2)]));
              if (!fields.r || !fields.r.startsWith(nonce)) return finish(new Error("Postgres sent an unexpected authentication reply."));
              const finalNoProof = `c=biws,r=${fields.r}`;
              authMessage = `${firstBare},${serverFirst},${finalNoProof}`;
              salted = crypto.pbkdf2Sync(Buffer.from(password, "utf8"), Buffer.from(fields.s, "base64"), Number(fields.i), 32, "sha256");
              const clientKey = hmac(salted, "Client Key");
              const storedKey = crypto.createHash("sha256").update(clientKey).digest();
              const signature = hmac(storedKey, authMessage);
              const proof = Buffer.from(clientKey.map((byte, i) => byte ^ signature[i]));
              socket.write(message("p", Buffer.from(`${finalNoProof},p=${proof.toString("base64")}`)));
            } else if (code === 12) {
              const expected = hmac(hmac(salted, "Server Key"), authMessage).toString("base64");
              if (body.subarray(4).toString("utf8") !== `v=${expected}`) return finish(new Error("Postgres failed to prove its identity."));
            } else if (code !== 0) {
              return finish(new Error(`Postgres asked for an unsupported sign-in method (${code}).`));
            }
          } else if (type === "Z" && !queried) {
            queried = true;
            socket.write(message("Q", Buffer.from("select 1\0")));
          } else if (type === "D") {
            gotRow = true;
          } else if (type === "Z" && queried) {
            return gotRow ? finish() : finish(new Error("select 1 returned no row."));
          }
        } catch (err) {
          return finish(err);
        }
      }
    });
  });
}

// ── Starting with administrator rights ──────────────────────────────────────────

/** What postgres.exe prints (over two lines) before it exits when its token has administrator rights. */
const ADMIN_REFUSAL = /administrative permissions is not/i;

/** Set once postgres.exe has refused this process's rights: every later start goes straight through pg_ctl. */
let needsRestrictedStart = false;

/** High or System integrity level (the group SIDs are the same in every Windows language). Asked only after a failed start. */
function isElevated() {
  try {
    const whoami = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "whoami.exe");
    return /S-1-16-(12288|16384)\b/.test(spawnSync(whoami, ["/groups"], { windowsHide: true, encoding: "utf8" }).stdout || "");
  } catch {
    return false;
  }
}

/**
 * `pg_ctl start -w`: pg_ctl runs postgres (through cmd.exe, with the output appended to `logFile`) under a token without
 * administrator rights, and exits once the server accepts connections or has died. All paths must be ASCII.
 * Returns { child, result }: `child` is pg_ctl (killing its tree ends a start that is still going on), `result` resolves to
 * { code, output }. Its streams are dropped when it exits, because the server inherits the pipe handles and keeps them open.
 */
function pgCtlStart({ pgCtl, dataDir, logFile, args, timeoutSeconds = 60 }) {
  const options = args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)).join(" ");
  const child = spawn(pgCtl, ["start", "-D", dataDir, "-l", logFile, "-o", options, "-w", "-t", String(timeoutSeconds)], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const result = new Promise((resolve) => {
    child.once("error", (error) => resolve({ code: null, output: error.message, error }));
    child.once("exit", (code) =>
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ code, output: output.trim() });
      }, 50),
    );
  });
  return { child, result };
}

/** The first and fourth lines of <data>/postmaster.pid: the server's PID and port. Null when there is no readable file. */
function postmasterInfo(dataDir) {
  const lines = readFrom(path.join(dataDir, "postmaster.pid")).split(/\r?\n/);
  return Number(lines[0]) > 0 ? { pid: Number(lines[0]), port: Number(lines[3]) } : null;
}

const WATCHER = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { parent, pid, pgCtl, dataDir, pidFile } = JSON.parse(process.env.ROINARC_PG_WATCH);
const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === "EPERM"; } };
setInterval(() => {
  if (!alive(pid)) process.exit(0);
  if (alive(parent)) return;
  try {
    if (Number(fs.readFileSync(pidFile, "utf8").split("\\n")[0]) === pid) spawnSync(pgCtl, ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", "15"], { windowsHide: true, stdio: "ignore" });
  } catch {}
  process.exit(0);
}, 300);
`;

/**
 * A server started by pg_ctl is not this process's child, so Windows does not end it when this process crashes or is killed.
 * A small watcher process does: it stops that one server (same PID in postmaster.pid) with `pg_ctl stop -m fast` once this
 * process is gone, and exits by itself when the server stops. It is started through a launcher that exits at once, so that
 * "kill the process tree" on this process does not take the watcher with it.
 */
function watchServer({ pid, pgCtl, dataDir, realDataDir = dataDir }) {
  const launcher = `require("node:child_process").spawn(process.execPath, ["-e", process.env.ROINARC_PG_WATCHER], { detached: true, stdio: "ignore", windowsHide: true }).unref();`;
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1", // in the app, execPath is RoninArc.exe: run it as plain Node
    ROINARC_PG_WATCHER: WATCHER,
    ROINARC_PG_WATCH: JSON.stringify({ parent: process.pid, pid, pgCtl, dataDir, pidFile: path.join(realDataDir, "postmaster.pid") }),
  };
  const child = spawn(process.execPath, ["-e", launcher], { detached: true, stdio: "ignore", windowsHide: true, cwd: os.tmpdir(), env });
  child.on("error", () => undefined); // without a watcher, the next start still finds and stops a server left behind
  child.unref();
}

/**
 * Opens the server log for appending, or returns null when another program holds it. A server started through pg_ctl writes
 * through cmd.exe, which lets nobody else write the file: cmd.exe is a moment late to let go after a stop (so: wait a little),
 * and a server left running keeps it for good.
 */
async function openLog(file, waitMs = 2000) {
  for (const t0 = Date.now(); ; await sleep(50)) {
    try {
      return fs.openSync(file, "a");
    } catch (err) {
      if (err.code !== "EBUSY" && err.code !== "EPERM") throw err;
      if (Date.now() - t0 >= waitMs) return null;
    }
  }
}

/**
 * Ends a start that did not finish: that attempt's processes only (by PID, or by its own port in postmaster.pid).
 * A server started through pg_ctl is asked to stop instead of being killed: a tree kill while the server is creating a
 * worker process can miss that worker, which would then stay behind and keep the log file. So wait (it takes moments) for
 * the server to name itself in postmaster.pid; only a start that never gets there, or does not stop, is killed.
 */
function killAttempt(instance) {
  const kill = (pid) => {
    if (pid && pidAlive(pid)) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
  };
  if (!instance.restricted) return kill(instance.child.pid);
  const ours = () => {
    const server = postmasterInfo(instance.realDataDir);
    return server && server.port === instance.port && pidAlive(server.pid) ? server : null;
  };
  let server = ours();
  for (let i = 0; !server && i < 100 && pidAlive(instance.child.pid); i++) {
    sleepSync(50);
    server = ours();
  }
  if (server) {
    spawnSync(path.join(instance.binDir, "bin", "pg_ctl.exe"), ["stop", "-D", instance.dataDir, "-m", "fast", "-w", "-t", "10"], { windowsHide: true, timeout: 15_000 });
    kill(server.pid); // only if the stop did not work
  }
  kill(instance.child.pid); // pg_ctl, if it is still waiting: cmd.exe and postgres are in its tree
}

// ── Running servers ─────────────────────────────────────────────────────────────

/** Servers this process started and has not stopped. */
const running = new Set();
/**
 * Bumped by stopPostgres(). A startPostgres() that began before the bump is abandoned (it stops what it started and throws);
 * one that begins after it is a new start. Without this, a quit during startup would let the start loop launch more attempts
 * that nothing stops, and a postgres.exe would outlive the app.
 */
let stopGeneration = 0;

/** Stops one server: `pg_ctl stop -m fast -w`, and only if that fails or the process lingers, a kill of that one PID tree. */
function stopInstance(instance, timeoutSeconds = 15) {
  const started = Date.now();
  instance.stopping = true;
  let graceful = true;
  let detail = "";
  if (!instance.ready && (instance.restricted || pidAlive(instance.pid))) {
    // Still starting (maybe in crash recovery): there is no clean stop to ask for yet, and ending it is safe.
    graceful = false;
    killAttempt(instance);
    for (let i = 0; i < 60 && pidAlive(instance.pid); i++) sleepSync(50);
  } else if (instance.ready && pidAlive(instance.pid)) {
    const result = spawnSync(
      path.join(instance.binDir, "bin", "pg_ctl.exe"),
      ["stop", "-D", instance.dataDir, "-m", "fast", "-w", "-t", String(timeoutSeconds)],
      { windowsHide: true, encoding: "utf8", timeout: (timeoutSeconds + 5) * 1000 },
    );
    detail = `${result.stdout || ""}${result.stderr || ""}`.trim();
    for (let i = 0; i < 60 && pidAlive(instance.pid); i++) sleepSync(50);
    if (pidAlive(instance.pid)) {
      graceful = false;
      spawnSync("taskkill", ["/PID", String(instance.pid), "/T", "/F"], { windowsHide: true });
      for (let i = 0; i < 60 && pidAlive(instance.pid); i++) sleepSync(50);
    }
  }
  running.delete(instance);
  return { graceful, ms: Date.now() - started, detail };
}

/**
 * Asks whatever server is running on this cluster's data folder to stop (`pg_ctl stop -m fast -w -D <folder>`): the postmaster
 * named in that folder's postmaster.pid, nothing else. Returns { ok, detail }; ok means the folder's lock file is gone afterwards.
 */
function stopServerOn(cluster, timeoutSeconds = 15) {
  const result = spawnSync(
    path.join(cluster.binDir, "bin", "pg_ctl.exe"),
    ["stop", "-D", cluster.dataDir, "-m", "fast", "-w", "-t", String(timeoutSeconds)],
    { windowsHide: true, encoding: "utf8", timeout: (timeoutSeconds + 5) * 1000 },
  );
  const detail = `${result.stdout || ""}${result.stderr || ""}`.trim().split(/\r?\n/).pop() || `exit ${result.status}`;
  return { ok: result.status === 0 && !fs.existsSync(path.join(cluster.realDataDir, "postmaster.pid")), detail };
}

const leftoverNote = (outcome) => `${new Date().toISOString()} [roninarc] a server from an earlier run was still using this folder; pg_ctl stop -m fast: ${outcome}\n`;

/**
 * Starts the server. Makes the cluster first if there is none. Picks a free port on 127.0.0.1 (or tries `port` first), and
 * if postgres cannot bind it or exits early, tries again with a new one, up to 3 times. Resolves when the server logs that
 * it accepts connections AND a real `select 1` with the install's password succeeds. With administrator rights the server is
 * started through pg_ctl (see above); `restrictedStart: true` does that without them too (tests).
 *
 *   dataDir     <userData>/pgdata
 *   binDir      the postgres-bin folder (resources/postgres-bin when packaged)
 *   logFile     default <dataDir>/../postgres.log (appended; started over when it passes 2 MB)
 *   onExit      ({ code, unexpected }) when the postmaster process ends; unexpected = nobody asked it to stop
 * Returns { port, password, pid, dataDir, realDataDir, binDir, logFile, created, startMs, stop(), url() }.
 * `url()` is the DATABASE_URL: it contains the password, so never log it.
 */
async function startPostgres(options = {}) {
  const { dataDir, binDir, passwordFile, logFile, onExit, port: preferredPort, roots, readyTimeoutMs = 60000 } = options;
  const t0 = Date.now();
  const generation = stopGeneration;
  const closing = () => Object.assign(new Error("RoninArc is closing: the database start was cancelled."), { code: "ROINARC_CLOSING" });
  let cluster;
  try {
    cluster = await ensureCluster(dataDir, { binDir, passwordFile, roots });
  } catch (err) {
    throw generation !== stopGeneration ? closing() : err;
  }
  if (generation !== stopGeneration) throw closing();
  const log = logFile ? path.resolve(logFile) : path.join(path.dirname(cluster.realDataDir), "postgres.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  try {
    if (fs.statSync(log).size > MAX_LOG_BYTES) fs.renameSync(log, `${log}.old`);
  } catch {
    // no log yet
  }

  let lastProblem = "";
  let orphanStopTried = false;
  let noteLeftover = false;
  let restricted = Boolean(options.restrictedStart) || needsRestrictedStart;
  const pgCtl = path.join(cluster.binDir, "bin", "pg_ctl.exe");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (generation !== stopGeneration) throw closing();
    const port = attempt === 1 && preferredPort ? preferredPort : await freePort();
    // With pg_ctl a server left running on this folder must be stopped BEFORE starting: `pg_ctl start -w` can take that
    // server's "ready" for the new one's and report success before the new one has even found the lock file.
    const left = restricted ? postmasterInfo(cluster.realDataDir) : null;
    if (left && pidAlive(left.pid) && stopServerOn(cluster).ok) noteLeftover = true;
    const fd = await openLog(log);
    if (fd === null) {
      // Held by a server left running on this folder (see openLog). The same answer as for its lock file below, once.
      if (!orphanStopTried && postmasterInfo(cluster.realDataDir)) {
        orphanStopTried = true;
        const stopped = stopServerOn(cluster);
        const free = stopped.ok ? await openLog(log) : null;
        if (free !== null) {
          fs.writeSync(free, leftoverNote("stopped it"));
          fs.closeSync(free);
          attempt--;
          continue;
        }
      }
      throw new Error(`The database log ${log} is in use by another program, possibly a database server that is still running.`);
    }
    if (noteLeftover) {
      noteLeftover = false;
      fs.writeSync(fd, leftoverNote("stopped it"));
    }
    const offset = fs.fstatSync(fd).size;
    const flags = ["-p", String(port), ...SETTINGS.flatMap((setting) => ["-c", setting])];
    if (generation !== stopGeneration) {
      fs.closeSync(fd);
      throw closing();
    }
    let child;
    let launch = null;
    if (restricted) {
      fs.closeSync(fd); // cmd.exe opens the log itself
      launch = pgCtlStart({ pgCtl, dataDir: cluster.dataDir, logFile: asciiPath(log, "log", roots), args: flags, timeoutSeconds: Math.ceil(readyTimeoutMs / 1000) });
      child = launch.child;
    } else {
      child = spawn(path.join(cluster.binDir, "bin", "postgres.exe"), ["-D", cluster.dataDir, ...flags], { stdio: ["ignore", fd, fd], windowsHide: true });
      fs.closeSync(fd);
    }

    const instance = {
      child,
      pid: child.pid, // with pg_ctl: pg_ctl's own until the server is ready, then the server's
      restricted,
      port,
      password: cluster.password,
      dataDir: cluster.dataDir,
      realDataDir: cluster.realDataDir,
      binDir: cluster.binDir,
      logFile: log,
      created: cluster.created,
      stopping: false,
      ready: false,
      handedOut: false,
      exited: null,
      options: { dataDir, binDir, passwordFile, logFile, onExit, roots, readyTimeoutMs, restrictedStart: options.restrictedStart },
    };
    running.add(instance);
    const ended = (code) => {
      instance.exited = { code };
      running.delete(instance);
      // Only a server the caller already holds can "stop unexpectedly". An attempt this loop is still judging (a port that
      // could not be bound, a failed test query) is the loop's business: it retries or throws, and the caller hears of it then.
      if (instance.handedOut && typeof onExit === "function") onExit({ code, unexpected: !instance.stopping });
    };
    let spawnError = null;
    let launched = null; // what pg_ctl answered
    if (launch) launch.result.then((result) => ((launched = result), (spawnError = result.error || null)));
    else {
      child.on("exit", ended);
      child.on("error", (err) => (spawnError = err));
    }

    // Wait for "ready to accept connections" (or an early death), then for a real query.
    let ready = false;
    const waitStart = Date.now();
    while (Date.now() - waitStart < readyTimeoutMs + (launch ? 5000 : 0)) {
      if (spawnError || generation !== stopGeneration) break;
      if (launch) {
        if (!launched) {
          await sleep(10);
          continue;
        }
        const server = postmasterInfo(cluster.realDataDir);
        if (launched.code === 0 && server && server.port === port && pidAlive(server.pid)) {
          ready = true;
          instance.pid = server.pid;
          // Not our child, so its end is noticed by looking (the exit code is not known).
          const monitor = setInterval(() => {
            if (pidAlive(server.pid)) return;
            clearInterval(monitor);
            ended(null);
          }, 250);
          monitor.unref();
          watchServer({ pid: server.pid, pgCtl, dataDir: cluster.dataDir, realDataDir: cluster.realDataDir });
        } else instance.exited = { code: launched.code };
        break;
      }
      const text = readFrom(log, offset);
      if (text.includes("database system is ready to accept connections")) {
        ready = true;
        break;
      }
      if (instance.exited) break;
      await sleep(10);
    }
    if (generation !== stopGeneration) {
      // The app is quitting: end this attempt (stopPostgres may have been called before the process was registered as ready).
      instance.stopping = true;
      if (ready) stopInstance(instance);
      else killAttempt(instance);
      running.delete(instance);
      throw closing();
    }
    if (ready) {
      instance.ready = true;
      try {
        for (let i = 0; ; i++) {
          try {
            await probeSelectOne({ port, password: cluster.password });
            break;
          } catch (err) {
            if (i >= 20 || instance.exited || generation !== stopGeneration) throw err;
            await sleep(50);
          }
        }
        if (generation !== stopGeneration) throw closing();
        const handle = Object.assign(instance, {
          startMs: Date.now() - t0,
          stop: () => stopInstance(instance),
          url: () => `postgres://${USER}:${encodeURIComponent(cluster.password)}@127.0.0.1:${port}/${DATABASE}`,
        });
        instance.handedOut = true;
        if (instance.exited && typeof onExit === "function") onExit({ code: instance.exited.code, unexpected: !instance.stopping }); // died between ready and return
        return handle;
      } catch (err) {
        if (generation !== stopGeneration) {
          stopInstance(instance);
          throw closing();
        }
        lastProblem = `The server started but a test query failed: ${err.message}`;
      }
    } else {
      const said = [launched?.output, lastLines(readFrom(log, offset))].filter(Boolean).join("\n");
      lastProblem = spawnError ? `Could not run ${launch ? "pg_ctl.exe" : "postgres.exe"}: ${spawnError.message}` : said || "postgres.exe stopped without saying why.";
    }

    // This attempt failed: make sure the process is gone (only this PID), then decide whether another port could help.
    if (ready) stopInstance(instance);
    else {
      instance.stopping = true;
      killAttempt(instance);
    }
    running.delete(instance);
    const text = readFrom(log, offset);
    if (!restricted && !ready && instance.exited && (ADMIN_REFUSAL.test(text) || isElevated())) {
      restricted = needsRestrictedStart = true;
      fs.appendFileSync(log, `${new Date().toISOString()} [roninarc] running with administrator rights: starting the server through pg_ctl\n`);
      attempt--; // this was not a failed try
      continue;
    }
    if (/lock file "postmaster\.pid" already exists/i.test(text) && /Is another postmaster/i.test(text)) {
      // The usual cause: this app's main process died (a crash) and left its own postgres.exe running on this very folder. Ask
      // THAT server to stop (pg_ctl on this data folder, never by name or port) and start again, once. A server that does not
      // stop, or a second failure, is reported as before.
      if (!orphanStopTried) {
        orphanStopTried = true;
        const stopped = stopServerOn(cluster);
        fs.appendFileSync(log, leftoverNote(stopped.ok ? "stopped it" : `did not stop it (${stopped.detail})`));
        if (stopped.ok) {
          attempt--; // this was not a failed try of the new server
          continue;
        }
      }
      throw new Error(`Another database server is already running on ${cluster.realDataDir}.\n${lastLines(text)}`);
    }
  }
  throw new Error(`The database server did not start after ${MAX_ATTEMPTS} tries.\n${lastProblem}\nDetails are in ${log}`);
}

/** Stops every server this process started (called on every quit path). Returns what happened to each. Safe to call twice. */
function stopPostgres() {
  stopGeneration++; // any start still in progress gives up at its next check
  for (const child of [...initdbRuns]) {
    if (child.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  }
  return [...running].map((instance) => stopInstance(instance));
}

module.exports = { pgCtlStart, watchServer, postmasterInfo, ADMIN_REFUSAL, startPostgres, stopPostgres, ensureCluster, probeSelectOne, asciiPath, freePort, SETTINGS, USER, DATABASE, INIT_DONE };
