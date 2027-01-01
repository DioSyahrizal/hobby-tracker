#!/usr/bin/env bash
# Executed over SSH after approval. No migrations or seed writes here.
set -euo pipefail
cd -- "$1"
release=$2
[[ "$release" =~ ^[0-9a-f]{40}$ ]] || exit 1
[[ "$(git branch --show-current)" == main ]] || exit 1
git diff --quiet
git diff --cached --quiet
GIT_TERMINAL_PROMPT=0 git fetch --no-tags origin refs/heads/main
[[ "$(git rev-parse FETCH_HEAD)" == "$release" ]] || exit 1
git merge-base --is-ancestor HEAD "$release"
printf 'Prior checkout: %s\n' "$(git rev-parse HEAD)"

# Validate the candidate with the existing installation before touching live files.
for tool in node corepack pm2 curl; do
  command -v "$tool" >/dev/null || exit 1
done
[[ -r apps/api/.env ]] || exit 1
[[ "$(node --version)" == "v$(git show "$release:.nvmrc")" ]] || exit 1

# Only the readiness probe and PM2 application load the app environment.
# The operator separately verifies backups and legacy tag counts before approval.
candidate_journal=$(git show "$release:apps/api/drizzle/meta/_journal.json")
node --env-file=apps/api/.env --input-type=module - "$candidate_journal" <<'JS'
import { createRequire } from 'node:module';
const { Client } = createRequire(process.cwd() + '/apps/api/package.json')('pg');
const { entries } = JSON.parse(process.argv[2]);
if (!process.env.DATABASE_URL) throw Error('Database configuration missing');
const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
try {
  await client.connect();
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '5s'");
  const journal = await client.query('SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at');
  if (journal.rowCount !== entries.length ||
      entries.some((entry, index) => Number(journal.rows[index].created_at) !== entry.when)) {
    throw Error('Migration journal mismatch');
  }
  await client.query('SELECT mood_tags FROM public.items LIMIT 0');
  await client.query('SELECT t.name FROM public.item_mood_tags l JOIN public.mood_tags t ON t.id = l.tag_id LIMIT 0');
  const constraint = await client.query(`
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.mood_tags'::regclass
      AND conname = 'mood_tags_name_not_blank' AND contype = 'c' AND convalidated
  `);
  if (constraint.rowCount !== 1) throw Error('Missing tag constraint');
  const settings = await client.query('SELECT id FROM public.settings WHERE id = 1');
  if (settings.rowCount !== 1) throw Error('Seed missing');
  await client.query('ROLLBACK');
} catch {
  console.error('Database readiness check failed. Verify schema, journal and seed before release.');
  process.exitCode = 1;
} finally {
  await client.end();
}
JS

git merge --ff-only "$release"
[[ "$(git rev-parse HEAD)" == "$release" ]] || exit 1
export TURBO_TELEMETRY_DISABLED=1
corepack pnpm install --frozen-lockfile --strict-peer-dependencies
corepack pnpm build

mkdir -p logs
pm2 startOrReload ecosystem.config.cjs --only hobby-track --env production --update-env
for _ in {1..15}; do
  if curl --fail --silent --max-time 3 http://127.0.0.1:3002/api/health |
      node -e 'const body = require("node:fs").readFileSync(0, "utf8");
        try { process.exitCode = JSON.parse(body).status === "ok" ? 0 : 1 } catch { process.exitCode = 1 }'; then
    printf 'Health check passed for %s\n' "$release"
    exit 0
  fi
  sleep 2
done
echo 'Health check failed. Keep traffic paused and follow SECURITY.md.' >&2
exit 1
