import type { RawOcrExtraction } from '../schemas/domain.js';
import type { OcrExtractionInput, OcrProviderAdapter, OcrProviderResponse } from './types.js';

export interface MockOcrBehavior {
  tier1: RawOcrExtraction;
  tier2?: RawOcrExtraction;
  simulatedLatencyMs?: number;
  shouldFail?: boolean;
  failureMessage?: string;
}

/**
 * Adaptador determinista de OCR para pruebas unitarias, CI/CD y benchmark local sin costo.
 * Permite registrar respuestas exactas por `sha256Hash` o resolverlas dinámicamente,
 * incluyendo simulación de escalación Tier 1 -> Tier 2 y errores de proveedor (RF-209).
 */
export class MockOcrAdapter implements OcrProviderAdapter {
  public readonly providerName = 'mock-two-tier-ocr';
  private readonly registry = new Map<string, MockOcrBehavior>();

  constructor(private readonly escalationThreshold = 0.85) {}

  public registerBySha256(sha256Hash: string, behavior: MockOcrBehavior): void {
    this.registry.set(sha256Hash, behavior);
  }

  public async extract(input: OcrExtractionInput): Promise<OcrProviderResponse> {
    const startMs = Date.now();
    const behavior = this.registry.get(input.sha256Hash);
    if (!behavior) {
      throw new Error(`No mock OCR fixture registered for sha256=${input.sha256Hash}`);
    }

    if (behavior.simulatedLatencyMs && behavior.simulatedLatencyMs > 0) {
      await new Promise((r) => setTimeout(r, behavior.simulatedLatencyMs));
    }

    if (behavior.shouldFail) {
      throw new Error(behavior.failureMessage ?? 'Simulated upstream OCR 503 Service Unavailable');
    }

    const tier1 = behavior.tier1;
    const needsEscalation =
      tier1.esComprobante &&
      (tier1.legibilidad === 'BAJA' ||
        tier1.confianza.monto < this.escalationThreshold ||
        tier1.confianza.fechaHora < this.escalationThreshold ||
        (!(tier1.entidadOrigenRaw ?? '').toUpperCase().includes('YAPE') &&
          tier1.confianza.codigoOperacion < this.escalationThreshold));

    if (needsEscalation && behavior.tier2) {
      return {
        provider: this.providerName,
        model: 'gemini-4-hydrogen (mock-tier2)',
        escalatedToTier2: true,
        latencyMs: Math.max(1, Date.now() - startMs),
        raw: behavior.tier2,
      };
    }

    return {
      provider: this.providerName,
      model: 'gemini-3.5-flash-lite (mock-tier1)',
      escalatedToTier2: false,
      latencyMs: Math.max(1, Date.now() - startMs),
      raw: tier1,
    };
  }
}
