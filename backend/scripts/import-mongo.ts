// The one-time MongoDB -> Postgres importer as a command (the cloud cutover and rehearsals):
//   npx tsx scripts/import-mongo.ts --from-uri <mongodb uri> --db <name>
//   npx tsx scripts/import-mongo.ts --from-dump <folder of .ejson files>
//   add --dry-run to only read the source and print the document count per collection (no target needed, nothing is written)
// The target is DATABASE_URL (a Postgres server) or PGLITE_DIR (a PGlite folder), as for the backend itself. When
// DATABASE_DIRECT_URL is set it is used instead of DATABASE_URL: a long import belongs on a direct connection, not a pooler.
// Prints the report, exits 1 on failure. The Mongo URI (it may hold a password) is never printed, errors included.
import { closeDb, initDb } from "../src/db/client";
import { dryRunFromMongo, importFromMongo, redactSecrets, type DryRunReport, type ImportReport, type MongoSource } from "../src/db/importMongo";

function usage(): never {
  console.error("Usage: tsx scripts/import-mongo.ts (--from-uri <uri> --db <name> | --from-dump <dir>) [--dry-run]\nTarget: DATABASE_URL or PGLITE_DIR");
  process.exit(2);
}

const VALUE_FLAGS = new Set(["--from-uri", "--db", "--from-dump"]);
const SWITCHES = new Set(["--dry-run"]);

/** Exits with code 2 and a message before anything connects. Only the flag NAME is ever printed (a value can be a URI with a password). */
function reject(message: string): never {
  console.error(`${message}\n`);
  return usage();
}

function parseArgs(argv: string[]): { source: MongoSource; dryRun: boolean } {
  const values = new Map<string, string>();
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg.startsWith("--") ? arg.split("=")[0] : "";
    if (SWITCHES.has(arg)) dryRun = true;
    else if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) reject(`${arg} needs a value.`);
      if (values.has(arg)) reject(`${arg} was given twice.`);
      values.set(arg, value);
      i++;
    } else if (name) reject(`Unknown option ${name}. Nothing was read or written.`);
    else reject("Unexpected argument (values only follow --from-uri, --db and --from-dump). Nothing was read or written.");
  }
  const uri = values.get("--from-uri");
  const dump = values.get("--from-dump");
  const dbName = values.get("--db");
  if (uri && dump) reject("Give --from-uri or --from-dump, not both.");
  if (dump) return { source: { kind: "dump", dir: dump }, dryRun };
  if (uri && dbName) return { source: { kind: "uri", uri, dbName }, dryRun };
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

function printDryRun(report: DryRunReport) {
  const rows = Object.entries(report.counts);
  const width = Math.max(...rows.map(([name]) => name.length));
  console.log("Dry run: nothing was written. The source holds:");
  for (const [name, n] of rows) console.log(`  ${name.padEnd(width)}  ${String(n).padStart(8)} documents`);
  console.log(`  ${"total".padEnd(width)}  ${String(rows.reduce((sum, [, n]) => sum + n, 0)).padStart(8)} documents, about ${(report.sourceBytes / 1024 / 1024).toFixed(2)} MB as JSON`);
  for (const [what, n] of Object.entries(report.danglingRefs)) console.log(`  dangling (would be kept as they are): ${what}: ${n}`);
  for (const warning of report.warnings) console.log(`  note: ${warning}`);
}

async function main() {
  const { source, dryRun } = parseArgs(process.argv.slice(2));
  const secrets = source.kind === "uri" ? [source.uri] : [];
  let code = 0;
  try {
    if (dryRun) {
      printDryRun(await dryRunFromMongo(source));
      process.exit(0);
    }
    if (process.env.DATABASE_DIRECT_URL) process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL;
    // A hosted database that went to sleep needs a few seconds to wake: wait for it instead of failing on the first refused connection.
    process.env.DB_CONNECT_WAIT_MS ||= "60000";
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
