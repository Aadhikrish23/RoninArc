// desktop/scripts/check-release-config.js
//
// First step of "predist" (see package.json): an installer is not built without a Sentry DSN in desktop/release.json.
// Without one, the automatic crash reports (services/crashReporter.js, including the report of a failed library move) are
// switched off, so a failure on a friend's PC would never reach the developer. The DSN is read from release.json only (the
// SENTRY_DSN environment variable does not travel inside an installer).
//
// Local test builds that are never sent to anyone: set RONINARC_ALLOW_NO_SENTRY=1.
// This script only reads desktop/release.json and never prints it (it holds the DSN key).

const fs = require("node:fs");
const path = require("node:path");
const { parseDsn } = require("../services/crashReporter");

const BYPASS_ENV = "RONINARC_ALLOW_NO_SENTRY";

/**
 * Returns { ok, bypassed, problem } for the release.json in `dir`. A valid DSN is an https address with a key and a project id
 * (the shape of `https://<key>@<org>.ingest.sentry.io/<project id>`).
 */
function checkReleaseConfig(dir, env = process.env) {
  let config;
  let readProblem = "";
  try {
    config = JSON.parse(fs.readFileSync(path.join(dir, "release.json"), "utf8"));
  } catch (err) {
    readProblem = err && err.code === "ENOENT" ? "desktop/release.json does not exist" : "desktop/release.json cannot be read as JSON";
  }
  const dsn = config && typeof config.sentryDsn === "string" ? config.sentryDsn.trim() : "";
  const parsed = dsn ? parseDsn(dsn) : undefined;
  if (parsed && dsn.startsWith("https://")) return { ok: true, bypassed: false, problem: "" };
  const problem = readProblem || (dsn ? 'the "sentryDsn" in desktop/release.json is not a valid https DSN' : 'desktop/release.json has no "sentryDsn"');
  if (env[BYPASS_ENV] === "1") return { ok: true, bypassed: true, problem };
  return { ok: false, bypassed: false, problem };
}

function main() {
  const result = checkReleaseConfig(path.join(__dirname, ".."));
  if (result.ok && result.bypassed) {
    console.warn(`WARNING: ${result.problem}. Building anyway because ${BYPASS_ENV}=1. Do NOT send this build to anyone: a crash on their PC would not be reported.`);
  } else if (!result.ok) {
    console.error(
      [
        `Release config check failed: ${result.problem}.`,
        'Add "sentryDsn": "https://<key>@<org>.ingest.sentry.io/<project id>" to desktop/release.json (see desktop/release.example.json).',
        "Without it a crash on a friend's PC, including a failed library move, is never reported.",
        `For a local test build that is not sent to anyone, set ${BYPASS_ENV}=1.`,
      ].join("\n"),
    );
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { checkReleaseConfig, BYPASS_ENV };
