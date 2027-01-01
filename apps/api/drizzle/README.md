# Mood tag migration and rollback

The revised `0001` converts `items.mood_tags` into unique tag names and item–tag
links. It keeps the original arrays, including their order and duplicates.
The API uses only the links after cutover. The arrays are a point-in-time
copy on surviving rows. They do not track later edits, new items or deletions.

## Before an approved cutover

1. Confirm the migration journal and physical schema for the target. With
   only `0000` applied, expect `public.items.mood_tags` of type `text[]` and
   neither normalized table. Investigate any partial state before proceeding.
   If the original `0001` already ran, Drizzle skips the revised backfill.
   `0002` adds the missing nullable column for compatibility. It cannot
   recover previously removed arrays. Check historical backups separately.
2. Rehearse on an isolated restore of a verified backup. For local synthetic
   tests, build the shared workspace and run
   `pnpm --filter @hobby-track/api test:integration` with Docker available.
   This test creates its own PostgreSQL instances.
3. Pause writes and drain old application processes before migrating. Take
   a final backup while writes are paused. The proposed manual application
   release does not run migrations or stop legacy writers. Complete this
   cutover before granting [release approval](../../../SECURITY.md).
4. Use the reviewed Drizzle migrator and seed in order. Drizzle runs the
   pending SQL and migration journal entries in a transaction. The items
   lock protects the backfill only until commit. Seeding is a separate step.

Null and empty arrays have no links. Exact duplicates produce one link.
Names retain case and internal spaces. Nested arrays, null elements, empty
or whitespace-padded names, names over 50 UTF-16 units and more than 20
distinct tags on one item stop the migration. Review the affected data
before retrying. Never bypass validation by editing journal entries.

Migration `0003` adds the validated `mood_tags_name_not_blank` constraint.
On an already normalized database, a blank name stops the migration.
Review the affected names and links on a restored copy and obtain approval
for any data correction. The migration never renames or removes tags.
Keep writes paused until the migration, seed and verification are complete.

## Verification and rollback

Before reopening writes on a database upgraded from `0000`, require zero
missing and zero extra pairs. This read-only check deliberately excludes
unlinked seed tags.

```sql
WITH expected AS (
  SELECT DISTINCT i.id AS item_id, tag.name
  FROM public.items i CROSS JOIN LATERAL unnest(i.mood_tags) AS tag(name)
), actual AS (
  SELECT l.item_id, t.name
  FROM public.item_mood_tags l JOIN public.mood_tags t ON t.id = l.tag_id
)
SELECT count(*) FILTER (WHERE actual.item_id IS NULL) AS missing,
       count(*) FILTER (WHERE expected.item_id IS NULL) AS extra
FROM expected FULL JOIN actual USING (item_id, name);
```

Verify item counts against the backup and check existing tags through the
updated API. Keep the old writers stopped until the new version is healthy.

- If the migration transaction fails, confirm the journal and original rows
  are unchanged before resuming the previous version.
- If seed or startup fails after commit, keep writes paused. Fix forward or
  restore the verified pre-cutover backup to a separate database and verify
  it before switching the previous application back.
- If writes have resumed, preserve a current backup first. Reconcile new,
  edited and deleted records and their current tag links on an isolated
  restore before any rollback. A code-only rollback can expose stale tags.

Removing the legacy column requires a separate reviewed migration after
the rollback window closes.
