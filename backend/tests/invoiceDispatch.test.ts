import { Role } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { paymentsService } from '../src/modules/payments/payments.service';

const { prisma, loadPayPal, paypalService } = vi.hoisted(() => ({
  prisma: {
    milestone: { findUnique: vi.fn() },
    payment: { create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  loadPayPal: vi.fn(),
  paypalService: { createInvoice: vi.fn(), sendInvoice: vi.fn() },
}));

vi.mock('../src/config/database', () => ({ prisma }));
vi.mock('../src/services/paypal.service', () => {
  // Loading the real module constructs its provider singleton.
  loadPayPal();
  return { paypalService };
});

it.each([Role.CLIENT, Role.ADMIN, Role.FREELANCER, undefined])(
  'blocks direct invoice dispatch before database or PayPal access (role %s)',
  async (role) => {
    const input = { milestoneId: '11111111-1111-4111-8111-111111111111' };
    await expect(paymentsService.createInvoice('owner-id', input, role)).rejects.toMatchObject({
      statusCode: 403,
      code: 'DISPATCH_DISABLED',
    });

    expect(prisma.milestone.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.payment.update).not.toHaveBeenCalled();
    expect(loadPayPal).not.toHaveBeenCalled();
    expect(paypalService.createInvoice).not.toHaveBeenCalled();
    expect(paypalService.sendInvoice).not.toHaveBeenCalled();
  }
);
