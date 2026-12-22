import { db } from "../../db/client";
import { clearProvider, displayNameOf, findUserById, patchProvider, providersFromJson, readProviders, setProvider, type ProviderKey, type Providers } from "../auth/userStore";

export { providersFromJson, type ProviderKey, type Providers };

/**
 * What the library services keep about a person besides their library: the linked store accounts and the display name.
 * Standalone keeps them in the `users` table (the default); a host that owns the accounts supplies its own.
 */
export interface ProfileStore {
  /** The linked store accounts, with `...At` fields as Dates. A store that is not linked is absent. */
  readProviders(userId: string): Promise<Providers>;
  /** Replaces one store's whole record (connecting). */
  setProvider(userId: string, key: ProviderKey, value: object): Promise<void>;
  /** Sets some fields of one store's record, creating it if needed, without overwriting the others. */
  patchProvider(userId: string, key: ProviderKey, patch: object): Promise<void>;
  clearProvider(userId: string, key: ProviderKey): Promise<void>;
  /** What the app calls this person; "" when unknown. */
  displayName(userId: string): Promise<string>;
  setDisplayName(userId: string, name: string): Promise<void>;
}

const usersTable: ProfileStore = {
  readProviders,
  setProvider,
  patchProvider,
  clearProvider,
  displayName: async (userId) => displayNameOf(await findUserById(userId)),
  setDisplayName: async (userId, name) => void (await db().user.updateMany({ where: { id: userId }, data: { displayName: name } })),
};

let current: ProfileStore = usersTable;

export const profiles = (): ProfileStore => current;

/** `null` goes back to the `users` table. */
export function useProfileStore(store: ProfileStore | null): void {
  current = store ?? usersTable;
}
