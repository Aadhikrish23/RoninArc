-- A standalone library on its way in (src/hina/import.ts): one row per batch received, until the commit writes the
-- whole run into the library tables. The rows hold store tokens; they are emptied on commit, on abandon and after a day.

create table import_staging (
  workspace_id uuid not null,
  user_id uuid not null,
  run_id uuid not null,
  seq integer not null,
  table_name text not null,
  row_count integer not null,
  bytes integer not null,
  digest text not null,
  rows jsonb not null,
  created_at timestamptz(3) not null default current_timestamp,
  primary key (workspace_id, user_id, run_id, seq)
);
