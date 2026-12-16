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
  if (!instance.ready && pidAlive(instance.pid)) {
    // Still starting (maybe in crash recovery): there is no clean stop to ask for yet, and ending it is safe.
    graceful = false;
    spawnSync("taskkill", ["/PID", String(instance.pid), "/T", "/F"], { windowsHide: true });
    for (let i = 0; i < 60 && pidAlive(instance.pid); i++) sleepSync(50);
  } else if (pidAlive(instance.pid)) {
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

/**
 * Starts the server. Makes the cluster first if there is none. Picks a free port on 127.0.0.1 (or tries `port` first), and
 * if postgres cannot bind it or exits early, tries again with a new one, up to 3 times. Resolves when the server logs that
 * it accepts connections AND a real `select 1` with the install's password succeeds.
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
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (generation !== stopGeneration) throw closing();
    const port = attempt === 1 && preferredPort ? preferredPort : await freePort();
    const fd = fs.openSync(log, "a");
    const offset = fs.fstatSync(fd).size;
    const args = ["-D", cluster.dataDir, "-p", String(port), ...SETTINGS.flatMap((setting) => ["-c", setting])];
    if (generation !== stopGeneration) {
      fs.closeSync(fd);
      throw closing();
    }
    const child = spawn(path.join(cluster.binDir, "bin", "postgres.exe"), args, { stdio: ["ignore", fd, fd], windowsHide: true });
    fs.closeSync(fd);

    const instance = {
      child,
      pid: child.pid,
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
      options: { dataDir, binDir, passwordFile, logFile, onExit, roots, readyTimeoutMs },
    };
    running.add(instance);
    child.on("exit", (code) => {
      instance.exited = { code };
      running.delete(instance);
      // Only a server the caller already holds can "stop unexpectedly". An attempt this loop is still judging (a port that
      // could not be bound, a failed test query) is the loop's business: it retries or throws, and the caller hears of it then.
      if (instance.handedOut && typeof onExit === "function") onExit({ code, unexpected: !instance.stopping });
    });
    let spawnError = null;
    child.on("error", (err) => (spawnError = err));

    // Wait for "ready to accept connections" (or an early death), then for a real query.
    let ready = false;
    const waitStart = Date.now();
    while (Date.now() - waitStart < readyTimeoutMs) {
      if (spawnError || generation !== stopGeneration) break;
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
      if (child.pid && pidAlive(child.pid)) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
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
          instance.stopping = true;
          if (child.pid && pidAlive(child.pid)) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
          running.delete(instance);
          throw closing();
        }
        lastProblem = `The server started but a test query failed: ${err.message}`;
      }
    } else {
      lastProblem = spawnError ? `Could not run postgres.exe: ${spawnError.message}` : lastLines(readFrom(log, offset)) || "postgres.exe stopped without saying why.";
    }

    // This attempt failed: make sure the process is gone (only this PID), then decide whether another port could help.
    instance.stopping = true;
    if (child.pid && pidAlive(child.pid)) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    running.delete(instance);
    const text = readFrom(log, offset);
    if (/lock file "postmaster\.pid" already exists/i.test(text) && /Is another postmaster/i.test(text)) {
      // The usual cause: this app's main process died (a crash) and left its own postgres.exe running on this very folder. Ask
      // THAT server to stop (pg_ctl on this data folder, never by name or port) and start again, once. A server that does not
      // stop, or a second failure, is reported as before.
      if (!orphanStopTried) {
        orphanStopTried = true;
        const stopped = stopServerOn(cluster);
        fs.appendFileSync(log, `${new Date().toISOString()} [roninarc] a server from an earlier run was still using this folder; pg_ctl stop -m fast: ${stopped.ok ? "stopped it" : `did not stop it (${stopped.detail})`}\n`);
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

module.exports = { startPostgres, stopPostgres, ensureCluster, probeSelectOne, asciiPath, freePort, SETTINGS, USER, DATABASE, INIT_DONE };
