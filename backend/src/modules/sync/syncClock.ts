import { unwrap } from "./syncWire";

/**
 * Clocks in sync. "The newer change wins" compares when each device made its change, and a device stamps its edits with its own
 * clock. A PC whose clock is a few seconds off lost to (or beat) an edit made on the phone, whatever really came first. So a PC tells
 * the cloud what time it thinks it is (`clientNow` in the push), the cloud shifts that push's times by the difference, and the PC
 * learns the cloud's clock from its answers (the pull's `serverTime`, and a header on the push's answer) to judge what comes down.
 *
 * Both measurements are the offset `cloud clock - PC clock`, in milliseconds.
 */

/**
 * Offsets larger than this are ignored (the old behaviour is used). Wrong time zones and slow clocks are seconds to minutes; a day
 * either way is already far more than any real drift, and a value beyond it is more likely a broken or hostile `clientNow` (a reset
 * clock reads 1970 or 2000) than a clock to trust. The correction can never do more harm than the old rule allowed anyway: a device
 * could always claim any time up to five minutes ahead, and the future cap still applies after the correction.
 */
export const MAX_CLOCK_OFFSET_MS = 24 * 60 * 60_000;

/**
 * A difference smaller than this is not a skewed clock. A PC whose clock is kept by the system (NTP) is within a fraction of a second
 * of the cloud's, and what both measurements then see is mostly the time the call took: on the cloud's side that is always positive and
 * would push the PC's edits later than they were (a busy cloud makes it more than the gap between two edits made a moment apart). So under
 * this the offset is 0; from this up it is applied as measured (the error left is at most this much, the same order as the call itself).
 */
export const CLOCK_DEAD_BAND_MS = 2_000;

/**
 * A call that took longer than this tells nothing useful about the clocks: the middle of the call is too far from when the cloud read
 * its clock (a free-plan cloud waking up takes up to a minute to answer the first call).
 */
export const MAX_SAMPLE_RTT_MS = 5_000;

/** The header the cloud puts its clock in on a push's answer (ISO time). The answer's body is the wire contract and stays as it was. */
export const SERVER_TIME_HEADER = "x-roninarc-server-time";

const toMs = (value: unknown): number | undefined => {
  const raw = unwrap(value);
  const d = raw instanceof Date ? raw : typeof raw === "string" && raw.trim() !== "" ? new Date(raw) : undefined;
  return d && !Number.isNaN(+d) ? +d : undefined;
};

/**
 * The cloud's side: `receivedAt` (the cloud's clock when the push arrived) minus `clientNow` (the PC's clock when it sent it). 0 when
 * `clientNow` is missing (a 2.x PC), is not a date, or is more than a day away. The difference includes the time the request took to
 * arrive (milliseconds on a normal connection), which makes the PC's edits look a little later than they were: the PC's side of a conflict
 * wins by at most that much. A cloud that was asleep adds its wake-up to that (up to a minute) for that one push.
 */
export function offsetFromClientNow(clientNow: unknown, receivedAt: Date): number {
  const sent = toMs(clientNow);
  if (sent === undefined) return 0;
  const offset = +receivedAt - sent;
  return Math.abs(offset) < CLOCK_DEAD_BAND_MS || Math.abs(offset) > MAX_CLOCK_OFFSET_MS ? 0 : offset;
}

/**
 * The PC's side: the cloud's clock (`serverTime`, read while it answered) minus this PC's clock at the middle of the call (`sentAt`
 * .. `receivedAt`, both on this PC's clock). Half a round trip of error at most. undefined when the sample is unusable (no or bad
 * time, absurd, or a call too slow to say anything).
 */
export function offsetFromServerTime(serverTime: unknown, sentAt: Date, receivedAt: Date): number | undefined {
  const cloud = toMs(serverTime);
  if (cloud === undefined) return undefined;
  const rtt = +receivedAt - +sentAt;
  if (rtt < 0 || rtt > MAX_SAMPLE_RTT_MS) return undefined;
  const offset = cloud - (+sentAt + rtt / 2);
  if (Math.abs(offset) > MAX_CLOCK_OFFSET_MS) return undefined;
  return Math.abs(offset) < CLOCK_DEAD_BAND_MS ? 0 : offset;
}
