import {
  MilestoneStatus,
  PaymentPayoutStatus,
  PaymentStatus,
  PayoutRecordStatus,
  Prisma,
} from '@prisma/client';
import { prisma } from '../../config/database';

export type TelemetryRange = '7d' | '30d' | '90d' | 'all';

export interface FinancialTimeSeriesPoint {
  clientSpend?: number;
  label: string;
  isoDate: string;
  received: number;
  pending: number;
  disbursed: number;
}

export interface FinancialSummary {
  byCurrency?: Record<string, FinancialSummary>;
  clientSpendAmount?: number;
  range: TelemetryRange;
  currency: string;
  approvedMilestoneAmount: number;
  invoicedAmount: number;
  pendingPaymentAmount: number;
  receivedPaymentAmount: number;
  pendingPayoutAmount: number;
  completedPayoutAmount: number;
  pendingEarningsAmount: number;
  hasFinancialData: boolean;
  timeSeries: FinancialTimeSeriesPoint[];
}

const PAID_PAYMENT_STATUSES = new Set<PaymentStatus>([
  PaymentStatus.PAID,
  PaymentStatus.PARTIALLY_REFUNDED,
]);

const PENDING_PAYMENT_STATUSES = new Set<PaymentStatus>([
  PaymentStatus.PENDING,
  PaymentStatus.CREATING,
  PaymentStatus.DRAFT,
  PaymentStatus.SCHEDULED,
  PaymentStatus.SENDING,
  PaymentStatus.SENT,
  PaymentStatus.PAYMENT_PENDING,
  PaymentStatus.PARTIALLY_PAID,
]);

export function parseTelemetryRange(input?: string): TelemetryRange {
  if (input === '7d' || input === '30d' || input === '90d' || input === 'all') {
    return input;
  }
  return '30d';
}

export function getRangeStartDate(range: TelemetryRange): Date | undefined {
  const now = Date.now();
  if (range === '7d') return new Date(now - 7 * 24 * 60 * 60 * 1000);
  if (range === '30d') return new Date(now - 30 * 24 * 60 * 60 * 1000);
  if (range === '90d') return new Date(now - 90 * 24 * 60 * 60 * 1000);
  return undefined;
}

function toFixedMoney(dec: Prisma.Decimal): number {
  return Number(dec.toFixed(2));
}

function loadMilestones(projectWhere: Prisma.ProjectWhereInput | undefined) {
  return prisma.milestone.findMany({
    where: projectWhere ? { project: projectWhere } : { project: { isArchived: false } },
    select: {
      id: true,
      status: true,
      paymentAmount: true,
      currency: true,
      updatedAt: true,
      createdAt: true,
      payments: {
        select: {
          id: true,
          status: true,
          payoutStatus: true,
          snapshotAmount: true,
          snapshotCurrency: true,
          settledAmount: true,
          refundedAmount: true,
          netReceivedAmount: true,
          paidAt: true,
          createdAt: true,
          payoutRecords: {
            select: {
              id: true,
              amount: true,
              currency: true,
              status: true,
              initiatedAt: true,
              disbursedAt: true,
            },
          },
        },
      },
    },
  });
}

type Milestones = Awaited<ReturnType<typeof loadMilestones>>;

export async function computeFinancialSummary(
  projectWhere: Prisma.ProjectWhereInput | undefined,
  range: TelemetryRange = 'all'
): Promise<FinancialSummary> {
  const milestones = await loadMilestones(projectWhere);
  const currencies = new Set<string>();
  for (const ms of milestones) {
    currencies.add(ms.currency);
    for (const payment of ms.payments) currencies.add(payment.snapshotCurrency);
  }
  if (!currencies.size) currencies.add('USD');
  const since = getRangeStartDate(range);
  const summaries = [...currencies].sort().map(currency => summarize(milestones, currency, range, since));
  if (summaries.length === 1) return summaries[0];
  // Existing consumers get one currency, never an implicit conversion.
  const primary = summaries.find(summary => summary.hasFinancialData) || summaries[0];
  return { ...primary, byCurrency: Object.fromEntries(summaries.map(summary => [summary.currency, summary])) };
}

function summarize(milestones: Milestones, currency: string, range: TelemetryRange, since?: Date): FinancialSummary {
  let clientSpendDec = new Prisma.Decimal(0);
  let approvedMilestoneDec = new Prisma.Decimal(0);
  let invoicedDec = new Prisma.Decimal(0);
  let pendingPaymentDec = new Prisma.Decimal(0);
  let receivedPaymentDec = new Prisma.Decimal(0);
  let completedPayoutDec = new Prisma.Decimal(0);
  let pendingPayoutDec = new Prisma.Decimal(0);
  let pendingEarningsDec = new Prisma.Decimal(0);

  const events: Array<{
    clientSpend?: Prisma.Decimal;
    date: Date;
    received: Prisma.Decimal;
    pending: Prisma.Decimal;
    disbursed: Prisma.Decimal;
  }> = [];

  for (const ms of milestones) {
    const sameCurrency = ms.currency === currency;
    const msUpdatedInRange = !since || ms.updatedAt >= since || ms.createdAt >= since;

    if (
      (ms.status === MilestoneStatus.APPROVED || ms.status === MilestoneStatus.PAID) &&
      sameCurrency && msUpdatedInRange
    ) {
      approvedMilestoneDec = approvedMilestoneDec.add(ms.paymentAmount);
    }

    // An older invoice still prevents counting the same milestone as uninvoiced.
    const hasActiveInvoice = ms.payments.some(pay =>
      pay.status !== PaymentStatus.CANCELLED && pay.status !== PaymentStatus.FAILED
    );

    for (const pay of ms.payments) {
      if (pay.snapshotCurrency !== currency) continue;
      const effectivePayDate = pay.paidAt || pay.createdAt;
      const payInRange = !since || effectivePayDate >= since || pay.createdAt >= since;

      if (pay.status !== PaymentStatus.CANCELLED && pay.status !== PaymentStatus.FAILED && payInRange) {
        invoicedDec = invoicedDec.add(pay.snapshotAmount);
      }

      const partial = pay.status === PaymentStatus.PARTIALLY_PAID;
      const refundableBalance = pay.status === PaymentStatus.PARTIALLY_REFUNDED && pay.settledAmount.gt(0);
      const isPending = PENDING_PAYMENT_STATUSES.has(pay.status) || refundableBalance;
      const isPaid = PAID_PAYMENT_STATUSES.has(pay.status) || partial;

      if (isPending && payInRange) {
        const outstanding = Prisma.Decimal.max(0, pay.snapshotAmount.minus(pay.settledAmount));
        pendingPaymentDec = pendingPaymentDec.add(outstanding);
        if (ms.status === MilestoneStatus.APPROVED) pendingEarningsDec = pendingEarningsDec.add(outstanding);
        events.push({
          date: pay.createdAt,
          received: new Prisma.Decimal(0),
          pending: outstanding,
          disbursed: new Prisma.Decimal(0),
        });
      }

      let disbursedForPayment = new Prisma.Decimal(0);
      for (const payout of pay.payoutRecords) {
        if (payout.currency !== currency) continue;
        const payoutDate = payout.disbursedAt || payout.initiatedAt;
        const payoutInRange = !since || payoutDate >= since;
        if (payout.status === PayoutRecordStatus.DISBURSED) {
          disbursedForPayment = disbursedForPayment.add(payout.amount);
          if (payoutInRange) {
            completedPayoutDec = completedPayoutDec.add(payout.amount);
            events.push({
              date: payoutDate,
              received: new Prisma.Decimal(0),
              pending: new Prisma.Decimal(0),
              disbursed: payout.amount,
            });
          }
        }
      }

      if (isPaid) {
        // Preserve historical invoice-only payments while respecting an actual zero net.
        const invoiceOnly = pay.status === PaymentStatus.PAID && pay.settledAmount.isZero();
        const netPaid = invoiceOnly && pay.netReceivedAmount.isZero() ? pay.snapshotAmount : pay.netReceivedAmount;
        if (payInRange) {
          const gross = invoiceOnly ? pay.snapshotAmount : pay.settledAmount;
          const clientSpend = Prisma.Decimal.max(0, gross.minus(pay.refundedAmount));
          clientSpendDec = clientSpendDec.add(clientSpend);
          receivedPaymentDec = receivedPaymentDec.add(netPaid);
          events.push({
            date: effectivePayDate,
            clientSpend,
            received: netPaid,
            pending: new Prisma.Decimal(0),
            disbursed: new Prisma.Decimal(0),
          });
        }

        const remainingUndisbursed = Prisma.Decimal.max(
          new Prisma.Decimal(0),
          netPaid.minus(disbursedForPayment)
        );
        if (
          remainingUndisbursed.greaterThan(0) &&
          pay.payoutStatus !== PaymentPayoutStatus.DISBURSED &&
          payInRange
        ) {
          pendingPayoutDec = pendingPayoutDec.add(remainingUndisbursed);
        }
      }
    }

    // Approved milestone without an active invoice or paid payment yet still counts as Pending Earnings for developers
    if (
      ms.status === MilestoneStatus.APPROVED &&
      sameCurrency &&
      !hasActiveInvoice &&
      msUpdatedInRange
    ) {
      pendingEarningsDec = pendingEarningsDec.add(ms.paymentAmount);
    }
  }

  // Group events chronologically cleanly into real time-series buckets (day for 7d/30d, month for 90d/all)
  const bucketMap = new Map<
    string,
    { label: string; isoDate: string; clientSpend: Prisma.Decimal; received: Prisma.Decimal; pending: Prisma.Decimal; disbursed: Prisma.Decimal }
  >();

  const useDailyBuckets = range === '7d' || range === '30d';
  const sortedEvents = [...events].sort((a, b) => a.date.getTime() - b.date.getTime());

  for (const ev of sortedEvents) {
    const key = useDailyBuckets
      ? ev.date.toISOString().slice(0, 10)
      : ev.date.toISOString().slice(0, 7);
    const label = useDailyBuckets
      ? ev.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : ev.date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });

    const existing = bucketMap.get(key) || {
      label,
      isoDate: key,
      clientSpend: new Prisma.Decimal(0),
      received: new Prisma.Decimal(0),
      pending: new Prisma.Decimal(0),
      disbursed: new Prisma.Decimal(0),
    };
    existing.clientSpend = existing.clientSpend.add(ev.clientSpend ?? 0);
    existing.received = existing.received.add(ev.received);
    existing.pending = existing.pending.add(ev.pending);
    existing.disbursed = existing.disbursed.add(ev.disbursed);
    bucketMap.set(key, existing);
  }

  const timeSeries: FinancialTimeSeriesPoint[] = Array.from(bucketMap.values()).map((b) => ({
    label: b.label,
    isoDate: b.isoDate,
    clientSpend: toFixedMoney(b.clientSpend),
    received: toFixedMoney(b.received),
    pending: toFixedMoney(b.pending),
    disbursed: toFixedMoney(b.disbursed),
  }));

  const approvedMilestoneAmount = toFixedMoney(approvedMilestoneDec);
  const invoicedAmount = toFixedMoney(invoicedDec);
  const pendingPaymentAmount = toFixedMoney(pendingPaymentDec);
  const receivedPaymentAmount = toFixedMoney(receivedPaymentDec);
  const pendingPayoutAmount = toFixedMoney(pendingPayoutDec);
  const completedPayoutAmount = toFixedMoney(completedPayoutDec);
  const pendingEarningsAmount = toFixedMoney(pendingEarningsDec);

  const hasFinancialData =
    approvedMilestoneAmount > 0 ||
    invoicedAmount > 0 ||
    pendingPaymentAmount > 0 ||
    receivedPaymentAmount > 0 ||
    pendingPayoutAmount > 0 ||
    completedPayoutAmount > 0 ||
    pendingEarningsAmount > 0;

  return {
    range,
    currency,
    clientSpendAmount: toFixedMoney(clientSpendDec),
    approvedMilestoneAmount,
    invoicedAmount,
    pendingPaymentAmount,
    receivedPaymentAmount,
    pendingPayoutAmount,
    completedPayoutAmount,
    pendingEarningsAmount,
    hasFinancialData,
    timeSeries,
  };
}
