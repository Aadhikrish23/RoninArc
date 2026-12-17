import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";

// The packaged app runs its own postgres.exe, started and stopped by the Electron main process
// (desktop/services/postgres.js) from the trimmed binaries made by desktop/scripts/fetch-postgres.js.
// These tests run the real server: they need backend/node_modules/@embedded-postgres (already installed for the e2e cloud).
/* eslint-disable @typescript-eslint/no-require-imports */
const desktop = path.resolve(__dirname, "../../../desktop");
const fetchPostgres = require(path.join(desktop, "scripts", "fetch-postgres.js"));
const postgres = require(path.join(desktop, "services", "postgres.js"));
const pgBackup = require(path.join(desktop, "services", "pgBackup.js"));
const pg = require(require.resolve("pg", { paths: [path.resolve(__dirname, "../..")] }));
/* eslint-enable @typescript-eslint/no-require-imports */

// A slow disk or Defender scanning fresh binaries can make initdb take several seconds.
test.setTimeout(180_000);
test.describe.configure({ mode: "serial" });

const BASE = process.env.PG4R_DIR ? path.resolve(process.env.PG4R_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-pg-"));
let binDir: string;
let counter = 0;
const started: Array<{ stop(): unknown }> = [];

/** A fresh empty folder per test, under BASE (an E:\ path in the author's runs, the temp folder elsewhere). */
const fresh = (name: string) => {
  const dir = path.join(BASE, `${name}-${process.pid}-${++counter}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const junctionRoot = () => fresh("junctions");

async function query(handle: { port: number; password: string }, sql: string) {
  const client = new pg.Client({ host: "127.0.0.1", port: handle.port, user: "postgres", password: handle.password, database: "postgres" });
  await client.connect();
  try {
    return (await client.query(sql)).rows as Array<Record<string, string>>;
  } finally {
    await client.end();
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** postgres.exe / initdb.exe processes whose command line names this folder (the data folder is on every one of them). */
const programsUsing = (dir: string) => {
  const needle = dir.toLowerCase().replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'postgres.exe' -or $_.Name -eq 'initdb.exe') -and $_.CommandLine -and $_.CommandLine.ToLower().Contains('${needle}') } | Select-Object -ExpandProperty ProcessId`;
  return execFileSync(POWERSHELL, ["-NoProfile", "-Command", script], { encoding: "utf8" }).split(/\s+/).filter(Boolean).map(Number);
};

const logText = (dir: string) => fs.readFileSync(path.join(dir, "postgres.log"), "utf8");

// The programs run here with a PATH of Windows alone, as on a clean PC: with this machine's PATH, a DLL missing from the
// trimmed folder is found in some tool's folder (Git, Memurai) and the test passes on an installer that cannot start.
const windowsDir = process.env.SystemRoot || "C:\\Windows";
const realPath = process.env.PATH;
const POWERSHELL = path.join(windowsDir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

test.beforeAll(() => {
  process.env.PATH = `${path.join(windowsDir, "System32")};${windowsDir}`;
  binDir = path.join(BASE, "postgres-bin");
  fetchPostgres.trimPostgres({ destDir: binDir });
});

test.afterEach(() => {
  // Anything a test left running is stopped by its own handle (PID), never by name or port.
  for (const handle of started.splice(0)) {
    try {
      handle.stop();
    } catch {
      // already stopped
    }
  }
});

test.afterAll(() => {
  process.env.PATH = realPath;
  postgres.stopPostgres();
  if (!process.env.PG4R_DIR) fs.rmSync(BASE, { recursive: true, force: true });
});

test.describe("trimmed binaries (fetch-postgres.js)", () => {
  test("keeps exactly the listed files and the trimmed folder still runs @positive", () => {
    const planned = fetchPostgres.plannedFiles(fetchPostgres.SOURCE);
    const all = fetchPostgres.listFiles(binDir).filter((f: string) => f !== ".roninarc-trim");
    const vcRuntime = all.filter((f: string) => /^bin\/(vcruntime|msvcp)/.test(f));
    expect(vcRuntime).toEqual(["bin/msvcp140.dll", "bin/vcruntime140.dll", "bin/vcruntime140_1.dll"]);
    // The license texts ride along in licenses/ (next test); everything else is exactly the keep-list.
    const have = all.filter((f: string) => !f.startsWith("licenses/") && !vcRuntime.includes(f));
    expect(have).toEqual(planned);
    for (const f of fetchPostgres.KEEP_FILES) expect(have, f).toContain(f);
    // Nothing from the dropped list sneaks in: no client tools, installer GUI libraries or translations.
    expect(have.filter((f: string) => /pg_dump|psql|wx.*\.dll|libcurl|share\/locale|share\/doc/.test(f))).toEqual([]);
    for (const exe of ["postgres.exe", "initdb.exe", "pg_ctl.exe"]) {
      expect(spawnSync(path.join(binDir, "bin", exe), ["--version"], { encoding: "utf8" }).stdout, exe).toMatch(/\b17\./);
    }
    const bytes = have.reduce((sum: number, f: string) => sum + fs.statSync(path.join(binDir, f)).size, 0);
    expect(bytes).toBeLessThan(60 * 1024 * 1024); // 51 MB measured; the untrimmed package is 103 MB
  });

  test("the PostgreSQL and ICU license texts are copied next to the binaries @positive", () => {
    for (const name of fetchPostgres.REQUIRED_LICENSES) {
      const text = fs.readFileSync(path.join(binDir, "licenses", name), "utf8");
      expect(text.length, name).toBeGreaterThan(300);
    }
    expect(fs.readFileSync(path.join(binDir, "licenses", "POSTGRESQL-LICENSE.txt"), "utf8")).toMatch(/PostgreSQL Global Development Group[\s\S]*University of California/);
    expect(fs.readFileSync(path.join(binDir, "licenses", "ICU-LICENSE.txt"), "utf8")).toMatch(/Unicode, Inc\./);
  });

  test("every library DLL the server loads has its full license text shipped, and the notice names each one @positive", () => {
    const texts: Record<string, RegExp> = {
      "OPENSSL-LICENSE.txt": /Apache License\s+Version 2\.0[\s\S]*END OF TERMS AND CONDITIONS/, // libcrypto-3-x64.dll (OpenSSL 3.x is Apache-2.0)
      "LGPL-2.1.txt": /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1[\s\S]*That's all there is to it!/, // libintl-9.dll
      "LZ4-LICENSE.txt": /Yann Collet[\s\S]*Redistribution and use in source and binary forms[\s\S]*SUCH DAMAGE\./, // liblz4.dll
      "LIBXML2-LICENSE.txt": /Permission is hereby granted, free of charge[\s\S]*Daniel Veillard|Daniel Veillard[\s\S]*Permission is hereby granted/, // libxml2.dll
      "ZLIB-LICENSE.txt": /Jean-loup Gailly and Mark Adler[\s\S]*provided 'as-is'[\s\S]*may not be removed or altered/, // zlib1.dll
      "ZSTD-LICENSE.txt": /BSD License[\s\S]*Zstandard[\s\S]*Redistribution and use in source and binary forms[\s\S]*SUCH DAMAGE\./, // libzstd.dll
    };
    for (const [name, pattern] of Object.entries(texts)) {
      expect(fetchPostgres.REQUIRED_LICENSES, name).toContain(name);
      expect(fs.readFileSync(path.join(binDir, "licenses", name), "utf8"), name).toMatch(pattern);
    }
    const dlls = fetchPostgres.listFiles(binDir).filter((f: string) => /^bin\/(libcrypto|libssl|libintl|libiconv|liblz4|libxml2|libzstd|zlib1)/.test(f));
    expect(dlls.length).toBe(8);
    const notice = fs.readFileSync(path.join(binDir, "licenses", "NOTICE.txt"), "utf8");
    for (const dll of dlls) expect(notice, dll).toContain(path.basename(dll));
    expect(notice).toMatch(/gettext-0\.19\.8\.tar\.gz/); // where the LGPL library's source is
    expect(notice).toMatch(/replace it with your own build/);
    expect(notice).toMatch(/libiconv-1\.15\.tar\.gz/);
    expect(notice).toMatch(/Visual C\+\+ Redistributable/);
  });

  test("the bundled mongod.exe carries its Server Side Public License text into the installer @positive", () => {
    const text = fs.readFileSync(path.join(desktop, "licenses", "MONGODB-SSPL-LICENSE.txt"), "utf8");
    expect(text).toMatch(/Server Side Public License\s+VERSION 1, OCTOBER 16, 2018[\s\S]*END OF TERMS AND CONDITIONS/);
    const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
    expect(pkg.build.extraResources).toContainEqual({ from: "licenses/MONGODB-SSPL-LICENSE.txt", to: "mongodb-bin/LICENSE-Community.txt" });
    // the version named in the notice is the version fetch-mongod.js downloads
    const mongoVersion = /MONGO_VERSION = "([^"]+)"/.exec(fs.readFileSync(path.join(desktop, "scripts", "fetch-mongod.js"), "utf8"))?.[1];
    expect(mongoVersion).toBeTruthy();
    expect(fs.readFileSync(path.join(desktop, "licenses", "NOTICE.txt"), "utf8")).toContain(`MongoDB ${mongoVersion}`);
  });

  test("a second run with nothing changed copies nothing; a missing source file fails closed @negative", () => {
    expect(fetchPostgres.trimPostgres({ destDir: binDir }).skipped).toBe(true);
    const empty = fresh("empty-source");
    expect(() => fetchPostgres.trimPostgres({ sourceDir: empty, destDir: fresh("dest") })).toThrow(/not found/);
    const partial = fresh("partial-source");
    fs.mkdirSync(path.join(partial, "bin"), { recursive: true });
    fs.writeFileSync(path.join(partial, "bin", "postgres.exe"), "x");
    expect(() => fetchPostgres.trimPostgres({ sourceDir: partial, destDir: fresh("dest2") })).toThrow(/no share\/timezone|missing/);
  });
});

test.describe("packaging", () => {
  test("the installer ships postgres-bin and no PGlite files; predist trims the binaries @positive", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
    const resources = pkg.build.extraResources as Array<{ from: string; to: string }>;
    expect(resources).toContainEqual({ from: "postgres-bin", to: "postgres-bin" });
    expect(resources.map((r) => r.from)).not.toContain("backend-bundle/node_modules");
    expect(pkg.scripts.predist).toContain("node scripts/fetch-postgres.js");
    const bundler = fs.readFileSync(path.join(desktop, "scripts", "bundle-backend.js"), "utf8");
    expect(bundler).not.toMatch(/copyPglite|PGLITE_FILES/);
    expect(bundler).toMatch(/external:.*@electric-sql\/pglite/);
    const main = fs.readFileSync(path.join(desktop, "main.js"), "utf8");
    expect(main).not.toMatch(/PGLITE_DIR: path\.join/); // the app never points the backend at a PGlite folder
    expect(main).toMatch(/DATABASE_URL: postgresServer\.url\(\)/);
    expect(fs.readFileSync(path.resolve(desktop, "..", ".gitignore"), "utf8") + fs.readFileSync(path.join(desktop, ".gitignore"), "utf8")).toMatch(/postgres-bin\//);
  });

  test("main.js stops the database on every way out, and never logs its address @positive", () => {
    const main = fs.readFileSync(path.join(desktop, "main.js"), "utf8");
    for (const hook of ["window-all-closed", "before-quit", "will-quit"]) {
      const body = main.slice(main.indexOf(`app.on("${hook}"`));
      expect(body.slice(0, 300), hook).toContain("stopChildProcesses()");
    }
    expect(main).toContain("postgres.stopPostgres()");
    // Nothing that mentions the URL or password goes to debugLog.
    expect(main.split("\n").filter((l) => /debugLog/.test(l) && /\.url\(\)|password|DATABASE_URL/i.test(l))).toEqual([]);
  });
});

test.describe("server lifecycle (postgres.js)", () => {
  test("first start makes the cluster with a random password; a second start reuses it and keeps the data @positive", async () => {
    const root = fresh("userdata");
    const dataDir = path.join(root, "pgdata");
    const options = { dataDir, binDir, roots: [junctionRoot()] };

    const first = await postgres.startPostgres(options);
    started.push(first);
    expect(first.created).toBe(true);
    expect(first.port).toBeGreaterThan(1023);
    expect(first.password).toMatch(/^[0-9a-f]{48}$/);
    expect(fs.readFileSync(path.join(root, "pg-password"), "utf8").trim()).toBe(first.password);
    expect(fs.existsSync(path.join(dataDir, "PG_VERSION"))).toBe(true);
    expect(first.url()).toBe(`postgres://postgres:${first.password}@127.0.0.1:${first.port}/postgres`);

    // The tuned flags are applied, and the server answers a real query with the install's password.
    const settings = await query(first, "select current_setting('shared_buffers') sb, current_setting('max_connections') mc, current_setting('wal_level') wl, current_setting('listen_addresses') la, version() v");
    expect(settings[0]).toMatchObject({ sb: "16MB", mc: "20", wl: "minimal", la: "127.0.0.1" });
    expect(settings[0].v).toMatch(/PostgreSQL 17/);
    await query(first, "create table gate_a (n int); insert into gate_a values (42)");

    // Only the loopback address listens: nothing on IPv6 (so no firewall prompt either).
    const onV6 = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host: "::1", port: first.port });
      s.once("connect", () => (s.destroy(), resolve(true)));
      s.once("error", () => resolve(false));
    });
    expect(onV6).toBe(false);

    const stop = first.stop();
    expect(stop.graceful).toBe(true);
    expect(alive(first.pid)).toBe(false);

    const second = await postgres.startPostgres(options);
    started.push(second);
    expect(second.created).toBe(false);
    expect(second.password).toBe(first.password);
    expect((await query(second, "select n from gate_a"))[0].n).toBe(42);
    second.stop();
  });

  test("stopping is graceful: the next start finds a clean shutdown, not crash recovery @positive", async () => {
    const root = fresh("userdata");
    const options = { dataDir: path.join(root, "pgdata"), binDir };
    const first = await postgres.startPostgres(options);
    started.push(first);
    const client = new pg.Client({ host: "127.0.0.1", port: first.port, user: "postgres", password: first.password, database: "postgres" });
    await client.connect(); // a connected client does not slow or break a fast stop
    const t0 = Date.now();
    const stop = first.stop();
    const took = Date.now() - t0;
    client.on("error", () => undefined);
    await client.end().catch(() => undefined);
    expect(stop.graceful).toBe(true);
    expect(took).toBeLessThan(10_000);
    expect(alive(first.pid)).toBe(false);
    expect(fs.existsSync(path.join(root, "pgdata", "postmaster.pid"))).toBe(false);

    const second = await postgres.startPostgres(options);
    started.push(second);
    const log = logText(root);
    const afterFirstStop = log.slice(log.lastIndexOf("database system is shut down"));
    expect(log).toContain("database system is shut down");
    expect(afterFirstStop).not.toMatch(/was interrupted|not properly shut down|automatic recovery/);
    second.stop();
  });

  test("a stale postmaster.pid after a hard kill still starts, by crash recovery with the data intact @negative", async () => {
    const root = fresh("userdata");
    const options = { dataDir: path.join(root, "pgdata"), binDir };
    const first = await postgres.startPostgres(options);
    started.push(first);
    await query(first, "create table survivors (n int); insert into survivors select generate_series(1, 500)");
    // The test's own server, by PID: a hard kill of its whole tree, like a crashed app or a power cut.
    spawnSync("taskkill", ["/PID", String(first.pid), "/T", "/F"], { windowsHide: true });
    await expect.poll(() => alive(first.pid), { timeout: 10_000 }).toBe(false);
    expect(fs.existsSync(path.join(root, "pgdata", "postmaster.pid"))).toBe(true); // the stale file is still there

    const second = await postgres.startPostgres(options);
    started.push(second);
    expect((await query(second, "select count(*)::int c from survivors"))[0].c).toBe(500);
    expect(logText(root)).toMatch(/not properly shut down|automatic recovery/);
    second.stop();
  });

  test("a server left running by a crashed app on the same folder is stopped by pg_ctl, once, and the start goes through @negative", async () => {
    const root = fresh("userdata");
    const options = { dataDir: path.join(root, "pgdata"), binDir };
    // The orphan: a postgres.exe that nobody supervises any more, running on the folder (what an Electron crash leaves behind).
    // Started detached, because Node's own children are killed with their parent on Windows, which is not the case being tested.
    const cluster = await postgres.ensureCluster(options.dataDir, { binDir });
    const port = await postgres.freePort();
    // Started through pg_ctl, which also works with administrator rights (CI) and leaves the server without a parent.
    const orphan = postgres.pgCtlStart({
      pgCtl: path.join(cluster.binDir, "bin", "pg_ctl.exe"),
      dataDir: cluster.dataDir,
      logFile: path.join(root, "orphan.log"), // its own: the lock file is what the next start must notice
      args: ["-p", String(port), ...postgres.SETTINGS.flatMap((setting: string) => ["-c", setting])],
    });
    expect((await orphan.result).code).toBe(0);
    const info = { pid: postgres.postmasterInfo(cluster.realDataDir).pid as number, port };
    try {
      const handle = { port: info.port, password: cluster.password };
      await expect.poll(() => postgres.probeSelectOne(handle).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
      await query(handle, "create table kept (n int); insert into kept values (7)");
      expect(alive(info.pid)).toBe(true); // the orphan is still running on the folder, holding postmaster.pid

      const second = await postgres.startPostgres(options);
      started.push(second);
      expect(second.created).toBe(false);
      expect(second.pid).not.toBe(info.pid);
      expect(alive(info.pid)).toBe(false); // the old server was asked to stop, by pg_ctl on this folder
      expect((await query(second, "select n from kept"))[0].n).toBe(7);
      expect(logText(root)).toMatch(/still using this folder; pg_ctl stop -m fast: stopped it/);
      expect(logText(root)).not.toMatch(/not properly shut down|automatic recovery/); // a clean stop, not crash recovery
      second.stop();
    } finally {
      if (alive(info.pid)) spawnSync("taskkill", ["/PID", String(info.pid), "/T", "/F"], { windowsHide: true }); // only the PID this test started
    }
  });

  test("initdb is not run with --no-sync, so a power cut right after the first start cannot corrupt the new cluster @positive", () => {
    const source = fs.readFileSync(path.join(desktop, "services", "postgres.js"), "utf8");
    const initdbArgs = source.slice(source.indexOf("await runInitdb(tools, ["), source.indexOf("INIT_DONE), `${new Date()"));
    expect(initdbArgs).toContain("--pgdata=");
    expect(initdbArgs).not.toContain("--no-sync");
  });

  test("a port already in use is skipped: the server starts on another one @negative", async () => {
    const root = fresh("userdata");
    // Take a port on the loopback address, then ask for exactly that port.
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const busy = (blocker.address() as net.AddressInfo).port;
    try {
      const handle = await postgres.startPostgres({ dataDir: path.join(root, "pgdata"), binDir, port: busy });
      started.push(handle);
      expect(handle.port).not.toBe(busy);
      expect((await query(handle, "select 1 as one"))[0].one).toBe(1);
      expect(logText(root)).toMatch(/could not bind|Only one usage|Address already in use/i);
      handle.stop();
    } finally {
      blocker.close();
    }
  });

  test("the wrong password is refused: scram-sha-256 is enforced @negative", async () => {
    const root = fresh("userdata");
    const handle = await postgres.startPostgres({ dataDir: path.join(root, "pgdata"), binDir });
    started.push(handle);
    await expect(postgres.probeSelectOne({ port: handle.port, password: "not-the-password" })).rejects.toThrow(/password authentication failed|refused/i);
    await expect(postgres.probeSelectOne({ port: handle.port, password: handle.password })).resolves.toBe(true);
    handle.stop();
  });

  test("a cluster with its password file missing is an error, not a silent new database @negative", async () => {
    const root = fresh("userdata");
    const options = { dataDir: path.join(root, "pgdata"), binDir };
    const first = await postgres.startPostgres(options);
    started.push(first);
    first.stop();
    fs.rmSync(path.join(root, "pg-password"));
    await expect(postgres.startPostgres(options)).rejects.toThrow(/password file/);
  });

  test("a data folder and a program folder with non-ANSI names work through ASCII junctions @positive", async () => {
    const root = fresh("userdata");
    const odd = path.join(root, "データ Данные 数据");
    const dataDir = path.join(odd, "pgdata");
    const oddBin = path.join(odd, "postgres-bin");
    fs.mkdirSync(odd, { recursive: true });
    await fs.promises.cp(binDir, oddBin, { recursive: true }); // not cpSync: on Node 22 it garbles a non-ASCII destination
    const roots = [junctionRoot()];

    const handle = await postgres.startPostgres({ dataDir, binDir: oddBin, roots, logFile: path.join(root, "postgres.log") });
    started.push(handle);
    expect(/^[\x00-\x7f]*$/.test(handle.dataDir)).toBe(true); // what the server tools were given
    expect(handle.dataDir).not.toBe(dataDir);
    expect((await query(handle, "select 1 as one"))[0].one).toBe(1);
    // The files are in the real folder (the junction is only a way in).
    expect(fs.existsSync(path.join(dataDir, "PG_VERSION"))).toBe(true);
    expect(fs.existsSync(path.join(odd, "pg-password"))).toBe(true);
    expect(handle.stop().graceful).toBe(true);

    const again = await postgres.startPostgres({ dataDir, binDir: oddBin, roots, logFile: path.join(root, "postgres.log") });
    started.push(again);
    expect(again.created).toBe(false);
    again.stop();
  });

  test("an initdb that was cut short (the real shapes) is cleared and redone, with a working password @negative", async () => {
    const shapes: Record<string, (dataDir: string, passwordFile: string) => Promise<void>> = {
      // initdb writes PG_VERSION first; a folder with only that (and the password file) must not count as a cluster.
      "PG_VERSION only": async (dataDir, passwordFile) => {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(dataDir, "PG_VERSION"), "17\n");
        fs.writeFileSync(passwordFile, "old-password-from-the-cut-short-run");
      },
      // The real thing: run initdb and end it (and its bootstrap child) the moment PG_VERSION appears.
      "initdb killed mid-run": async (dataDir, passwordFile) => {
        fs.writeFileSync(passwordFile, "old-password-from-the-cut-short-run");
        const pwfile = path.join(path.dirname(dataDir), ".pw-for-test");
        fs.writeFileSync(pwfile, "old-password-from-the-cut-short-run\n");
        const child = spawn(
          path.join(binDir, "bin", "initdb.exe"),
          [`--pgdata=${dataDir}`, "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${pwfile}`, "--no-sync", "--encoding=UTF8", "--locale-provider=builtin", "--locale=C", "--builtin-locale=C.UTF-8"],
          { stdio: "ignore", windowsHide: true },
        );
        const exited = new Promise((resolve) => child.once("exit", resolve));
        const deadline = Date.now() + 20_000;
        while (!fs.existsSync(path.join(dataDir, "PG_VERSION")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); // only this test's own initdb
        await exited;
        await new Promise((r) => setTimeout(r, 700)); // let the bootstrap child go
        expect(fs.existsSync(path.join(dataDir, "PG_VERSION"))).toBe(true);
        fs.rmSync(pwfile, { force: true });
      },
      // The older, simpler shape.
      "junk, no PG_VERSION": async (dataDir, passwordFile) => {
        fs.mkdirSync(path.join(dataDir, "base"), { recursive: true });
        fs.writeFileSync(path.join(dataDir, "base", "junk"), "half-written");
        fs.writeFileSync(passwordFile, "old-password-from-the-cut-short-run");
      },
    };
    for (const [name, make] of Object.entries(shapes)) {
      const root = fresh("userdata");
      const dataDir = path.join(root, "pgdata");
      await make(dataDir, path.join(root, "pg-password"));
      expect(fs.existsSync(path.join(dataDir, ".roninarc-initdb-done")), name).toBe(false);

      const handle = await postgres.startPostgres({ dataDir, binDir });
      started.push(handle);
      expect(handle.created, name).toBe(true);
      expect(handle.password, name).not.toBe("old-password-from-the-cut-short-run");
      expect(fs.readFileSync(path.join(root, "pg-password"), "utf8").trim(), name).toBe(handle.password);
      expect((await query(handle, "select 1 as one"))[0].one, name).toBe(1);
      expect(fs.existsSync(path.join(dataDir, ".roninarc-initdb-done")), name).toBe(true);
      handle.stop();

      // From now on it is a real cluster: reused, never cleared.
      const again = await postgres.startPostgres({ dataDir, binDir });
      started.push(again);
      expect(again.created, name).toBe(false);
      expect(again.password, name).toBe(handle.password);
      again.stop();
    }
  });

  test("closing the app during the first start's initdb leaves no process behind and the next start recovers @negative", async () => {
    const root = fresh("userdata");
    const dataDir = path.join(root, "pgdata");
    const pending = postgres.startPostgres({ dataDir, binDir });
    const outcome = expect(pending).rejects.toThrow(/closing/);
    const deadline = Date.now() + 20_000;
    while (!fs.existsSync(path.join(dataDir, "PG_VERSION")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    postgres.stopPostgres(); // what main.js does on quit
    await outcome;
    await new Promise((r) => setTimeout(r, 1500));
    expect(programsUsing(dataDir)).toEqual([]);

    const handle = await postgres.startPostgres({ dataDir, binDir });
    started.push(handle);
    expect(handle.created).toBe(true);
    expect((await query(handle, "select 1 as one"))[0].one).toBe(1);
    handle.stop();
  });

  test("closing the app while postgres is starting stops it and starts no further attempt @negative", async () => {
    const root = fresh("userdata");
    const dataDir = path.join(root, "pgdata");
    const first = await postgres.startPostgres({ dataDir, binDir });
    first.stop();

    const pending = postgres.startPostgres({ dataDir, binDir });
    const outcome = expect(pending).rejects.toThrow(/closing/);
    const pidFile = path.join(dataDir, "postmaster.pid");
    let pid = 0;
    const deadline = Date.now() + 20_000;
    while (!pid && Date.now() < deadline) {
      try {
        pid = Number(fs.readFileSync(pidFile, "utf8").split(/\r?\n/)[0]);
      } catch {
        await new Promise((r) => setTimeout(r, 2));
      }
    }
    expect(pid).toBeGreaterThan(0);
    postgres.stopPostgres();
    await outcome;
    await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
    await new Promise((r) => setTimeout(r, 1500)); // a runaway retry would have started a new postmaster by now
    expect(programsUsing(dataDir)).toEqual([]);

    // Nothing is left to refuse the next launch.
    const again = await postgres.startPostgres({ dataDir, binDir });
    started.push(again);
    expect((await query(again, "select 1 as one"))[0].one).toBe(1);
    again.stop();
  });

  test("onExit: silent for an attempt that is retried, loud for a server that dies later, quiet on a clean stop @negative", async () => {
    const root = fresh("userdata");
    const calls: Array<{ code: number; unexpected: boolean }> = [];
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const busy = (blocker.address() as net.AddressInfo).port;
    let handle;
    try {
      // Attempt 1 dies on the bind error; attempt 2 works. The caller must hear nothing about attempt 1.
      handle = await postgres.startPostgres({ dataDir: path.join(root, "pgdata"), binDir, port: busy, onExit: (e: { code: number; unexpected: boolean }) => calls.push(e) });
      started.push(handle);
    } finally {
      blocker.close();
    }
    expect(handle.port).not.toBe(busy);
    expect(logText(root)).toMatch(/could not bind|Only one usage|Address already in use/i);
    await new Promise((r) => setTimeout(r, 500));
    expect(calls).toEqual([]);

    // A hard kill of the running server is unexpected, and reported once.
    spawnSync("taskkill", ["/PID", String(handle.pid), "/T", "/F"], { windowsHide: true });
    await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(1);
    expect(calls[0].unexpected).toBe(true);

    // A clean stop is not.
    const calls2: Array<{ code: number; unexpected: boolean }> = [];
    const second = await postgres.startPostgres({ dataDir: path.join(root, "pgdata"), binDir, onExit: (e: { code: number; unexpected: boolean }) => calls2.push(e) });
    started.push(second);
    second.stop();
    await expect.poll(() => calls2.length, { timeout: 10_000 }).toBe(1);
    expect(calls2[0].unexpected).toBe(false);
  });

  test("stopPostgres() stops every server this process started and is safe to call twice @positive", async () => {
    const a = await postgres.startPostgres({ dataDir: path.join(fresh("userdata"), "pgdata"), binDir });
    started.push(a);
    const results = postgres.stopPostgres();
    expect(results).toHaveLength(1);
    expect(results[0].graceful).toBe(true);
    expect(alive(a.pid)).toBe(false);
    expect(postgres.stopPostgres()).toEqual([]);
  });
});

// What an app with administrator rights does (postgres.exe refuses them). `restrictedStart` takes that path without them.
test.describe("start through pg_ctl (administrator rights)", () => {
  test("the refusal that switches to pg_ctl is the one this postgres.exe prints @positive", () => {
    const refusal = /Execution of PostgreSQL by a user with administrative[^\0]{0,80}/.exec(fs.readFileSync(path.join(binDir, "bin", "postgres.exe"), "latin1"))?.[0];
    expect(refusal).toMatch(postgres.ADMIN_REFUSAL);
  });

  test("starts, keeps data, reports a server that dies, and stops cleanly @positive", async () => {
    const root = fresh("userdata");
    const calls: Array<{ code: number | null; unexpected: boolean }> = [];
    const options = { dataDir: path.join(root, "pgdata"), binDir, restrictedStart: true, onExit: (e: { code: number | null; unexpected: boolean }) => calls.push(e) };

    const first = await postgres.startPostgres(options);
    started.push(first);
    await query(first, "create table kept (n int); insert into kept values (3)");
    expect((await query(first, "select current_setting('shared_buffers') sb, current_setting('log_line_prefix') p"))[0]).toEqual({ sb: "16MB", p: "%t [%p] " });
    expect(postgres.postmasterInfo(options.dataDir)).toEqual({ pid: first.pid, port: first.port });
    expect(logText(root)).toContain("database system is ready to accept connections");
    expect(first.stop().graceful).toBe(true);
    expect(alive(first.pid)).toBe(false);
    await expect.poll(() => calls).toEqual([{ code: null, unexpected: false }]);

    const second = await postgres.startPostgres(options);
    started.push(second);
    expect((await query(second, "select n from kept"))[0].n).toBe(3);
    spawnSync("taskkill", ["/PID", String(second.pid), "/T", "/F"], { windowsHide: true });
    await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(2);
    expect(calls[1].unexpected).toBe(true);
  });

  test("non-ANSI folders, a busy port and a server left running are all handled @negative", async () => {
    const root = fresh("userdata");
    const odd = path.join(root, "データ Данные 数据");
    const oddBin = path.join(odd, "postgres-bin");
    fs.mkdirSync(odd, { recursive: true });
    await fs.promises.cp(binDir, oddBin, { recursive: true }); // not cpSync: on Node 22 it garbles a non-ASCII destination
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const busy = (blocker.address() as net.AddressInfo).port;
    const options = { dataDir: path.join(odd, "pgdata"), binDir: oddBin, roots: [junctionRoot()], restrictedStart: true };
    try {
      const first = await postgres.startPostgres({ ...options, port: busy });
      started.push(first);
      expect(first.port).not.toBe(busy);

      // Still running: what a crashed app leaves behind.
      const second = await postgres.startPostgres(options);
      started.push(second);
      expect(alive(first.pid)).toBe(false);
      expect(fs.readFileSync(path.join(odd, "postgres.log"), "utf8")).toMatch(/still using this folder; pg_ctl stop -m fast: stopped it/);
      expect(second.stop().graceful).toBe(true);
    } finally {
      blocker.close();
    }
  });

  test("closing the app during the start leaves no server behind @negative", async () => {
    const root = fresh("userdata");
    const options = { dataDir: path.join(root, "pgdata"), binDir, restrictedStart: true };
    (await postgres.startPostgres(options)).stop();
    for (const wait of [0, 40, 80, 120, 200, 400]) {
      const pending = postgres.startPostgres(options);
      const outcome = pending.then((handle: { stop(): unknown }) => handle.stop(), (error: Error) => expect(error.message).toMatch(/closing/));
      await new Promise((r) => setTimeout(r, wait));
      postgres.stopPostgres();
      await outcome;
      await new Promise((r) => setTimeout(r, 1500));
      expect(programsUsing(options.dataDir), `after ${wait} ms`).toEqual([]);
    }
  });

  test("the server is stopped cleanly when the process that started it is killed @negative", async () => {
    const root = fresh("userdata");
    const dataDir = path.join(root, "pgdata");
    const script = `require(${JSON.stringify(path.join(desktop, "services", "postgres.js"))}).startPostgres({ dataDir: ${JSON.stringify(dataDir)}, binDir: ${JSON.stringify(binDir)}, restrictedStart: true }).then((h) => { console.log("pid=" + h.pid); setInterval(() => {}, 1000); });`;
    const owner = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    let printed = "";
    owner.stdout.on("data", (chunk) => (printed += chunk));
    await expect.poll(() => printed, { timeout: 60_000 }).toMatch(/pid=\d+/);
    const pid = Number(/pid=(\d+)/.exec(printed)![1]);
    expect(alive(pid)).toBe(true);
    spawnSync("taskkill", ["/PID", String(owner.pid), "/T", "/F"], { windowsHide: true }); // only the process this test started
    await expect.poll(() => alive(pid), { timeout: 20_000 }).toBe(false);
    expect(logText(root)).toContain("database system is shut down");
  });
});

test.describe("cold-copy backup (pgBackup.js)", () => {
  test("backup, change, restore: the restored folder starts with the backed-up data @positive", async () => {
    const root = path.join(fresh("userdata"), "Jürgen データ"); // a Windows user name with other characters
    const dataDir = path.join(root, "pgdata");
    const options = { dataDir, binDir, roots: [junctionRoot()] };
    let handle = await postgres.startPostgres(options);
    started.push(handle);
    await query(handle, "create table saved (n int); insert into saved select generate_series(1, 1000)");

    const outcome = await pgBackup.coldBackup(handle, path.join(root, "backup"));
    handle = outcome.instance;
    started.push(handle);
    expect(outcome.backup.downtimeMs).toBeLessThan(20_000);
    expect(handle.port).toBe(outcome.instance.port);
    expect(fs.existsSync(path.join(root, "backup", "pgdata", "PG_VERSION"))).toBe(true);
    expect(fs.existsSync(path.join(root, "backup", "pgdata", "postmaster.pid"))).toBe(false);
    expect(fs.existsSync(path.join(root, "backup", "pg-password"))).toBe(true);
    // The live server came back with its data after the copy.
    expect((await query(handle, "select count(*)::int c from saved"))[0].c).toBe(1000);

    await query(handle, "insert into saved values (-1); drop table if exists gone; create table gone (n int)");
    handle.stop();
    const restored = pgBackup.restoreColdBackup({ backupDir: path.join(root, "backup"), dataDir });
    expect(restored.keptAs).toBe(`${dataDir}.before-restore`);

    handle = await postgres.startPostgres(options);
    started.push(handle);
    expect(handle.created).toBe(false);
    expect((await query(handle, "select count(*)::int c from saved"))[0].c).toBe(1000);
    expect(await query(handle, "select to_regclass('gone')::text r")).toEqual([{ r: null }]);
    handle.stop();
  });

  test("a backup of a cluster made before the completion marker existed is not cleared on the next start @negative", async () => {
    const root = fresh("userdata");
    const dataDir = path.join(root, "pgdata");
    const options = { dataDir, binDir };
    let handle = await postgres.startPostgres(options);
    started.push(handle);
    await query(handle, "create table saved (n int); insert into saved select generate_series(1, 50)");
    const outcome = await pgBackup.coldBackup(handle, path.join(root, "backup"));
    started.push(outcome.instance);
    outcome.instance.stop();
    // What a cold copy of a pre-marker cluster looks like: the marker is not there, and the copy never holds postmaster.opts.
    fs.rmSync(path.join(root, "backup", "pgdata", postgres.INIT_DONE), { force: true });
    expect(fs.existsSync(path.join(root, "backup", "pgdata", "postmaster.opts"))).toBe(false);

    pgBackup.restoreColdBackup({ backupDir: path.join(root, "backup"), dataDir });
    expect(fs.existsSync(path.join(dataDir, postgres.INIT_DONE))).toBe(true);
    handle = await postgres.startPostgres(options);
    started.push(handle);
    expect(handle.created).toBe(false);
    expect((await query(handle, "select count(*)::int c from saved"))[0].c).toBe(50);
    handle.stop();
  });

  test("restoring over a running server, or from a folder that is not a backup, is refused @negative", async () => {
    const root = fresh("userdata");
    const dataDir = path.join(root, "pgdata");
    const handle = await postgres.startPostgres({ dataDir, binDir });
    started.push(handle);
    expect(() => pgBackup.restoreColdBackup({ backupDir: fresh("not-a-backup"), dataDir })).toThrow(/not a RoninArc database backup/);
    const outcome = await pgBackup.coldBackup(handle, path.join(root, "backup"));
    started.push(outcome.instance);
    expect(() => pgBackup.restoreColdBackup({ backupDir: path.join(root, "backup"), dataDir })).toThrow(/is running/);
    await expect(pgBackup.coldBackup(outcome.instance, path.join(root, "backup"))).rejects.toThrow(/not empty/);
    outcome.instance.stop();
  });
});

test.describe("password file", () => {
  test("only the current Windows user can read pg-password @positive", async () => {
    const root = fresh("userdata");
    const handle = await postgres.startPostgres({ dataDir: path.join(root, "pgdata"), binDir });
    started.push(handle);
    const acl = execFileSync("icacls", [path.join(root, "pg-password")], { encoding: "utf8" });
    const entries = acl.split(/\r?\n/).filter((line) => /:\(|:\s*\(/.test(line) || /\(F\)|\(I\)/.test(line));
    expect(acl).toContain(os.userInfo().username);
    expect(acl).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/);
    expect(entries.length).toBeGreaterThan(0);
    handle.stop();
  });
});
