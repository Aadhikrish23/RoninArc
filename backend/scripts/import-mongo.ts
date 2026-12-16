// The one-time MongoDB -> Postgres importer as a command (the cloud cutover and rehearsals):
//   npx tsx scripts/import-mongo.ts --from-uri <mongodb uri> --db <name>
//   npx tsx scripts/import-mongo.ts --from-dump <folder of .ejson files>
//   add --dry-run to only read the source and print the document count per collection (no target needed, nothing is written)
// The target is DATABASE_URL (a Postgres server) or PGLITE_DIR (a PGlite folder), as for the backend itself. When
// DATABASE_DIRECT_URL is set it is used instead of DATABASE_URL: a long import belongs on a direct connection, not a pooler.
// A dry run lists every document that would fail (up to 50), not only the first. A source with no documents at all (nearly always
// a wrong --db: MongoDB treats a missing database as empty) is an error with a hint, for a dry run and for a real import.
// Prints the report, exits 1 on failure. The Mongo URI (it may hold a password) is never printed, errors included.
import { closeDb, initDb } from "../src/db/client";
import { EmptySourceError, dryRunFromMongo, emptySourceMessage, importFromMongo, redactSecrets, type DryRunReport, type ImportReport, type MongoSource } from "../src/db/importMongo";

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
  const skippedText = (n: number) => (n ? `  skipped ${String(n).padStart(6)}` : "");
  for (const [name, n] of rows) console.log(`  ${name.padEnd(width)}  read ${String(n.source).padStart(6)}${skippedText(n.skipped ?? 0)}  written ${String(n.imported).padStart(6)}${n.source - (n.skipped ?? 0) === n.imported ? "" : "  MISMATCH"}`);
  const total = rows.reduce((sum, [, n]) => ({ source: sum.source + n.source, skipped: sum.skipped + (n.skipped ?? 0), imported: sum.imported + n.imported }), { source: 0, skipped: 0, imported: 0 });
  console.log(`  ${"total".padEnd(width)}  read ${String(total.source).padStart(6)}${skippedText(total.skipped)}  written ${String(total.imported).padStart(6)}`);
  console.log(`  took ${report.durationMs} ms`);
  for (const [what, n] of Object.entries(report.danglingRefs)) console.log(`  dangling (kept as they are): ${what}: ${n}`);
  for (const warning of report.warnings) console.log(`  note: ${warning}`);
}

const MAX_LISTED_ERRORS = 50;

/** Prints the dry run; returns the exit code (1 when the data would not import, or the source is empty). */
function printDryRun(report: DryRunReport, source: MongoSource): number {
  const rows = Object.entries(report.counts);
  const width = Math.max(...rows.map(([name]) => name.length));
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  const skippedTotal = Object.values(report.skipped).reduce((sum, n) => sum + n, 0);
  const skippedText = (n: number) => (n ? `, ${n} would be skipped` : "");
  console.log("Dry run: nothing was written. The source holds:");
  for (const [name, n] of rows) console.log(`  ${name.padEnd(width)}  ${String(n).padStart(8)} documents${skippedText(report.skipped[name] ?? 0)}`);
  console.log(`  ${"total".padEnd(width)}  ${String(total).padStart(8)} documents${skippedText(skippedTotal)}, about ${(report.sourceBytes / 1024 / 1024).toFixed(2)} MB as JSON`);
  for (const [what, n] of Object.entries(report.danglingRefs)) console.log(`  dangling (would be kept as they are): ${what}: ${n}`);
  for (const warning of report.warnings) console.log(`  note: ${warning}`);
  let code = 0;
  if (report.errors.length) {
    code = 1;
    console.log(`\nThe real import would fail: ${report.errors.length} problem(s) found (the document id is the _id; no values are printed):`);
    for (const error of report.errors.slice(0, MAX_LISTED_ERRORS)) console.log(`  ${redactSecrets(error, source.kind === "uri" ? [source.uri] : [])}`);
    if (report.errors.length > MAX_LISTED_ERRORS) console.log(`  … and ${report.errors.length - MAX_LISTED_ERRORS} more`);
  }
  if (total === 0) {
    code = 1;
    console.log(`\n${emptySourceMessage(source)}`);
  }
  return code;
}

async function main() {
  const { source, dryRun } = parseArgs(process.argv.slice(2));
  const secrets = source.kind === "uri" ? [source.uri] : [];
  let code = 0;
  try {
    if (dryRun) {
      process.exit(printDryRun(await dryRunFromMongo(source), source));
    }
    if (process.env.DATABASE_DIRECT_URL) process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL;
    // A hosted database that went to sleep needs a few seconds to wake: wait for it instead of failing on the first refused connection.
    process.env.DB_CONNECT_WAIT_MS ||= "60000";
    print(await importFromMongo(source, await initDb(), { refuseEmptySource: true }));
  } catch (error) {
    if (error instanceof EmptySourceError) {
      // Nothing was written: the source was read, found empty, and the import stopped before opening its transaction.
      console.error(error.message);
    } else console.error(`Import failed: ${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`);
    code = 1;
  } finally {
    await closeDb().catch(() => undefined);
  }
  process.exit(code);
}

void main();
