import ExcelJS from 'exceljs';
import {
  formatCentsToDecimal,
  type BankMovementRecord,
  type CashCloseSummary,
  type OrderRecord,
  type PaymentReceiptRecord,
} from '@conciliador/core';

export interface CashCloseExportPayload {
  tenantName: string;
  summary: CashCloseSummary;
  orders: OrderRecord[];
  receipts: PaymentReceiptRecord[];
  movements: BankMovementRecord[];
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n;]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Exporta el cierre de caja diario a CSV UTF-8 con BOM para apertura directa en Excel (RF-508).
 */
export function buildCashCloseCsv(data: CashCloseExportPayload): Buffer {
  const orderById = new Map(data.orders.map((o) => [o.id, o]));
  const movById = new Map(data.movements.map((m) => [m.id, m]));

  const lines: string[] = [
    [
      'Pedido',
      'Cliente',
      'Canal',
      'EstadoPedido',
      'MontoEsperado',
      'MontoVerificadoPedido',
      'ComprobanteID',
      'EstadoPago',
      'MetodoVerificacion',
      'Entidad',
      'MontoComprobante',
      'CodigoOperacion',
      'MovimientoBancarioID',
      'MontoBancoReal',
      'MotivoResolucion',
      'FechaComprobante',
    ].join(','),
  ];

  for (const r of data.receipts) {
    const order = orderById.get(r.orderId);
    const mov = r.matchedMovementId ? movById.get(r.matchedMovementId) : undefined;
    lines.push(
      [
        order?.orderCode ?? r.orderId,
        order?.customerName ?? '',
        order?.channel ?? '',
        order?.status ?? '',
        order ? formatCentsToDecimal(order.expectedAmountCents) : '',
        order ? formatCentsToDecimal(order.verifiedAmountCents) : '',
        r.id,
        r.status,
        r.verificationMethod ?? '',
        r.extractedEntity ?? '',
        r.extractedAmountCents !== null ? formatCentsToDecimal(r.extractedAmountCents) : '',
        r.extractedOpCodeNorm ?? '',
        mov?.id ?? '',
        mov ? formatCentsToDecimal(mov.amountCents) : '',
        r.resolutionReason ?? '',
        r.createdAtIso,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
}

/**
 * Exporta el cierre de caja a Excel (.xlsx) con 3 pestañas formales según RF-508:
 * 1. Resumen
 * 2. Detalle_Pagos_Pedidos
 * 3. Alertas_y_Movimientos_Huerfanos
 */
export async function buildCashCloseXlsx(data: CashCloseExportPayload): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Conciliador Antifraude Perú';
  wb.created = new Date();

  const headerStyle: Partial<ExcelJS.Style> = {
    font: { bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } },
  };

  // =========================================================================
  // Pestaña 1: Resumen
  // =========================================================================
  const wsSummary = wb.addWorksheet('Resumen');
  wsSummary.columns = [
    { header: 'Concepto', key: 'concept', width: 42 },
    { header: `Monto (${data.summary.currency})`, key: 'amount', width: 20 },
    { header: 'Detalle', key: 'detail', width: 44 },
  ];
  wsSummary.getRow(1).eachCell((cell) => {
    cell.style = headerStyle;
  });

  wsSummary.addRow({
    concept: 'Comercio',
    amount: data.tenantName,
    detail: `Periodo: ${data.summary.period.fromIso.slice(0, 10)} a ${data.summary.period.toIso.slice(0, 10)}`,
  });
  wsSummary.addRow({
    concept: '1. Ingresos Verificados Automáticamente',
    amount: Number(data.summary.totals.autoVerifiedAmount),
    detail: 'Cruce 1:1 automático Nivel A / Nivel B',
  });
  wsSummary.addRow({
    concept: '2. Ingresos Aprobados Manualmente (Con Movimiento)',
    amount: Number(data.summary.totals.manualLinkedAmount),
    detail: 'Vinculados vía HITL a abono bancario real',
  });
  wsSummary.addRow({
    concept: '3. Ingresos Override Manual (Sin Movimiento)',
    amount: Number(data.summary.totals.manualOverrideWithoutMovementAmount),
    detail: 'Aprobados excepcionalmente por ADMIN',
  });
  wsSummary.addRow({
    concept: '4. Pagos Pendientes de Acreditación',
    amount: Number(data.summary.totals.pendingAccreditationAmount),
    detail: 'Esperando abono real en ventana diferida',
  });
  wsSummary.addRow({
    concept: '5. Abonos Bancarios Huérfanos (DISPONIBLE)',
    amount: Number(data.summary.totals.orphanBankMovementsAmount),
    detail: 'Dinero acreditado sin pedido vinculado aún',
  });
  wsSummary.addRow({
    concept: 'Total Abonos Reales Acreditados en Banco',
    amount: Number(data.summary.totals.totalRealBankCreditsAmount),
    detail: data.summary.reconciliationCheck.balanced
      ? 'CUADRADO (1 + 2 + 5 = Total Banco)'
      : `DESCUADRE: ${formatCentsToDecimal(data.summary.reconciliationCheck.differenceCents)}`,
  });
  wsSummary.addRow({
    concept: 'Fraude Bloqueado / Protegido',
    amount: Number(data.summary.totals.blockedFraudAmount),
    detail: `${data.summary.totals.blockedFraudCount} comprobante(s) fraudulentos o duplicados bloqueados`,
  });

  wsSummary.addRow({});
  wsSummary.addRow({ concept: 'Desglose por Entidad Financiera', amount: 'Verificado', detail: 'Huérfanos' });
  for (const row of data.summary.byEntity) {
    wsSummary.addRow({
      concept: row.entityCode,
      amount: `${row.verifiedAmount} (${row.verifiedCount} ops)`,
      detail: `${row.orphanAmount} (${row.orphanCount} sin pedido)`,
    });
  }

  // =========================================================================
  // Pestaña 2: Detalle_Pagos_Pedidos
  // =========================================================================
  const wsDetail = wb.addWorksheet('Detalle_Pagos_Pedidos');
  wsDetail.columns = [
    { header: 'Pedido', key: 'orderCode', width: 14 },
    { header: 'Cliente', key: 'customer', width: 24 },
    { header: 'Canal', key: 'channel', width: 14 },
    { header: 'Estado Pedido', key: 'orderStatus', width: 18 },
    { header: 'Estado Pago', key: 'receiptStatus', width: 22 },
    { header: 'Método', key: 'method', width: 18 },
    { header: 'Entidad', key: 'entity', width: 14 },
    { header: 'Monto Captura', key: 'receiptAmount', width: 16 },
    { header: 'Monto Banco', key: 'bankAmount', width: 16 },
    { header: 'Código Operación', key: 'opCode', width: 18 },
    { header: 'Fecha', key: 'createdAt', width: 24 },
  ];
  wsDetail.getRow(1).eachCell((cell) => {
    cell.style = headerStyle;
  });

  const orderById = new Map(data.orders.map((o) => [o.id, o]));
  const movById = new Map(data.movements.map((m) => [m.id, m]));

  for (const r of data.receipts) {
    const order = orderById.get(r.orderId);
    const mov = r.matchedMovementId ? movById.get(r.matchedMovementId) : undefined;
    wsDetail.addRow({
      orderCode: order?.orderCode ?? r.orderId,
      customer: order?.customerName ?? '',
      channel: order?.channel ?? '',
      orderStatus: order?.status ?? '',
      receiptStatus: r.status,
      method: r.verificationMethod ?? '-',
      entity: r.extractedEntity ?? '-',
      receiptAmount: r.extractedAmountCents !== null ? Number(formatCentsToDecimal(r.extractedAmountCents)) : null,
      bankAmount: mov ? Number(formatCentsToDecimal(mov.amountCents)) : null,
      opCode: r.extractedOpCodeNorm ?? '-',
      createdAt: r.createdAtIso,
    });
  }

  // =========================================================================
  // Pestaña 3: Alertas_y_Movimientos_Huerfanos
  // =========================================================================
  const wsAlerts = wb.addWorksheet('Alertas_y_Movimientos_Huerfanos');
  wsAlerts.columns = [
    { header: 'Tipo', key: 'kind', width: 22 },
    { header: 'Referencia', key: 'ref', width: 20 },
    { header: 'Entidad', key: 'entity', width: 14 },
    { header: 'Monto', key: 'amount', width: 16 },
    { header: 'Estado / Motivo', key: 'status', width: 28 },
    { header: 'Detalle', key: 'detail', width: 40 },
    { header: 'Fecha', key: 'date', width: 24 },
  ];
  wsAlerts.getRow(1).eachCell((cell) => {
    cell.style = headerStyle;
  });

  for (const r of data.receipts) {
    if (r.status === 'DUPLICADO' || r.status === 'SOSPECHOSO' || r.status === 'RECHAZADO') {
      const order = orderById.get(r.orderId);
      wsAlerts.addRow({
        kind: 'ALERTA_COMPROBANTE',
        ref: order?.orderCode ?? r.id,
        entity: r.extractedEntity ?? '-',
        amount: r.extractedAmountCents !== null ? Number(formatCentsToDecimal(r.extractedAmountCents)) : null,
        status: `${r.status}${r.resolutionReason ? ` (${r.resolutionReason})` : ''}`,
        detail: r.resolutionNote ?? `Op: ${r.extractedOpCodeNorm ?? 'N/A'}`,
        date: r.createdAtIso,
      });
    }
  }

  for (const m of data.movements) {
    if (m.status === 'DISPONIBLE' || m.status === 'CUARENTENA') {
      wsAlerts.addRow({
        kind: m.status === 'CUARENTENA' ? 'CORREO_CUARENTENA' : 'ABONO_HUERFANO',
        ref: m.operationCodeNorm ?? m.id.slice(0, 8),
        entity: m.entityCode,
        amount: Number(formatCentsToDecimal(m.amountCents)),
        status: m.status,
        detail: `Emisor: ${m.senderNameRaw ?? 'Desconocido'}`,
        date: m.occurredAtIso,
      });
    }
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}
