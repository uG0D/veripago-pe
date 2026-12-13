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

/**
 * Contexto transaccional scoped estrictamente al `tenantId` (RLS en PostgreSQL).
 */
export interface ReconciliationTx {
  getTenantConfig(): Promise<{
    baseCurrency: CurrencyCode;
    config: TenantReconciliationConfig;
  }>;
  listReceivingAccounts(): Promise<ReceivingAccountRecord[]>;
  getOrderById(orderId: string): Promise<OrderRecord | null>;
  updateOrder(order: OrderRecord): Promise<void>;
  listOrdersInPeriod(fromIso: string, toIso: string): Promise<OrderRecord[]>;

  getReceiptById(receiptId: string): Promise<PaymentReceiptRecord | null>;
  listReceiptsByOrder(orderId: string): Promise<PaymentReceiptRecord[]>;
  listPriorReceiptsForTenant(): Promise<PaymentReceiptRecord[]>;
  listPendingReceiptsFifo(): Promise<PaymentReceiptRecord[]>;
  listExpiredPendingReceipts(nowIso: string): Promise<PaymentReceiptRecord[]>;
  listReceiptsInPeriod(fromIso: string, toIso: string): Promise<PaymentReceiptRecord[]>;
  updateReceipt(receipt: PaymentReceiptRecord): Promise<void>;

  getMovementByIdForUpdate(movementId: string): Promise<BankMovementRecord | null>;
  listMovementsForTenantForUpdate(): Promise<BankMovementRecord[]>;
  listMovementsInPeriod(fromIso: string, toIso: string): Promise<BankMovementRecord[]>;
  updateMovement(movement: BankMovementRecord): Promise<void>;

  getLatestEvaluationForReceipt(receiptId: string): Promise<ReconciliationEvaluationRecord | null>;
  insertEvaluation(evaluation: ReconciliationEvaluationRecord): Promise<void>;
  insertAuditLog(entry: AuditLogEntry): Promise<void>;
  insertNotification(notification: NotificationRecord): Promise<void>;
}

/**
 * Puerto de persistencia con aislamiento por tenant y bloqueo transaccional anti-doble gasto.
 */
export interface ReconciliationStore {
  withTenantLock<T>(tenantId: string, fn: (tx: ReconciliationTx) => Promise<T>): Promise<T>;
}
