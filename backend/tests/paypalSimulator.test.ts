import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import {
  CaptureStatus,
  MilestoneStatus,
  PaymentPayoutStatus,
  PaymentStatus,
  Prisma,
  ProjectMemberRole,
  Role,
} from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/config/database';
import { env } from '../src/config/env';
import { paypalService } from '../src/services/paypal.service';

vi.mock('../src/config/database', () => {
  const mockPrisma: any = {
    payment: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    paymentCapture: {
      create: vi.fn(),
    },
    webhookEvent: {
      create: vi.fn(),
    },
    milestone: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    activityLog: {
      create: vi.fn(),
    },
    notification: {
      create: vi.fn(),
    },
    $transaction: vi.fn((callback) => callback(mockPrisma)),
  };
  return { prisma: mockPrisma };
});

const signToken = (userId: string, email: string, role: Role) =>
  jwt.sign({ sub: userId, email, role }, env.JWT_SECRET, { expiresIn: '1h' });

describe('PayPal Sandbox Simulator End-to-End Flow', () => {
  const clientToken = signToken('client-sim-1', 'client@sim.test', Role.CLIENT);
  const devToken = signToken('dev-sim-1', 'dev@sim.test', Role.FREELANCER);

  let origSim: boolean;
  let origEnv: string;
  let origClientId: string | undefined;
  let origClientSecret: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    origSim = env.PAYPAL_SIMULATION_ENABLED;
    origEnv = env.NODE_ENV;
    origClientId = env.PAYPAL_CLIENT_ID;
    origClientSecret = env.PAYPAL_CLIENT_SECRET;

    (env as any).PAYPAL_SIMULATION_ENABLED = true;
    (env as any).PAYPAL_CLIENT_ID = undefined;
    (env as any).PAYPAL_CLIENT_SECRET = undefined;
  });

  afterEach(() => {
    (env as any).PAYPAL_SIMULATION_ENABLED = origSim;
    (env as any).NODE_ENV = origEnv;
    (env as any).PAYPAL_CLIENT_ID = origClientId;
    (env as any).PAYPAL_CLIENT_SECRET = origClientSecret;
  });

  it('activates PayPal Sandbox Simulator in PayPalService and reports sandbox-simulated mode', async () => {
    expect(paypalService.isSimulationEnabled()).toBe(true);
    const setup = paypalService.getSetupState();
    expect(setup.status).toBe('verified');
    expect(setup.invoiceSendingDisabled).toBe(false);
    expect(setup.simulated).toBe(true);

    const created = await paypalService.createInvoice(
      {
        invoiceNumber: 'INV-TEST-001',
        currency: 'USD',
        recipientEmail: 'client@sim.test',
        items: [
          {
            name: 'Milestone 1',
            quantity: '1',
            unit_amount: { currency_code: 'USD', value: '500.00' },
          },
        ],
      },
      'idemp-1'
    );
    expect(created.id).toMatch(/^INV2-SBX-/);
    expect(created.href).toContain(`/#/paypal-sandbox/invoice/${created.id}`);
  });

  it('creates a simulated PayPal Sandbox invoice via POST /api/payments/invoices/generate', async () => {
    const milestoneId = '11111111-1111-4111-8111-111111111111';
    (prisma.milestone.findUnique as any).mockResolvedValue({
      id: milestoneId,
      projectId: 'proj-1',
      title: 'PayPal Simulator Deliverable',
      description: 'Test simulated invoice',
      paymentAmount: new Prisma.Decimal('1000.00'),
      currency: 'USD',
      assignedDeveloperId: 'dev-sim-1',
      assignedDeveloper: { id: 'dev-sim-1', email: 'dev@sim.test' },
      project: {
        id: 'proj-1',
        createdById: 'client-sim-1',
        clientId: 'client-sim-1',
        leadDeveloperId: 'dev-sim-1',
        client: { id: 'client-sim-1', name: 'Sim Client', email: 'client@sim.test' },
        leadDeveloper: { id: 'dev-sim-1', email: 'dev@sim.test' },
        createdBy: { id: 'client-sim-1', email: 'client@sim.test' },
        members: [{ userId: 'client-sim-1', role: ProjectMemberRole.CLIENT }],
      },
    });
    (prisma.payment.findFirst as any).mockResolvedValue(null);
    (prisma.payment.count as any).mockResolvedValue(0);
    (prisma.payment.create as any).mockResolvedValue({
      id: 'pay-sim-1',
      milestoneId,
      status: PaymentStatus.CREATING,
    });
    (prisma.payment.update as any).mockImplementation(async ({ data }: any) => ({
      id: 'pay-sim-1',
      milestoneId,
      status: data.status,
      paypalInvoiceId: data.paypalInvoiceId,
      paypalInvoiceUrl: data.paypalInvoiceUrl,
    }));

    const res = await request(app)
      .post('/api/payments/invoices/generate')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({ milestoneId });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe(PaymentStatus.SENT);
    expect(res.body.paypalInvoiceId).toMatch(/^INV2-SBX-/);
    expect(res.body.paypalInvoiceUrl).toContain('/#/paypal-sandbox/invoice/INV2-SBX-');
  });

  it('serves hosted sandbox checkout detail and settles payment with capture + webhook even in production when PAYPAL_SIMULATION_ENABLED=true', async () => {
    (env as any).NODE_ENV = 'production';

    const paymentRow = {
      id: 'pay-sim-2',
      milestoneId: 'ms-sim-2',
      referenceId: 'INV-MS2-V1',
      paypalInvoiceId: 'INV2-SBX-AABBCCDD',
      paypalInvoiceUrl: 'http://localhost:3000/#/paypal-sandbox/invoice/INV2-SBX-AABBCCDD',
      status: PaymentStatus.SENT,
      payoutStatus: PaymentPayoutStatus.AWAITING_PAYMENT,
      snapshotAmount: new Prisma.Decimal('1000.00'),
      settledAmount: new Prisma.Decimal('0.00'),
      feeAmount: new Prisma.Decimal('0.00'),
      refundedAmount: new Prisma.Decimal('0.00'),
      netReceivedAmount: new Prisma.Decimal('0.00'),
      snapshotCurrency: 'USD',
      payerEmail: 'client@sim.test',
      beneficiaryEmail: 'dev@sim.test',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      paidAt: null,
      errorMessage: null,
      captures: [],
      refunds: [],
      milestone: {
        id: 'ms-sim-2',
        projectId: 'proj-1',
        title: 'Checkout UI',
        description: 'Deliver checkout',
        status: MilestoneStatus.APPROVED,
        assignedDeveloperId: 'dev-sim-1',
        project: {
          id: 'proj-1',
          title: 'Demo Project',
          createdById: 'client-sim-1',
          clientId: 'client-sim-1',
          leadDeveloperId: 'dev-sim-1',
          client: { id: 'client-sim-1', name: 'Sim Client', email: 'client@sim.test' },
          leadDeveloper: { id: 'dev-sim-1', name: 'Sim Dev', email: 'dev@sim.test' },
          members: [{ userId: 'client-sim-1', role: ProjectMemberRole.CLIENT }],
        },
      },
    };

    (prisma.payment.findFirst as any).mockResolvedValue(paymentRow);

    const detailRes = await request(app)
      .get('/api/payments/sandbox/invoice/INV2-SBX-AABBCCDD')
      .set('Authorization', `Bearer ${clientToken}`);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.canPay).toBe(true);
    expect(detailRes.body.estimatedFee).toBe(29.3);
    expect(detailRes.body.sandboxBuyerPresets).toHaveLength(3);

    // Developer cannot pay
    const devDetail = await request(app)
      .get('/api/payments/sandbox/invoice/INV2-SBX-AABBCCDD')
      .set('Authorization', `Bearer ${devToken}`);
    expect(devDetail.status).toBe(200);
    expect(devDetail.body.canPay).toBe(false);

    (prisma.payment.update as any).mockResolvedValue({
      id: 'pay-sim-2',
      status: PaymentStatus.PAID,
      settledAmount: 1000,
      feeAmount: 29.3,
      netReceivedAmount: 970.7,
    });
    (prisma.milestone.update as any).mockResolvedValue({
      id: 'ms-sim-2',
      status: MilestoneStatus.PAID,
    });
    (prisma.paymentCapture.create as any).mockResolvedValue({
      id: 'cap-sim-1',
      paypalCaptureId: 'CAP-SBX-12345678',
      status: CaptureStatus.COMPLETED,
    });
    (prisma.webhookEvent.create as any).mockResolvedValue({
      id: 'wh-row-1',
    });

    const payRes = await request(app)
      .post('/api/payments/webhooks/simulate-paid')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        invoiceId: 'pay-sim-2',
        outcome: 'PAID',
        fundingSource: 'Visa Sandbox Test Card •••• 4242',
      });

    expect(payRes.status).toBe(200);
    expect(payRes.body.simulated).toBe(true);
    expect(payRes.body.outcome).toBe('PAID');
    expect(payRes.body.captureId).toMatch(/^CAP-SBX-/);
    expect(payRes.body.webhookEventId).toMatch(/^WH-SBX-/);
    expect(prisma.paymentCapture.create).toHaveBeenCalledTimes(1);
    expect(prisma.webhookEvent.create).toHaveBeenCalledTimes(1);
  });

  it('simulates funding decline (INSTRUMENT_DECLINED) when outcome is DENIED', async () => {
    (prisma.payment.findFirst as any).mockResolvedValue({
      id: 'pay-sim-3',
      milestoneId: 'ms-sim-3',
      paypalInvoiceId: 'INV2-SBX-DECLINE1',
      status: PaymentStatus.SENT,
      snapshotAmount: new Prisma.Decimal('400.00'),
      milestone: {
        project: {
          createdById: 'client-sim-1',
          clientId: 'client-sim-1',
          members: [],
        },
      },
    });
    (prisma.payment.update as any).mockResolvedValue({
      id: 'pay-sim-3',
      status: PaymentStatus.FAILED,
    });
    (prisma.webhookEvent.create as any).mockResolvedValue({ id: 'wh-deny-1' });

    const denyRes = await request(app)
      .post('/api/payments/webhooks/simulate-paid')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({ invoiceId: 'pay-sim-3', outcome: 'DENIED', fundingSource: 'Visa Sandbox Test Card' });

    expect(denyRes.status).toBe(200);
    expect(denyRes.body.outcome).toBe('DENIED');
    expect(denyRes.body.status).toBe(PaymentStatus.FAILED);
    expect(denyRes.body.webhookEventId).toMatch(/^WH-SBX-DENIED-/);
  });
});
