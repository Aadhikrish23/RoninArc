/** How the games a player names are found in their library: "Trine series" is every Trine game they own, whatever its status. */

const SERIES_WORDS = /\b(series|saga|franchise|trilogy|collection|games?|remaster(?:ed)?|remake)\b/g;

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[™®©]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Library games whose title is the name given (any case, punctuation ignored), or, for a series name, that start with it. */
export function matchLibraryTitle<T extends { title: string }>(games: T[], name: string): T[] {
  const full = plain(name);
  if (!full) return [];
  const exact = games.filter((g) => plain(g.title) === full);
  if (exact.length > 0) return exact;

  const base = plain(name.toLowerCase().replace(SERIES_WORDS, " "));
  if (!base || base.length < 3) return [];
  // "Trine" also finds Trine 2 and Trine 4: the base is the start of the title, on a word boundary.
  return games.filter((g) => {
    const t = plain(g.title);
    return t === base || t.startsWith(`${base} `);
  });
}
