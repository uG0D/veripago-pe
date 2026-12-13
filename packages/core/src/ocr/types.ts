import type { CurrencyCode, RawOcrExtraction } from '../schemas/domain.js';
import type { SupportedReceiptMimeType } from '../hashing/fingerprint.js';

export interface OcrExtractionInput {
  imageBuffer: Buffer;
  mimeType: SupportedReceiptMimeType;
  sha256Hash: string;
  tenantTimezone?: string;
  defaultCurrency?: CurrencyCode;
  correlationId?: string;
}

export interface OcrProviderResponse {
  provider: string;
  model: string;
  escalatedToTier2: boolean;
  latencyMs: number;
  raw: RawOcrExtraction;
}

export interface OcrProviderAdapter {
  readonly providerName: string;
  extract(input: OcrExtractionInput): Promise<OcrProviderResponse>;
}

export const RECEIPT_OCR_SYSTEM_INSTRUCTION = `Eres un motor de extracción forense de comprobantes de pago bancarios y billeteras digitales de Perú (Yape, Plin, BCP, Interbank, BBVA, Scotiabank) y LATAM.

Reglas estrictas:
1. NUNCA inventes ni completes datos que no sean claramente legibles en la imagen. Si un campo no aparece o es borroso, devuelve null y confianza 0.
2. Si la imagen NO es un comprobante de transferencia o pago (ej. foto de producto, meme, chat sin voucher), establece esComprobante=false y legibilidad="ILEGIBLE".
3. Extrae literalmente los textos visibles:
   - montoRaw: monto exacto con símbolo si aparece (ej. "S/ 120.50").
   - monedaRaw: "PEN" si ves "S/" o "Soles" o es Yape/Plin; "USD" si ves "US$" o "Dólares".
   - fechaHoraRaw: fecha y hora tal como aparecen en la captura (ej. "11 dic. 2026 - 02:35 p. m.").
   - entidadOrigenRaw: YAPE, PLIN, BCP, INTERBANK, BBVA, SCOTIABANK u otro.
   - codigoOperacionRaw: número de operación / transacción / referencia bancaria.
   - codigoSeguridadRaw: en Yape, los 3 dígitos del "Código de seguridad" si aparecen visibles; de lo contrario null.
   - nombreEmisorRaw: persona que envía el dinero (si aparece).
   - nombreDestinatarioRaw: persona o comercio que recibe el dinero.
   - referenciaCuentaDestinoRaw: últimos dígitos de cuenta o teléfono del beneficiario si se muestran.
4. Asigna puntajes de confianza realistas (0.00 a 1.00) por cada campo.`;

export const RECEIPT_OCR_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'esComprobante',
    'legibilidad',
    'montoRaw',
    'monedaRaw',
    'fechaHoraRaw',
    'entidadOrigenRaw',
    'codigoOperacionRaw',
    'nombreEmisorRaw',
    'nombreDestinatarioRaw',
    'confianza',
  ],
  properties: {
    esComprobante: { type: 'boolean' },
    legibilidad: { type: 'string', enum: ['ALTA', 'MEDIA', 'BAJA', 'ILEGIBLE'] },
    montoRaw: { type: ['string', 'null'] },
    monedaRaw: { type: ['string', 'null'] },
    fechaHoraRaw: { type: ['string', 'null'] },
    entidadOrigenRaw: { type: ['string', 'null'] },
    entidadDestinoRaw: { type: ['string', 'null'] },
    codigoOperacionRaw: { type: ['string', 'null'] },
    codigoSeguridadRaw: { type: ['string', 'null'] },
    nombreEmisorRaw: { type: ['string', 'null'] },
    nombreDestinatarioRaw: { type: ['string', 'null'] },
    referenciaCuentaDestinoRaw: { type: ['string', 'null'] },
    observaciones: { type: ['string', 'null'] },
    confianza: {
      type: 'object',
      additionalProperties: false,
      required: [
        'monto',
        'moneda',
        'fechaHora',
        'entidadOrigen',
        'codigoOperacion',
        'codigoSeguridad',
        'nombreEmisor',
        'nombreDestinatario',
      ],
      properties: {
        monto: { type: 'number', minimum: 0, maximum: 1 },
        moneda: { type: 'number', minimum: 0, maximum: 1 },
        fechaHora: { type: 'number', minimum: 0, maximum: 1 },
        entidadOrigen: { type: 'number', minimum: 0, maximum: 1 },
        codigoOperacion: { type: 'number', minimum: 0, maximum: 1 },
        codigoSeguridad: { type: 'number', minimum: 0, maximum: 1 },
        nombreEmisor: { type: 'number', minimum: 0, maximum: 1 },
        nombreDestinatario: { type: 'number', minimum: 0, maximum: 1 },
      },
    },
  },
};
