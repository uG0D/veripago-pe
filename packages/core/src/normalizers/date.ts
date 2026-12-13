const SPANISH_MONTHS: Record<string, number> = {
  ene: 1,
  enero: 1,
  feb: 2,
  febrero: 2,
  mar: 3,
  marzo: 3,
  abr: 4,
  abril: 4,
  may: 5,
  mayo: 5,
  jun: 6,
  junio: 6,
  jul: 7,
  julio: 7,
  ago: 8,
  agosto: 8,
  sep: 9,
  sept: 9,
  set: 9,
  septiembre: 9,
  setiembre: 9,
  oct: 10,
  octubre: 10,
  nov: 11,
  noviembre: 11,
  dic: 12,
  diciembre: 12,
};

/**
 * Construye fecha ISO-8601 UTC a partir de componentes en zona horaria fija (default Perú UTC-5).
 */
function buildIsoFromLocalParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  utcOffsetHours = -5,
): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  const utcMs = Date.UTC(year, month - 1, day, hour - utcOffsetHours, minute, second);
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function applyAmPm(hour: number, meridiem?: string): number {
  if (!meridiem) return hour;
  const m = meridiem.toLowerCase().replace(/[^ap]/g, '');
  if (m === 'p' && hour < 12) return hour + 12;
  if (m === 'a' && hour === 12) return 0;
  return hour;
}

/**
 * Parsea fechas/horas de comprobantes y correos bancarios peruanos a ISO-8601 UTC.
 * Soporta:
 * - ISO-8601 ("2026-12-11T14:35:00-05:00" o "2026-12-11T19:35:00Z")
 * - "11/12/2026 14:35:10" | "11-12-2026 02:35 p. m."
 * - "11 dic. 2026 - 02:35 p. m." | "11 de diciembre de 2026, 14:35" (formato Yape/Plin/BCP)
 * - "2026-12-11 14:35:00"
 */
export function parsePeruDateTimeToIso(
  raw: string | null | undefined,
  utcOffsetHours = -5,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. ISO-8601 con offset explícito o Z
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  // 2. YYYY-MM-DD HH:mm(:ss) (sin offset -> se asume zona horaria del comercio)
  const isoLocalMatch = trimmed.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?)?$/i,
  );
  if (isoLocalMatch) {
    const year = Number(isoLocalMatch[1]);
    const month = Number(isoLocalMatch[2]);
    const day = Number(isoLocalMatch[3]);
    const hour = applyAmPm(Number(isoLocalMatch[4] ?? 0), isoLocalMatch[7]);
    const minute = Number(isoLocalMatch[5] ?? 0);
    const second = Number(isoLocalMatch[6] ?? 0);
    return buildIsoFromLocalParts(year, month, day, hour, minute, second, utcOffsetHours);
  }

  // 3. DD/MM/YYYY o DD-MM-YYYY con hora opcional y AM/PM
  const dmyMatch = trimmed.match(
    /(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s*(?:a\s+las|-|,)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?)?/i,
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    const hour = applyAmPm(Number(dmyMatch[4] ?? 0), dmyMatch[7]);
    const minute = Number(dmyMatch[5] ?? 0);
    const second = Number(dmyMatch[6] ?? 0);
    return buildIsoFromLocalParts(year, month, day, hour, minute, second, utcOffsetHours);
  }

  // 4. Formato textual español: "11 dic. 2026 - 02:35 p. m." o "11 de diciembre de 2026 14:35"
  const normalized = trimmed
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const textDateMatch = normalized.match(
    /(\d{1,2})\s+(?:de\s+)?([a-z]{3,10})\.?\s*(?:de\s+|del\s+)?(\d{4})(?:\s*(?:-|,|a\s+las)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?)?/i,
  );
  if (textDateMatch) {
    const day = Number(textDateMatch[1]);
    const monthKey = (textDateMatch[2] ?? '').replace(/\.$/, '');
    const month = SPANISH_MONTHS[monthKey];
    const year = Number(textDateMatch[3]);
    if (!month) return null;
    const hour = applyAmPm(Number(textDateMatch[4] ?? 0), textDateMatch[7]);
    const minute = Number(textDateMatch[5] ?? 0);
    const second = Number(textDateMatch[6] ?? 0);
    return buildIsoFromLocalParts(year, month, day, hour, minute, second, utcOffsetHours);
  }

  return null;
}

/**
 * Evalúa si la fecha del comprobante presenta anomalía temporal (RF-207 / FECHA_ANOMALA):
 * - Más de 15 minutos en el futuro respecto al servidor
 * - Anterior a 30 días de antigüedad
 */
export function evaluateDateAnomaly(
  occurredAtIso: string | null,
  referenceNow: Date = new Date(),
): { isAnomalous: boolean; reason: string | null } {
  if (!occurredAtIso) return { isAnomalous: false, reason: null };
  const occurredMs = new Date(occurredAtIso).getTime();
  if (Number.isNaN(occurredMs)) return { isAnomalous: true, reason: 'Fecha inválida' };

  const diffMs = occurredMs - referenceNow.getTime();
  const FIFTEEN_MIN_MS = 15 * 60 * 1000;
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

  if (diffMs > FIFTEEN_MIN_MS) {
    return { isAnomalous: true, reason: 'La fecha del comprobante está en el futuro (> 15 min).' };
  }
  if (diffMs < -THIRTY_DAYS_MS) {
    return { isAnomalous: true, reason: 'La fecha del comprobante tiene más de 30 días de antigüedad.' };
  }
  return { isAnomalous: false, reason: null };
}
