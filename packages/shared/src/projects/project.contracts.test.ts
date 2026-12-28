import { describe, expect, it } from 'vitest';
import { projectDeliveryOverdue } from './project.contracts.js';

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
