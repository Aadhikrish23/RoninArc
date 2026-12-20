import type { PcScanCandidate } from "../../../shared/types/electron";
import type { Game } from "../types/library";
import { resolveLaunch } from "./launch";

export type Found = PcScanCandidate & { match: { igdbId: number; name: string; imageURL?: string } | null };

/** Where a folder found on this PC belongs, next to what is already in the library. */
export type Placement =
  | { kind: "new" }
  /** A game you have, and it already knows where it is. */
  | { kind: "known" }
  /** A game you have with no location: this folder can be it. */
  | { kind: "locate"; game: Game }
  /** It shares a name or an entry with a game you have, but may not be the same version. */
  | { kind: "unsure"; game: Game };

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Words that make it a different release; the scan's title has some of them already stripped, so the folder is read. */
const VERSIONS = /definitive edition|enhanced edition|special edition|anniversary|remastered|remaster|remake|director'?s'? cut/gi;

export function placeCandidate(c: Found, games: Game[]): Placement {
  const path = c.exePath.toLowerCase();
  if (games.some((g) => g.exePath?.toLowerCase() === path)) return { kind: "known" };
  const names = [c.title, ...(c.match ? [c.match.name] : [])].map(plain);
  const same = games.filter((g) => (c.match && g.igdbId === c.match.igdbId) || names.includes(plain(g.title)));
  if (same.length === 0) return { kind: "new" };
  const unlocated = same.filter((g) => !resolveLaunch(g).path);
  if (unlocated.length === 0) return { kind: "known" };

  const folderName = (c.folder.split(/[\\/]/).pop() ?? "").replace(/[_.]+/g, " ");
  const versions = (folderName.match(VERSIONS) ?? []).map(plain);
  const sure = unlocated.filter(
    (g) => versions.every((v) => plain(g.title).includes(v)) && !(c.match && g.igdbId && g.igdbId !== c.match.igdbId),
  );
  // Two entries it could equally be: you say which, on the game's page.
  return sure.length === 1 ? { kind: "locate", game: sure[0] } : { kind: "unsure", game: unlocated[0] };
}
