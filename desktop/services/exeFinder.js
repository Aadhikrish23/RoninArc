// Given the folder a game is installed in, finds the program that is the game, so nobody has to
// dig through it by hand. Installers, uninstallers and helpers are left out by launchPolicy.

const fs = require("node:fs");
const path = require("node:path");
const { blockedReason } = require("./launchPolicy");

const MAX_DEPTH = 5;
const MAX_ENTRIES = 20000;
const SKIP_DIRS = /^(_?redist|_commonredist|redistributables?|directx|vcredist|dotnet|support|installers?|easyanticheat|battleye|__installer|prerequisites|\$recycle\.bin)$/i;
const HELPERS = /(crash|report|anticheat|easyanti|battleye|helper|updater|patcher|benchmark|touchup|cleanup|activation|overlay|server|remover|consultant)/i;

const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

function collect(root) {
  const found = [];
  let seen = 0;
  const queue = [[root, 0]];
  while (queue.length && seen < MAX_ENTRIES) {
    const [dir, depth] = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > MAX_ENTRIES) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.test(entry.name)) queue.push([full, depth + 1]);
      } else if (/\.exe$/i.test(entry.name)) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          continue;
        }
        found.push({ path: full, name: entry.name, size, depth });
      }
    }
  }
  return found;
}

/** How likely a program is the game: its name matching the title or folder counts most, then its size. */
function score(exe, wanted, biggest) {
  const name = plain(exe.name.replace(/\.exe$/i, ""));
  let points = (exe.size / biggest) * 40 - exe.depth * 3;
  if (wanted.some((w) => w && name === w)) points += 60;
  else if (wanted.some((w) => w.length > 3 && name.length > 3 && (name.includes(w) || w.includes(name)))) points += 35;
  if (HELPERS.test(exe.name)) points -= 50;
  if (/shipping|launcher/i.test(exe.name)) points += 5;
  return points;
}

/**
 * { best, others }: `best` is set when one program clearly is the game; otherwise the likeliest
 * are listed in `others` for the user to choose from.
 */
function findGameExe(folder, title = "", options = {}) {
  const all = collect(folder).filter((exe) => !blockedReason(exe.path, options));
  if (!all.length) return { best: null, others: [] };
  const biggest = Math.max(1, ...all.map((e) => e.size));
  const wanted = [plain(title), plain(path.basename(folder))];
  const ranked = all.map((e) => ({ ...e, points: score(e, wanted, biggest) })).sort((a, b) => b.points - a.points);
  const clear = ranked.length === 1 || ranked[0].points - ranked[1].points >= 30;
  return { best: clear ? ranked[0].path : null, others: ranked.slice(0, 6).map((e) => e.path) };
}

module.exports = { findGameExe };
