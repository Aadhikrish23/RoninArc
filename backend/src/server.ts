import "./instrument";
import app from "./app";
import mongoose from "mongoose";
import { startSyncScheduler } from "./modules/sync/localSync";
import metadataEnrichmentService from "./modules/library/metadataEnrichmentService";
import { syncFeedbackIndexes } from "./modules/recommendation/RecommendationFeedback";
import { ensureEmailIndex } from "./modules/auth/models/User";
import { isCloud } from "./shared/runtimeMode";
import { initDb, db, closeDb } from "./db/client";
import { startCleanup } from "./db/cleanup";
import { logger, LOG_DIR, appLogFile } from "./shared/logging/logger";
import { flushErrorReporting, reportError, sentryEnabled } from "./shared/logging/errorReporter";

const log = logger.child({ module: "server" });

// MONGO_URI takes precedence when set -- this is how the packaged Electron
// app points the backend at its bundled, embedded mongod instance instead
// of the dev-time local server. LOCAL_URL_Mongo stays the normal dev default.
const MONGO_URI = process.env.MONGO_URI || process.env.LOCAL_URL_Mongo;
const PORT = process.env.PORT || 5000;

const connectDB = async () => {
  if (!MONGO_URI) {
    log.fatal("MongoDB URI is missing, check your env file");
    await shutdown(1);
  }
  try {
    await mongoose.connect(MONGO_URI as string);
    // Log the host only -- a full URI can embed credentials (e.g. Atlas).
    const host = (MONGO_URI as string).replace(/\/\/[^@/]*@/, "//***@");
    log.info({ mongo: host }, "MongoDB connected");
  } catch (error) {
    reportError(error, { phase: "mongo-connect" });
    await shutdown(1);
  }
  // Not a reason to stop the app: until this works, only dismissing a second IGDB-only game fails.
  await syncFeedbackIndexes().catch((error) => reportError(error, { phase: "feedback-indexes" }));
  await ensureEmailIndex();
};

// PostgreSQL (PGlite on a PC, a hosted Postgres in the cloud) runs next to Mongo until the modules have moved over.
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
  await connectDB();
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
