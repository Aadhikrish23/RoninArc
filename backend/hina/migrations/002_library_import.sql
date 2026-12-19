-- One row once a standalone library has been moved in (src/hina/importLibrary.ts): a second run is refused, even after
-- the person has emptied their library here. Written in the same transaction as the library itself.

create table library_import (
  workspace_id uuid not null,
  user_id uuid not null,
  imported_at timestamptz(3) not null default current_timestamp,
  source_kind text not null,
  tables jsonb not null,
  primary key (workspace_id, user_id)
);
