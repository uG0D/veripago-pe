import {
  type AnomalySignal,
  type CurrencyCode,
  type NormalizedReceiptData,
  type OcrStatus,
} from '../schemas/domain.js';
import {
  fingerprintReceiptBuffer,
  type ReceiptFingerprintResult,
} from '../hashing/fingerprint.js';
import { normalizeCurrency, parseNormalizedMoney } from '../normalizers/money.js';
import {
  normalizeAccountMask,
  normalizeEntityCode,
  normalizeOperationCode,
  normalizePersonName,
  normalizeSecurityCode,
} from '../normalizers/text.js';
import { evaluateDateAnomaly, parsePeruDateTimeToIso } from '../normalizers/date.js';
import type { OcrProviderAdapter } from './types.js';

export interface IngestReceiptOptions {
  imageBuffer: Buffer;
  defaultCurrency?: CurrencyCode;
  tenantUtcOffsetHours?: number;
  correlationId?: string;
  referenceNow?: Date;
}

export interface IngestedReceiptResult {
  fingerprint: ReceiptFingerprintResult;
  extraction: NormalizedReceiptData;
  totalIngestionLatencyMs: number;
}

/**
 * Servicio de Ingesta y Extracción de Comprobantes (Módulo 2 — RF-201 a RF-209).
 * Ejecuta validación física (magic bytes, tamaño), cálculo de SHA-256 + pHash,
 * detección de metadatos de edición, extracción OCR (2 niveles) y normalización determinista.
 */
export class ReceiptIngestionService {
  constructor(private readonly ocrAdapter: OcrProviderAdapter) {}

  public async ingest(options: IngestReceiptOptions): Promise<IngestedReceiptResult> {
    const startMs = Date.now();
    const defaultCurrency = options.defaultCurrency ?? 'PEN';
    const utcOffsetHours = options.tenantUtcOffsetHours ?? -5;
    const referenceNow = options.referenceNow ?? new Date();

    // 1. Validación física, SHA-256, pHash y señales de metadatos (RF-201, RF-204, RF-207)
    const fingerprint = await fingerprintReceiptBuffer(options.imageBuffer);
    const anomalySignals: AnomalySignal[] = [...fingerprint.metadataAnomalies];

    // 2. Extracción estructurada vía adaptador OCR con rescate de errores (RF-205, RF-209)
    try {
      const response = await this.ocrAdapter.extract({
        imageBuffer: options.imageBuffer,
        mimeType: fingerprint.mimeType,
        sha256Hash: fingerprint.sha256Hash,
        defaultCurrency,
        correlationId: options.correlationId,
      });

      const raw = response.raw;

      // Caso A: No es comprobante de pago
      if (!raw.esComprobante) {
        anomalySignals.push({
          code: 'NO_ES_COMPROBANTE',
          severity: 'BAJA',
          message: raw.observaciones ?? 'La imagen subida no corresponde a un comprobante de pago.',
        });

        return {
          fingerprint,
          totalIngestionLatencyMs: Date.now() - startMs,
          extraction: {
            ocrStatus: 'NO_ES_COMPROBANTE',
            provider: response.provider,
            model: response.model,
            escalatedToTier2: response.escalatedToTier2,
            latencyMs: response.latencyMs,
            amount: null,
            amountCents: null,
            currency: null,
            occurredAtIso: null,
            entityCode: null,
            operationCodeNorm: null,
            securityCode: null,
            senderNameRaw: null,
            senderNameNorm: null,
            recipientNameRaw: null,
            recipientNameNorm: null,
            accountMask: null,
            confidence: raw.confianza,
            rawPayload: raw,
            anomalySignals,
          },
        };
      }

      // 3. Normalización determinista de campos extraídos (RF-206)
      const entityCode = normalizeEntityCode(raw.entidadOrigenRaw);
      const parsedMoney = parseNormalizedMoney(raw.montoRaw);
      const inferredWalletCurrency: CurrencyCode | null =
        entityCode === 'YAPE' || entityCode === 'PLIN' ? 'PEN' : defaultCurrency;
      const currency =
        normalizeCurrency(raw.monedaRaw, parsedMoney?.detectedCurrency ?? inferredWalletCurrency);
      const occurredAtIso = parsePeruDateTimeToIso(raw.fechaHoraRaw, utcOffsetHours);
      const operationCodeNorm = normalizeOperationCode(raw.codigoOperacionRaw);
      const securityCode = normalizeSecurityCode(raw.codigoSeguridadRaw);
      const senderNameNorm = normalizePersonName(raw.nombreEmisorRaw);
      const recipientNameNorm = normalizePersonName(raw.nombreDestinatarioRaw);
      const accountMask = normalizeAccountMask(raw.referenciaCuentaDestinoRaw);

      // Validar fecha anómala (RF-207)
      const dateAnomaly = evaluateDateAnomaly(occurredAtIso, referenceNow);
      if (dateAnomaly.isAnomalous && dateAnomaly.reason) {
        anomalySignals.push({
          code: 'FECHA_ANOMALA',
          severity: 'MEDIA',
          message: dateAnomaly.reason,
          evidence: { occurredAtIso, fechaHoraRaw: raw.fechaHoraRaw },
        });
      }

      // Validar monto <= 0 o ilegible
      const validPositiveAmount = parsedMoney && !parsedMoney.isNegative && parsedMoney.amountCents > 0;
      const hasMinimumCriticalFields = Boolean(validPositiveAmount && entityCode && occurredAtIso);

      let ocrStatus: OcrStatus = 'EXTRAIDO';
      if (
        raw.legibilidad === 'ILEGIBLE' ||
        !hasMinimumCriticalFields ||
        raw.confianza.monto < 0.65
      ) {
        ocrStatus = 'LEGIBILIDAD_BAJA';
        anomalySignals.push({
          code: 'COMPROBANTE_ILEGIBLE',
          severity: 'MEDIA',
          message:
            'No se pudieron leer con confianza suficiente los campos críticos del comprobante (monto, entidad o fecha).',
          evidence: {
            legibilidad: raw.legibilidad,
            confianzaMonto: raw.confianza.monto,
            hasAmount: Boolean(validPositiveAmount),
            hasEntity: Boolean(entityCode),
            hasDate: Boolean(occurredAtIso),
          },
        });
      }

      return {
        fingerprint,
        totalIngestionLatencyMs: Date.now() - startMs,
        extraction: {
          ocrStatus,
          provider: response.provider,
          model: response.model,
          escalatedToTier2: response.escalatedToTier2,
          latencyMs: response.latencyMs,
          amount: validPositiveAmount ? parsedMoney.amount : null,
          amountCents: validPositiveAmount ? parsedMoney.amountCents : null,
          currency,
          occurredAtIso,
          entityCode,
          operationCodeNorm,
          securityCode,
          senderNameRaw: raw.nombreEmisorRaw,
          senderNameNorm,
          recipientNameRaw: raw.nombreDestinatarioRaw,
          recipientNameNorm,
          accountMask,
          confidence: raw.confianza,
          rawPayload: raw,
          anomalySignals,
        },
      };
    } catch (err) {
      // RF-209: Fallo de proveedor OCR no rompe el pipeline ni deja pagos colgados en EN_PROCESO
      anomalySignals.push({
        code: 'ERROR_EXTRACCION',
        severity: 'ALTA',
        message: `Error en el proveedor OCR tras reintentos: ${err instanceof Error ? err.message : String(err)}`,
      });

      return {
        fingerprint,
        totalIngestionLatencyMs: Date.now() - startMs,
        extraction: {
          ocrStatus: 'ERROR_EXTRACCION',
          provider: this.ocrAdapter.providerName,
          model: 'unavailable',
          escalatedToTier2: false,
          latencyMs: Date.now() - startMs,
          amount: null,
          amountCents: null,
          currency: null,
          occurredAtIso: null,
          entityCode: null,
          operationCodeNorm: null,
          securityCode: null,
          senderNameRaw: null,
          senderNameNorm: null,
          recipientNameRaw: null,
          recipientNameNorm: null,
          accountMask: null,
          confidence: {
            monto: 0,
            moneda: 0,
            fechaHora: 0,
            entidadOrigen: 0,
            codigoOperacion: 0,
            codigoSeguridad: 0,
            nombreEmisor: 0,
            nombreDestinatario: 0,
          },
          rawPayload: null,
          anomalySignals,
        },
      };
    }
  }
}
