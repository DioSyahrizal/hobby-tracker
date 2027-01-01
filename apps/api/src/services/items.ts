import { localCoverUrlSchema, type ItemCreate, type ItemListQuery, type ItemType, type ItemUpdate } from '@hobby-track/shared';
import { and, asc, desc, eq, ilike, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  itemMoodTags,
  items,
  moodTags,
  settings,
  type Item as ItemRow,
  type NewItem,
} from '../db/schema.js';
import { AppError, type ActiveLimitExceededResult, type NotFoundResult } from '../lib/errors.js';
import { removeCover, saveCover } from '../lib/uploads.js';

// ── ItemWithTags ─────────────────────────────────────────────────────────────

export interface MoodTagRef {
  id: number;
  name: string;
}

/** ItemRow extended with the resolved mood tags from the junction table. */
export type ItemWithTags = ItemRow & { moodTags: MoodTagRef[] };

// ── Tag helpers ───────────────────────────────────────────────────────────────

async function fetchTagsForItems(
  itemIds: string[],
  conn: Pick<typeof db, 'select'> = db,
): Promise<Map<string, MoodTagRef[]>> {
  if (itemIds.length === 0) return new Map();

  const rows = await conn
    .select({
      itemId: itemMoodTags.itemId,
      tagId: moodTags.id,
      tagName: moodTags.name,
    })
    .from(itemMoodTags)
    .innerJoin(moodTags, eq(moodTags.id, itemMoodTags.tagId))
    .where(inArray(itemMoodTags.itemId, itemIds));

  const map = new Map<string, MoodTagRef[]>();
  for (const row of rows) {
    const existing = map.get(row.itemId) ?? [];
    existing.push({ id: row.tagId, name: row.tagName });
    map.set(row.itemId, existing);
  }
  return map;
}

async function attachTags(
  row: ItemRow,
  conn: Pick<typeof db, 'select'> = db,
): Promise<ItemWithTags> {
  const map = await fetchTagsForItems([row.id], conn);
  return { ...row, moodTags: map.get(row.id) ?? [] };
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function setTagsForItem(tx: Transaction, itemId: string, tagIds: number[]): Promise<void> {
  const ids = [...new Set(tagIds)];
  if (ids.length) {
    const valid = await tx
      .select({ id: moodTags.id })
      .from(moodTags)
      .where(inArray(moodTags.id, ids))
      .for('key share');
    if (valid.length !== ids.length) {
      throw new AppError('INVALID_MOOD_TAG', 'One or more mood tags do not exist', 400);
    }
  }
  await tx.delete(itemMoodTags).where(eq(itemMoodTags.itemId, itemId));
  if (ids.length) {
    await tx.insert(itemMoodTags).values(ids.map((tagId) => ({ itemId, tagId })));
  }
}

// ── Active-limit helpers ─────────────────────────────────────────────────────

function pickLimit(
  s: { activeLimitGame: number; activeLimitAnime: number; activeLimitBook: number; activeLimitGunpla: number },
  type: ItemType,
): number {
  switch (type) {
    case 'game': return s.activeLimitGame;
    case 'anime': return s.activeLimitAnime;
    case 'book': return s.activeLimitBook;
    case 'gunpla': return s.activeLimitGunpla;
  }
}

// Called only when an item enters a different active category. Lock the single
// settings row until the write commits so two requests cannot take the last slot.
async function checkActiveLimit(
  tx: Transaction,
  type: ItemType,
): Promise<ActiveLimitExceededResult | undefined> {
  const [s] = await tx.select().from(settings).where(eq(settings.id, 1)).for('update');
  if (!s) throw new Error('Settings row missing — did you run db:seed?');
  const limit = pickLimit(s, type);
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(items)
    .where(and(eq(items.type, type), eq(items.status, 'active')));
  const currentActiveCount = row?.count ?? 0;
  if (currentActiveCount >= limit) {
    return { kind: 'active_limit_exceeded', type, currentActiveCount, limit };
  }
  return undefined;
}

// ── Service results ──────────────────────────────────────────────────────────

export type CreateResult =
  | { kind: 'ok'; item: ItemWithTags }
  | ActiveLimitExceededResult;

export type UpdateResult =
  | { kind: 'ok'; item: ItemWithTags }
  | NotFoundResult
  | ActiveLimitExceededResult;

export type DeleteResult = { kind: 'ok' } | NotFoundResult;

// ── List ─────────────────────────────────────────────────────────────────────

export interface ListResult {
  items: ItemWithTags[];
  total: number;
  limit: number;
  offset: number;
}

export async function listItems(query: ItemListQuery): Promise<ListResult> {
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  const sort = query.sort ?? 'recent';

  const where = and(
    query.type ? eq(items.type, query.type) : undefined,
    query.status ? eq(items.status, query.status) : undefined,
    query.search ? ilike(items.title, `%${query.search}%`) : undefined,
  );

  const orderBy = (() => {
    switch (sort) {
      case 'priority':   return [desc(items.priority), desc(items.createdAt)];
      case 'title':      return [asc(items.title)];
      case 'last_touched': return [desc(items.lastTouchedAt), desc(items.createdAt)];
      case 'recent':     return [desc(items.createdAt)];
    }
  })();

  const [rows, totalRow] = await Promise.all([
    db.select().from(items).where(where).orderBy(...orderBy).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(items).where(where),
  ]);

  const tagsMap = await fetchTagsForItems(rows.map((r) => r.id));
  const itemsWithTags = rows.map((r) => ({ ...r, moodTags: tagsMap.get(r.id) ?? [] }));

  return {
    items: itemsWithTags,
    total: totalRow[0]?.count ?? 0,
    limit,
    offset,
  };
}

// ── Get one ──────────────────────────────────────────────────────────────────

export async function getItem(id: string): Promise<ItemWithTags | null> {
  const [row] = await db.select().from(items).where(eq(items.id, id));
  if (!row) return null;
  return attachTags(row);
}

// ── Create ───────────────────────────────────────────────────────────────────

export async function createItem(input: ItemCreate, force: boolean): Promise<CreateResult> {
  const status = input.status ?? 'wishlist';
  const now = new Date();

  const insert: NewItem = {
    type: input.type,
    title: input.title,
    status,
    currentProgress: input.currentProgress ?? null,
    priority: input.priority ?? 3,
    timeCommitment: input.timeCommitment ?? null,
    mentalLoad: input.mentalLoad ?? null,
    coverUrl: input.coverUrl ?? null,
    externalId: input.externalId ?? null,
    externalSource: input.externalSource ?? null,
    metadata: input.metadata ?? null,
    notes: input.notes ?? null,
    rating: input.rating ?? null,
    startedAt: status === 'active' ? now : null,
    completedAt: status === 'completed' ? now : null,
  };

  return db.transaction(async (tx): Promise<CreateResult> => {
    if (status === 'active' && !force) {
      const conflict = await checkActiveLimit(tx, input.type);
      if (conflict) return conflict;
    }

    const [row] = await tx.insert(items).values(insert).returning();
    if (!row) throw new Error('Insert returned no row');
    if (input.moodTagIds?.length) await setTagsForItem(tx, row.id, input.moodTagIds);
    return { kind: 'ok', item: await attachTags(row, tx) };
  });
}

// ── Update ───────────────────────────────────────────────────────────────────

export async function updateItem(
  id: string,
  patch: ItemUpdate,
  force: boolean,
  uploadsDir: string,
): Promise<UpdateResult> {
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(items).where(eq(items.id, id)).for('update');
    if (!current) return { kind: 'not_found' } as const;

    const type = patch.type ?? current.type;
    const status = patch.status ?? current.status;
    if (!force && status === 'active' && (current.status !== 'active' || current.type !== type)) {
      const conflict = await checkActiveLimit(tx, type);
      if (conflict) return conflict;
    }

    const now = new Date();
    const updates: Partial<NewItem> = {};

    if (patch.type !== undefined) updates.type = patch.type;
    if (patch.title !== undefined) updates.title = patch.title;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.currentProgress !== undefined) updates.currentProgress = patch.currentProgress;
    if (patch.priority !== undefined) updates.priority = patch.priority;
    if (patch.timeCommitment !== undefined) updates.timeCommitment = patch.timeCommitment;
    if (patch.mentalLoad !== undefined) updates.mentalLoad = patch.mentalLoad;
    if (patch.coverUrl !== undefined && patch.coverUrl !== current.coverUrl) {
      if (patch.coverUrl?.startsWith('/uploads/')) {
        throw new AppError('INVALID_COVER', 'Local covers must be uploaded for this item', 400);
      }
      updates.coverUrl = patch.coverUrl;
    }
    if (patch.externalId !== undefined) updates.externalId = patch.externalId;
    if (patch.externalSource !== undefined) updates.externalSource = patch.externalSource;
    if (patch.metadata !== undefined) updates.metadata = patch.metadata;
    if (patch.notes !== undefined) updates.notes = patch.notes;
    if (patch.rating !== undefined) updates.rating = patch.rating;

    const progressChanged =
      patch.currentProgress !== undefined && patch.currentProgress !== current.currentProgress;
    if (progressChanged) updates.lastTouchedAt = now;

    if (patch.status === 'active' && current.startedAt === null) updates.startedAt = now;
    if (patch.status === 'completed' && current.completedAt === null) updates.completedAt = now;

    let row = current;
    if (Object.keys(updates).length > 0) {
      const [updated] = await tx.update(items).set(updates).where(eq(items.id, id)).returning();
      if (!updated) return { kind: 'not_found' } as const;
      row = updated;
    }
    if (patch.moodTagIds !== undefined) await setTagsForItem(tx, id, patch.moodTagIds ?? []);
    return {
      kind: 'ok' as const,
      item: await attachTags(row, tx),
      previousCover: updates.coverUrl === undefined ? null : current.coverUrl,
    };
  });
  // Only clean up after the transaction, including the tag links, has committed.
  if (result.kind !== 'ok') return result;
  await removeUnusedCover(uploadsDir, result.previousCover);
  return { kind: 'ok', item: result.item };
}

// Compare the previous value in the write itself so concurrent replacements
// cannot silently orphan the winning upload or delete its file.
function matchesCover(item: ItemRow) {
  return and(eq(items.id, item.id),
    item.coverUrl === null ? isNull(items.coverUrl) : eq(items.coverUrl, item.coverUrl));
}

function coverConflict() {
  return new AppError('COVER_CHANGED', 'The cover changed. Refresh the item and retry.', 409);
}

async function removeUnusedCover(root: string, url: string | null) {
  if (!url || !localCoverUrlSchema.safeParse(url).success) return;
  try {
    // Legacy rows may point to the same file. Never remove a referenced cover.
    const [reference] = await db.select({ id: items.id }).from(items).where(eq(items.coverUrl, url)).limit(1);
    if (!reference) await removeCover(root, url);
  } catch {
    // A failed cleanup must not roll back an already committed edit.
    console.warn('Unable to clean up an unused cover');
  }
}

export async function replaceCover(current: ItemRow, data: Buffer, root: string) {
  const coverUrl = await saveCover(root, data);
  let updated: ItemRow | undefined;
  try {
    [updated] = await db.update(items).set({ coverUrl }).where(matchesCover(current)).returning();
    if (!updated) throw coverConflict();
  } catch (error) {
    await removeUnusedCover(root, coverUrl);
    throw error;
  }
  await removeUnusedCover(root, current.coverUrl);
  return attachTags(updated);
}

export async function deleteItem(id: string, uploadsDir: string): Promise<DeleteResult> {
  const [deleted] = await db.delete(items).where(eq(items.id, id)).returning({ coverUrl: items.coverUrl });
  if (!deleted) return { kind: 'not_found' };
  await removeUnusedCover(uploadsDir, deleted.coverUrl);
  return { kind: 'ok' };
}
