import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool } from './client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadRootEnv(): void {
  const rootEnv = join(__dirname, '..', '..', '..', '.env');
  if (!existsSync(rootEnv)) return;
  for (const line of readFileSync(rootEnv, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) process.env[key] = val;
  }
}

async function main(): Promise<void> {
  loadRootEnv();
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL no configurada en .env');
  }
  const pool = createDbPool(url);
  try {
    const res = await pool.query(`
      SELECT
        current_database() AS database,
        current_user AS db_user,
        (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public') AS public_tables,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = true) AS rls_tables
    `);
    console.log('[db:check] OK:', res.rows[0]);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[db:check] FAILED:', err.message);
  process.exit(1);
});
