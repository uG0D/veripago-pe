import type {
  EmailAuthVerdict,
  EntityCode,
  InboundEmailEnvelope,
  ParsedBankMovement,
} from '../../schemas/domain.js';

export interface BankEmailParser {
  readonly id: string;
  readonly version: string;
  readonly entityCode: EntityCode;
  canParse(envelope: InboundEmailEnvelope, authVerdict: EmailAuthVerdict): boolean;
  parse(envelope: InboundEmailEnvelope, tenantId: string): ParsedBankMovement | null;
}

/**
 * Elimina etiquetas HTML y decodifica entidades frecuentes para facilitar extracción robusta
 * cuando el banco solo envía cuerpo HTML o formato mixto.
 */
export function extractPlainTextFromEmail(envelope: InboundEmailEnvelope): string {
  const source = envelope.textBody.trim().length > 20 ? envelope.textBody : envelope.htmlBody;
  return source
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
