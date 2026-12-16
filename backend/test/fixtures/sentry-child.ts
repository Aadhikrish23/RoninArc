// Run by errorReporter.test.ts in its own process: the real Sentry SDK, pointed at the test's stand-in on 127.0.0.1.
import os from "node:os";

const fake = process.env.FAKE_ACCOUNT ? (JSON.parse(process.env.FAKE_ACCOUNT) as { username: string; host: string }) : null;
if (fake) {
  const real = os.userInfo();
  os.userInfo = (() => ({ ...real, username: fake.username })) as typeof os.userInfo;
  os.hostname = () => fake.host;
}

async function main() {
  const Sentry = await import("@sentry/node");
  const { initSentry, reportError } = await import("../../src/shared/logging/errorReporter");
  initSentry();
  const name = os.userInfo().username;
  const host = os.hostname();
  const profile = os.homedir().split(/[\\/]/).pop() as string;
  const file = `C:\\Users\\${profile}\\AppData\\Local\\Programs\\RoninArc\\resources\\backend\\dist\\server.js`;
  Sentry.addBreadcrumb({ message: `opened ${file} on ${host}`, data: { by: name, path: file } });
  console.log(`console breadcrumb for ${name} at ${host}`);
  const error = new Error(`EPERM: operation not permitted, open '${file}' (${name}@${host}, someone else: C:\\Users\\other person\\x)`);
  error.stack = `Error: ${error.message}\n    at startServer (${file}:10:5)\n    at run (D:\\games\\${name}\\x.js:1:1)`;
  reportError(error, { phase: "test", dir: file, list: [profile, host], nested: { who: name } });
  await Sentry.flush(5000);
}

void main();
