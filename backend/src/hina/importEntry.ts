/**
 * What `hina module import roninarc` calls (manifest `import.entry`): a thin wrapper over importLibrary().
 *
 * `source` is one of:
 *  - a `postgres://` address,
 *  - a `.json` file holding `{ "url": "postgres://..." }` (the desktop app writes one, so the PC database's password
 *    never goes on a command line),
 *  - a PGlite data folder.
 */
import { readFile } from "node:fs/promises";
import { importLibrary, type SourceSpec } from "./importLibrary";

export interface ImportDataArgs {
  source: string;
  account?: string;
  targetUrl: string;
  userId: string;
  workspaceId: string;
  dryRun: boolean;
  onProgress?: (p: unknown) => void;
}

export interface ImportDataResult {
  ok: boolean;
  message: string;
  tables?: { name: string; rows: number }[];
}

async function sourceSpec(source: string): Promise<SourceSpec | undefined> {
  if (source.startsWith("postgres")) return { kind: "postgres", url: source };
  if (!source.toLowerCase().endsWith(".json")) return { kind: "pglite", dir: source };
  try {
    const { url } = JSON.parse(await readFile(source, "utf8")) as { url?: unknown };
    return typeof url === "string" && url.startsWith("postgres") ? { kind: "postgres", url } : undefined;
  } catch {
    return undefined;
  }
}

export async function importData(a: ImportDataArgs): Promise<ImportDataResult> {
  const source = await sourceSpec(a.source);
  if (!source) return { ok: false, message: "The source file can't be read. Start RoninArc, leave it open, and run the command again." };

  const result = await importLibrary({
    source,
    account: a.account,
    target: a.targetUrl,
    userId: a.userId,
    workspaceId: a.workspaceId,
    dryRun: a.dryRun,
    onProgress: a.onProgress,
  });
  if (result.status === "failed") return { ok: false, message: result.message };

  const tables = result.tables.map((t) => ({ name: t.table, rows: t.rows }));
  if (result.status === "already_imported") return { ok: true, message: `Already imported on ${result.importedAt}.`, tables };
  const left = result.leftBehind.map((l) => `${l.rows} ${l.table} (${l.why})`).join("; ");
  const head = result.status === "dry_run" ? "Dry run passed, nothing written." : "Library moved into Hina.";
  return { ok: true, message: left ? `${head} Left behind: ${left}.` : head, tables };
}
