import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";

// Every DLL the bundled postgres and mongod need must ship with them or be part of every Windows. Running them on the
// build PC proves nothing: it has copies of many DLLs on its PATH (Git, Memurai) that a clean PC lacks, which is how an
// installer whose initdb could not even load (exit 3221225781, DLL not found) passed every test.
/* eslint-disable @typescript-eslint/no-require-imports */
const desktop = path.resolve(__dirname, "../../../desktop");
const fetchPostgres = require(path.join(desktop, "scripts", "fetch-postgres.js"));
const vcRuntime = require(path.join(desktop, "scripts", "vc-runtime.js"));
const { neededDlls, readPe, unresolvedImports, fromWindows, MACHINE_X64 } = require(path.join(desktop, "scripts", "pe-imports.js"));
/* eslint-enable @typescript-eslint/no-require-imports */

test.setTimeout(120_000);
test.describe.configure({ mode: "serial" });

/** "file -> missing dll"; the Windows DLL names come from the explicit allow-list in scripts/pe-imports.js. */
function unresolved(appDir: string, files: string[]) {
  for (const file of files) expect(readPe(file).machine, `${file} is x64`).toBe(MACHINE_X64);
  return unresolvedImports(appDir, files);
}

const temp: string[] = [];
const fresh = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-dlls-"));
  temp.push(dir);
  return dir;
};
test.afterAll(() => {
  for (const dir of temp) fs.rmSync(dir, { recursive: true, force: true });
});

test.describe("bundled programs need nothing this PC merely happens to have", () => {
  test("the import reader sees the imports of a real program @positive", () => {
    const dlls = neededDlls(path.join(fetchPostgres.SOURCE, "bin", "postgres.exe"));
    expect(dlls).toContain("kernel32.dll");
    expect(dlls).toContain("libzstd.dll");
  });

  test("every import of every kept Postgres .exe and .dll ships in postgres-bin/bin or is part of Windows @positive", () => {
    const dir = fresh();
    fetchPostgres.trimPostgres({ destDir: dir, force: true });
    const files = fetchPostgres
      .listFiles(dir)
      .filter((f: string) => /\.(exe|dll)$/i.test(f))
      .map((f: string) => path.join(dir, f));
    for (const f of ["lib/plpgsql.dll", "lib/dict_snowball.dll", "bin/postgres.exe", "bin/initdb.exe", "bin/pg_ctl.exe"]) expect(files).toContain(path.join(dir, f));
    expect(unresolved(path.join(dir, "bin"), files)).toEqual([]);
  });

  test("every import of the bundled mongod.exe ships in mongodb-bin or is part of Windows @positive", () => {
    const mongod = path.join(desktop, "mongodb-bin", "mongod.exe");
    test.skip(!fs.existsSync(mongod), "mongod.exe is fetched by predist and is not here");
    const dir = fresh();
    fs.copyFileSync(mongod, path.join(dir, "mongod.exe"));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require(path.join(desktop, "scripts", "fetch-mongod.js")).bundleRuntime(dir);
    const files = fs.readdirSync(dir).map((f) => path.join(dir, f));
    expect(unresolved(dir, files)).toEqual([]);
  });

  test("the allow-list never lets the Visual C++ runtime or a bundled library through @negative", () => {
    for (const dll of ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "zlib1.dll", "libzstd.dll", "libssl-3-x64.dll", "libiconv-2.dll"]) {
      expect(fromWindows(dll), dll).toBe(false);
    }
  });

  test("the build fails when the Visual C++ runtime is missing, too old or not signed by Microsoft @negative", () => {
    const initdb = path.join(fetchPostgres.SOURCE, "bin", "initdb.exe");
    expect(() => vcRuntime.planVcRuntime([initdb], [fresh()])).toThrow(/vcruntime140\.dll .*was not found/);
    expect(() => vcRuntime.findRuntimeDll("vcruntime140.dll", [14, 999])).toThrow(/14\.999 or newer/);
    const plan = vcRuntime.planVcRuntime([initdb]);
    expect(plan.map((p: { name: string }) => p.name)).toContain("vcruntime140.dll");
    for (const p of plan) expect(vcRuntime.isMicrosoftSigned(p.file), p.file).toBe(true);
    expect(() => vcRuntime.copyVcRuntime(plan, fresh(), { signed: () => false })).toThrow(/not validly signed/);
    expect(vcRuntime.isMicrosoftSigned(path.join(fetchPostgres.SOURCE, "bin", "libintl-9.dll"))).toBe(false);
  });
});
