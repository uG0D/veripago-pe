import { GoogleGenAI } from '@google/genai';
import { RawOcrExtractionSchema, type RawOcrExtraction } from '../schemas/domain.js';
import {
  RECEIPT_OCR_JSON_SCHEMA,
  RECEIPT_OCR_SYSTEM_INSTRUCTION,
  type OcrExtractionInput,
  type OcrProviderAdapter,
  type OcrProviderResponse,
} from './types.js';

export interface GeminiTwoTierConfig {
  apiKey: string;
  tier1Model?: string;
  tier2Model?: string;
  confidenceEscalationThreshold?: number;
  maxRetries?: number;
  timeoutMs?: number;
}

const DEFAULT_TIER1_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_TIER2_MODEL = 'gemini-4-hydrogen';

function shouldEscalateToTier2(raw: RawOcrExtraction, threshold: number): boolean {
  if (!raw.esComprobante) return false;
  if (raw.legibilidad === 'BAJA' || raw.legibilidad === 'ILEGIBLE') return true;
  if (raw.confianza.monto < threshold) return true;
  if (raw.confianza.fechaHora < threshold) return true;
  if (!raw.montoRaw) return true;

  const isYape = (raw.entidadOrigenRaw ?? '').toUpperCase().includes('YAPE');
  // En bancos tradicionales y Plin/BCP/IBK/BBVA el código de operación es clave para Match Nivel A
  if (!isYape && raw.confianza.codigoOperacion < threshold) {
    return true;
  }

  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Adaptador de producción usando `@google/genai` (Interactions API v1) con:
 * - `store: false` obligatorio (cero retención de capturas bancarias PII — RNF-14)
 * - Escalación automática en 2 niveles: `gemini-3.5-flash-lite` -> `gemini-4-hydrogen`
 * - Reintentos con backoff exponencial (RF-209)
 */
export class GeminiTwoTierOcrAdapter implements OcrProviderAdapter {
  public readonly providerName = 'gemini-interactions-two-tier';
  private readonly client: GoogleGenAI;
  private readonly tier1Model: string;
  private readonly tier2Model: string;
  private readonly threshold: number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(config: GeminiTwoTierConfig) {
    if (!config.apiKey || config.apiKey.trim().length === 0) {
      throw new Error('GEMINI_API_KEY is required to initialize GeminiTwoTierOcrAdapter');
    }
    this.client = new GoogleGenAI({ apiKey: config.apiKey });
    this.tier1Model = config.tier1Model ?? process.env.OCR_TIER1_MODEL ?? DEFAULT_TIER1_MODEL;
    this.tier2Model = config.tier2Model ?? process.env.OCR_TIER2_MODEL ?? DEFAULT_TIER2_MODEL;
    this.threshold =
      config.confidenceEscalationThreshold ??
      Number(process.env.OCR_CONFIDENCE_ESCALATION_THRESHOLD ?? '0.85');
    this.maxRetries = config.maxRetries ?? 3;
    this.timeoutMs = config.timeoutMs ?? 15_000;
  }

  public async extract(input: OcrExtractionInput): Promise<OcrProviderResponse> {
    const startMs = Date.now();
    const base64Data = input.imageBuffer.toString('base64');

    const tier1Raw = await this.invokeModelWithRetry(this.tier1Model, base64Data, input.mimeType);

    if (shouldEscalateToTier2(tier1Raw, this.threshold)) {
      const tier2Raw = await this.invokeModelWithRetry(this.tier2Model, base64Data, input.mimeType);
      return {
        provider: this.providerName,
        model: this.tier2Model,
        escalatedToTier2: true,
        latencyMs: Date.now() - startMs,
        raw: tier2Raw,
      };
    }

    return {
      provider: this.providerName,
      model: this.tier1Model,
      escalatedToTier2: false,
      latencyMs: Date.now() - startMs,
      raw: tier1Raw,
    };
  }

  private async invokeModelWithRetry(
    model: string,
    base64Data: string,
    mimeType: OcrExtractionInput['mimeType'],
  ): Promise<RawOcrExtraction> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const contentPart =
          mimeType === 'application/pdf'
            ? ({ type: 'document', data: base64Data, mime_type: 'application/pdf' } as const)
            : ({ type: 'image', data: base64Data, mime_type: mimeType } as const);

        const callPromise = this.client.interactions.create({
          model,
          store: false,
          system_instruction: RECEIPT_OCR_SYSTEM_INSTRUCTION,
          input: [
            {
              type: 'text',
              text: 'Extrae todos los campos estructurados del comprobante de pago adjunto respetando estrictamente el esquema JSON.',
            },
            contentPart,
          ],
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: RECEIPT_OCR_JSON_SCHEMA,
          },
        });

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`OCR timeout after ${this.timeoutMs}ms (${model})`)),
            this.timeoutMs,
          );
          timer.unref?.();
        });

        let interaction;
        try {
          interaction = await Promise.race([callPromise, timeoutPromise]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        const text = interaction.output_text;
        if (!text) {
          throw new Error(`Empty structured output from Gemini model ${model}`);
        }

        const parsedJson: unknown = JSON.parse(text);
        return RawOcrExtractionSchema.parse(parsedJson);
      } catch (err) {
        lastError = err;
        if (attempt < this.maxRetries) {
          const backoffMs = 500 * Math.pow(2, attempt - 1);
          await sleep(backoffMs);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
