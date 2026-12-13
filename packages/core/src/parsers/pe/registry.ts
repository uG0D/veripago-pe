import type {
  EmailAuthVerdict,
  EntityCode,
  InboundEmailEnvelope,
  ParsedBankMovement,
} from '../../schemas/domain.js';
import { evaluateEmailAntispoofing } from '../../email/antispoofing.js';
import {
  parseForwardingVerificationEmail,
  type ForwardingVerificationData,
} from './forwarding-verifier.js';
import type { BankEmailParser } from './types.js';
import { YapePeruEmailParser } from './yape.js';
import { PlinPeruEmailParser } from './plin.js';
import { BcpPeruEmailParser } from './bcp.js';
import { InterbankPeruEmailParser } from './interbank.js';
import { BbvaPeruEmailParser } from './bbva.js';

export type EmailIngestionParseStatus =
  | 'PARSED'
  | 'DEBIT_IGNORED'
  | 'QUARANTINED'
  | 'PENDING_PARSE'
  | 'FORWARDING_VERIFICATION';

export interface EmailIngestionResult {
  parseStatus: EmailIngestionParseStatus;
  authVerdict: EmailAuthVerdict;
  parserVersion: string | null;
  movement: ParsedBankMovement | null;
  forwardingVerification: ForwardingVerificationData | null;
  quarantineReason: string | null;
  parseError: string | null;
}

export interface ParserHealthStats {
  entityCode: EntityCode;
  total: number;
  failures: number;
  failureRate: number;
  degraded: boolean; // true si supera 5% en ventana (RF-308)
}

/**
 * Servicio de Ingesta y Parseo de Correos Bancarios (Módulo 3 — RF-301 a RF-308).
 * Orquesta antispoofing (RN-10), verificación de reenvío (RF-107), registro modular de
 * parsers Perú (Yape, Plin, BCP, Interbank, BBVA), filtrado de débitos (RF-304) y
 * monitoreo de salud de parsers (RF-308).
 */
export class EmailIngestionService {
  private readonly parsers: BankEmailParser[];
  private readonly healthCounters = new Map<EntityCode, { total: number; failures: number }>();

  constructor(customParsers?: BankEmailParser[]) {
    // Orden importa: Yape y Plin primero porque pueden llegar desde dominios BCP/Interbank/BBVA
    this.parsers = customParsers ?? [
      new YapePeruEmailParser(),
      new PlinPeruEmailParser(),
      new BcpPeruEmailParser(),
      new InterbankPeruEmailParser(),
      new BbvaPeruEmailParser(),
    ];
  }

  public ingest(envelope: InboundEmailEnvelope, tenantId: string): EmailIngestionResult {
    const authVerdict = evaluateEmailAntispoofing(envelope);

    // 1. Verificación de reenvío automático Gmail/Outlook (RF-107)
    if (authVerdict.isForwardingVerification && authVerdict.trusted) {
      const forwardingVerification = parseForwardingVerificationEmail(envelope);
      return {
        parseStatus: 'FORWARDING_VERIFICATION',
        authVerdict,
        parserVersion: 'forwarding_verifier_v1',
        movement: null,
        forwardingVerification,
        quarantineReason: null,
        parseError: null,
      };
    }

    // 2. Bloqueo Antispoofing (RN-10): falla SPF/DKIM o dominio no oficial -> CUARENTENA
    if (!authVerdict.trusted) {
      return {
        parseStatus: 'QUARANTINED',
        authVerdict,
        parserVersion: null,
        movement: null,
        forwardingVerification: null,
        quarantineReason: authVerdict.reasons.join(' '),
        parseError: null,
      };
    }

    // 3. Seleccionar parser versionado para la entidad financiera
    const matchedParser = this.parsers.find((p) => p.canParse(envelope, authVerdict));
    const trackedEntity: EntityCode = matchedParser?.entityCode ?? authVerdict.matchedEntityCode ?? 'OTRO';

    if (!matchedParser) {
      this.recordHealth(trackedEntity, true);
      return {
        parseStatus: 'PENDING_PARSE',
        authVerdict,
        parserVersion: null,
        movement: null,
        forwardingVerification: null,
        quarantineReason: null,
        parseError: `No existe parser registrado para entidad ${trackedEntity}.`,
      };
    }

    const parsed = matchedParser.parse(envelope, tenantId);
    if (!parsed) {
      this.recordHealth(trackedEntity, true);
      return {
        parseStatus: 'PENDING_PARSE',
        authVerdict,
        parserVersion: matchedParser.version,
        movement: null,
        forwardingVerification: null,
        quarantineReason: null,
        parseError: `La plantilla del correo no coincide con ${matchedParser.version} (posible cambio de formato bancario).`,
      };
    }

    this.recordHealth(trackedEntity, false);

    // 4. Filtrar egresos/débitos (RF-304): solo abonos acreditados pasan a DISPONIBLE
    if (parsed.direction === 'DEBIT') {
      return {
        parseStatus: 'DEBIT_IGNORED',
        authVerdict,
        parserVersion: matchedParser.version,
        movement: null,
        forwardingVerification: null,
        quarantineReason: null,
        parseError: null,
      };
    }

    return {
      parseStatus: 'PARSED',
      authVerdict,
      parserVersion: matchedParser.version,
      movement: parsed,
      forwardingVerification: null,
      quarantineReason: null,
      parseError: null,
    };
  }

  public getParserHealthReport(degradationThreshold = 0.05): ParserHealthStats[] {
    const stats: ParserHealthStats[] = [];
    for (const [entityCode, counts] of this.healthCounters.entries()) {
      const failureRate = counts.total > 0 ? counts.failures / counts.total : 0;
      stats.push({
        entityCode,
        total: counts.total,
        failures: counts.failures,
        failureRate: Number(failureRate.toFixed(4)),
        degraded: counts.total >= 5 && failureRate > degradationThreshold,
      });
    }
    return stats;
  }

  private recordHealth(entityCode: EntityCode, failed: boolean): void {
    const current = this.healthCounters.get(entityCode) ?? { total: 0, failures: 0 };
    current.total += 1;
    if (failed) current.failures += 1;
    this.healthCounters.set(entityCode, current);
  }
}
