import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool } from './client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadRootEnvIfPresent(): void {
  const rootEnv = join(__dirname, '..', '..', '..', '.env');
  if (!existsSync(rootEnv)) return;
  const content = readFileSync(rootEnv, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function runMigrations(): Promise<void> {
  loadRootEnvIfPresent();
  const connectionString = process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL o DATABASE_ADMIN_URL debe estar configurada en .env para ejecutar migraciones.');
  }

  const pool = createDbPool(connectionString);
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const migrationsDir = join(__dirname, '..', 'migrations');
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql') && !f.startsWith('0000_'))
      .sort();

    for (const file of files) {
      const existing = await pool.query('SELECT 1 FROM _schema_migrations WHERE filename = $1', [file]);
      if (existing.rowCount && existing.rowCount > 0) {
        console.log(`[db:migrate] Skipping already applied ${file}`);
        continue;
      }

      const sqlText = readFileSync(join(migrationsDir, file), 'utf8');
      await pool.query('BEGIN');
      try {
        await pool.query(sqlText);
        await pool.query('INSERT INTO _schema_migrations (filename) VALUES ($1)', [file]);
        await pool.query('COMMIT');
        console.log(`[db:migrate] Applied ${file}`);
      } catch (err) {
        await pool.query('ROLLBACK');
        throw err;
      }
    }
    console.log('[db:migrate] Todas las migraciones aplicadas correctamente.');
  } finally {
    await pool.end();
  }
}

runMigrations().catch((err) => {
  console.error('[db:migrate] Failed:', err);
  process.exit(1);
});
