import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const itemTypeEnum = pgEnum('item_type', ['game', 'anime', 'book', 'gunpla']);
export const itemStatusEnum = pgEnum('item_status', [
  'wishlist',
  'active',
  'paused',
  'completed',
  'dropped',
]);
export const timeCommitmentEnum = pgEnum('time_commitment', [
  'short',
  'medium',
  'long',
  'very_long',
]);
export const mentalLoadEnum = pgEnum('mental_load', ['light', 'medium', 'heavy']);

export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: itemTypeEnum('type').notNull(),
    title: text('title').notNull(),
    status: itemStatusEnum('status').notNull().default('wishlist'),
    currentProgress: text('current_progress'),
    priority: integer('priority').notNull().default(3),
    timeCommitment: timeCommitmentEnum('time_commitment'),
    mentalLoad: mentalLoadEnum('mental_load'),
    // Pre-cutover snapshot only. Live tags are read and written through itemMoodTags.
    legacyMoodTags: text('mood_tags').array(),
    coverUrl: text('cover_url'),
    externalId: text('external_id'),
    externalSource: text('external_source'),
    metadata: jsonb('metadata'),
    notes: text('notes'),
    rating: integer('rating'),
    lastTouchedAt: timestamp('last_touched_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('items_type_status_idx').on(t.type, t.status),
    index('items_last_touched_idx').on(t.lastTouchedAt),
    index('items_priority_idx').on(t.priority.desc()),
  ],
);

// ── Mood tags ─────────────────────────────────────────────────────────────────

export const moodTags = pgTable(
  'mood_tags',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    // Match the same whitespace set as JS trim() and the legacy backfill.
    check('mood_tags_name_not_blank', sql`btrim(${t.name}, U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF') <> ''`),
  ],
);

export const itemMoodTags = pgTable(
  'item_mood_tags',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => moodTags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.tagId] })],
);

// ── Settings ──────────────────────────────────────────────────────────────────

export const settings = pgTable('settings', {
  id: integer('id').primaryKey().default(1),
  activeLimitGame: integer('active_limit_game').notNull().default(3),
  activeLimitAnime: integer('active_limit_anime').notNull().default(3),
  activeLimitBook: integer('active_limit_book').notNull().default(2),
  activeLimitGunpla: integer('active_limit_gunpla').notNull().default(5),
  theme: text('theme').notNull().default('system'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .default(sql`now()`)
    .$onUpdate(() => new Date()),
});

// ── Inferred types ────────────────────────────────────────────────────────────

export type Item = typeof items.$inferSelect;
export type NewItem = typeof items.$inferInsert;
export type MoodTagRow = typeof moodTags.$inferSelect;
export type Settings = typeof settings.$inferSelect;
