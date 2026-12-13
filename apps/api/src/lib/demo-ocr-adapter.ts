import sharp from 'sharp';
import type {
  OcrExtractionInput,
  OcrProviderAdapter,
  OcrProviderResponse,
  RawOcrExtraction,
} from '@conciliador/core';

/**
 * Adaptador OCR de respaldo cuando GEMINI_API_KEY no está configurada aún.
 * Permite registrar pistas en memoria (para pruebas y demo interactiva) o,
 * si llega una captura nueva sin API key, devuelve LEGIBILIDAD_BAJA indicando
 * que puede completarse manualmente o activarse GEMINI_API_KEY en .env.
 */
export class FallbackLocalOcrAdapter implements OcrProviderAdapter {
  public readonly providerName = 'fallback-local-ocr';
  private readonly hintsBySha256 = new Map<string, RawOcrExtraction>();

  public registerHint(sha256: string, extraction: RawOcrExtraction): void {
    this.hintsBySha256.set(sha256, extraction);
  }

  public async extract(input: OcrExtractionInput): Promise<OcrProviderResponse> {
    const startMs = Date.now();
    const hinted = this.hintsBySha256.get(input.sha256Hash);
    if (hinted) {
      return {
        provider: this.providerName,
        model: 'local-structured-hint',
        escalatedToTier2: false,
        latencyMs: Math.max(1, Date.now() - startMs),
        raw: hinted,
      };
    }

    return {
      provider: this.providerName,
      model: 'local-manual-fallback (sin GEMINI_API_KEY)',
      escalatedToTier2: false,
      latencyMs: Math.max(1, Date.now() - startMs),
      raw: {
        esComprobante: true,
        legibilidad: 'BAJA',
        montoRaw: null,
        monedaRaw: input.defaultCurrency ?? 'PEN',
        fechaHoraRaw: new Date().toISOString(),
        entidadOrigenRaw: null,
        codigoOperacionRaw: null,
        codigoSeguridadRaw: null,
        nombreEmisorRaw: null,
        nombreDestinatarioRaw: null,
        observaciones:
          'GEMINI_API_KEY no configurada en .env. Corrija los campos manualmente en el visor o configure GEMINI_API_KEY para extracción automática.',
        confianza: {
          monto: 0,
          moneda: 0.5,
          fechaHora: 0.5,
          entidadOrigen: 0,
          codigoOperacion: 0,
          codigoSeguridad: 0,
          nombreEmisor: 0,
          nombreDestinatario: 0,
        },
      },
    };
  }
}

/**
 * Genera comprobantes visuales PNG realistas de bancos peruanos para escenarios de prueba/demo.
 */
export async function renderDemoReceiptImage(opts: {
  entity: string;
  accent: string;
  bg: string;
  amountText: string;
  recipient: string;
  sender: string;
  opCode: string;
  dateText: string;
  securityCode?: string;
}): Promise<Buffer> {
  const svg = `
    <svg width="420" height="680" xmlns="http://www.w3.org/2000/svg">
      <rect width="420" height="680" fill="${opts.bg}"/>
      <rect x="20" y="24" width="380" height="96" rx="16" fill="${opts.accent}"/>
      <text x="210" y="82" font-size="30" font-weight="bold" font-family="Arial, sans-serif" fill="#ffffff" text-anchor="middle">${opts.entity}</text>
      <rect x="20" y="140" width="380" height="510" rx="16" fill="#ffffff"/>
      <text x="210" y="195" font-size="16" font-family="Arial, sans-serif" fill="#64748b" text-anchor="middle">Constancia de Operación</text>
      <text x="210" y="265" font-size="44" font-weight="bold" font-family="Arial, sans-serif" fill="#0f172a" text-anchor="middle">${opts.amountText}</text>
      <line x1="48" y1="300" x2="372" y2="300" stroke="#e2e8f0" stroke-width="2"/>
      <text x="48" y="345" font-size="14" font-family="Arial, sans-serif" fill="#64748b">Destinatario</text>
      <text x="48" y="370" font-size="18" font-weight="bold" font-family="Arial, sans-serif" fill="#0f172a">${opts.recipient}</text>
      <text x="48" y="415" font-size="14" font-family="Arial, sans-serif" fill="#64748b">Enviado por</text>
      <text x="48" y="440" font-size="17" font-family="Arial, sans-serif" fill="#334155">${opts.sender}</text>
      <text x="48" y="485" font-size="14" font-family="Arial, sans-serif" fill="#64748b">N° de Operación</text>
      <text x="48" y="510" font-size="18" font-weight="bold" font-family="Arial, sans-serif" fill="#0f172a">${opts.opCode}</text>
      <text x="48" y="555" font-size="14" font-family="Arial, sans-serif" fill="#64748b">Fecha y Hora</text>
      <text x="48" y="580" font-size="16" font-family="Arial, sans-serif" fill="#334155">${opts.dateText}</text>
      ${
        opts.securityCode
          ? `<rect x="240" y="480" width="132" height="44" rx="10" fill="${opts.bg}"/><text x="306" y="508" font-size="16" font-weight="bold" font-family="Arial, sans-serif" fill="${opts.accent}" text-anchor="middle">Cód: ${opts.securityCode}</text>`
          : ''
      }
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
