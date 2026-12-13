import type { FastifyInstance } from 'fastify';
import { ReconciliationService } from '@conciliador/core';
import { createDb, createDbPool } from '@conciliador/db';
import { buildApp } from './app.js';
import { loadApiConfig, type ApiConfig } from './lib/env.js';
import { TenantEventBus } from './lib/sse.js';
import { LocalPrivateReceiptStorage, SupabasePrivateReceiptStorage, type ReceiptStorage } from './lib/storage.js';
import type { AppRepository } from './repositories/app-repository.js';
import { MemoryAppRepository } from './repositories/memory-app-repository.js';
import { PostgresAppRepository } from './repositories/postgres-app-repository.js';

export interface VercelApiRuntime {
  app: FastifyInstance;
  baseUrl: string;
  config: ApiConfig;
  repo: AppRepository;
  storage: ReceiptStorage;
  eventBus: TenantEventBus;
  reconciliation: ReconciliationService;
}

const globalCache = globalThis as unknown as {
  __veripagoApiRuntimePromise?: Promise<VercelApiRuntime>;
  __veripagoSigtermBound?: boolean;
};

async function initRuntime(): Promise<VercelApiRuntime> {
  const config = loadApiConfig();

  let pool: ReturnType<typeof createDbPool> | null = null;
  let repo: AppRepository;
  if (config.databaseUrl) {
    pool = createDbPool(config.databaseUrl);
    const db = createDb(pool);
    repo = new PostgresAppRepository(db);
  } else {
    repo = new MemoryAppRepository();
    console.warn('[api/vercel] DATABASE_URL no está configurada; usando repositorio en memoria.');
  }

  let storage: ReceiptStorage;
  if (config.supabaseUrl && config.supabaseServiceRoleKey) {
    storage = new SupabasePrivateReceiptStorage({
      supabaseUrl: config.supabaseUrl,
      serviceRoleKey: config.supabaseServiceRoleKey,
      bucket: config.supabaseStorageBucket,
    });
  } else {
    // En Vercel el filesystem del bundle es solo lectura; usar /tmp como respaldo efímero
    const fallbackDir = process.env.VERCEL === '1' ? '/tmp/veripago-receipts' : config.receiptsDir;
    if (process.env.VERCEL === '1') {
      console.warn(
        '[api/vercel] AVISO: SUPABASE_SECRET_KEY no configurada. Usando /tmp efímero para comprobantes.',
      );
    }
    storage = new LocalPrivateReceiptStorage(fallbackDir);
  }

  const eventBus = new TenantEventBus();
  const reconciliation = new ReconciliationService(repo.reconciliationStore);
  const app = await buildApp({
    config,
    repo,
    storage,
    eventBus,
    disableScheduler: true,
  });
  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });

  if (!globalCache.__veripagoSigtermBound) {
    globalCache.__veripagoSigtermBound = true;
    const activePool = pool;
    process.on('SIGTERM', () => {
      void app.close().catch(() => {});
      if (activePool) {
        void activePool.end().catch(() => {});
      }
    });
  }

  return { app, baseUrl, config, repo, storage, eventBus, reconciliation };
}

/**
 * Obtiene o inicializa el runtime Fastify singleton para Vercel Functions (Fluid Compute).
 * Reutiliza el pool PostgreSQL y la instancia Fastify entre invocaciones concurrentes.
 */
export function getVercelRuntime(): Promise<VercelApiRuntime> {
  if (!globalCache.__veripagoApiRuntimePromise) {
    globalCache.__veripagoApiRuntimePromise = initRuntime().catch((err) => {
      delete globalCache.__veripagoApiRuntimePromise;
      throw err;
    });
  }
  return globalCache.__veripagoApiRuntimePromise;
}
