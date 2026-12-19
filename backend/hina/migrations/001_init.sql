-- RoninArc inside Hina: the library tables of the standalone database (src/db/migrations.generated.ts), with
-- user_id and workspace_id as uuid. Row ids stay 24-character hex text. The standalone-only tables (accounts,
-- tokens, sync, meta) are not here. test/hinaParity.test.ts fails when the two column sets drift apart.

create table games (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  rawg_id integer,
  igdb_id integer,
  title text not null,
  description text not null default '',
  tags text[] not null default '{}',
  style_tags text[] not null default '{}',
  artwork jsonb not null default '{"selectedSource":"manual","sources":{}}',
  developer text not null default '',
  exe_path text not null default '',
  custom boolean not null default false,
  prior_minutes integer not null default 0,
  last_played_at timestamptz(3),
  progress_status text not null default 'none',
  providers jsonb not null default '{}',
  provider text not null default 'manual',
  provider_game_id text,
  provider_title text,
  normalized_title text,
  metadata_synced_at timestamptz(3),
  screenshots text[] not null default '{}',
  trailers text[] not null default '{}',
  community_rating double precision not null default 0,
  critic_score double precision,
  website text not null default '',
  playtime double precision not null default 0,
  developers text[] not null default '{}',
  series text[] not null default '{}',
  publishers text[] not null default '{}',
  metadata_state jsonb not null default '{"status":"none"}',
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create index games_workspace_updated_idx on games (workspace_id, user_id, updated_at);
create index games_workspace_igdb_idx on games (workspace_id, user_id, igdb_id);

create table epic_ownerships (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  catalog_item_id text,
  product_id text,
  namespace text,
  app_name text,
  title text,
  provider text not null default 'epic',
  owned boolean not null default true,
  installed boolean not null default false,
  developer text,
  image_url text,
  acquired_at timestamptz(3),
  description text,
  product_slug text,
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null
);
create index epic_ownerships_workspace_idx on epic_ownerships (workspace_id, user_id);
-- The target of the library import's ON CONFLICT, which names these two columns.
create unique index epic_ownerships_user_item_key on epic_ownerships (workspace_id, user_id, catalog_item_id);

create table play_sessions (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  game_id varchar(24) not null,
  started_at timestamptz(3) not null,
  ended_at timestamptz(3),
  duration_minutes integer not null default 0,
  manual boolean not null default false,
  precision text not null default 'day',
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create index play_sessions_workspace_game_idx on play_sessions (workspace_id, user_id, game_id);
create index play_sessions_workspace_started_idx on play_sessions (workspace_id, user_id, started_at desc);

create table notes (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  game_id varchar(24) not null,
  content text not null,
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create index notes_workspace_game_idx on notes (workspace_id, user_id, game_id);

create table reviews (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  game_id varchar(24) not null,
  rating double precision not null,
  review_text text not null default '',
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create index reviews_workspace_updated_idx on reviews (workspace_id, user_id, updated_at);
-- A game belongs to one workspace, so this is per workspace already; the review upsert relies on these two columns.
create unique index reviews_user_game_key on reviews (user_id, game_id);

create table collections (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  name text not null,
  description text not null default '',
  game_ids text[] not null default '{}',
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create unique index collections_workspace_name_key on collections (workspace_id, user_id, name);

create table activities (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  type text not null,
  message text not null,
  game_id varchar(24),
  collection_id varchar(24),
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create index activities_workspace_created_idx on activities (workspace_id, user_id, created_at desc);

create table recommendation_feedbacks (
  id varchar(24) primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  rawg_id integer,
  igdb_id integer,
  title text not null default '',
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null,
  changed_at timestamptz(3),
  applied_at timestamptz(3),
  synced_updated_at timestamptz(3)
);
create index recommendation_feedbacks_workspace_idx on recommendation_feedbacks (workspace_id, user_id, updated_at);
create unique index recommendation_feedbacks_igdb_key on recommendation_feedbacks (workspace_id, user_id, igdb_id) where igdb_id is not null;
create unique index recommendation_feedbacks_rawg_key on recommendation_feedbacks (workspace_id, user_id, rawg_id) where rawg_id is not null;

-- What standalone keeps on the `users` row and a Hina account does not have: the linked stores and a display name.
create table profile (
  workspace_id uuid not null,
  user_id uuid not null,
  display_name text,
  providers jsonb not null default '{}',
  created_at timestamptz(3) not null default current_timestamp,
  updated_at timestamptz(3) not null default current_timestamp,
  primary key (workspace_id, user_id)
);
