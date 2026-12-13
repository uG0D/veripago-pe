import type { CurrencyCode } from '../schemas/domain.js';
import type {
  AuditLogEntry,
  BankMovementRecord,
  NotificationRecord,
  OrderRecord,
  PaymentReceiptRecord,
  ReceivingAccountRecord,
  ReconciliationEvaluationRecord,
  TenantReconciliationConfig,
} from './types.js';
import { DEFAULT_TENANT_RECONCILIATION_CONFIG } from './types.js';
import type { ReconciliationStore, ReconciliationTx } from './store.js';

interface TenantBucket {
  baseCurrency: CurrencyCode;
  config: TenantReconciliationConfig;
  receivingAccounts: ReceivingAccountRecord[];
  orders: Map<string, OrderRecord>;
  receipts: Map<string, PaymentReceiptRecord>;
  movements: Map<string, BankMovementRecord>;
  evaluations: ReconciliationEvaluationRecord[];
  auditLogs: AuditLogEntry[];
  notifications: NotificationRecord[];
}

/**
 * Implementación en memoria con mutex por tenant e invariantes anti-doble gasto idénticos a PostgreSQL 16.
 * Permite probar al 100% escenarios de concurrencia, aislamiento multi-tenant, HITL y cierre sin Docker.
 */
export class InMemoryReconciliationStore implements ReconciliationStore {
  private readonly tenants = new Map<string, TenantBucket>();
  private readonly locks = new Map<string, Promise<void>>();

  public seedTenant(
    tenantId: string,
    opts?: { baseCurrency?: CurrencyCode; config?: Partial<TenantReconciliationConfig> },
  ): void {
    this.tenants.set(tenantId, {
      baseCurrency: opts?.baseCurrency ?? 'PEN',
      config: { ...DEFAULT_TENANT_RECONCILIATION_CONFIG, ...opts?.config },
      receivingAccounts: [],
      orders: new Map(),
      receipts: new Map(),
      movements: new Map(),
      evaluations: [],
      auditLogs: [],
      notifications: [],
    });
  }

  public updateTenantConfig(tenantId: string, patch: Partial<TenantReconciliationConfig>): void {
    const bucket = this.requireBucket(tenantId);
    bucket.config = { ...bucket.config, ...patch };
  }

  public addReceivingAccount(account: ReceivingAccountRecord): void {
    this.requireBucket(account.tenantId).receivingAccounts.push(structuredClone(account));
  }

  public addOrder(order: OrderRecord): void {
    this.requireBucket(order.tenantId).orders.set(order.id, structuredClone(order));
  }

  public addMovement(movement: BankMovementRecord): void {
    const bucket = this.requireBucket(movement.tenantId);
    for (const existing of bucket.movements.values()) {
      if (existing.dedupFingerprint === movement.dedupFingerprint) {
        return; // Idempotencia RF-305 (ON CONFLICT DO NOTHING)
      }
    }
    bucket.movements.set(movement.id, structuredClone(movement));
  }

  public addReceipt(receipt: PaymentReceiptRecord): { inserted: boolean; existingId?: string } {
    const bucket = this.requireBucket(receipt.tenantId);
    if (receipt.externalMessageId) {
      for (const existing of bucket.receipts.values()) {
        if (existing.externalMessageId === receipt.externalMessageId) {
          return { inserted: false, existingId: existing.id };
        }
      }
    }
    bucket.receipts.set(receipt.id, structuredClone(receipt));
    return { inserted: true };
  }

  public getSnapshot(tenantId: string): {
    orders: OrderRecord[];
    receipts: PaymentReceiptRecord[];
    movements: BankMovementRecord[];
    evaluations: ReconciliationEvaluationRecord[];
    auditLogs: AuditLogEntry[];
    notifications: NotificationRecord[];
  } {
    const bucket = this.requireBucket(tenantId);
    return {
      orders: Array.from(bucket.orders.values()).map((x) => structuredClone(x)),
      receipts: Array.from(bucket.receipts.values()).map((x) => structuredClone(x)),
      movements: Array.from(bucket.movements.values()).map((x) => structuredClone(x)),
      evaluations: bucket.evaluations.map((x) => structuredClone(x)),
      auditLogs: bucket.auditLogs.map((x) => structuredClone(x)),
      notifications: bucket.notifications.map((x) => structuredClone(x)),
    };
  }

  public async withTenantLock<T>(tenantId: string, fn: (tx: ReconciliationTx) => Promise<T>): Promise<T> {
    const prev = this.locks.get(tenantId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => current);
    this.locks.set(tenantId, chained);

    await prev;
    try {
      const bucket = this.requireBucket(tenantId);
      const tx = this.createTx(bucket);
      return await fn(tx);
    } finally {
      release();
      if (this.locks.get(tenantId) === chained) {
        this.locks.delete(tenantId);
      }
    }
  }

  private requireBucket(tenantId: string): TenantBucket {
    const bucket = this.tenants.get(tenantId);
    if (!bucket) {
      throw new Error(`Tenant not found: ${tenantId}`);
    }
    return bucket;
  }

  private createTx(bucket: TenantBucket): ReconciliationTx {
    return {
      async getTenantConfig() {
        return {
          baseCurrency: bucket.baseCurrency,
          config: structuredClone(bucket.config),
        };
      },
      async listReceivingAccounts() {
        return bucket.receivingAccounts.map((a) => structuredClone(a));
      },
      async getOrderById(orderId: string) {
        const found = bucket.orders.get(orderId);
        return found ? structuredClone(found) : null;
      },
      async updateOrder(order: OrderRecord) {
        bucket.orders.set(order.id, structuredClone(order));
      },
      async listOrdersInPeriod(fromIso: string, toIso: string) {
        const fromMs = new Date(fromIso).getTime();
        const toMs = new Date(toIso).getTime();
        return Array.from(bucket.orders.values())
          .filter((o) => {
            const t = new Date(o.createdAtIso).getTime();
            return t >= fromMs && t <= toMs;
          })
          .map((o) => structuredClone(o));
      },
      async getReceiptById(receiptId: string) {
        const found = bucket.receipts.get(receiptId);
        return found ? structuredClone(found) : null;
      },
      async listReceiptsByOrder(orderId: string) {
        return Array.from(bucket.receipts.values())
          .filter((r) => r.orderId === orderId)
          .map((r) => structuredClone(r));
      },
      async listPriorReceiptsForTenant() {
        return Array.from(bucket.receipts.values()).map((r) => structuredClone(r));
      },
      async listPendingReceiptsFifo() {
        return Array.from(bucket.receipts.values())
          .filter((r) => r.status === 'PENDIENTE_ACREDITACION')
          .sort((a, b) => new Date(a.createdAtIso).getTime() - new Date(b.createdAtIso).getTime())
          .map((r) => structuredClone(r));
      },
      async listExpiredPendingReceipts(nowIso: string) {
        const nowMs = new Date(nowIso).getTime();
        return Array.from(bucket.receipts.values())
          .filter(
            (r) =>
              r.status === 'PENDIENTE_ACREDITACION' &&
              r.expiresAtIso !== null &&
              new Date(r.expiresAtIso).getTime() <= nowMs,
          )
          .map((r) => structuredClone(r));
      },
      async listReceiptsInPeriod(fromIso: string, toIso: string) {
        const fromMs = new Date(fromIso).getTime();
        const toMs = new Date(toIso).getTime();
        return Array.from(bucket.receipts.values())
          .filter((r) => {
            const t = new Date(r.createdAtIso).getTime();
            return t >= fromMs && t <= toMs;
          })
          .map((r) => structuredClone(r));
      },
      async updateReceipt(receipt: PaymentReceiptRecord) {
        // Invariante físico uq_receipt_verified_movement (RN-02 / RF-405)
        if (receipt.status === 'VERIFICADO' && receipt.matchedMovementId) {
          for (const other of bucket.receipts.values()) {
            if (
              other.id !== receipt.id &&
              other.status === 'VERIFICADO' &&
              other.matchedMovementId === receipt.matchedMovementId
            ) {
              throw new Error(
                `UNIQUE_VIOLATION(uq_receipt_verified_movement): movement ${receipt.matchedMovementId} already verified by receipt ${other.id}`,
              );
            }
          }
        }
        bucket.receipts.set(receipt.id, structuredClone(receipt));
      },
      async getMovementByIdForUpdate(movementId: string) {
        const found = bucket.movements.get(movementId);
        return found ? structuredClone(found) : null;
      },
      async listMovementsForTenantForUpdate() {
        return Array.from(bucket.movements.values()).map((m) => structuredClone(m));
      },
      async listMovementsInPeriod(fromIso: string, toIso: string) {
        const fromMs = new Date(fromIso).getTime();
        const toMs = new Date(toIso).getTime();
        return Array.from(bucket.movements.values())
          .filter((m) => {
            const t = new Date(m.occurredAtIso).getTime();
            return t >= fromMs && t <= toMs;
          })
          .map((m) => structuredClone(m));
      },
      async updateMovement(movement: BankMovementRecord) {
        bucket.movements.set(movement.id, structuredClone(movement));
      },
      async getLatestEvaluationForReceipt(receiptId: string) {
        const matching = bucket.evaluations.filter((e) => e.receiptId === receiptId);
        const latest = matching[matching.length - 1];
        return latest ? structuredClone(latest) : null;
      },
      async insertEvaluation(evaluation: ReconciliationEvaluationRecord) {
        bucket.evaluations.push(structuredClone(evaluation));
      },
      async insertAuditLog(entry: AuditLogEntry) {
        bucket.auditLogs.push(structuredClone(entry));
      },
      async insertNotification(notification: NotificationRecord) {
        bucket.notifications.push(structuredClone(notification));
      },
    };
  }
}
