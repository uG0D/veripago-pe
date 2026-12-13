import type { ReconciliationService } from '@conciliador/core';
import type { AppRepository } from '../repositories/app-repository.js';

export interface SchedulerHandle {
  stop(): void;
}

export interface SweepResult {
  tenantsChecked: number;
  totalExpired: number;
  failedTenants: number;
}

/**
 * Ejecuta un barrido idempotente sobre todos los tenants para expirar comprobantes
 * `PENDIENTE_ACREDITACION` vencidos (RF-406 / RN-09). Reutilizable tanto desde el
 * planificador local (`setInterval`) como desde Vercel Schedules (`handleSchedule`).
 */
export async function runPendingExpirationSweep(params: {
  repo: AppRepository;
  reconciliation: ReconciliationService;
  log?: { info: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void };
}): Promise<SweepResult> {
  const tenantIds = await params.repo.listAllTenantIds();
  let totalExpired = 0;
  let failedTenants = 0;

  for (const tenantId of tenantIds) {
    try {
      const res = await params.reconciliation.expirePendingReceipts(tenantId);
      totalExpired += res.expiredCount;
    } catch (err) {
      failedTenants++;
      params.log?.error({ err, tenantId }, '[scheduler] Error expiring pending receipts for tenant');
    }
  }

  if (totalExpired > 0) {
    params.log?.info({ totalExpired, tenantsChecked: tenantIds.length }, '[scheduler] Expired overdue pending receipts');
  }

  return {
    tenantsChecked: tenantIds.length,
    totalExpired,
    failedTenants,
  };
}

/**
 * Planificador ligero en proceso para expirar pagos `PENDIENTE_ACREDITACION` vencidos
 * cada 5 minutos (RF-406 / RN-09) sin requerir infraestructura Redis paga en free tier.
 */
export function startPendingExpirationScheduler(params: {
  repo: AppRepository;
  reconciliation: ReconciliationService;
  intervalMs?: number;
  log: { info: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void };
}): SchedulerHandle {
  const intervalMs = params.intervalMs ?? 5 * 60 * 1000;
  let running = false;

  async function sweep(): Promise<void> {
    if (running) return;
    running = true;
    try {
      await runPendingExpirationSweep({
        repo: params.repo,
        reconciliation: params.reconciliation,
        log: params.log,
      });
    } catch (err) {
      params.log.error({ err }, '[scheduler] Sweep failed');
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => {
    void sweep();
  }, intervalMs);
  timer.unref();

  return {
    stop() {
      clearInterval(timer);
    },
  };
}
