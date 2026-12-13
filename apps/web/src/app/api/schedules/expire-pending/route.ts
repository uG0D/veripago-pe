import { getVercelRuntime, runPendingExpirationSweep } from '@conciliador/api';
import { metric } from '@vercel/functions';
import { handleSchedule } from '@vercel/schedules';

export const dynamic = 'force-dynamic';

/**
 * Función privada programada vía Vercel Schedules cada 15 minutos (`America/Lima`)
 * para marcar como `SOSPECHOSO` los comprobantes `PENDIENTE_ACREDITACION` que superaron
 * su ventana de espera sin recibir abono bancario real (RF-406 / RN-09).
 */
export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  try {
    const runtime = await getVercelRuntime();
    const result = await runPendingExpirationSweep({
      repo: runtime.repo,
      reconciliation: runtime.reconciliation,
      log: {
        info: (obj, msg) => console.info(msg ?? '[schedule:expire-pending]', obj),
        error: (obj, msg) => console.error(msg ?? '[schedule:expire-pending]', obj),
      },
    });

    metric('veripago.scheduler.expired_receipts', result.totalExpired, {
      outcome: result.failedTenants > 0 ? 'partial' : 'success',
    });
    console.info('[schedule:expire-pending] completed', {
      executionId: metadata.executionId,
      scheduledAt: metadata.scheduledAt.toISOString(),
      ...result,
    });
  } catch (err) {
    metric('veripago.scheduler.expired_receipts', 0, { outcome: 'error' });
    console.error('[schedule:expire-pending] failed', err);
    throw err;
  } finally {
    metric('veripago.scheduler.duration_ms', Math.round(performance.now() - startedAt));
  }
});
