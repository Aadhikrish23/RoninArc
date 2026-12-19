import { MIGRATIONS } from "../../src/db/migrations.generated";

/** A small standalone database: two accounts, with everything the importer copies or deliberately leaves. Synthetic data only. */
export const ALICE = "1".repeat(24);
export const BOB = "2".repeat(24);
export const SECRETS = ["epic-refresh-secret", "epic-access-secret", "hash-secret", "cloud-token-secret"];

const id = (letter: string, n: number) => letter.repeat(23) + n;
const WS = { [ALICE]: "9".repeat(24), [BOB]: "8".repeat(24) };
const at = "'2026-01-02T03:04:05.678Z'";
const owned = (user: string) => `'${user}', '${WS[user]}'`;

export async function seedStandalone(exec: (sql: string) => Promise<unknown>): Promise<void> {
  for (const migration of MIGRATIONS) await exec(migration.sql);
  const providers = JSON.stringify({
    epic: { epicAccountId: "e1", displayName: "al", refreshToken: SECRETS[0], accessToken: SECRETS[1], accessTokenExpiresAt: "2026-01-02T00:00:00.000Z" },
    steam: { steamId64: "7656119", displayName: "al", extraAppIds: [10, 20] },
  });
  await exec(`
    insert into roninarc.users (id, username, display_name, email, password_hash, providers, personal_workspace_id, updated_at) values
      ('${ALICE}', 'alice', 'Alice A', 'alice@example.test', '${SECRETS[2]}', '${providers}', '${WS[ALICE]}', now()),
      ('${BOB}', 'bob', null, 'bob@example.test', '${SECRETS[2]}', '{"epic":null}', '${WS[BOB]}', now());
    insert into roninarc.games (id, user_id, workspace_id, title, tags, exe_path, critic_score, last_played_at, artwork, providers, updated_at, synced_updated_at) values
      ('${id("a", 1)}', ${owned(ALICE)}, 'Elden "Ring"', ARRAY['RPG','a,b','{x}'], E'C:\\\\Games\\\\Ünï "Code"\\\\game.exe', 87.30000000000001, '2026-02-03T04:05:06.789Z',
        '{"selectedSource":"igdb","sources":{"igdb":"https://example.test/a.jpg"}}', '{"steam":{"providerGameId":"10","owned":true}}', ${at}, ${at}),
      ('${id("a", 2)}', ${owned(ALICE)}, 'Hades', '{}', '', null, null, '{"selectedSource":"manual","sources":{}}', '{}', ${at}, null),
      ('${id("a", 3)}', ${owned(BOB)}, 'Bob only', '{}', '', null, null, '{"selectedSource":"manual","sources":{}}', '{}', ${at}, null);
    insert into roninarc.epic_ownerships (id, user_id, workspace_id, catalog_item_id, title, updated_at) values ('${id("b", 1)}', ${owned(ALICE)}, 'cat-1', 'Owned', ${at});
    insert into roninarc.play_sessions (id, user_id, workspace_id, game_id, started_at, ended_at, duration_minutes, updated_at) values
      ('${id("c", 1)}', ${owned(ALICE)}, '${id("a", 1)}', ${at}, ${at}, 90, ${at}),
      ('${id("c", 2)}', ${owned(ALICE)}, '${id("a", 2)}', ${at}, null, 0, ${at}),
      ('${id("c", 3)}', ${owned(ALICE)}, '${id("a", 9)}', ${at}, ${at}, 30, ${at});
    insert into roninarc.notes (id, user_id, workspace_id, game_id, content, updated_at) values
      ('${id("d", 1)}', ${owned(ALICE)}, '${id("a", 1)}', E'line one\\nline two ''quoted'' \\\\ 漢字', ${at}),
      ('${id("d", 2)}', ${owned(ALICE)}, '${id("a", 9)}', 'its game is gone', ${at});
    insert into roninarc.reviews (id, user_id, workspace_id, game_id, rating, updated_at) values ('${id("e", 1)}', ${owned(ALICE)}, '${id("a", 1)}', 7.5, ${at});
    insert into roninarc.collections (id, user_id, workspace_id, name, game_ids, updated_at) values ('${id("f", 1)}', ${owned(ALICE)}, 'Favs', ARRAY['${id("a", 2)}','${id("a", 9)}','${id("a", 1)}'], ${at});
    insert into roninarc.activities (id, user_id, workspace_id, type, message, game_id, updated_at) values ('${id("3", 1)}', ${owned(ALICE)}, 'added', 'Added', '${id("a", 1)}', ${at}),
      ('${id("3", 2)}', ${owned(ALICE)}, 'added', 'Added a game removed since', '${id("a", 9)}', ${at});
    insert into roninarc.recommendation_feedbacks (id, user_id, workspace_id, igdb_id, title, updated_at) values ('${id("4", 1)}', ${owned(ALICE)}, 5, 'Nope', ${at});
    insert into roninarc.tombstones (id, coll, doc_id, user_id, workspace_id, deleted_at) values ('${id("5", 1)}', 'games', '${id("a", 9)}', ${owned(ALICE)}, ${at});
    insert into roninarc.sync_links (id, user_id, workspace_id, cloud_url, cloud_username, access_token, refresh_token, updated_at) values
      ('${id("6", 1)}', ${owned(ALICE)}, 'https://cloud.example.test', 'alice', '${SECRETS[3]}', '${SECRETS[3]}', ${at});
  `);
}
