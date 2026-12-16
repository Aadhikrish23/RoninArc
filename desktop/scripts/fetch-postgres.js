// desktop/scripts/fetch-postgres.js
//
// Prepares the Postgres server the packaged app starts (like mongodb-bin for mongod): copies the trimmed set of
// binaries from the `embedded-postgres` package (backend/node_modules/@embedded-postgres/windows-x64/native, a
// devDependency already installed for the e2e cloud) into desktop/postgres-bin. Runs before packaging (see
// package.json's "predist"); gitignored; skipped when the folder is already up to date.
//
// The keep-list below is the one measured in the Gate A spike (pg-spike-report.md): the folder still starts, runs initdb
// and the migrations, and shrinks from 103 MB (1,488 files) to 51 MB (about 660 files, 13.5 MB compressed). Everything not
// listed is left out on purpose: contrib/encoding DLLs, translations, docs, installer GUI libraries (wx*), libcurl/libssl,
// the client tools. There is no pg_dump, psql or pg_basebackup in the package at all.
//
// Every DLL a kept file imports must be kept too, or come with every Windows (checked below and by the test
// desktop-bundled-dlls.spec.ts): a build PC has copies of many DLLs on its PATH, so running them here proves nothing.
// The Visual C++ runtime is not in the package; vc-runtime.js adds it to bin/.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { unresolvedImports } = require("./pe-imports");
const { planVcRuntime, copyVcRuntime } = require("./vc-runtime");

const root = path.resolve(__dirname, "..", "..");
const SOURCE = path.join(root, "backend", "node_modules", "@embedded-postgres", "windows-x64", "native");
const DEST = path.join(__dirname, "..", "postgres-bin");
const STAMP = ".roninarc-trim";
// The license texts that ship with the server (the package itself carries none but its own MIT wrapper license). They live in
// desktop/licenses, are copied to postgres-bin/licenses, and so land in the installed app at resources/postgres-bin/licenses.
const LICENSES_SRC = path.join(__dirname, "..", "licenses");
const LICENSES_DEST = "licenses";
// The secondary ones belong to the DLLs the server loads (libcrypto and libssl, libintl and libiconv, liblz4, libxml2,
// libzstd, zlib1); see NOTICE.txt.
const REQUIRED_LICENSES = [
  "POSTGRESQL-LICENSE.txt",
  "ICU-LICENSE.txt",
  "OPENSSL-LICENSE.txt",
  "LGPL-2.1.txt",
  "LZ4-LICENSE.txt",
  "LIBXML2-LICENSE.txt",
  "ZLIB-LICENSE.txt",
  "ZSTD-LICENSE.txt",
  "EMBEDDED-POSTGRES-LICENSE.md",
  "NOTICE.txt",
];

/** Files kept, relative to the package's native folder. */
const KEEP_FILES = [
  // bin: the three programs we run, plus every DLL they and their DLLs import
  "bin/postgres.exe",
  "bin/initdb.exe",
  "bin/pg_ctl.exe",
  "bin/icudt67.dll", // 28 MB: postgres.exe links ICU even with the builtin locale provider
  "bin/icuin67.dll",
  "bin/icuuc67.dll",
  "bin/libcrypto-3-x64.dll",
  "bin/libiconv-2.dll", // libintl-9 imports it
  "bin/libintl-9.dll",
  "bin/liblz4.dll",
  "bin/libpq.dll", // pg_ctl uses it
  "bin/libssl-3-x64.dll", // postgres.exe and libpq import it
  "bin/libxml2.dll",
  "bin/libzstd.dll", // postgres.exe imports it
  "bin/zlib1.dll", // libxml2 imports it
  // lib: the procedural language the migrations' own schema needs, and the text-search stemmer initdb sets up
  "lib/plpgsql.dll",
  "lib/dict_snowball.dll",
  // share: what initdb refuses to run without
  "share/extension/plpgsql--1.0.sql",
  "share/extension/plpgsql.control",
  "share/information_schema.sql",
  "share/pg_hba.conf.sample",
  "share/pg_ident.conf.sample",
  "share/postgres.bki",
  "share/postgresql.conf.sample",
  "share/snowball_create.sql",
  "share/sql_features.txt",
  "share/system_constraints.sql",
  "share/system_functions.sql",
  "share/system_views.sql",
];

/** Folders kept whole (time zone data, text-search dictionaries). */
const KEEP_DIRS = ["share/timezone", "share/timezonesets", "share/tsearch_data"];

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

/** Every file (relative, forward slashes) the trimmed folder must contain for this source. */
function plannedFiles(sourceDir) {
  const files = [...KEEP_FILES];
  for (const dir of KEEP_DIRS) {
    const full = path.join(sourceDir, dir);
    if (!fs.existsSync(full)) throw new Error(`The Postgres package has no ${dir} folder (looked in ${sourceDir}).`);
    for (const file of listFiles(full)) files.push(`${dir}/${file}`);
  }
  return files.sort();
}

/** A fingerprint of the keep-list and the source's version, so a changed list or a bumped package re-trims. */
function stampFor(sourceDir, runtime, licensesDir = LICENSES_SRC) {
  let version = "unknown";
  try {
    version = JSON.parse(fs.readFileSync(path.join(sourceDir, "..", "package.json"), "utf8")).version;
  } catch {
    // an unusual layout: the keep-list hash alone decides
  }
  const hash = crypto.createHash("sha256").update(JSON.stringify([KEEP_FILES, KEEP_DIRS, version, runtime.map((r) => [r.name, r.version])]));
  for (const name of REQUIRED_LICENSES) {
    const file = path.join(licensesDir, name);
    hash.update(fs.existsSync(file) ? fs.readFileSync(file) : "missing");
  }
  return `${version} ${hash.digest("hex").slice(0, 16)}`;
}

const isProgram = (file) => /\.(exe|dll)$/i.test(file);

/**
 * Copies the keep-list from `sourceDir` (the package's native folder) into `destDir`, replacing it, and adds the Visual C++
 * runtime to bin/. Fails if a listed file or a runtime DLL is missing, or a kept file imports a DLL that would not be there
 * on a clean PC. Returns { files, bytes, skipped } (skipped = the folder was already up to date).
 */
function trimPostgres({ sourceDir = SOURCE, destDir = DEST, licensesDir = LICENSES_SRC, force = false, runtimeDirs } = {}) {
  if (!fs.existsSync(path.join(sourceDir, "bin", "postgres.exe"))) {
    throw new Error(`Postgres binaries not found at ${sourceDir}: run npm install in backend/ (embedded-postgres).`);
  }
  for (const name of REQUIRED_LICENSES) {
    if (!fs.existsSync(path.join(licensesDir, name))) throw new Error(`License file ${name} is missing from ${licensesDir}; the installer must ship it.`);
  }
  const files = plannedFiles(sourceDir);
  for (const file of files) {
    if (!fs.existsSync(path.join(sourceDir, file))) throw new Error(`Postgres package is missing ${file}; the keep-list needs updating.`);
  }
  const runtime = planVcRuntime(files.filter(isProgram).map((f) => path.join(sourceDir, f)), runtimeDirs);
  const runtimeFiles = runtime.map((r) => `bin/${r.name}`);
  const stamp = stampFor(sourceDir, runtime, licensesDir);
  const stampFile = path.join(destDir, STAMP);
  const complete = () => [...files, ...runtimeFiles].every((f) => fs.existsSync(path.join(destDir, f)));
  if (!force && fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp && complete()) {
    return { files: listFiles(destDir).filter((f) => f !== STAMP), bytes: 0, skipped: true };
  }
  fs.rmSync(destDir, { recursive: true, force: true });
  let bytes = 0;
  for (const file of files) {
    const to = path.join(destDir, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(sourceDir, file), to);
    bytes += fs.statSync(to).size;
  }
  copyVcRuntime(runtime, path.join(destDir, "bin"));
  for (const file of runtimeFiles) {
    files.push(file);
    bytes += fs.statSync(path.join(destDir, file)).size;
  }
  const missing = unresolvedImports(path.join(destDir, "bin"), files.filter(isProgram).map((f) => path.join(destDir, f)));
  if (missing.length > 0) throw new Error(`Postgres files import DLLs that are neither shipped nor part of Windows (add them to KEEP_FILES): ${missing.join(", ")}`);
  for (const name of REQUIRED_LICENSES) {
    const to = path.join(destDir, LICENSES_DEST, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(licensesDir, name), to);
    files.push(`${LICENSES_DEST}/${name}`);
    bytes += fs.statSync(to).size;
  }
  fs.writeFileSync(stampFile, stamp);
  return { files, bytes, skipped: false };
}

module.exports = { trimPostgres, plannedFiles, listFiles, KEEP_FILES, KEEP_DIRS, REQUIRED_LICENSES, SOURCE, DEST };

if (require.main === module) {
  try {
    const result = trimPostgres({ force: process.argv.includes("--force") });
    console.log(
      result.skipped
        ? `[fetch-postgres] postgres-bin is up to date (${result.files.length} files).`
        : `[fetch-postgres] copied ${result.files.length} files, ${(result.bytes / 1024 / 1024).toFixed(1)} MB, to ${DEST}`,
    );
  } catch (err) {
    console.error("[fetch-postgres] Failed:", err.message || err);
    process.exit(1);
  }
}
