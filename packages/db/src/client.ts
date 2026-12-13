import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

function shouldUseSsl(connectionString: string): boolean {
  if (/sslmode=disable/i.test(connectionString)) return false;
  if (/sslmode=require|sslmode=verify|neon\.tech|supabase\.co|supabase\.com/i.test(connectionString)) {
    return true;
  }
  const isLocal = /@(?:localhost|127\.0\.0\.1|postgres)(?::\d+)?\//i.test(connectionString);
  return !isLocal;
}

export function createDbPool(connectionString: string): Pool {
  const isServerless = process.env.VERCEL === '1';
  const defaultMax = isServerless ? 5 : 15;
  const max = Number(process.env.DB_POOL_MAX ?? String(defaultMax));
  return new Pool({
    connectionString,
    max: Number.isFinite(max) && max > 0 ? max : defaultMax,
    idleTimeoutMillis: isServerless ? 15_000 : 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
  });
}

export function createDb(pool: Pool): Database {
  return drizzle(pool, { schema });
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ejecuta una transacción PostgreSQL aplicando obligatoriamente
 * `set_config('app.current_tenant_id', tenantId, true)` para que las políticas
 * Row-Level Security (RLS) aíslen estrictamente el tenant durante la transacción.
 */
export async function withTenantTx<T>(
  db: Database,
  tenantId: string,
  fn: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  if (!UUID_REGEX.test(tenantId)) {
    throw new Error('Invalid tenantId UUID format');
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
}

/**
 * Transacción restringida únicamente a flujos de autenticación (login / register / session lookup)
 * cuando todavía no se ha resuelto el tenant_id.
 */
export async function withAuthLookupTx<T>(
  db: Database,
  fn: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.auth_lookup', 'on', true)`);
    return fn(tx);
  });
}
