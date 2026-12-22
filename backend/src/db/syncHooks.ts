/**
 * The side effects a library change has for device sync. Standalone keeps them on; a host with one database for every
 * device (the Hina module) switches them off, as it has no tombstones table and nothing to send anywhere.
 */
export interface SyncHooks {
  /** Every delete of a synced row also writes a tombstone. */
  tombstones: boolean;
}

export const syncHooks: SyncHooks = { tombstones: true };

export function setSyncHooks(next: Partial<SyncHooks>): void {
  Object.assign(syncHooks, next);
}
