-- Drizzle runs the pending migrations and journal writes in one transaction.
-- Stop legacy writers during cutover. Keep the original arrays for rollback.
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
LOCK TABLE "public"."items" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE "item_mood_tags" (
	"item_id" uuid NOT NULL,
	"tag_id" integer NOT NULL,
	CONSTRAINT "item_mood_tags_item_id_tag_id_pk" PRIMARY KEY("item_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "mood_tags" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mood_tags_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "item_mood_tags" ADD CONSTRAINT "item_mood_tags_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_mood_tags" ADD CONSTRAINT "item_mood_tags_tag_id_mood_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."mood_tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Tags are case-sensitive. Do not trim, fold, or discard ambiguous data.
-- NULL arrays and empty arrays contribute no rows. NULL elements are invalid.
DO $backfill$
DECLARE
  -- Match JavaScript trim() independently of the database locale.
  whitespace CONSTANT text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  IF EXISTS (
    SELECT FROM public.items WHERE array_ndims(mood_tags) > 1
  ) THEN
    RAISE EXCEPTION 'Legacy mood tags must be one-dimensional arrays';
  END IF;

  IF EXISTS (
    SELECT FROM public.items i
    CROSS JOIN LATERAL unnest(i.mood_tags) AS tag(name)
    WHERE tag.name IS NULL OR tag.name = ''
       OR tag.name <> btrim(tag.name, whitespace)
       -- Zod counts UTF-16 code units. Supplementary characters count twice.
       OR length(regexp_replace(tag.name, '[\U00010000-\U0010FFFF]', 'xx', 'g')) > 50
  ) THEN
    RAISE EXCEPTION 'Review legacy mood tags: null element, empty name, surrounding whitespace or name longer than 50 UTF-16 units';
  END IF;

  IF EXISTS (
    SELECT i.id FROM public.items i
    CROSS JOIN LATERAL unnest(i.mood_tags) AS tag(name)
    GROUP BY i.id HAVING count(DISTINCT tag.name) > 20
  ) THEN
    RAISE EXCEPTION 'Review legacy mood tags: more than 20 distinct tags on an item';
  END IF;

  INSERT INTO public.mood_tags (name)
  SELECT DISTINCT tag.name FROM public.items i
  CROSS JOIN LATERAL unnest(i.mood_tags) AS tag(name);

  INSERT INTO public.item_mood_tags (item_id, tag_id)
  SELECT DISTINCT i.id, t.id FROM public.items i
  CROSS JOIN LATERAL unnest(i.mood_tags) AS tag(name)
  JOIN public.mood_tags t ON t.name = tag.name;

  -- Compare actual pairs in both directions. Equal counts alone can mask swapped links.
  IF EXISTS (
    WITH expected AS (
      SELECT i.id AS item_id, tag.name FROM public.items i
      CROSS JOIN LATERAL unnest(i.mood_tags) AS tag(name)
    ), actual AS (
      SELECT link.item_id, t.name FROM public.item_mood_tags link
      JOIN public.mood_tags t ON t.id = link.tag_id
    )
    SELECT FROM expected FULL JOIN actual USING (item_id, name)
    WHERE expected.item_id IS NULL OR actual.item_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Legacy mood tag relationships did not transfer exactly';
  END IF;
END;
$backfill$;
