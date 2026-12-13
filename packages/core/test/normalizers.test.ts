import { describe, it, expect } from 'vitest';
import {
  parseNormalizedMoney,
  normalizeCurrency,
  normalizeOperationCode,
  normalizePersonName,
  normalizeSecurityCode,
  normalizeAccountMask,
  normalizeEntityCode,
  computeNameSimilarity,
  computeMovementDedupFingerprint,
  parsePeruDateTimeToIso,
  evaluateDateAnomaly,
} from '../src/index.js';

describe('Normalizers (RF-206)', () => {
  describe('parseNormalizedMoney & normalizeCurrency', () => {
    it('normalizes Peruvian and LATAM monetary formats without floating point drift', () => {
      expect(parseNormalizedMoney('S/ 1,250.50')).toMatchObject({
        amount: '1250.50',
        amountCents: 125050,
        isNegative: false,
        detectedCurrency: 'PEN',
      });
      expect(parseNormalizedMoney('S/. 45.00')).toMatchObject({
        amount: '45.00',
        amountCents: 4500,
        detectedCurrency: 'PEN',
      });
      expect(parseNormalizedMoney('1.250,50')).toMatchObject({
        amount: '1250.50',
        amountCents: 125050,
      });
      expect(parseNormalizedMoney('1250,50')).toMatchObject({
        amount: '1250.50',
        amountCents: 125050,
      });
      expect(parseNormalizedMoney('US$ 99.9')).toMatchObject({
        amount: '99.90',
        amountCents: 9990,
        detectedCurrency: 'USD',
      });
      expect(parseNormalizedMoney('-180.25')).toMatchObject({
        amount: '180.25',
        amountCents: 18025,
        isNegative: true,
      });
      expect(parseNormalizedMoney('(50.00)')).toMatchObject({
        amount: '50.00',
        amountCents: 5000,
        isNegative: true,
      });
      expect(parseNormalizedMoney('sin monto')).toBeNull();
    });

    it('normalizes currency indicators to ISO 4217', () => {
      expect(normalizeCurrency('S/')).toBe('PEN');
      expect(normalizeCurrency('Soles')).toBe('PEN');
      expect(normalizeCurrency('US$')).toBe('USD');
      expect(normalizeCurrency('Dólares')).toBe('USD');
      expect(normalizeCurrency(null, 'PEN')).toBe('PEN');
    });
  });

  describe('text, operation codes, entities and similarity', () => {
    it('strips prefixes and normalizes operation codes consistently', () => {
      expect(normalizeOperationCode('OP-004512')).toBe('004512');
      expect(normalizeOperationCode('N° 982341')).toBe('982341');
      expect(normalizeOperationCode('Nro. 0012-8834')).toBe('00128834');
      expect(normalizeOperationCode('  #ab1234  ')).toBe('AB1234');
      expect(normalizeOperationCode('12')).toBeNull();
    });

    it('normalizes Yape security code, account mask and bank entities', () => {
      expect(normalizeSecurityCode('Cód. 482')).toBe('482');
      expect(normalizeAccountMask('191-****-4821')).toBe('4821');
      expect(normalizeEntityCode('Banco de Crédito del Perú')).toBe('BCP');
      expect(normalizeEntityCode('Yape BCP')).toBe('YAPE');
      expect(normalizeEntityCode('Interbank')).toBe('INTERBANK');
      expect(normalizeEntityCode('BBVA Continental')).toBe('BBVA');
    });

    it('computes robust similarity for abbreviated Yape/Plin names (RN-08 Nivel B >= 0.85)', () => {
      expect(normalizePersonName('María José Pérez Ñaupari')).toBe('MARIA JOSE PEREZ NAUPARI');
      expect(computeNameSimilarity('Carlos A. Ruiz P.', 'Carlos Alberto Ruiz Pérez')).toBeGreaterThanOrEqual(0.85);
      expect(computeNameSimilarity('María López', 'MARIA LOPEZ')).toBe(1);
      expect(computeNameSimilarity('Juan Pérez', 'Ana Torres')).toBeLessThan(0.6);
    });

    it('generates identical dedup_fingerprint across Email and CSV representations of the same movement', () => {
      const fp1 = computeMovementDedupFingerprint({
        tenantId: 'tenant-1',
        entityCode: 'BCP',
        operationCodeNorm: '00982341',
        securityCode: null,
        amountCents: 12000,
        currency: 'PEN',
        occurredAtIso: '2026-12-11T19:35:00.000Z',
        senderNameNorm: 'CARLOS RUIZ',
      });
      const fp2 = computeMovementDedupFingerprint({
        tenantId: 'tenant-1',
        entityCode: 'BCP',
        operationCodeNorm: '00982341',
        securityCode: null,
        amountCents: 12000,
        currency: 'PEN',
        occurredAtIso: '2026-12-11T19:37:00.000Z', // mismo día local Perú
        senderNameNorm: 'CARLOS RUIZ PEREZ',
      });
      const fpOtherTenant = computeMovementDedupFingerprint({
        tenantId: 'tenant-2',
        entityCode: 'BCP',
        operationCodeNorm: '00982341',
        securityCode: null,
        amountCents: 12000,
        currency: 'PEN',
        occurredAtIso: '2026-12-11T19:35:00.000Z',
        senderNameNorm: 'CARLOS RUIZ',
      });

      expect(fp1).toBe(fp2);
      expect(fp1).not.toBe(fpOtherTenant);
    });
  });

  describe('parsePeruDateTimeToIso & evaluateDateAnomaly', () => {
    it('parses Peruvian receipt date formats into UTC ISO strings (America/Lima UTC-5)', () => {
      expect(parsePeruDateTimeToIso('11 dic. 2026 - 02:35 p. m.')).toBe('2026-12-11T19:35:00.000Z');
      expect(parsePeruDateTimeToIso('11/12/2026 14:35:10')).toBe('2026-12-11T19:35:10.000Z');
      expect(parsePeruDateTimeToIso('11 de diciembre de 2026 a las 09:05 a.m.')).toBe('2026-12-11T14:05:00.000Z');
      expect(parsePeruDateTimeToIso('2026-12-11T14:35:00-05:00')).toBe('2026-12-11T19:35:00.000Z');
    });

    it('flags future timestamps (> 15 min) and stale receipts (> 30 days)', () => {
      const now = new Date('2026-12-11T20:00:00.000Z');
      expect(evaluateDateAnomaly('2026-12-11T19:50:00.000Z', now).isAnomalous).toBe(false);
      expect(evaluateDateAnomaly('2026-12-11T20:30:00.000Z', now).isAnomalous).toBe(true);
      expect(evaluateDateAnomaly('2026-10-01T12:00:00.000Z', now).isAnomalous).toBe(true);
    });
  });
});
