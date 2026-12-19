import "./instrument";
import app from "./app";
import { startSyncScheduler } from "./modules/sync/localSync";
import metadataEnrichmentService from "./modules/library/metadataEnrichmentService";
import { isCloud } from "./shared/runtimeMode";
import { initDb, db, closeDb } from "./db/client";
import { importFromMongo, importStatus, redactSecrets } from "./db/importMongo";
import { isOffline } from "./shared/offline";
import { startCleanup } from "./db/cleanup";
import { logger, logDir, appLogFile } from "./shared/logging/logger";
import { flushErrorReporting, reportError, sentryEnabled } from "./shared/logging/errorReporter";

const log = logger.child({ module: "server" });

const PORT = process.env.PORT || 5000;

// PostgreSQL is the only database: a bundled Postgres or PGlite on a PC, a hosted Postgres in the cloud.
const connectPostgres = async () => {
  try {
    await initDb();
    // Never the URL: it carries the password. The engine and, for PGlite, the folder are enough to find the data.
    const engine = process.env.DATABASE_URL ? "postgres" : "pglite";
    log.info(engine === "pglite" ? { engine, dir: process.env.PGLITE_DIR } : { engine }, "PostgreSQL connected");
    startCleanup(db(), (err) => reportError(err, { phase: "db-cleanup" }));
  } catch (error) {
    reportError(error, { phase: "postgres-connect" });
    await shutdown(1);
  }
};

/**
 * First start of 3.0.0 on a PC: the desktop app starts the old bundled MongoDB on a copy of the old data folder and hands us its
 * address (MONGO_IMPORT_URI, MONGO_IMPORT_DB). Moves the whole library into Postgres, once. The lines `import started`,
 * `import done` and `import skipped` are read by the desktop app (desktop/main.js): it stops mongod after `import done`.
 * A failure rolls everything back (the importer is one transaction) and exits 1, so the next start tries again from nothing.
 */
async function importOldLibrary() {
  const uri = process.env.MONGO_IMPORT_URI;
  if (!uri) return;
  if ((await importStatus(db())) === "done") {
    log.info("import skipped: this database already holds the imported library");
    return;
  }
  log.info("import started");
  try {
    const report = await importFromMongo({ kind: "uri", uri, dbName: process.env.MONGO_IMPORT_DB || "RoninArc" }, db());
    // Counts and notes only, never document contents.
    log.info(
      { counts: Object.fromEntries(Object.entries(report.counts).map(([name, n]) => [name, `${n.imported}/${n.source}${n.skipped ? ` (${n.skipped} skipped)` : ""}`])), ms: report.durationMs, warnings: report.warnings, danglingRefs: report.danglingRefs },
      "import report",
    );
    log.info("import done");
  } catch (error) {
    // The URI (it may carry a password) and anything shaped like a connection string is hidden.
    log.error(`import failed: ${redactSecrets(error instanceof Error ? error.message : String(error), [uri])}`);
    await shutdown(1);
  }
}

async function shutdown(code: number) {
  await flushErrorReporting();
  await closeDb().catch(() => undefined);
  appLogFile.end();
  process.exit(code);
}

process.on("unhandledRejection", (reason) => {
  reportError(reason, { phase: "unhandledRejection" });
});

process.on("uncaughtException", (error) => {
  logger.fatal({ err: error }, "Uncaught exception -- shutting down");
  reportError(error, { phase: "uncaughtException" });
  void shutdown(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log.info({ signal }, "Shutting down");
    void shutdown(0);
  });
}

const startserver = async () => {
  await connectPostgres();
  await importOldLibrary();
  // A PC linked to RoninArc Cloud syncs every minute (and soon after each change).
  startSyncScheduler();
  // Fills in tags and art for anything imported or synced without them. The cloud only gets games
  // that have been through this on a PC or when they were added. (Not in RONINARC_OFFLINE test runs: it talks to the game database.)
  if (!isCloud() && !isOffline()) void metadataEnrichmentService.enrichAllLibraries().catch((error) => reportError(error, { phase: "enrichment" }));
  // On a PC the backend is for this machine only: loopback, not every network interface.
  // (The cloud has to listen on all of them behind its host's proxy.)
  const bindHost = process.env.ELECTRON_EMBEDDED === "1" ? "127.0.0.1" : undefined;
  const onListening = () => {
    log.info({ port: Number(PORT), host: bindHost ?? "all interfaces", logDir: logDir(), sentry: sentryEnabled() }, `Server is up and running on port:${PORT}`);
  };
  if (bindHost) {
    app.listen(Number(PORT), bindHost, onListening);
    // "localhost" may resolve to ::1 first; loopback only, and fine to skip where IPv6 is off.
    app.listen(Number(PORT), "::1").on("error", () => undefined);
  } else {
    app.listen(PORT, onListening);
  }
};

startserver();
