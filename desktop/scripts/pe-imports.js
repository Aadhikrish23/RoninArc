// desktop/scripts/pe-imports.js
//
// Reads which DLLs a Windows program or library needs, from the file itself: the PE import table and the delay-load import
// table. Used by the build (vc-runtime.js, fetch-mongod.js) and by the test that makes sure everything the bundled
// Postgres and mongod need either ships with the app or is part of every Windows. "It loads on this PC" proves nothing:
// a build machine has many DLLs on its PATH that a clean PC lacks.
const fs = require("node:fs");
const path = require("node:path");

const MACHINE_X64 = 0x8664;

/**
 * DLLs that are part of every Windows 10/11 x64 install. An explicit list on purpose: "it is in System32 on this PC" would
 * let the Visual C++ runtime (or anything a tool once installed) through. api-ms-win-* are the Universal C runtime and the
 * API sets built into Windows 10. Add a name only after checking that a clean Windows has it.
 */
const WINDOWS_DLLS = new Set(
  "advapi32 bcrypt crypt32 dbghelp dnsapi gdi32 iphlpapi kernel32 mswsock ntdll ole32 oleaut32 pdh rpcrt4 secur32 shell32 user32 winhttp winmm wldap32 ws2_32"
    .split(" ")
    .map((n) => `${n}.dll`),
);
const fromWindows = (dll) => WINDOWS_DLLS.has(dll.toLowerCase()) || /^api-ms-win-[a-z0-9-]+\.dll$/i.test(dll);

/** Returns { machine, linker: [major, minor], imports: [dll], delayImports: [dll] } (names as written in the file). */
function readPe(file) {
  const data = fs.readFileSync(file);
  const bad = () => new Error(`${file} is not a readable 64-bit Windows program or library.`);
  if (data.length < 0x40 || data.readUInt16LE(0) !== 0x5a4d) throw bad();
  const pe = data.readUInt32LE(0x3c);
  if (pe + 24 > data.length || data.readUInt32LE(pe) !== 0x4550) throw bad();
  const machine = data.readUInt16LE(pe + 4);
  const sectionCount = data.readUInt16LE(pe + 6);
  const optionalSize = data.readUInt16LE(pe + 20);
  const optional = pe + 24;
  if (data.readUInt16LE(optional) !== 0x20b) throw bad(); // PE32+ only: everything we ship is x64
  const linker = [data.readUInt8(optional + 2), data.readUInt8(optional + 3)];
  const imageBase = data.readBigUInt64LE(optional + 24);
  const directoryCount = data.readUInt32LE(optional + 108);
  const directory = (index) => (index < directoryCount ? data.readUInt32LE(optional + 112 + index * 8) : 0);

  const sections = [];
  for (let i = 0; i < sectionCount; i++) {
    const at = optional + optionalSize + i * 40;
    sections.push({ va: data.readUInt32LE(at + 12), size: Math.max(data.readUInt32LE(at + 8), data.readUInt32LE(at + 16)), raw: data.readUInt32LE(at + 20) });
  }
  const offset = (rva) => {
    const section = sections.find((s) => rva >= s.va && rva < s.va + s.size);
    if (!section) throw bad();
    return section.raw + (rva - section.va);
  };
  const name = (rva) => {
    const start = offset(rva);
    const end = data.indexOf(0, start);
    return data.toString("latin1", start, end);
  };

  // Data directory 1: IMAGE_IMPORT_DESCRIPTOR[] (20 bytes each, the DLL name's RVA at +12), ended by an empty entry.
  const imports = [];
  if (directory(1)) {
    for (let at = offset(directory(1)); data.readUInt32LE(at + 12) !== 0; at += 20) imports.push(name(data.readUInt32LE(at + 12)));
  }
  // Data directory 13: delay-load descriptors (32 bytes each, name at +4). Attribute bit 0 says the fields are RVAs; very
  // old linkers wrote addresses instead.
  const delayImports = [];
  if (directory(13)) {
    for (let at = offset(directory(13)); data.readUInt32LE(at + 4) !== 0; at += 32) {
      const value = data.readUInt32LE(at + 4);
      delayImports.push(name(data.readUInt32LE(at) & 1 ? value : Number(BigInt(value) - imageBase)));
    }
  }
  return { machine, linker, imports, delayImports };
}

/** Every DLL the file needs (load time and delay loaded), lower case, without repeats. */
function neededDlls(file) {
  const { imports, delayImports } = readPe(file);
  return [...new Set([...imports, ...delayImports].map((n) => n.toLowerCase()))].sort();
}

/**
 * "file -> dll" for every import of `files` that is neither in `appDir` (the folder of the .exe, which Windows searches
 * first and the only place the app can rely on) nor part of Windows. Empty means a clean PC can load them all.
 */
function unresolvedImports(appDir, files) {
  const shipped = new Set(fs.readdirSync(appDir).map((f) => f.toLowerCase()));
  return files.flatMap((file) => neededDlls(file).filter((dll) => !shipped.has(dll) && !fromWindows(dll)).map((dll) => `${path.basename(file)} -> ${dll}`));
}

module.exports = { readPe, neededDlls, unresolvedImports, fromWindows, WINDOWS_DLLS, MACHINE_X64 };
