-- The revised 0001 preserves this column. Databases that already ran the old
-- 0001 need the nullable column for schema compatibility. This cannot restore
-- previously lost arrays and must never overwrite the normalized relationships.
ALTER TABLE "public"."items" ADD COLUMN IF NOT EXISTS "mood_tags" text[];
