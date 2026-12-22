import { get } from "./config";
import { isCloud } from "./runtimeMode";

/**
 * TEST ONLY: `RONINARC_TEST_CLOCK_OFFSET_MS` makes this PC's backend stamp its edits (and tell the cloud the time) as if its clock were
 * that many milliseconds off, so the e2e suite can reproduce a PC whose clock is wrong without touching the machine's clock. Honoured
 * only when the process is neither RoninArc Cloud nor the packaged app (main.js starts the backend with ELECTRON_EMBEDDED=1), whatever
 * else is in the environment, like the other test hooks (see db/e2eHook.ts). A released app can never be skewed.
 */
export function testClockOffsetMs(env?: NodeJS.ProcessEnv): number {
  const read = env ? (key: string) => env[key] : get;
  if (read("CLOUD_MODE") === "true" || read("ELECTRON_EMBEDDED") === "1") return 0;
  const raw = read("RONINARC_TEST_CLOCK_OFFSET_MS");
  if (raw === undefined || raw.trim() === "") return 0;
  const ms = Number(raw);
  return Number.isFinite(ms) ? Math.trunc(ms) : 0;
}

/** The time on this PC's clock: what an edit made now is stamped with (`touch`, tombstones), and what a push tells the cloud. */
export function pcNow(): Date {
  return new Date(Date.now() + (isCloud() ? 0 : testClockOffsetMs()));
}
