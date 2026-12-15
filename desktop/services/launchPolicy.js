// Which programs RoninArc is willing to run as a game. ipcGuards.js checks a path is well formed;
// this checks it isn't something that should never be a "game": an uninstaller, an installer, a
// command tool, a Windows program or RoninArc itself. Enforced in the main process, both when a file
// is picked and on every launch (so paths saved before this existed are covered too).
//
// It stops accidents and injected paths. It can't stop someone who renames a program and strips its
// details: they could just run it from Explorer anyway.

const fs = require("node:fs");
const path = require("node:path").win32;
const { execFile } = require("node:child_process");

const INSTALLER = /^(unins\d*|uninst|uninstall.*)$|(uninstall(er)?|setup|installer|remover)$|(^|[ _.-])(uninstall(er)?|setup|installer)([ _.\-(]|\d|$)/i;
const REDIST = /^(vc_?redist|vcredist|dxsetup|dxwebsetup|dotnetfx|ndp\d|oalinst|unitycrashhandler|crashreportclient|crashpad_handler|ue4prereq|ueprereq)/i;
const TOOLS = new Set([
  "cmd", "powershell", "pwsh", "powershell_ise", "wscript", "cscript", "mshta", "rundll32", "regsvr32", "regedit", "reg", "msiexec",
  "explorer", "wt", "bash", "wsl", "certutil", "bitsadmin", "schtasks", "sc", "net", "netsh", "shutdown", "format", "diskpart",
  "taskkill", "vssadmin", "bcdedit", "takeown", "icacls", "wmic", "conhost", "control", "mmc",
]);

const inside = (file, dir) => {
  if (!dir) return false;
  const rel = path.relative(path.resolve(dir).toLowerCase(), path.resolve(file).toLowerCase());
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * Why this file can't be run as a game, or null. `details` is the program's own description of
 * itself ({ description, originalName }); `ownDirs` are RoninArc's folders.
 */
function blockedReason(file, { windowsDir = process.env.SystemRoot || "C:\\Windows", ownDirs = [], details } = {}) {
  if (typeof file !== "string" || !file) return "No file was chosen.";
  if (path.extname(file).toLowerCase() !== ".exe") return "Pick the game's own .exe file, not a shortcut or script.";
  if (file.startsWith("\\\\")) return "Games on a network location can't be run from RoninArc.";
  const name = path.basename(file, path.extname(file));
  if (INSTALLER.test(name)) return "That is an installer or uninstaller, not a game.";
  if (REDIST.test(name)) return "That is a helper program that ships with games, not the game itself.";
  if (TOOLS.has(name.toLowerCase())) return "That is a Windows tool, not a game.";
  if (inside(file, windowsDir)) return "Programs in the Windows folder can't be run from RoninArc.";
  if (ownDirs.some((dir) => inside(file, dir))) return "That file belongs to RoninArc itself.";
  const described = `${details?.description ?? ""} ${details?.originalName ?? ""}`;
  if (/\b(uninstall(er)?|setup|installer)\b/i.test(described)) return "That file describes itself as an installer or uninstaller.";
  return null;
}

/** What the program says it is, from its version info. Empty when Windows can't tell. */
function readDetails(file) {
  if (process.platform !== "win32") return Promise.resolve({});
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      // The path goes in through the environment, never into the command text.
      ["-NoProfile", "-NonInteractive", "-Command", "$v=(Get-Item -LiteralPath $env:RA_FILE).VersionInfo; @{description=$v.FileDescription; originalName=$v.OriginalFilename} | ConvertTo-Json -Compress"],
      { env: { ...process.env, RA_FILE: file }, timeout: 8000, windowsHide: true },
      (error, stdout) => {
        try {
          resolve(error ? {} : JSON.parse(stdout));
        } catch {
          resolve({});
        }
      },
    );
  });
}

/** Games a store installed are expected; anything else is asked about once. */
const inStoreLibrary = (file) => /\\(steamapps\\common|epic games)\\[^\\]+\\/i.test(path.normalize(file));

/** The programs the user has already said yes to, kept by the main process only. */
function createApprovals(storeFile) {
  const load = () => {
    try {
      const list = JSON.parse(fs.readFileSync(storeFile, "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const key = (file) => path.normalize(file).toLowerCase();
  return {
    has: (file) => load().includes(key(file)),
    add(file) {
      const list = load();
      if (list.includes(key(file))) return;
      try {
        fs.writeFileSync(storeFile, JSON.stringify([...list, key(file)].slice(-500)));
      } catch {
        // Not remembered: they're asked again next time, which is safe.
      }
    },
  };
}

module.exports = { blockedReason, readDetails, inStoreLibrary, createApprovals };
