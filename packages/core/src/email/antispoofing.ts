import type { EmailAuthVerdict, EntityCode, InboundEmailEnvelope } from '../schemas/domain.js';

/**
 * Lista blanca oficial de dominios bancarios y billeteras de Perú (v1.0 — RN-10).
 */
export const OFFICIAL_PERU_BANK_DOMAINS: Record<EntityCode, readonly string[]> = {
  YAPE: ['yape.pe', 'notificaciones.yape.pe'],
  PLIN: ['plin.pe', 'notificaciones.plin.pe'],
  BCP: ['bcp.com.pe', 'notificacionesbcp.com.pe', 'viabcp.com', 'notificaciones.bcp.com.pe'],
  INTERBANK: ['interbank.com.pe', 'notificaciones.interbank.pe', 'interbank.pe'],
  BBVA: ['bbva.pe', 'bbva.com', 'bbva.com.pe', 'notificaciones.bbva.pe'],
  SCOTIABANK: ['scotiabank.com.pe', 'notificaciones.scotiabank.com.pe'],
  OTRO: [],
};

const FORWARDING_VERIFICATION_SENDERS = [
  'forwarding-noreply@google.com',
  'account-security-noreply@accountprotection.microsoft.com',
  'no-reply@microsoft.com',
];

const TRUSTED_FORWARDER_DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'google.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'office365.com',
  'protection.outlook.com',
];

function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

function extractEmailAddress(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const angleMatch = raw.match(/<([^>\s]+@[^>\s]+)>/);
  if (angleMatch?.[1]) return angleMatch[1].trim().toLowerCase();
  const plainMatch = raw.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return plainMatch?.[1] ? plainMatch[1].trim().toLowerCase() : null;
}

function extractDomain(email: string | null): string | null {
  if (!email) return null;
  const atIdx = email.lastIndexOf('@');
  if (atIdx === -1) return null;
  return email.slice(atIdx + 1).toLowerCase().trim();
}

function domainMatchesList(domain: string, list: readonly string[]): boolean {
  return list.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

export function matchBankEntityByDomain(domain: string | null): EntityCode | null {
  if (!domain) return null;
  for (const [entity, domains] of Object.entries(OFFICIAL_PERU_BANK_DOMAINS) as Array<
    [EntityCode, readonly string[]]
  >) {
    if (domains.length > 0 && domainMatchesList(domain, domains)) {
      return entity;
    }
  }
  return null;
}

function parseAuthResultToken(authHeader: string, mechanism: 'spf' | 'dkim' | 'dmarc'): string {
  const regex = new RegExp(`\\b${mechanism}=(pass|fail|softfail|neutral|none|permerror|temperror)\\b`, 'i');
  const match = authHeader.match(regex);
  return match?.[1]?.toUpperCase() ?? 'UNKNOWN';
}

/**
 * Extrae el remitente original cuando el comercio usa reenvío automático de Gmail/Outlook.
 * Solo considera bloque citado del cuerpo si el sobre pasó SPF/DKIM desde un forwarder confiable.
 */
function resolveOriginalSender(
  envelope: InboundEmailEnvelope,
  lowerHeaders: Record<string, string>,
  outerAuthPassed: boolean,
): string | null {
  const directFrom = extractEmailAddress(envelope.fromAddress);
  const directDomain = extractDomain(directFrom);

  // 1. Si el correo ya viene directamente con From del banco o verificación de reenvío
  if (
    directFrom &&
    (FORWARDING_VERIFICATION_SENDERS.includes(directFrom) || matchBankEntityByDomain(directDomain) !== null)
  ) {
    return directFrom;
  }

  // 2. Cabeceras estándar de reenvío (X-Original-Sender / X-Forwarded-From / Resent-From)
  const headerCandidates = [
    lowerHeaders['x-original-from'],
    lowerHeaders['x-original-sender'],
    lowerHeaders['x-forwarded-from'],
    lowerHeaders['reply-to'],
  ];
  for (const cand of headerCandidates) {
    const email = extractEmailAddress(cand);
    const domain = extractDomain(email);
    if (email && (matchBankEntityByDomain(domain) !== null || FORWARDING_VERIFICATION_SENDERS.includes(email))) {
      return email;
    }
  }

  // 3. Reenvío manual/automático desde Gmail/Outlook donde From es el correo del comercio
  // y el remitente original está en el encabezado de reenvío del cuerpo (solo si el sobre está autenticado)
  if (outerAuthPassed && directDomain && domainMatchesList(directDomain, TRUSTED_FORWARDER_DOMAINS)) {
    const forwardedMatch = envelope.textBody.match(
      /(?:From|De):\s*[^\n<]*<([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})>/i,
    );
    if (forwardedMatch?.[1]) {
      return forwardedMatch[1].trim().toLowerCase();
    }
  }

  return directFrom;
}

/**
 * Evalúa autenticidad y política antispoofing de correos bancarios entrantes (RF-302 / RN-10).
 */
export function evaluateEmailAntispoofing(envelope: InboundEmailEnvelope): EmailAuthVerdict {
  const lowerHeaders = normalizeHeaders(envelope.headers);
  const authHeader =
    lowerHeaders['authentication-results'] ??
    lowerHeaders['arc-authentication-results'] ??
    '';

  const spfRaw = parseAuthResultToken(authHeader, 'spf');
  const dkimRaw = parseAuthResultToken(authHeader, 'dkim');
  const dmarcRaw = parseAuthResultToken(authHeader, 'dmarc');

  const spf = (['PASS', 'FAIL', 'SOFTFAIL', 'NEUTRAL', 'NONE'].includes(spfRaw)
    ? spfRaw
    : 'UNKNOWN') as EmailAuthVerdict['spf'];
  const dkim = (['PASS', 'FAIL', 'NONE'].includes(dkimRaw) ? dkimRaw : 'UNKNOWN') as EmailAuthVerdict['dkim'];
  const dmarc = (['PASS', 'FAIL', 'NONE'].includes(dmarcRaw)
    ? dmarcRaw
    : 'UNKNOWN') as EmailAuthVerdict['dmarc'];

  const reasons: string[] = [];
  const authPassed = (spf === 'PASS' || dkim === 'PASS') && dkim !== 'FAIL' && dmarc !== 'FAIL';

  if (dkim === 'FAIL') reasons.push('Firma DKIM fallida (posible suplantación o alteración).');
  if (dmarc === 'FAIL') reasons.push('Validación DMARC fallida.');
  if (spf === 'FAIL' || spf === 'SOFTFAIL') reasons.push(`Validación SPF fallida (${spf}).`);
  if (spf !== 'PASS' && dkim !== 'PASS') {
    reasons.push('Ni SPF ni DKIM reportan PASS en Authentication-Results.');
  }

  const originalSenderEmail = resolveOriginalSender(envelope, lowerHeaders, authPassed);
  const originalSenderDomain = extractDomain(originalSenderEmail);
  const isForwardingVerification = Boolean(
    originalSenderEmail && FORWARDING_VERIFICATION_SENDERS.includes(originalSenderEmail),
  );
  const matchedEntityCode = matchBankEntityByDomain(originalSenderDomain);

  if (!isForwardingVerification && !matchedEntityCode) {
    reasons.push(
      `Dominio remitente "${originalSenderDomain ?? 'desconocido'}" no figura en la lista blanca oficial de bancos/billeteras de Perú.`,
    );
  }

  const trusted = authPassed && (matchedEntityCode !== null || isForwardingVerification);

  return {
    spf,
    dkim,
    dmarc,
    originalSenderEmail,
    originalSenderDomain,
    matchedEntityCode,
    isForwardingVerification,
    trusted,
    reasons,
  };
}
