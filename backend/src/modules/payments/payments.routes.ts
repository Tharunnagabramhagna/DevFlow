import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ProjectMemberRole, PaymentStatus, MilestoneStatus, Role } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { authenticate, requireNonGuest, requireRole, assertVerifiedUser } from '../../middleware/auth';
import { validateTrustedOrigin } from '../../middleware/csrf';
import { requireProjectRole, requirePaymentRole } from '../../middleware/projectAuth';
import { validateBody, validateQuery } from '../../middleware/validate';
import { paypalService } from '../../services/paypal.service';
import { ForbiddenError } from '../../utils/errors';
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
      paypalConfigured: paypalService.isConfigured(),
      paypalMode: env.PAYPAL_BASE_URL.includes('sandbox') ? 'sandbox' : 'live',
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
          paypalInvoiceId: p.paypalInvoiceId,
          amount: Number(p.snapshotAmount),
          settledAmount: Number(p.settledAmount),
          netReceivedAmount: Number(p.netReceivedAmount),
          currency: p.snapshotCurrency,
          status: p.status,
          payoutStatus: p.payoutStatus,
          createdAt: p.createdAt.toISOString(),
          paidAt: p.paidAt?.toISOString(),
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

// Frontend sandbox simulation endpoint: POST /api/payments/webhooks/simulate-paid
// Strictly disabled in production. Requires authentication and project client/owner role in development.
paymentsRouter.post(
  '/webhooks/simulate-paid',
  authenticate,
  requireNonGuest,
  async (req, res, next) => {
    try {
      const user = assertVerifiedUser(req);
      // 1. Strict production lockout: cannot be activated in production
      if (env.NODE_ENV === 'production') {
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

      const { invoiceId } = req.body;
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

      // 3. Local simulation update only (no external PayPal calls or money movement)
      const updated = await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PAID,
          settledAmount: payment.snapshotAmount,
          netReceivedAmount: payment.snapshotAmount,
          paidAt: new Date(),
        },
      });

      await prisma.milestone.update({
        where: { id: payment.milestoneId },
        data: { status: MilestoneStatus.PAID },
      });

      return res.status(200).json(updated);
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

