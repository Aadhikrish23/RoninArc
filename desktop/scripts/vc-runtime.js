// desktop/scripts/vc-runtime.js
//
// The Visual C++ runtime, shipped next to the programs that need it ("app-local"). postgres, initdb, ICU and mongod import
// vcruntime140.dll / msvcp140.dll, which are not part of Windows: a clean PC may not have them, and a program that cannot
// load them never starts. So the build copies them into postgres-bin/bin and mongodb-bin, and fails if it cannot.
//
// Source: the Visual Studio Redist folder when it is new enough, else this PC's System32 (where the Microsoft Visual C++
// Redistributable installs them). Only x64 files signed by Microsoft are taken, and never one older than the compiler that
// built the program needing it (Microsoft's compatibility rule: the runtime must be at least as new as the toolset).
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readPe, neededDlls, MACHINE_X64 } = require("./pe-imports");

const VC_RUNTIME = /^(vcruntime|msvcp|concrt|vccorlib)\d\w*\.dll$/i;

/** The version resource of a DLL or program, as [major, minor, build, revision] (read from VS_FIXEDFILEINFO). */
function fileVersion(file) {
  const data = fs.readFileSync(file);
  const at = data.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe])); // its signature, 0xFEEF04BD
  if (at < 0) throw new Error(`${file} has no version information.`);
  const high = data.readUInt32LE(at + 8);
  const low = data.readUInt32LE(at + 12);
  return [high >>> 16, high & 0xffff, low >>> 16, low & 0xffff];
}

const older = (a, b) => a[0] - b[0] || a[1] - b[1];

const subfolders = (dir) => {
  try {
    return fs.readdirSync(dir).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
};

/** Where to look, best first: every Visual Studio Redist x64 CRT folder (newest first), then System32. */
function candidateDirs(env = process.env) {
  const redist = [env["ProgramFiles(x86)"], env.ProgramFiles]
    .filter(Boolean)
    .flatMap((root) => subfolders(path.join(root, "Microsoft Visual Studio")))
    .flatMap(subfolders) // edition
    .flatMap((edition) => subfolders(path.join(edition, "VC", "Redist", "MSVC")))
    .flatMap((version) => subfolders(path.join(version, "x64")))
    .filter((dir) => /^Microsoft\.VC\d+\.CRT$/i.test(path.basename(dir)))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return [...redist, path.join(env.SystemRoot || "C:\\Windows", "System32")];
}

/** Is the file validly signed by Microsoft? (Windows' own check.) */
function isMicrosoftSigned(file) {
  const script = `$s = Get-AuthenticodeSignature -LiteralPath $env:RONINARC_SIGNED_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...process.env, RONINARC_SIGNED_FILE: file };
  delete env.PSModulePath; // a PowerShell 7 parent's module path stops Windows PowerShell loading its own modules
  const out = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", env });
  return /^Valid\|.*O=Microsoft Corporation(,|\s*$)/m.test(out.trim());
}

/** The first candidate that is x64 and at least version `min` ([major, minor]). Throws when there is none. */
function findRuntimeDll(name, min, dirs = candidateDirs()) {
  for (const dir of dirs) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    const version = fileVersion(file);
    if (older(version, min) >= 0 && readPe(file).machine === MACHINE_X64) return { name: name.toLowerCase(), file, version };
  }
  throw new Error(
    `The Visual C++ runtime file ${name} (x64, ${min.join(".")} or newer) was not found. Install the latest "Microsoft Visual C++ Redistributable (x64)" and build again. Looked in: ${dirs.join("; ")}`,
  );
}

/** Which runtime DLLs `files` (programs and libraries) need, directly or through each other, and where each is taken from. */
function planVcRuntime(files, dirs = candidateDirs()) {
  const min = [14, 0];
  for (const file of files) {
    const [major, minor] = readPe(file).linker; // other majors are other compilers (MinGW): no rule for them
    if (major === 14 && older([major, minor], min) > 0) min[1] = minor;
  }
  const found = new Map();
  const queue = [...files];
  while (queue.length > 0) {
    for (const dll of neededDlls(queue.shift())) {
      if (!VC_RUNTIME.test(dll) || found.has(dll)) continue;
      const source = findRuntimeDll(dll, min, dirs);
      found.set(dll, source);
      queue.push(source.file);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Copies a plan into `destDir`, refusing anything not signed by Microsoft. */
function copyVcRuntime(plan, destDir, { signed = isMicrosoftSigned } = {}) {
  for (const { name, file } of plan) {
    if (!signed(file)) throw new Error(`${file} is not validly signed by Microsoft; it is not shipped.`);
    fs.copyFileSync(file, path.join(destDir, name));
  }
}

module.exports = { planVcRuntime, copyVcRuntime, findRuntimeDll, candidateDirs, fileVersion, isMicrosoftSigned, VC_RUNTIME };
