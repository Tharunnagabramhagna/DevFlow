// Offline ledger regression. No invoice creation or provider traffic.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const db = new URL(process.env.TEST_DATABASE_URL);
assert(['postgresql:', 'postgres:'].includes(db.protocol));
assert(['127.0.0.1', 'localhost'].includes(db.hostname) && db.pathname === '/devflow_test' && !db.search);
Object.assign(process.env, {
  DATABASE_URL: db.href, NODE_ENV: 'test', AI_PROVIDER: 'disabled',
  JWT_SECRET: randomUUID() + randomUUID(), CLIENT_URL: 'http://localhost:3000',
});
require('../../backend/node_modules/dotenv').config = () => ({});
let calls = 0;
global.fetch = async () => { calls++; throw Error('Offline fixture'); };
const { prisma } = require('../../backend/dist/config/database');
const { paypalService } = require('../../backend/dist/services/paypal.service');
const { webhooksService } = require('../../backend/dist/modules/webhooks/webhooks.service');
const { computeFinancialSummary } = require('../../backend/dist/modules/payments/financialSummary.service');
paypalService.verifyWebhookSignature = async () => true;
const headers = Object.fromEntries(['auth-algo', 'cert-url', 'transmission-id', 'transmission-sig', 'transmission-time']
  .map(key => ['paypal-' + key, 'local-fixture']));
const event = (event_type, resource, id = randomUUID()) =>
  webhooksService.handlePayPalWebhook(headers, { id, event_type, resource });
const complete = 'PAYMENT.CAPTURE.COMPLETED';
const refund = 'PAYMENT.CAPTURE.REFUNDED';
const money = value => ({ value, currency_code: 'EUR' });

async function run() {
  const owner = await prisma.user.create({ data: {
    role: 'CLIENT', name: 'Offline fixture', email: randomUUID() + '@example.test',
  } });
  async function fixture(currency, amount) {
    const project = await prisma.project.create({ data: {
      title: 'Synthetic ledger', createdById: owner.id, clientId: owner.id, currency,
    } });
    const milestone = await prisma.milestone.create({ data: {
      projectId: project.id, title: 'Offline', status: 'APPROVED', currency, paymentAmount: amount,
    } });
    return prisma.payment.create({ data: {
      milestoneId: milestone.id, createdById: owner.id, status: 'SENT', snapshotAmount: amount,
      snapshotCurrency: currency, payerEmail: owner.email, beneficiaryEmail: 'example@example.test',
      paypalInvoiceId: randomUUID(), referenceId: randomUUID(), idempotencyKey: randomUUID(),
    } });
  }
  const payment = await fixture('EUR', '100');
  await fixture('USD', '900');
  const read = () => prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, include: { milestone: true } });
  const summary = () => computeFinancialSummary({ createdById: owner.id });
  const capture = (gross, fee) => ({
    id: randomUUID(), invoice_id: payment.paypalInvoiceId, amount: money(gross),
    seller_receivable_breakdown: { paypal_fee: money(fee) },
  });
  const first = capture('40', '2');
  const key = randomUUID();
  await event(complete, first, key);
  const partial = await read();
  assert.equal(partial.status, 'PARTIALLY_PAID');
  assert.equal(partial.paidAt, null);
  assert.equal(partial.milestone.status, 'APPROVED');
  assert.equal((await event(complete, first, key)).duplicate, true);
  await event(complete, first);
  await event('INVOICING.INVOICE.PAID', { id: payment.paypalInvoiceId });
  await event('INVOICING.INVOICE.CANCELLED', { id: payment.paypalInvoiceId });
  await event('PAYMENT.CAPTURE.DENIED', first);
  assert.equal((await read()).status, 'PARTIALLY_PAID');
  assert.equal(await prisma.activityLog.count({ where: { entityId: first.id } }), 1);
  const totals = await summary();
  assert.equal(totals.currency, 'EUR');
  assert.equal(totals.byCurrency.USD.pendingPaymentAmount, 900);
  const eur = totals.byCurrency.EUR;
  assert.equal(eur.approvedMilestoneAmount, 100);
  assert.equal(eur.invoicedAmount, 100);
  assert.equal(eur.pendingPaymentAmount, 60);
  assert.equal(eur.pendingEarningsAmount, 60);
  assert.equal(eur.receivedPaymentAmount, 38);
  assert.equal(eur.pendingPayoutAmount, 38);
  assert.equal(eur.clientSpendAmount, 40);
  assert.equal(eur.timeSeries[0].clientSpend, 40);
  assert.equal(eur.timeSeries[0].pending, 60);
  assert.equal(eur.timeSeries[0].received, 38);
  const second = capture('60', '3');
  const refundEvent = randomUUID();
  const credit = {
    id: randomUUID(), capture_id: second.id, amount: money('20'),
    seller_payable_breakdown: { paypal_fee: money('1') },
  };
  await assert.rejects(event(refund, credit, refundEvent), /capture.*unavailable/i);
  await event(complete, second);
  const full = await read();
  assert.equal(full.status, 'PAID');
  assert(full.paidAt);
  assert.equal(full.milestone.status, 'PAID');
  assert.equal(full.netReceivedAmount.toString(), '95');
  await event(refund, credit, refundEvent);
  await event(refund, { ...credit, seller_payable_breakdown: undefined });
  await event(complete, second);
  await event('INVOICING.INVOICE.PAID', { id: payment.paypalInvoiceId });
  const refunded = await read();
  assert.equal(refunded.status, 'PARTIALLY_REFUNDED');
  assert.equal(refunded.settledAmount.toString(), '100');
  assert.equal(refunded.refundedAmount.toString(), '20');
  assert.equal(refunded.feeAmount.toString(), '4');
  assert.equal(refunded.netReceivedAmount.toString(), '76');
  assert.equal((await summary()).receivedPaymentAmount, 76);
  assert.equal((await summary()).clientSpendAmount, 80);
  assert.equal((await summary()).pendingPaymentAmount, 0);
  assert.equal(await prisma.activityLog.count({ where: { entityId: credit.id } }), 1);
  await assert.rejects(event(complete, { ...capture('1', '0'), amount: { value: '1', currency_code: 'USD' } }),
    /currency mismatch/);
  assert.equal((await read()).settledAmount.toString(), '100');
  const zero = await fixture('EUR', '1');
  await event(complete, { ...capture('1', '1'), invoice_id: zero.paypalInvoiceId });
  assert.equal((await summary()).receivedPaymentAmount, 76);
  assert.equal(calls, 0);
  console.log('PASS: partial, settled, refunds, reversal, currency, duplicate and delayed events, zero provider fetches');
}
run().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => prisma.$disconnect());
