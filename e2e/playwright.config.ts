import { defineConfig, devices } from "@playwright/test";
import { CLOUD_AI_LIMIT, CLOUD_PORT, CLOUD_URL, LOCAL_CLOUD_URL, RESEND_PORT, RESEND_URL } from "./env";
import { CLOUD_DATABASE_URL, PC_DATABASE_URL, PC_ENGINE, PC_PGLITE_DIR, PG_PORT } from "./env";
import { PC_AHEAD_PGLITE_DIR, PC_AHEAD_PORT, PC_AHEAD_URL, PC_BEHIND_PGLITE_DIR, PC_BEHIND_PORT, PC_BEHIND_URL, SKEW_MS } from "./env";
import { API_PORT, API_URL, BACKEND_SENTRY_DSN, BROWSER_SENTRY_DSN, LOG_DIR, MONGO_PORT, IGDB_PORT, SENTRY_PORT, WEB_PORT, WEB_URL } from "./env";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never" }]],

  projects: [
    {
      name: "api",
      testDir: "./tests/api",
      use: { baseURL: API_URL },
    },
    {
      name: "ui",
      testDir: "./tests/ui",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: WEB_URL,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
      },
    },
  ],

  webServer: [
    {
      name: "mongo",
      command: "node servers/start-mongod.mjs",
      port: MONGO_PORT,
      env: { E2E_MONGO_PORT: String(MONGO_PORT) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // RoninArc Cloud's database: a real PostgreSQL server, fresh for every run.
      name: "postgres",
      command: "node servers/start-postgres.mjs",
      port: PG_PORT,
      env: { E2E_PG_PORT: String(PG_PORT) },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "igdb-mock",
      command: "node servers/igdb-mock.mjs",
      port: IGDB_PORT,
      env: { E2E_IGDB_PORT: String(IGDB_PORT) },
      reuseExistingServer: false,
    },
    {
      name: "sentry-mock",
      command: "node servers/sentry-mock.mjs",
      port: SENTRY_PORT,
      env: { E2E_SENTRY_PORT: String(SENTRY_PORT) },
      reuseExistingServer: false,
    },
    {
      name: "resend-mock",
      command: "node servers/resend-mock.mjs",
      port: RESEND_PORT,
      env: { E2E_RESEND_PORT: String(RESEND_PORT) },
      reuseExistingServer: false,
    },
    {
      name: "backend",
      // The PC backend's PGlite folder is emptied first, so every run starts from a fresh database.
      command: `node ../e2e/servers/reset-dir.mjs "${PC_PGLITE_DIR}" && npm run build && node dist/server.js`,
      cwd: "../backend",
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 180_000,
      // Explicit env always beats backend/.env (dotenv never overrides), so the
      // suite is isolated from whatever the developer has configured locally.
      env: {
        PORT: String(API_PORT),
        // Every test call comes from one address; the PC backend limits sign-in and sign-up too.
        RATE_LIMIT_MULTIPLIER: "1000",
        // The PC app's PostgreSQL (PGlite in a folder, or with E2E_PC_ENGINE=postgres a database on the suite's server, as the
        // packaged app does), and the test-only SQL route the helpers in helpers/sql.ts use.
        ...(PC_ENGINE === "postgres" ? { DATABASE_URL: PC_DATABASE_URL } : { PGLITE_DIR: PC_PGLITE_DIR }),
        // E2E_PC_POOL_MAX=1 (with E2E_PC_ENGINE=postgres) runs the suite with the packaged app's small connection pool; E2E_PC_POOL_IDLE_MS closes idle connections.
        ...(process.env.E2E_PC_POOL_MAX ? { DB_POOL_MAX: process.env.E2E_PC_POOL_MAX } : {}),
        ...(process.env.E2E_PC_POOL_IDLE_MS ? { DB_POOL_IDLE_MS: process.env.E2E_PC_POOL_IDLE_MS } : {}),
        E2E_SQL_HOOK: "1",
        ALLOWED_ORIGIN: WEB_URL,
        JWT_SECRET: "roninarc-e2e-secret",
        IGDB_BASE_URL: `http://127.0.0.1:${IGDB_PORT}`,
        IGDB_API_KEY: "e2e-key",
        IGDB_CALL_GAP_MS: "0",
        AI_PROVIDER: "ollama",
        MOCK_LLM: "true",
        // Unmatched mock queries fall through to a "live" call; make it fail fast.
        OLLAMA_BASE_URL: "http://127.0.0.1:9",
        OLLAMA_MODEL: "e2e-mock",
        OLLAMA_TIMEOUT: "3000",
        STEAM_API_KEY: "",
        // This "PC" can link to the suite's RoninArc Cloud below.
        CLOUD_API_URL: CLOUD_URL,
        LOG_DIR,
        LOG_LEVEL: "debug",
        SENTRY_DSN: BACKEND_SENTRY_DSN,
        SENTRY_ENVIRONMENT: "e2e",
        SENTRY_DEDUPE: "false",
        NODE_ENV: "test",
      },
    },
    // Two more PCs (same build, local mode, their own PGlite folder) whose clocks are wrong, for tests/api/sync-clock-skew.spec.ts. They
    // reuse the build the first backend makes, so they start after it. Not the packaged app and not the cloud, so the test clock applies.
    ...(
      [
        { name: "pc-clock-behind", port: PC_BEHIND_PORT, url: PC_BEHIND_URL, dir: PC_BEHIND_PGLITE_DIR, offset: -SKEW_MS },
        { name: "pc-clock-ahead", port: PC_AHEAD_PORT, url: PC_AHEAD_URL, dir: PC_AHEAD_PGLITE_DIR, offset: SKEW_MS },
      ] as const
    ).map((pc) => ({
      name: pc.name,
      command: `node ../e2e/servers/reset-dir.mjs "${pc.dir}" && node ../e2e/servers/after.mjs ${API_URL}/health node dist/server.js`,
      cwd: "../backend",
      url: `${pc.url}/health`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        PORT: String(pc.port),
        RATE_LIMIT_MULTIPLIER: "1000",
        PGLITE_DIR: pc.dir,
        RONINARC_TEST_CLOCK_OFFSET_MS: String(pc.offset),
        ALLOWED_ORIGIN: WEB_URL,
        JWT_SECRET: "roninarc-e2e-secret",
        IGDB_BASE_URL: `http://127.0.0.1:${IGDB_PORT}`,
        IGDB_API_KEY: "e2e-key",
        IGDB_CALL_GAP_MS: "0",
        AI_PROVIDER: "ollama",
        MOCK_LLM: "true",
        OLLAMA_BASE_URL: "http://127.0.0.1:9",
        OLLAMA_MODEL: "e2e-mock",
        OLLAMA_TIMEOUT: "3000",
        STEAM_API_KEY: "",
        CLOUD_API_URL: CLOUD_URL,
        LOG_DIR: `${LOG_DIR}-${pc.name}`,
        LOG_LEVEL: "info",
        NODE_ENV: "test",
      },
    })),
    {
      // RoninArc Cloud: the same build in cloud mode, with its own database and a mock email API.
      name: "cloud",
      command: `node ../e2e/servers/after.mjs ${API_URL}/health node dist/server.js`,
      cwd: "../backend",
      url: `${LOCAL_CLOUD_URL}/health`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        CLOUD_MODE: "true",
        PORT: String(CLOUD_PORT),
        DATABASE_URL: CLOUD_DATABASE_URL,
        PUBLIC_URL: LOCAL_CLOUD_URL,
        JWT_SECRET: "roninarc-cloud-e2e-secret",
        RESEND_API_KEY: "re_e2e",
        RESEND_BASE_URL: RESEND_URL,
        MAIL_FROM: "RoninArc <noreply@roninarc.test>",
        AI_DAILY_LIMIT_PER_USER: String(CLOUD_AI_LIMIT),
        // Every test call comes from one address; the limits stay testable at 20x.
        RATE_LIMIT_MULTIPLIER: "1000",
        IGDB_BASE_URL: `http://127.0.0.1:${IGDB_PORT}`,
        IGDB_API_KEY: "e2e-key",
        IGDB_CALL_GAP_MS: "0",
        AI_PROVIDER: "ollama",
        MOCK_LLM: "true",
        OLLAMA_BASE_URL: "http://127.0.0.1:9",
        OLLAMA_MODEL: "e2e-mock",
        OLLAMA_TIMEOUT: "3000",
        STEAM_API_KEY: "",
        LOG_DIR: `${LOG_DIR}-cloud`,
        LOG_LEVEL: "info",
        NODE_ENV: "test",
      },
    },
    {
      name: "frontend",
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      cwd: "../frontend",
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_API_BASE_URL: API_URL, VITE_SENTRY_DSN: BROWSER_SENTRY_DSN, VITE_SENTRY_ENVIRONMENT: "e2e" },
    },
  ],
});
