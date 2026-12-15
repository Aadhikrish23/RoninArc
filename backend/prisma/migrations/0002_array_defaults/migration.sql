-- 0002_array_defaults: every TEXT[] column is NOT NULL with an empty-array default, so code never meets a NULL array.
-- Hand-written to match `@default([])` in schema.prisma (Prisma's own diff would emit the same DEFAULT/NOT NULL).
UPDATE "roninarc"."games" SET "tags" = '{}' WHERE "tags" IS NULL;
UPDATE "roninarc"."games" SET "style_tags" = '{}' WHERE "style_tags" IS NULL;
UPDATE "roninarc"."games" SET "screenshots" = '{}' WHERE "screenshots" IS NULL;
UPDATE "roninarc"."games" SET "trailers" = '{}' WHERE "trailers" IS NULL;
UPDATE "roninarc"."games" SET "developers" = '{}' WHERE "developers" IS NULL;
UPDATE "roninarc"."games" SET "series" = '{}' WHERE "series" IS NULL;
UPDATE "roninarc"."games" SET "publishers" = '{}' WHERE "publishers" IS NULL;
UPDATE "roninarc"."collections" SET "game_ids" = '{}' WHERE "game_ids" IS NULL;

ALTER TABLE "roninarc"."games"
    ALTER COLUMN "tags" SET DEFAULT '{}',
    ALTER COLUMN "tags" SET NOT NULL,
    ALTER COLUMN "style_tags" SET DEFAULT '{}',
    ALTER COLUMN "style_tags" SET NOT NULL,
    ALTER COLUMN "screenshots" SET DEFAULT '{}',
    ALTER COLUMN "screenshots" SET NOT NULL,
    ALTER COLUMN "trailers" SET DEFAULT '{}',
    ALTER COLUMN "trailers" SET NOT NULL,
    ALTER COLUMN "developers" SET DEFAULT '{}',
    ALTER COLUMN "developers" SET NOT NULL,
    ALTER COLUMN "series" SET DEFAULT '{}',
    ALTER COLUMN "series" SET NOT NULL,
    ALTER COLUMN "publishers" SET DEFAULT '{}',
    ALTER COLUMN "publishers" SET NOT NULL;

ALTER TABLE "roninarc"."collections"
    ALTER COLUMN "game_ids" SET DEFAULT '{}',
    ALTER COLUMN "game_ids" SET NOT NULL;
