import { describe, expect, it } from 'vitest';
import {
  currencyMinorUnits,
  isIsoCurrency,
  plannedBudgetSchema,
  projectDeliveryOverdue,
  updateProjectSchema,
} from './project.contracts.js';

describe('projectDeliveryOverdue', () => {
  const today = '2026-03-15';

  it('is overdue for an active project whose delivery day is past', () => {
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2026-03-14' }, today),
    ).toBe(true);
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2025-12-31' }, today),
    ).toBe(true);
  });

  it('is not overdue on the delivery day itself or before it', () => {
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2026-03-15' }, today),
    ).toBe(false);
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2026-03-16' }, today),
    ).toBe(false);
  });

  it('is never overdue without a delivery day or once archived', () => {
    expect(projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: null }, today)).toBe(
      false,
    );
    expect(
      projectDeliveryOverdue({ status: 'archived', plannedDeliveryDate: '2026-03-01' }, today),
    ).toBe(false);
  });

  it('compares calendar days across month and year ends', () => {
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2026-02-28' }, '2026-03-01'),
    ).toBe(true);
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2026-12-31' }, '2027-01-01'),
    ).toBe(true);
    expect(
      projectDeliveryOverdue({ status: 'active', plannedDeliveryDate: '2027-01-01' }, '2026-12-31'),
    ).toBe(false);
  });
});

describe('plannedBudgetSchema', () => {
  const parse = (amount: unknown, currency: unknown) =>
    plannedBudgetSchema.safeParse({ amount, currency });

  it('accepts zero, whole and decimal amounts within the currency decimals', () => {
    expect(parse('0', 'EUR').success).toBe(true);
    expect(parse('0.00', 'EUR').success).toBe(true);
    expect(parse('1500.5', 'eur').data).toEqual({ amount: '1500.5', currency: 'EUR' });
    expect(parse('999999999999.99', 'USD').success).toBe(true);
    expect(parse('1500', 'JPY').success).toBe(true);
    expect(parse('1.234', 'BHD').success).toBe(true);
  });

  it('refuses negatives, other notations, extra decimals and too many digits', () => {
    for (const amount of ['-1', '-0.01', '1e3', '1,5', '1 500', '.5', '1.', '', 'abc']) {
      expect(parse(amount, 'EUR').success, amount).toBe(false);
    }
    expect(parse('1.234', 'EUR').success).toBe(false);
    expect(parse('1.5', 'JPY').success).toBe(false);
    expect(parse('1.2345', 'BHD').success).toBe(false);
    expect(parse('1000000000000', 'EUR').success).toBe(false);
  });

  it('refuses numbers, invalid currencies and incomplete pairs', () => {
    expect(parse(1500, 'EUR').success).toBe(false);
    for (const currency of ['EU', 'EURO', 'ZZZ', '€', '', 123]) {
      expect(parse('10', currency).success, String(currency)).toBe(false);
    }
    expect(plannedBudgetSchema.safeParse({ amount: '10' }).success).toBe(false);
    expect(plannedBudgetSchema.safeParse({ currency: 'EUR' }).success).toBe(false);
    expect(plannedBudgetSchema.safeParse({ amount: '10', currency: 'EUR', x: 1 }).success).toBe(
      false,
    );
  });

  it('is optional and clearable in a project update', () => {
    expect(updateProjectSchema.safeParse({ plannedBudget: null }).success).toBe(true);
    expect(
      updateProjectSchema.safeParse({ plannedBudget: { amount: '0', currency: 'EUR' } }).success,
    ).toBe(true);
    expect(updateProjectSchema.safeParse({ plannedBudget: { amount: '0' } }).success).toBe(false);
  });

  it('knows ISO 4217 codes and their decimals', () => {
    expect(isIsoCurrency('EUR')).toBe(true);
    expect(isIsoCurrency('eur')).toBe(false);
    expect(isIsoCurrency('ZZZ')).toBe(false);
    expect([
      currencyMinorUnits('EUR'),
      currencyMinorUnits('JPY'),
      currencyMinorUnits('BHD'),
    ]).toEqual([2, 0, 3]);
  });
});
