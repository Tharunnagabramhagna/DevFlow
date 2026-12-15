import { Router } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import {
  ProjectMemberRole,
  PaymentStatus,
  PaymentPayoutStatus,
  MilestoneStatus,
  CaptureStatus,
  CaptureFeeStatus,
  ActivityAction,
  NotificationType,
  Role,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { authenticate, requireNonGuest, requireRole, assertVerifiedUser } from '../../middleware/auth';
import { validateTrustedOrigin } from '../../middleware/csrf';
import { requireProjectRole, requirePaymentRole } from '../../middleware/projectAuth';
import { validateBody, validateQuery } from '../../middleware/validate';
import { paypalService } from '../../services/paypal.service';
import { activityService } from '../../services/activity.service';
import { notificationService } from '../../services/notification.service';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { paymentsController } from './payments.controller';
import { computeFinancialSummary, parseTelemetryRange } from './financialSummary.service';
import {
  CreateInvoiceSchema,
  CancelInvoiceSchema,
  CreateRefundSchema,
  PaymentQuerySchema,
} from './payments.schema';

export const paymentsRouter = Router();
paymentsRouter.use(authenticate, requireNonGuest);

// Authoritative financial summary endpoint shared across Dashboard, Payments, and Analytics
paymentsRouter.get('/summary', authenticate, async (req, res, next) => {
  try {
    const user = assertVerifiedUser(req);
    const projectId =
      typeof req.query.projectId === 'string' && req.query.projectId.trim().length > 0
        ? req.query.projectId.trim()
        : undefined;
    const range = parseTelemetryRange(
      typeof req.query.range === 'string' ? req.query.range : 'all'
    );

    const projectScope =
      user.role === Role.ADMIN
        ? projectId
          ? { id: projectId, isArchived: false }
          : { isArchived: false }
        : {
            ...(projectId ? { id: projectId } : {}),
            isArchived: false,
            OR: [
              { createdById: user.id },
              { clientId: user.id },
              { leadDeveloperId: user.id },
              { members: { some: { userId: user.id } } },
            ],
          };

    const summary = await computeFinancialSummary(projectScope, range);
    res.status(200).json({
      ...summary,
      paypalConfigured: paypalService.isConfigured() || paypalService.isSimulationEnabled(),
      paypalMode: paypalService.isConfigured()
        ? (env.PAYPAL_BASE_URL.includes('sandbox') ? 'sandbox' : 'live')
        : (paypalService.isSimulationEnabled() ? 'sandbox-simulated' : 'unconfigured'),
      paypalSimulated: paypalService.isSimulationEnabled(),
    });
  } catch (err) {
    next(err);
  }
});

const paypalSandboxTestLimiter = rateLimit({
  windowMs: 60_000,
  max: 5,
  keyGenerator: (req) => req.user?.id || req.ip || 'anonymous',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'PAYPAL_TEST_RATE_LIMITED',
      message: 'Too many PayPal Sandbox test requests. Wait a minute before retrying.',
    },
  },
});

// Admin-only explicit Sandbox OAuth verification (never creates/sends invoices or moves money)
paymentsRouter.post(
  '/paypal/test-sandbox',
  authenticate,
  requireNonGuest,
  requireRole([Role.ADMIN]),
  validateTrustedOrigin,
  paypalSandboxTestLimiter,
  async (_req, res, next) => {
    try {
      const setup = await paypalService.verifySandboxConnection();
      res.set('Cache-Control', 'private, no-store').status(200).json({
        ...setup,
        mode: 'sandbox',
      });
    } catch (err) {
      next(err);
    }
  }
);

// Create and dispatch an invoice for a completed milestone
paymentsRouter.post(
  '/invoices',
  authenticate,
  requireNonGuest,
  validateBody(CreateInvoiceSchema),
  paymentsController.createInvoice
);

// Frontend compatibility alias: POST /api/payments/invoices/generate
paymentsRouter.post(
  '/invoices/generate',
  authenticate,
  requireNonGuest,
  validateBody(CreateInvoiceSchema),
  paymentsController.createInvoice
);

// Frontend compatibility alias: GET /api/payments/invoices
paymentsRouter.get(
  '/invoices',
  authenticate,
  async (req, res, next) => {
    try {
      const user = assertVerifiedUser(req);
      const payments = await prisma.payment.findMany({
        where:
          user.role === Role.ADMIN
            ? undefined
            : {
                milestone: {
                  project: {
                    isArchived: false,
                    OR: [
                      { createdById: user.id },
                      { clientId: user.id },
                      { leadDeveloperId: user.id },
                      { members: { some: { userId: user.id } } },
                    ],
                  },
                },
              },
        include: {
          payoutRecords: {
            orderBy: { createdAt: 'desc' },
          },
          captures: {
            orderBy: { createdAt: 'desc' },
          },
          milestone: {
            include: { project: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      const formatted = payments.map((p) => ({
        milestone: p.milestone,
        invoice: {
          id: p.id,
          invoiceNumber: p.referenceId,
          paypalInvoiceId: p.paypalInvoiceId,
          paypalInvoiceUrl: p.paypalInvoiceUrl,
          recipientEmail: p.payerEmail,
          amount: Number(p.snapshotAmount),
          settledAmount: Number(p.settledAmount),
          feeAmount: Number(p.feeAmount),
          refundedAmount: Number(p.refundedAmount),
          netReceivedAmount: Number(p.netReceivedAmount),
          currency: p.snapshotCurrency,
          status: p.status,
          payoutStatus: p.payoutStatus,
          simulated: Boolean(
            p.paypalInvoiceId?.startsWith('INV2-SBX-') || p.paypalInvoiceId?.startsWith('INV2-MOCK-')
          ),
          createdAt: p.createdAt.toISOString(),
          paidAt: p.paidAt?.toISOString(),
          captures: Array.isArray((p as any).captures)
            ? (p as any).captures.map((c: any) => ({
                id: c.id,
                paypalCaptureId: c.paypalCaptureId,
                status: c.status,
                grossAmount: Number(c.grossAmount),
                feeAmount: c.feeAmount !== null && c.feeAmount !== undefined ? Number(c.feeAmount) : null,
                netAmount: c.netAmount !== null && c.netAmount !== undefined ? Number(c.netAmount) : null,
                currency: c.currency,
                capturedAt: c.capturedAt?.toISOString?.() ?? null,
              }))
            : [],
          payouts: Array.isArray(p.payoutRecords)
            ? p.payoutRecords.map((po) => ({
                id: po.id,
                amount: Number(po.amount),
                currency: po.currency,
                status: po.status,
                provider: po.provider,
                transferReference: po.transferReference,
                initiatedAt: po.initiatedAt.toISOString(),
                disbursedAt: po.disbursedAt?.toISOString() ?? null,
              }))
            : [],
        },
      }));

      res.status(200).json(formatted);
    } catch (err) {
      next(err);
    }
  }
);

// Hosted PayPal Sandbox Invoice Checkout detail endpoint
paymentsRouter.get(
  '/sandbox/invoice/:invoiceId',
  authenticate,
  requireNonGuest,
  async (req, res, next) => {
    try {
      const user = assertVerifiedUser(req);
      const { invoiceId } = req.params;

      const payment = await prisma.payment.findFirst({
        where: {
          OR: [
            { id: invoiceId },
            { paypalInvoiceId: invoiceId },
            { referenceId: invoiceId },
          ],
        },
        include: {
          captures: { orderBy: { createdAt: 'desc' } },
          refunds: { orderBy: { createdAt: 'desc' } },
          milestone: {
            include: {
              project: {
                include: {
                  client: { select: { id: true, name: true, email: true } },
                  leadDeveloper: { select: { id: true, name: true, email: true } },
                  members: true,
                },
              },
            },
          },
        },
      });

      if (!payment) {
        throw new NotFoundError(`Sandbox invoice '${invoiceId}' not found`);
      }

      const project = payment.milestone?.project;
      if (user.role !== Role.ADMIN && project) {
        const isMember =
          project.createdById === user.id ||
          project.clientId === user.id ||
          project.leadDeveloperId === user.id ||
          project.members?.some((m) => m.userId === user.id);
        if (!isMember) {
          throw new ForbiddenError('Access denied to this sandbox invoice');
        }
      }

      const isLeadDeveloper = Boolean(project?.leadDeveloperId && project.leadDeveloperId === user.id);
      const isOwnerOrClient = Boolean(
        user.role === Role.ADMIN ||
          (user.role !== Role.FREELANCER &&
            !isLeadDeveloper &&
            project &&
            (project.createdById === user.id ||
              project.clientId === user.id ||
              project.members?.some(
                (m) =>
                  m.userId === user.id &&
                  (m.role === ProjectMemberRole.OWNER || m.role === ProjectMemberRole.CLIENT)
              )))
      );

      const simulationAllowed = env.NODE_ENV !== 'production' || Boolean(env.PAYPAL_SIMULATION_ENABLED);
      const grossAmount = Number(payment.snapshotAmount);
      const estimatedFee = Number(Math.min(grossAmount * 0.029 + 0.3, grossAmount * 0.5).toFixed(2));

      res.status(200).json({
        id: payment.id,
        invoiceNumber: payment.referenceId,
        paypalInvoiceId: payment.paypalInvoiceId,
        paypalInvoiceUrl: payment.paypalInvoiceUrl,
        status: payment.status,
        payoutStatus: payment.payoutStatus,
        amount: grossAmount,
        settledAmount: Number(payment.settledAmount),
        feeAmount: Number(payment.feeAmount),
        estimatedFee,
        refundedAmount: Number(payment.refundedAmount),
        netReceivedAmount: Number(payment.netReceivedAmount),
        currency: payment.snapshotCurrency,
        payerEmail: payment.payerEmail,
        beneficiaryEmail: payment.beneficiaryEmail,
        createdAt: payment.createdAt.toISOString(),
        paidAt: payment.paidAt?.toISOString() ?? null,
        errorMessage: payment.errorMessage ?? null,
        milestone: {
          id: payment.milestone?.id,
          title: payment.milestone?.title,
          description: payment.milestone?.description,
          status: payment.milestone?.status,
        },
        project: {
          id: project?.id,
          title: project?.title,
          clientName: project?.client?.name || 'Client',
          developerName: project?.leadDeveloper?.name || 'Developer',
        },
        captures: payment.captures.map((c) => ({
          id: c.id,
          paypalCaptureId: c.paypalCaptureId,
          status: c.status,
          grossAmount: Number(c.grossAmount),
          feeAmount: c.feeAmount ? Number(c.feeAmount) : null,
          netAmount: c.netAmount ? Number(c.netAmount) : null,
          currency: c.currency,
          capturedAt: c.capturedAt.toISOString(),
        })),
        refunds: payment.refunds.map((r) => ({
          id: r.id,
          paypalRefundId: r.paypalRefundId,
          status: r.status,
          grossAmount: Number(r.grossAmount),
          currency: r.currency,
          reason: r.reason,
          refundedAt: r.refundedAt?.toISOString() ?? null,
        })),
        canPay:
          simulationAllowed &&
          isOwnerOrClient &&
          payment.status !== PaymentStatus.PAID &&
          payment.status !== PaymentStatus.CANCELLED &&
          payment.status !== PaymentStatus.REFUNDED,
        simulationAllowed,
        sandboxBuyerPresets: [
          {
            id: 'sbx-balance',
            label: 'PayPal Sandbox Balance',
            detail: 'sb-buyer@personal.example.com • $25,000.00 USD available',
            type: 'PAYPAL_BALANCE',
          },
          {
            id: 'sbx-visa',
            label: 'Visa Sandbox Test Card •••• 4242',
            detail: 'Exp 12/2029 • Instant Sandbox Authorization',
            type: 'CARD',
          },
          {
            id: 'sbx-bank',
            label: 'Chase Sandbox Checking •••• 8891',
            detail: 'ACH Instant Clearing (Sandbox)',
            type: 'BANK',
          },
        ],
      });
    } catch (err) {
      next(err);
    }
  }
);

// Frontend sandbox simulation endpoint: POST /api/payments/webhooks/simulate-paid
// Disabled in production unless PAYPAL_SIMULATION_ENABLED=true. Requires authentication and project client/owner role.
paymentsRouter.post(
  '/webhooks/simulate-paid',
  authenticate,
  requireNonGuest,
  async (req, res, next) => {
    try {
      const user = assertVerifiedUser(req);
      // 1. Strict production lockout unless sandbox simulation is explicitly enabled
      if (env.NODE_ENV === 'production' && !env.PAYPAL_SIMULATION_ENABLED) {
        throw new ForbiddenError(
          'Payment simulation endpoint is strictly disabled in production environments',
          undefined,
          'SIMULATION_DISABLED_IN_PRODUCTION'
        );
      }

      if (user.role === Role.FREELANCER) {
        throw new ForbiddenError(
          'Unauthorized to simulate payments for this project',
          undefined,
          'UNAUTHORIZED_SIMULATION'
        );
      }

      const { invoiceId, outcome = 'PAID', fundingSource = 'PayPal Sandbox Balance', payerEmail } = req.body;
      if (!invoiceId) {
        return res.status(200).json({
          id: 'inv_simulated',
          status: 'PAID',
          paidAt: new Date().toISOString(),
          simulated: true,
        });
      }

      const payment = await prisma.payment.findFirst({
        where: {
          OR: [
            { id: invoiceId },
            { paypalInvoiceId: invoiceId },
            { referenceId: invoiceId },
          ],
        },
        include: {
          milestone: {
            include: {
              project: {
                include: { members: true },
              },
            },
          },
        },
      });

      if (!payment) {
        return res.status(200).json({
          id: invoiceId,
          status: 'PAID',
          paidAt: new Date().toISOString(),
          simulated: true,
        });
      }

      // 2. Strict authorization: verify caller is project owner, client, or platform admin (and never lead developer)
      if (payment.milestone?.project && user.role !== Role.ADMIN) {
        const project = payment.milestone.project;
        const isCreator = project.createdById === user.id;
        const isClient = project.clientId === user.id;
        const isLeadDeveloper = project.leadDeveloperId === user.id;
        const isOwnerOrClientMember = project.members?.some(
          (m) =>
            m.userId === user.id &&
            (m.role === ProjectMemberRole.OWNER || m.role === ProjectMemberRole.CLIENT)
        );

        if (isLeadDeveloper || (!isCreator && !isClient && !isOwnerOrClientMember)) {
          throw new ForbiddenError(
            'Unauthorized to simulate payments for this project',
            undefined,
            'UNAUTHORIZED_SIMULATION'
          );
        }
      }

      if (payment.status === PaymentStatus.CANCELLED || payment.status === PaymentStatus.REFUNDED) {
        throw new BadRequestError(`Cannot simulate payment for an invoice in '${payment.status}' status`);
      }

      if (outcome === 'DENIED') {
        const eventId = `WH-SBX-DENIED-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        const failedPayment = await prisma.payment.update({
          where: { id: payment.id },
          data: {
            status: PaymentStatus.FAILED,
            errorMessage: `Simulated PayPal buyer funding decline (${fundingSource}) — INSTRUMENT_DECLINED`,
            lastReconciledAt: new Date(),
          },
        });

        if (typeof prisma.webhookEvent?.create === 'function') {
          await prisma.webhookEvent.create({
            data: {
              provider: 'PAYPAL',
              eventId,
              eventType: 'PAYMENT.CAPTURE.DENIED',
              summary: `Sandbox payment declined via ${fundingSource}`,
              resourceId: payment.paypalInvoiceId || payment.id,
              paymentId: payment.id,
              status: 'PROCESSED',
              processedAt: new Date(),
              payload: {
                id: eventId,
                event_type: 'PAYMENT.CAPTURE.DENIED',
                simulated: true,
                fundingSource,
                resource: {
                  id: payment.paypalInvoiceId || payment.id,
                  reason_code: 'INSTRUMENT_DECLINED',
                },
              },
            },
          });
        }

        return res.status(200).json({
          ...failedPayment,
          simulated: true,
          outcome: 'DENIED',
          webhookEventId: eventId,
        });
      }

      if (payment.status === PaymentStatus.PAID) {
        return res.status(200).json({
          ...payment,
          simulated: true,
          alreadyPaid: true,
        });
      }

      const grossAmount = Number(payment.snapshotAmount || 0);
      const feeAmount = Number(Math.min(grossAmount * 0.029 + 0.3, grossAmount * 0.5).toFixed(2));
      const netAmount = Number(Math.max(0, grossAmount - feeAmount).toFixed(2));
      const captureId = `CAP-SBX-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const webhookEventId = `WH-SBX-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const now = new Date();

      const updated = await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PAID,
          payoutStatus: PaymentPayoutStatus.PLATFORM_HELD,
          settledAmount: payment.snapshotAmount,
          feeAmount,
          netReceivedAmount: netAmount,
          paidAt: now,
          lastReconciledAt: now,
          reconciliationNotes: `Settled in PayPal Sandbox Simulator (${fundingSource})`,
          errorMessage: null,
        },
      });

      await prisma.milestone.update({
        where: { id: payment.milestoneId },
        data: { status: MilestoneStatus.PAID, paidAt: now },
      });

      let captureRecord: any = null;
      if (typeof prisma.paymentCapture?.create === 'function') {
        captureRecord = await prisma.paymentCapture.create({
          data: {
            paymentId: payment.id,
            paypalCaptureId: captureId,
            status: CaptureStatus.COMPLETED,
            grossAmount: grossAmount,
            feeAmount,
            netAmount,
            currency: payment.snapshotCurrency || 'USD',
            feeStatus: CaptureFeeStatus.VERIFIED,
            capturedAt: now,
            rawResponse: {
              id: captureId,
              status: 'COMPLETED',
              simulated: true,
              fundingSource,
              payerEmail: payerEmail || payment.payerEmail,
              seller_receivable_breakdown: {
                gross_amount: { value: grossAmount.toFixed(2), currency_code: payment.snapshotCurrency || 'USD' },
                paypal_fee: { value: feeAmount.toFixed(2), currency_code: payment.snapshotCurrency || 'USD' },
                net_amount: { value: netAmount.toFixed(2), currency_code: payment.snapshotCurrency || 'USD' },
              },
            },
          },
        });
      }

      if (typeof prisma.webhookEvent?.create === 'function') {
        await prisma.webhookEvent.create({
          data: {
            provider: 'PAYPAL',
            eventId: webhookEventId,
            eventType: 'PAYMENT.CAPTURE.COMPLETED',
            summary: `Sandbox capture ${captureId} settled via ${fundingSource}`,
            resourceId: captureId,
            paymentId: payment.id,
            status: 'PROCESSED',
            processedAt: now,
            payload: {
              id: webhookEventId,
              event_type: 'PAYMENT.CAPTURE.COMPLETED',
              simulated: true,
              fundingSource,
              resource: {
                id: captureId,
                invoice_id: payment.paypalInvoiceId,
                amount: {
                  value: grossAmount.toFixed(2),
                  currency_code: payment.snapshotCurrency || 'USD',
                },
              },
            },
          },
        });
      }

      if (payment.milestone?.projectId && typeof prisma.activityLog?.create === 'function') {
        await activityService.logActivity({
          projectId: payment.milestone.projectId,
          userId: user.id,
          action: ActivityAction.PAYMENT_RECEIVED,
          entityType: 'PAYMENT_CAPTURE',
          entityId: captureRecord?.id || payment.id,
          details: {
            paypalInvoiceId: payment.paypalInvoiceId,
            paypalCaptureId: captureId,
            webhookEventId,
            fundingSource,
            grossAmount: grossAmount.toFixed(2),
            feeAmount: feeAmount.toFixed(2),
            netAmount: netAmount.toFixed(2),
            simulated: true,
          },
        });
      }

      if (payment.milestone?.assignedDeveloperId && typeof prisma.notification?.create === 'function') {
        await notificationService.sendNotification({
          userId: payment.milestone.assignedDeveloperId,
          type: NotificationType.PAYMENT_CONFIRMED,
          title: 'Sandbox Payment Received',
          message: `PayPal Sandbox payment of $${grossAmount.toFixed(2)} ${payment.snapshotCurrency || 'USD'} was settled for milestone "${payment.milestone.title}".`,
          linkUrl: `/invoices`,
        });
      }

      return res.status(200).json({
        ...updated,
        simulated: true,
        outcome: 'PAID',
        captureId,
        webhookEventId,
        capture: captureRecord,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Cancel an unpaid invoice
paymentsRouter.post(
  '/:id/cancel',
  authenticate,
  requireRole([Role.CLIENT, Role.ADMIN]),
  requirePaymentRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT]),
  validateBody(CancelInvoiceSchema),
  paymentsController.cancelInvoice
);

// Issue a refund against a specific capture
paymentsRouter.post(
  '/:id/refund',
  authenticate,
  requireRole([Role.CLIENT, Role.ADMIN]),
  requirePaymentRole([ProjectMemberRole.OWNER, ProjectMemberRole.CLIENT]),
  validateBody(CreateRefundSchema),
  paymentsController.createRefund
);

// Get single payment details with captures and refunds
paymentsRouter.get(
  '/:id',
  authenticate,
  requirePaymentRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
    ProjectMemberRole.VIEWER,
  ]),
  paymentsController.getPaymentById
);

// List payments with query filters
paymentsRouter.get(
  '/',
  authenticate,
  validateQuery(PaymentQuerySchema),
  paymentsController.getProjectPayments
);

// Project-nested router: /api/projects/:projectId/payments
export const projectPaymentsRouter = Router({ mergeParams: true });
projectPaymentsRouter.use(authenticate, requireNonGuest);

projectPaymentsRouter.get(
  '/',
  authenticate,
  requireProjectRole([
    ProjectMemberRole.OWNER,
    ProjectMemberRole.CLIENT,
    ProjectMemberRole.LEAD_DEVELOPER,
    ProjectMemberRole.MEMBER,
    ProjectMemberRole.VIEWER,
  ]),
  validateQuery(PaymentQuerySchema),
  paymentsController.getProjectPayments
);

