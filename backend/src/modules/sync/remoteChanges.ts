/**
 * A counter per account of "the cloud changed something here" (the PC only; kept in memory, so a restart starts again from zero, and the
 * window loads everything afresh when the app starts anyway). The sync round bumps it whenever it writes what came from the cloud: a
 * pulled document that differs from this PC's copy, a delete that came down, an id merged away, a document the cloud sent back instead
 * of taking. The open window polls it (`GET /sync/changes`): a new number means "load your lists again". No database in here.
 */

interface State {
  seq: number;
  at: string | null;
}

const states = new Map<string, State>();

/** Something that came from the cloud was written for this account. */
export function noteRemoteChange(userId: string): void {
  const key = String(userId);
  const current = states.get(key) ?? { seq: 0, at: null };
  states.set(key, { seq: current.seq + 1, at: new Date().toISOString() });
}

/** Where the counter stands (0 and null until the first change after the start). */
export function remoteChangeState(userId: string): State {
  return { ...(states.get(String(userId)) ?? { seq: 0, at: null }) };
}

/** Tests only: starts again from zero. */
export function resetRemoteChanges(): void {
  states.clear();
}
