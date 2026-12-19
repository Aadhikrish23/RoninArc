/** The developer's way to run sendLibrary(). The token comes from the environment only; no address or token is printed. */
import { parseArgs } from "node:util";
import { processEnv } from "../shared/config";
import { sendLibrary, type SourceSpec } from "./sendLibrary";

const USAGE = `Move one account's standalone RoninArc library into Hina, once.

  node dist/hina/importCli.js --hina <address> [--account <id|email|username>] [--source-pglite <folder>] [--dry-run]

  --hina           Hina's address: https, or http on this machine
  --account        which account of the source; may be left out when it has only one
  --source-pglite  read a PGlite data folder (no other program may be writing to it)
  --dry-run        send and check everything, then have Hina take it back

From the environment:
  HINA_ACCESS_TOKEN    a Hina access token of the person the library is for
  SOURCE_DATABASE_URL  the standalone database (PC or cloud), when --source-pglite is not given; only read
`;

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      hina: { type: "string" },
      account: { type: "string" },
      "source-pglite": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const env = processEnv();
  const dir = values["source-pglite"];
  const source: SourceSpec | undefined = dir ? { kind: "pglite", dir } : env.SOURCE_DATABASE_URL ? { kind: "postgres", url: env.SOURCE_DATABASE_URL } : undefined;
  const token = env.HINA_ACCESS_TOKEN;
  if (values.help || !values.hina || !source || !token) {
    process.stdout.write(USAGE);
    return values.help ? 0 : 2;
  }

  let shown = "";
  const result = await sendLibrary({
    source,
    account: values.account,
    baseUrl: values.hina,
    getToken: () => token,
    dryRun: values["dry-run"],
    onProgress: ({ phase, table }) => {
      const line = table ? `${phase} ${table}` : phase;
      if (line !== shown) process.stdout.write(`${(shown = line)}\n`);
    },
  });

  if (result.status === "failed") {
    process.stderr.write(`Failed (${result.code}${result.retryable ? ", may be retried" : ""}): ${result.message}\n`);
    return 1;
  }
  for (const t of result.tables) process.stdout.write(`${t.table.padEnd(26)}${String(t.rows).padStart(8)}  ${t.checksum}\n`);
  if (result.status === "already_imported") {
    process.stdout.write(`Already imported on ${result.importedAt}; nothing to do.\n`);
    return 0;
  }
  for (const left of result.leftBehind) if (left.rows > 0) process.stdout.write(`left behind: ${left.table} (${left.rows}): ${left.why}\n`);
  process.stdout.write(`${result.status === "imported" ? "Imported and verified" : "Dry run passed, nothing written"}: ${result.requests} requests, ${result.bytes} bytes in ${result.durationMs} ms.\n`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  () => {
    process.stderr.write("Failed: the arguments could not be read. Try --help.\n");
    process.exit(2);
  },
);
