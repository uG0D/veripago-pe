import { createDb, createDbPool } from '@conciliador/db';
import { loadApiConfig } from './lib/env.js';
import { LocalPrivateReceiptStorage, SupabasePrivateReceiptStorage } from './lib/storage.js';
import { PostgresAppRepository } from './repositories/postgres-app-repository.js';
import { MemoryAppRepository } from './repositories/memory-app-repository.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const config = loadApiConfig();

  let pool: ReturnType<typeof createDbPool> | null = null;
  let repo;
  if (config.databaseUrl) {
    pool = createDbPool(config.databaseUrl);
    const db = createDb(pool);
    repo = new PostgresAppRepository(db);
    console.log('[api] Conectado a PostgreSQL (Neon / Supabase / Local) con RLS activo.');
  } else {
    repo = new MemoryAppRepository();
    console.warn(
      '[api] AVISO: DATABASE_URL no está configurada en .env. Iniciando con repositorio en memoria temporal.',
    );
  }

  const storage =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? new SupabasePrivateReceiptStorage({
          supabaseUrl: config.supabaseUrl,
          serviceRoleKey: config.supabaseServiceRoleKey,
          bucket: config.supabaseStorageBucket,
        })
      : new LocalPrivateReceiptStorage(config.receiptsDir);
  console.log(`[api] Storage de comprobantes activo: ${storage.driverName}`);
  const app = await buildApp({ config, repo, storage });

  const shutdown = async (signal: string) => {
    console.log(`[api] Recibida señal ${signal}, cerrando servidor limpiamente...`);
    await app.close();
    if (pool) await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: config.host });
  console.log(`[api] Conciliador Antifraude API escuchando en http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error('[api] Error fatal al iniciar:', err);
  process.exit(1);
});
