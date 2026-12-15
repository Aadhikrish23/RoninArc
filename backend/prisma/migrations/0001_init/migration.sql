-- 0001_init: generated with `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`,
-- then the three partial/expression unique indexes at the end were added by hand (Prisma cannot declare them).
-- Do not regenerate over this file without keeping them.
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "roninarc";

-- CreateTable
CREATE TABLE "roninarc"."users" (
    "id" VARCHAR(24) NOT NULL,
    "username" TEXT NOT NULL,
    "display_name" TEXT,
    "email" TEXT,
    "password_hash" TEXT NOT NULL,
    "tokens_valid_after" TIMESTAMPTZ(3),
    "phone_linked_at" TIMESTAMPTZ(3),
    "providers" JSONB,
    "personal_workspace_id" VARCHAR(24),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."workspaces" (
    "id" VARCHAR(24) NOT NULL,
    "name" TEXT NOT NULL,
    "owner_user_id" VARCHAR(24) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."refresh_tokens" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "token" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."password_resets" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."games" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "rawg_id" INTEGER,
    "igdb_id" INTEGER,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[],
    "style_tags" TEXT[],
    "artwork" JSONB NOT NULL DEFAULT '{"selectedSource":"manual","sources":{}}',
    "developer" TEXT NOT NULL DEFAULT '',
    "exe_path" TEXT NOT NULL DEFAULT '',
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "prior_minutes" INTEGER NOT NULL DEFAULT 0,
    "last_played_at" TIMESTAMPTZ(3),
    "progress_status" TEXT NOT NULL DEFAULT 'none',
    "providers" JSONB NOT NULL DEFAULT '{}',
    "provider" TEXT NOT NULL DEFAULT 'manual',
    "provider_game_id" TEXT,
    "provider_title" TEXT,
    "normalized_title" TEXT,
    "metadata_synced_at" TIMESTAMPTZ(3),
    "screenshots" TEXT[],
    "trailers" TEXT[],
    "community_rating" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "critic_score" DOUBLE PRECISION,
    "website" TEXT NOT NULL DEFAULT '',
    "playtime" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "developers" TEXT[],
    "series" TEXT[],
    "publishers" TEXT[],
    "metadata_state" JSONB NOT NULL DEFAULT '{"status":"none"}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."epic_ownerships" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "catalog_item_id" TEXT,
    "product_id" TEXT,
    "namespace" TEXT,
    "app_name" TEXT,
    "title" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'epic',
    "owned" BOOLEAN NOT NULL DEFAULT true,
    "installed" BOOLEAN NOT NULL DEFAULT false,
    "developer" TEXT,
    "image_url" TEXT,
    "acquired_at" TIMESTAMPTZ(3),
    "description" TEXT,
    "product_slug" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "epic_ownerships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."play_sessions" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "game_id" VARCHAR(24) NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "duration_minutes" INTEGER NOT NULL DEFAULT 0,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "precision" TEXT NOT NULL DEFAULT 'day',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "play_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."notes" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "game_id" VARCHAR(24) NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."reviews" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "game_id" VARCHAR(24) NOT NULL,
    "rating" DOUBLE PRECISION NOT NULL,
    "review_text" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."collections" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "game_ids" TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."activities" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "game_id" VARCHAR(24),
    "collection_id" VARCHAR(24),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."recommendation_feedbacks" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "rawg_id" INTEGER,
    "igdb_id" INTEGER,
    "title" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "synced_updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "recommendation_feedbacks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."tombstones" (
    "id" VARCHAR(24) NOT NULL,
    "coll" TEXT NOT NULL,
    "doc_id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3) NOT NULL,
    "pushed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "tombstones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."sync_links" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "cloud_url" TEXT NOT NULL,
    "cloud_username" TEXT NOT NULL,
    "cloud_email" TEXT,
    "access_token" TEXT NOT NULL,
    "refresh_token" TEXT NOT NULL,
    "cursor" TIMESTAMPTZ(3),
    "last_sync_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "needs_sign_in" BOOLEAN NOT NULL DEFAULT false,
    "phone_linked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sync_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."sync_intents" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "attention" TEXT,
    "message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sync_intents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."link_codes" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "link_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."daily_usages" (
    "id" VARCHAR(24) NOT NULL,
    "user_id" VARCHAR(24) NOT NULL,
    "workspace_id" VARCHAR(24) NOT NULL,
    "day" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_usages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roninarc"."meta" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "meta_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "roninarc"."users"("username");

-- CreateIndex
CREATE INDEX "workspaces_owner_user_id_idx" ON "roninarc"."workspaces"("owner_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_key" ON "roninarc"."refresh_tokens"("token");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "roninarc"."refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "roninarc"."refresh_tokens"("expires_at");

-- CreateIndex
CREATE INDEX "refresh_tokens_workspace_id_idx" ON "roninarc"."refresh_tokens"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_token_hash_key" ON "roninarc"."password_resets"("token_hash");

-- CreateIndex
CREATE INDEX "password_resets_expires_at_idx" ON "roninarc"."password_resets"("expires_at");

-- CreateIndex
CREATE INDEX "password_resets_workspace_id_idx" ON "roninarc"."password_resets"("workspace_id");

-- CreateIndex
CREATE INDEX "games_user_id_updated_at_idx" ON "roninarc"."games"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "games_user_id_igdb_id_idx" ON "roninarc"."games"("user_id", "igdb_id");

-- CreateIndex
CREATE INDEX "games_workspace_id_idx" ON "roninarc"."games"("workspace_id");

-- CreateIndex
CREATE INDEX "epic_ownerships_workspace_id_idx" ON "roninarc"."epic_ownerships"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "epic_ownerships_user_id_catalog_item_id_key" ON "roninarc"."epic_ownerships"("user_id", "catalog_item_id");

-- CreateIndex
CREATE INDEX "play_sessions_user_id_game_id_idx" ON "roninarc"."play_sessions"("user_id", "game_id");

-- CreateIndex
CREATE INDEX "play_sessions_user_id_started_at_idx" ON "roninarc"."play_sessions"("user_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "play_sessions_user_id_updated_at_idx" ON "roninarc"."play_sessions"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "play_sessions_workspace_id_idx" ON "roninarc"."play_sessions"("workspace_id");

-- CreateIndex
CREATE INDEX "notes_user_id_game_id_idx" ON "roninarc"."notes"("user_id", "game_id");

-- CreateIndex
CREATE INDEX "notes_user_id_updated_at_idx" ON "roninarc"."notes"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "notes_workspace_id_idx" ON "roninarc"."notes"("workspace_id");

-- CreateIndex
CREATE INDEX "reviews_user_id_updated_at_idx" ON "roninarc"."reviews"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "reviews_workspace_id_idx" ON "roninarc"."reviews"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_user_id_game_id_key" ON "roninarc"."reviews"("user_id", "game_id");

-- CreateIndex
CREATE INDEX "collections_user_id_updated_at_idx" ON "roninarc"."collections"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "collections_workspace_id_idx" ON "roninarc"."collections"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "collections_user_id_name_key" ON "roninarc"."collections"("user_id", "name");

-- CreateIndex
CREATE INDEX "activities_user_id_created_at_idx" ON "roninarc"."activities"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "activities_user_id_updated_at_idx" ON "roninarc"."activities"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "activities_workspace_id_idx" ON "roninarc"."activities"("workspace_id");

-- CreateIndex
CREATE INDEX "recommendation_feedbacks_user_id_updated_at_idx" ON "roninarc"."recommendation_feedbacks"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "recommendation_feedbacks_workspace_id_idx" ON "roninarc"."recommendation_feedbacks"("workspace_id");

-- CreateIndex
CREATE INDEX "tombstones_user_id_deleted_at_idx" ON "roninarc"."tombstones"("user_id", "deleted_at");

-- CreateIndex
CREATE INDEX "tombstones_user_id_pushed_idx" ON "roninarc"."tombstones"("user_id", "pushed");

-- CreateIndex
CREATE INDEX "tombstones_workspace_id_idx" ON "roninarc"."tombstones"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "sync_links_user_id_key" ON "roninarc"."sync_links"("user_id");

-- CreateIndex
CREATE INDEX "sync_links_workspace_id_idx" ON "roninarc"."sync_links"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "sync_intents_user_id_key" ON "roninarc"."sync_intents"("user_id");

-- CreateIndex
CREATE INDEX "sync_intents_workspace_id_idx" ON "roninarc"."sync_intents"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "link_codes_user_id_key" ON "roninarc"."link_codes"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "link_codes_code_hash_key" ON "roninarc"."link_codes"("code_hash");

-- CreateIndex
CREATE INDEX "link_codes_workspace_id_idx" ON "roninarc"."link_codes"("workspace_id");

-- CreateIndex
CREATE INDEX "daily_usages_workspace_id_idx" ON "roninarc"."daily_usages"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "daily_usages_user_id_kind_day_key" ON "roninarc"."daily_usages"("user_id", "kind", "day");

-- Hand-written: Prisma cannot declare partial or expression indexes.
-- One account per email, ignoring case; accounts without an email (or the legacy empty one) never collide.
CREATE UNIQUE INDEX users_email_unique_ci ON roninarc.users (lower(email)) WHERE email IS NOT NULL AND email <> '';

-- A game marked "Not interested" once per id; an entry known only by its other id has a NULL here and is not a duplicate.
CREATE UNIQUE INDEX recommendation_feedbacks_user_igdb_unique ON roninarc.recommendation_feedbacks (user_id, igdb_id) WHERE igdb_id IS NOT NULL;
CREATE UNIQUE INDEX recommendation_feedbacks_user_rawg_unique ON roninarc.recommendation_feedbacks (user_id, rawg_id) WHERE rawg_id IS NOT NULL;
