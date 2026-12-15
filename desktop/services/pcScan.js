// "Find games on this PC": looks through the game folders the user pointed at for games RoninArc doesn't
// know about (ones from outside a store). Each subfolder with a game program in it is a game.
// Nothing is opened or changed; only folder names and program names are looked at.

const fs = require("node:fs");
const path = require("node:path");
const { findGameExe } = require("./exeFinder");

// Folders that are never a game, in a games folder or among saves.
const NOT_GAMES = /^(\$|_|\.|desktop\.ini$|steamapps$|common$|redist|support|installers?|downloads?|setup|crack|fix|dlc|updates?|backup|pcsx2|ppsspp|dolphin|my games$|saved games$|custom office templates$|windowspowershell$|powertoys$|default project$|new folder|epic games|roninarc|steam$|steamlibrary|origin$|ea games|ubisoft|gog galaxy|battle\.net|riot|launchers?$|tools?$|drivers?$)/i;
// Words a release or a save folder adds to the game's own name.
const TAGS = /\b(dodi|fitgirl|repack|gog|codex|cpy|plaza|skidrow|empress|rune|goldberg|portable|multi\d*|build[ ._-]?\d+|v?\d+(\.\d+){1,}[a-z]?|user ?files|saves?|savegames?|save ?data|backup|directors? cut|definitive edition|platinum edition|imperial collection|enhanced edition|game of the year edition|goty)\b/gi;

/** "Elden Ring [DODI Repack]" -> "Elden Ring"; "GTA San Andreas User Files" -> "GTA San Andreas". */
function cleanTitle(name) {
  return name
    .replace(/[[(][^\])]*[\])]/g, " ")
    .replace(/[-_. ]by[-_. ][a-z0-9]+$/i, " ") // "Palworld-Portable-by-seleZen"
    .replace(/\bv?\d+([._]\d+)+[a-z]?\b/gi, " ") // versions, before dots become spaces
    .replace(/[_.]+/g, " ")
    .replace(TAGS, " ")
    .replace(/(^|\s)[-–—]+(?=\s|$)/g, " ")
    .replace(/[-–—\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

function dirs(parent) {
  try {
    return fs.readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory() && !NOT_GAMES.test(e.name));
  } catch {
    return [];
  }
}

/** The newest change inside a folder, looking one level down only. */
function newestChange(folder) {
  let newest = 0;
  const note = (p) => {
    try {
      newest = Math.max(newest, fs.statSync(p).mtimeMs);
    } catch {
      /* gone or unreadable */
    }
  };
  note(folder);
  try {
    for (const name of fs.readdirSync(folder).slice(0, 60)) note(path.join(folder, name));
  } catch {
    /* unreadable */
  }
  return newest ? new Date(newest).toISOString() : null;
}

/** Game folders: every subfolder that has a game program in it. Steam-style libraries are looked through. */
function gameFolderCandidates(root, ownDirs) {
  const found = [];
  const visit = (dir) => {
    // The folder itself may be a Steam library.
    const own = path.join(dir, "steamapps", "common");
    if (fs.existsSync(own)) visit(own);
    for (const entry of dirs(dir)) {
      const folder = path.join(dir, entry.name);
      const library = path.join(folder, "steamapps", "common");
      if (fs.existsSync(library)) {
        visit(library);
        continue;
      }
      const title = cleanTitle(entry.name);
      if (!title) continue;
      const exe = findGameExe(folder, title, { ownDirs });
      // When no program stands out, the likeliest one is shown and can be changed on the game's page.
      const exePath = exe.best ?? exe.others[0];
      if (exePath) found.push({ title, folder, exePath });
    }
  };
  visit(root);
  return found;
}

/**
 * @param {{ gameFolders: string[], ownDirs?: string[] }} where
 * @returns candidates: { title, folder, exePath }, one per game
 */
async function scanPc(where) {
  const all = [];
  for (const root of where.gameFolders) {
    all.push(...gameFolderCandidates(root, where.ownDirs ?? []));
    await new Promise((resolve) => setImmediate(resolve)); // let the window breathe between folders
  }
  const seen = new Set();
  return all.filter((c) => !seen.has(plain(c.title)) && seen.add(plain(c.title))).sort((a, b) => a.title.localeCompare(b.title));
}

module.exports = { scanPc, cleanTitle };
