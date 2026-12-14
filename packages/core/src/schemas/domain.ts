import { z } from 'zod';

// =============================================================================
// Enums Canónicos del Dominio (ENT-01 / ENT-02)
// =============================================================================

export const EntityCodeSchema = z.enum([
  'YAPE',
  'PLIN',
  'BCP',
  'INTERBANK',
  'BBVA',
  'SCOTIABANK',
  'OTRO',
]);
export type EntityCode = z.infer<typeof EntityCodeSchema>;

export const CurrencyCodeSchema = z.enum(['PEN', 'USD', 'MXN', 'COP', 'CLP', 'ARS']);
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const EstadoPagoSchema = z.enum([
  'EN_PROCESO',
  'VERIFICADO',
  'PENDIENTE_ACREDITACION',
  'DUPLICADO',
  'SOSPECHOSO',
  'RECHAZADO',
]);
export type EstadoPago = z.infer<typeof EstadoPagoSchema>;

export const EstadoMovimientoSchema = z.enum([
  'CUARENTENA',
  'DISPONIBLE',
  'CONCILIADO',
  'CONCILIADO_MANUAL',
  'IGNORADO',
]);
export type EstadoMovimiento = z.infer<typeof EstadoMovimientoSchema>;

export const EstadoPedidoSchema = z.enum([
  'PENDIENTE_PAGO',
  'PAGO_PARCIAL',
  'PAGADO',
  'EN_REVISION',
  'DESPACHADO',
  'CANCELADO',
]);
export type EstadoPedido = z.infer<typeof EstadoPedidoSchema>;

export const OcrStatusSchema = z.enum([
  'PENDIENTE',
  'EXTRAIDO',
  'LEGIBILIDAD_BAJA',
  'NO_ES_COMPROBANTE',
  'ERROR_EXTRACCION',
]);
export type OcrStatus = z.infer<typeof OcrStatusSchema>;

export const VerificationMethodSchema = z.enum([
  'AUTO_NIVEL_A',
  'AUTO_NIVEL_B',
  'MANUAL_VINCULADO',
  'MANUAL_OVERRIDE',
]);
export type VerificationMethod = z.infer<typeof VerificationMethodSchema>;

export const AlertSeveritySchema = z.enum(['INFO', 'BAJA', 'MEDIA', 'ALTA', 'CRITICA']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertCodeSchema = z.enum([
  'DUP_HASH_EXACTO',
  'DUP_CODIGO_OPERACION',
  'DUP_IMAGEN_SIMILAR',
  'DUP_MOVIMIENTO_YA_USADO',
  'MONTO_ALTERADO_EN_CAPTURA',
  'DESTINATARIO_NO_COINCIDE',
  'MONEDA_DISTINTA',
  'AMBIGUEDAD_MULTIPLE',
  'SIN_ABONO_TRAS_VENTANA',
  'COMPROBANTE_ILEGIBLE',
  'NO_ES_COMPROBANTE',
  'ERROR_EXTRACCION',
  'METADATOS_EDICION',
  'FECHA_ANOMALA',
  'CORREO_NO_CONFIABLE',
  'SOBREPAGO',
]);
export type AlertCode = z.infer<typeof AlertCodeSchema>;

export const AnomalySignalSchema = z.object({
  code: AlertCodeSchema,
  severity: AlertSeveritySchema,
  message: z.string(),
  evidence: z.record(z.unknown()).optional(),
});
export type AnomalySignal = z.infer<typeof AnomalySignalSchema>;

// =============================================================================
// Contrato de Salida OCR / Visión (RF-205 / Tabla 3.2 SRS)
// =============================================================================

export const OcrFieldConfidenceSchema = z.object({
  monto: z.number().min(0).max(1).default(0),
  moneda: z.number().min(0).max(1).default(0),
  fechaHora: z.number().min(0).max(1).default(0),
  entidadOrigen: z.number().min(0).max(1).default(0),
  codigoOperacion: z.number().min(0).max(1).default(0),
  codigoSeguridad: z.number().min(0).max(1).default(0),
  nombreEmisor: z.number().min(0).max(1).default(0),
  nombreDestinatario: z.number().min(0).max(1).default(0),
});
export type OcrFieldConfidence = z.infer<typeof OcrFieldConfidenceSchema>;

export const RawOcrExtractionSchema = z.object({
  esComprobante: z.boolean(),
  legibilidad: z.enum(['ALTA', 'MEDIA', 'BAJA', 'ILEGIBLE']),
  montoRaw: z.string().nullable(),
  monedaRaw: z.string().nullable(),
  fechaHoraRaw: z.string().nullable(),
  entidadOrigenRaw: z.string().nullable(),
  entidadDestinoRaw: z.string().nullable().optional(),
  codigoOperacionRaw: z.string().nullable(),
  codigoSeguridadRaw: z.string().nullable().optional(),
  nombreEmisorRaw: z.string().nullable(),
  nombreDestinatarioRaw: z.string().nullable(),
  referenciaCuentaDestinoRaw: z.string().nullable().optional(),
  confianza: OcrFieldConfidenceSchema,
  observaciones: z.string().nullable().optional(),
});
export type RawOcrExtraction = z.infer<typeof RawOcrExtractionSchema>;

export const NormalizedReceiptDataSchema = z.object({
  ocrStatus: OcrStatusSchema,
  provider: z.string(),
  model: z.string(),
  escalatedToTier2: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  amount: z.string().nullable(), // Decimal exacto "120.50"
  amountCents: z.number().int().nullable(),
  currency: CurrencyCodeSchema.nullable(),
  occurredAtIso: z.string().nullable(),
  entityCode: EntityCodeSchema.nullable(),
  operationCodeNorm: z.string().nullable(),
  securityCode: z.string().nullable(),
  senderNameRaw: z.string().nullable(),
  senderNameNorm: z.string().nullable(),
  recipientNameRaw: z.string().nullable(),
  recipientNameNorm: z.string().nullable(),
  accountMask: z.string().nullable(),
  confidence: OcrFieldConfidenceSchema,
  rawPayload: RawOcrExtractionSchema.nullable(),
  anomalySignals: z.array(AnomalySignalSchema),
});
export type NormalizedReceiptData = z.infer<typeof NormalizedReceiptDataSchema>;

// =============================================================================
// Contrato de Correos Entrantes y Movimientos Reales (Módulo 3)
// =============================================================================

export const InboundEmailProviderSchema = z.enum(['POSTMARK', 'CLOUDFLARE', 'GMAIL_SCRIPT', 'GENERIC']);
export type InboundEmailProvider = z.infer<typeof InboundEmailProviderSchema>;

export const InboundEmailEnvelopeSchema = z.object({
  provider: InboundEmailProviderSchema,
  providerMessageId: z.string().min(1),
  rfcMessageId: z.string().nullable().optional(),
  fromAddress: z.string().email(),
  fromName: z.string().nullable().optional(),
  toAddress: z.string().email(),
  subject: z.string().default(''),
  textBody: z.string().default(''),
  htmlBody: z.string().default(''),
  headers: z.record(z.string()).default({}),
  receivedAtIso: z.string(),
});
export type InboundEmailEnvelope = z.infer<typeof InboundEmailEnvelopeSchema>;

export const EmailAuthVerdictSchema = z.object({
  spf: z.enum(['PASS', 'FAIL', 'SOFTFAIL', 'NEUTRAL', 'NONE', 'UNKNOWN']),
  dkim: z.enum(['PASS', 'FAIL', 'NONE', 'UNKNOWN']),
  dmarc: z.enum(['PASS', 'FAIL', 'NONE', 'UNKNOWN']),
  originalSenderEmail: z.string().nullable(),
  originalSenderDomain: z.string().nullable(),
  matchedEntityCode: EntityCodeSchema.nullable(),
  isForwardingVerification: z.boolean(),
  trusted: z.boolean(),
  reasons: z.array(z.string()),
});
export type EmailAuthVerdict = z.infer<typeof EmailAuthVerdictSchema>;

export const ParsedBankMovementSchema = z.object({
  tenantId: z.string().min(1),
  sourceType: z.enum(['EMAIL', 'CSV_IMPORT']),
  entityCode: EntityCodeSchema,
  direction: z.enum(['CREDIT', 'DEBIT']),
  amount: z.string(), // "120.50"
  amountCents: z.number().int().positive(),
  currency: CurrencyCodeSchema,
  occurredAtIso: z.string(),
  operationCodeNorm: z.string().nullable(),
  securityCode: z.string().nullable(),
  senderNameRaw: z.string().nullable(),
  senderNameNorm: z.string().nullable(),
  accountMask: z.string().nullable(),
  dedupFingerprint: z.string().length(64),
  parserVersion: z.string(),
  rawMetadata: z.record(z.unknown()).default({}),
});
export type ParsedBankMovement = z.infer<typeof ParsedBankMovementSchema>;

// =============================================================================
// Contrato Webhook Externo de Comprobantes (RF-202)
// =============================================================================

export const WebhookReceiptPayloadSchema = z
  .object({
    externalMessageId: z.string().min(1).max(255),
    channel: z.enum(['WHATSAPP', 'INSTAGRAM', 'OTRO']).default('WHATSAPP'),
    chatReference: z.string().max(128).nullable().optional(),
    customerName: z.string().min(1).max(160),
    expectedAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
    currency: CurrencyCodeSchema.default('PEN'),
    orderId: z.string().uuid().nullable().optional(),
    notes: z.string().max(500).nullable().optional(),
    image: z.object({
      mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']).optional(),
      base64: z.string().min(16).optional(),
      url: z.string().url().optional(),
    }),
  })
  .refine((data) => Boolean(data.image.base64 || data.image.url), {
    message: 'image.base64 or image.url is required',
    path: ['image'],
  });
export type WebhookReceiptPayload = z.infer<typeof WebhookReceiptPayloadSchema>;
