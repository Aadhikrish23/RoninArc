import "./instrument";
import app from "./app";
import { startSyncScheduler } from "./modules/sync/localSync";
import metadataEnrichmentService from "./modules/library/metadataEnrichmentService";
import { isCloud } from "./shared/runtimeMode";
import { initDb, db, closeDb } from "./db/client";
import { startCleanup } from "./db/cleanup";
import { logger, LOG_DIR, appLogFile } from "./shared/logging/logger";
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
  // A PC linked to RoninArc Cloud syncs every minute (and soon after each change).
  startSyncScheduler();
  // Fills in tags and art for anything imported or synced without them. The cloud only gets games
  // that have been through this on a PC or when they were added.
  if (!isCloud()) void metadataEnrichmentService.enrichAllLibraries().catch((error) => reportError(error, { phase: "enrichment" }));
  // On a PC the backend is for this machine only: loopback, not every network interface.
  // (The cloud has to listen on all of them behind its host's proxy.)
  const bindHost = process.env.ELECTRON_EMBEDDED === "1" ? "127.0.0.1" : undefined;
  const onListening = () => {
    log.info({ port: Number(PORT), host: bindHost ?? "all interfaces", logDir: LOG_DIR, sentry: sentryEnabled() }, `Server is up and running on port:${PORT}`);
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
