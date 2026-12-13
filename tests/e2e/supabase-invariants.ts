import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createDbPool } from '../../packages/db/src/client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadRootEnv(): void {
  const rootEnv = join(__dirname, '..', '..', '.env');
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

function assert(cond: unknown, message: string): void {
  if (!cond) {
    throw new Error(`INVARIANT FAILED: ${message}`);
  }
}

/**
 * Suite de verificación en vivo sobre Supabase PostgreSQL 17 dentro de una transacción
 * revertida (BEGIN ... ROLLBACK) para validar invariantes físicos con cero residuos:
 *   1. Políticas RLS activas y forzadas en las 13 tablas públicas
 *   2. Trigger append-only `trg_audit_logs_immutable` bloqueando UPDATE y DELETE
 *   3. Índice único parcial anti-doble gasto `uq_receipt_verified_movement` (23505)
 *   4. Búsqueda perceptual pHash nativa SQL `bit_count(perceptual_hash # ...)`
 */
async function main(): Promise<void> {
  loadRootEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL requerida en .env');

  const pool = createDbPool(url);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Verificar 13 tablas con RLS + FORCE RLS
    const rlsRes = await client.query(`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE c.relrowsecurity AND c.relforcerowsecurity)::int AS forced
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
    `);
    const { total, forced } = rlsRes.rows[0] as { total: number; forced: number };
    assert(total >= 13 && forced === total, `Expected all ${total} tables to have FORCE RLS, got ${forced}`);
    console.log(`[supabase-e2e] 1/4 OK: ${forced}/${total} tablas con ENABLE + FORCE ROW LEVEL SECURITY.`);

    // Sembrar tenant, pedido y movimiento efímeros dentro de la transacción
    const tenantId = randomUUID();
    const orderId = randomUUID();
    const movementId = randomUUID();
    const rec1Id = randomUUID();
    const rec2Id = randomUUID();

    await client.query(`SELECT set_config('app.auth_lookup', 'on', true)`);
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);

    await client.query(
      `INSERT INTO tenants (id, name, inbound_email_slug) VALUES ($1, 'Test Tx Tenant', $2)`,
      [tenantId, `tx_${tenantId.slice(0, 12)}`],
    );
    await client.query(
      `INSERT INTO orders (id, tenant_id, order_code, customer_name, channel, expected_amount)
       VALUES ($1, $2, 'PED-TX01', 'Cliente Tx', 'WHATSAPP', 150.00)`,
      [orderId, tenantId],
    );
    await client.query(
      `INSERT INTO bank_movements (id, tenant_id, source_type, dedup_fingerprint, entity_code, operation_code_norm, amount, currency, occurred_at, status)
       VALUES ($1, $2, 'EMAIL', $3, 'BCP', 'OPTX999', 150.00, 'PEN', now(), 'DISPONIBLE')`,
      [movementId, tenantId, 'f'.repeat(64)],
    );

    // 2. Probar inmutabilidad append-only de audit_logs (UPDATE y DELETE deben fallar)
    const auditIns = await client.query(
      `INSERT INTO audit_logs (tenant_id, actor_role, action, entity_type, entity_id, correlation_id)
       VALUES ($1, 'SISTEMA', 'E2E_INVARIANT_TEST', 'ORDER', $2, 'corr-e2e') RETURNING id`,
      [tenantId, orderId],
    );
    const auditId = auditIns.rows[0].id;

    await client.query('SAVEPOINT sp_audit_update');
    let updateBlocked = false;
    try {
      await client.query(`UPDATE audit_logs SET action = 'TAMPERED' WHERE id = $1`, [auditId]);
    } catch (err) {
      updateBlocked = String(err).includes('append-only');
      await client.query('ROLLBACK TO SAVEPOINT sp_audit_update');
    }
    assert(updateBlocked, 'UPDATE on audit_logs should be blocked by trg_audit_logs_immutable');

    await client.query('SAVEPOINT sp_audit_delete');
    let deleteBlocked = false;
    try {
      await client.query(`DELETE FROM audit_logs WHERE id = $1`, [auditId]);
    } catch (err) {
      deleteBlocked = String(err).includes('append-only');
      await client.query('ROLLBACK TO SAVEPOINT sp_audit_delete');
    }
    assert(deleteBlocked, 'DELETE on audit_logs should be blocked by trg_audit_logs_immutable');
    console.log('[supabase-e2e] 2/4 OK: audit_logs bloquea UPDATE y DELETE físicamente.');

    // 3. Probar índice único parcial anti-doble gasto (uq_receipt_verified_movement)
    const phashA = '10101010'.repeat(8);
    const phashClose = '10101010'.repeat(7) + '10101011'; // distancia Hamming = 1
    await client.query(
      `INSERT INTO payment_receipts (id, tenant_id, order_id, source_channel, storage_key, mime_type, file_size_bytes, sha256_hash, perceptual_hash, status, matched_movement_id)
       VALUES ($1, $2, $3, 'WEB_UPLOAD', 'k1', 'image/png', 100, $4, $5::bit(64), 'VERIFICADO', $6)`,
      [rec1Id, tenantId, orderId, '1'.repeat(64), phashA, movementId],
    );

    await client.query('SAVEPOINT sp_double_spend');
    let doubleSpendBlocked = false;
    try {
      await client.query(
        `INSERT INTO payment_receipts (id, tenant_id, order_id, source_channel, storage_key, mime_type, file_size_bytes, sha256_hash, perceptual_hash, status, matched_movement_id)
         VALUES ($1, $2, $3, 'WEB_UPLOAD', 'k2', 'image/png', 100, $4, $5::bit(64), 'VERIFICADO', $6)`,
        [rec2Id, tenantId, orderId, '2'.repeat(64), phashClose, movementId],
      );
    } catch (err: unknown) {
      const pgErr = err as { code?: string; constraint?: string };
      doubleSpendBlocked = pgErr.code === '23505' && pgErr.constraint === 'uq_receipt_verified_movement';
      await client.query('ROLLBACK TO SAVEPOINT sp_double_spend');
    }
    assert(doubleSpendBlocked, 'Second VERIFICADO receipt on same matched_movement_id must raise 23505');
    console.log('[supabase-e2e] 3/4 OK: uq_receipt_verified_movement impide doble gasto físicamente (23505).');

    // 4. Probar consulta nativa pHash BIT(64) con bit_count en PostgreSQL 17
    const phashRes = await client.query(
      `SELECT id, bit_count(perceptual_hash # $1::bit(64))::int AS dist
       FROM payment_receipts
       WHERE tenant_id = $2::uuid AND bit_count(perceptual_hash # $1::bit(64)) <= 5`,
      [phashClose, tenantId],
    );
    assert(phashRes.rows.length === 1 && phashRes.rows[0].dist === 1, 'Expected Hamming distance = 1');
    console.log('[supabase-e2e] 4/4 OK: Búsqueda pHash BIT(64) nativa devuelve Hamming = 1.');

    await client.query('ROLLBACK');
    console.log('[supabase-e2e] TODOS LOS INVARIANTES VERIFICADOS EN VIVO SOBRE SUPABASE (0 residuos).');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[supabase-e2e] ERROR:', err);
  process.exit(1);
});
