// The one-time MongoDB -> Postgres importer as a command (the cloud cutover and rehearsals):
//   npx tsx scripts/import-mongo.ts --from-uri <mongodb uri> --db <name>
//   npx tsx scripts/import-mongo.ts --from-dump <folder of .ejson files>
// The target is DATABASE_URL (a Postgres server) or PGLITE_DIR (a PGlite folder), as for the backend itself.
// Prints the report, exits 1 on failure. The Mongo URI (it may hold a password) is never printed, errors included.
import { closeDb, initDb } from "../src/db/client";
import { importFromMongo, redactSecrets, type ImportReport, type MongoSource } from "../src/db/importMongo";

function usage(): never {
  console.error("Usage: tsx scripts/import-mongo.ts (--from-uri <uri> --db <name> | --from-dump <dir>)\nTarget: DATABASE_URL or PGLITE_DIR");
  process.exit(2);
}

function parseArgs(argv: string[]): MongoSource {
  const get = (flag: string) => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const uri = get("--from-uri");
  const dump = get("--from-dump");
  const dbName = get("--db");
  if (uri && dump) usage();
  if (dump) return { kind: "dump", dir: dump };
  if (uri && dbName) return { kind: "uri", uri, dbName };
  return usage();
}

function print(report: ImportReport) {
  const rows = Object.entries(report.counts);
  const width = Math.max(...rows.map(([name]) => name.length));
  console.log("Import finished.");
  for (const [name, n] of rows) console.log(`  ${name.padEnd(width)}  read ${String(n.source).padStart(6)}  written ${String(n.imported).padStart(6)}${n.source === n.imported ? "" : "  MISMATCH"}`);
  const total = rows.reduce((sum, [, n]) => ({ source: sum.source + n.source, imported: sum.imported + n.imported }), { source: 0, imported: 0 });
  console.log(`  ${"total".padEnd(width)}  read ${String(total.source).padStart(6)}  written ${String(total.imported).padStart(6)}`);
  console.log(`  took ${report.durationMs} ms`);
  for (const [what, n] of Object.entries(report.danglingRefs)) console.log(`  dangling (kept as they are): ${what}: ${n}`);
  for (const warning of report.warnings) console.log(`  note: ${warning}`);
}

async function main() {
  const source = parseArgs(process.argv.slice(2));
  const secrets = source.kind === "uri" ? [source.uri] : [];
  let code = 0;
  try {
    print(await importFromMongo(source, await initDb()));
  } catch (error) {
    console.error(`Import failed: ${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`);
    code = 1;
  } finally {
    await closeDb().catch(() => undefined);
  }
  process.exit(code);
}

void main();
