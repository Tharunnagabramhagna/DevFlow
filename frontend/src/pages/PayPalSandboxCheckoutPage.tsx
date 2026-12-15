import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  CreditCard,
  Lock,
  RefreshCw,
  ShieldCheck,
  Wallet,
  XCircle,
  AlertTriangle,
  Receipt,
} from 'lucide-react';
import { devFlowApi } from '@/services/api';

interface SandboxInvoiceDetail {
  id: string;
  invoiceNumber: string;
  paypalInvoiceId: string | null;
  paypalInvoiceUrl: string | null;
  status: string;
  payoutStatus: string;
  amount: number;
  settledAmount: number;
  feeAmount: number;
  estimatedFee: number;
  refundedAmount: number;
  netReceivedAmount: number;
  currency: string;
  payerEmail: string;
  beneficiaryEmail: string;
  createdAt: string;
  paidAt: string | null;
  errorMessage: string | null;
  milestone: {
    id?: string;
    title?: string;
    description?: string;
    status?: string;
  };
  project: {
    id?: string;
    title?: string;
    clientName?: string;
    developerName?: string;
  };
  captures: Array<{
    id: string;
    paypalCaptureId: string;
    status: string;
    grossAmount: number;
    feeAmount: number | null;
    netAmount: number | null;
    currency: string;
    capturedAt: string;
  }>;
  refunds: Array<{
    id: string;
    paypalRefundId: string | null;
    status: string;
    grossAmount: number;
    currency: string;
    reason: string | null;
    refundedAt: string | null;
  }>;
  canPay: boolean;
  simulationAllowed: boolean;
  sandboxBuyerPresets: Array<{
    id: string;
    label: string;
    detail: string;
    type: 'PAYPAL_BALANCE' | 'CARD' | 'BANK';
  }>;
}

export const PayPalSandboxCheckoutPage: React.FC = () => {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const navigate = useNavigate();

  const [invoice, setInvoice] = useState<SandboxInvoiceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedFundingId, setSelectedFundingId] = useState('sbx-balance');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionResult, setActionResult] = useState<{
    outcome: 'PAID' | 'DENIED';
    captureId?: string;
    webhookEventId?: string;
    message: string;
  } | null>(null);

  const loadInvoice = async () => {
    if (!invoiceId) {
      setLoadError('Missing sandbox invoice identifier.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const data = await devFlowApi.getSandboxInvoiceDetails(invoiceId);
      setInvoice(data);
      setBuyerEmail(data.payerEmail || 'sb-buyer@personal.example.com');
      if (data.sandboxBuyerPresets?.length > 0) {
        setSelectedFundingId(data.sandboxBuyerPresets[0].id);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load PayPal Sandbox invoice.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInvoice();
  }, [invoiceId]);

  const selectedFunding =
    invoice?.sandboxBuyerPresets.find((p) => p.id === selectedFundingId) ||
    invoice?.sandboxBuyerPresets[0];

  const handleSandboxPay = async (outcome: 'PAID' | 'DENIED') => {
    if (!invoice) return;
    setSubmitting(true);
    setActionResult(null);
    try {
      const res = await devFlowApi.recordPayPalPaymentEvent(invoice.id, {
        outcome,
        fundingSource: selectedFunding?.label || 'PayPal Sandbox Balance',
        payerEmail: buyerEmail.trim() || invoice.payerEmail,
      });

      if (outcome === 'DENIED') {
        setActionResult({
          outcome: 'DENIED',
          webhookEventId: res.data?.webhookEventId,
          message:
            'PayPal Sandbox simulated a funding decline (INSTRUMENT_DECLINED) and dispatched PAYMENT.CAPTURE.DENIED.',
        });
      } else {
        setActionResult({
          outcome: 'PAID',
          captureId: res.data?.captureId,
          webhookEventId: res.data?.webhookEventId,
          message:
            'Sandbox payment captured and PAYMENT.CAPTURE.COMPLETED webhook reconciled with DevFlow.',
        });
      }

      await loadInvoice();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Sandbox checkout action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-lg p-8 flex items-center gap-3 text-slate-700">
          <RefreshCw className="w-5 h-5 text-[#0070BA] animate-spin" />
          <span className="text-sm font-semibold">Connecting to PayPal Sandbox Checkout...</span>
        </div>
      </div>
    );
  }

  if (loadError && !invoice) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 shadow-lg p-6 space-y-4 text-center">
          <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
          <h1 className="text-lg font-bold text-slate-900">Sandbox Invoice Unavailable</h1>
          <p className="text-sm text-slate-600">{loadError}</p>
          <button
            onClick={() => navigate('/invoices')}
            className="w-full py-2.5 px-4 rounded-full bg-[#0070BA] hover:bg-[#005EA6] text-white text-sm font-semibold cursor-pointer"
          >
            Return to DevFlow Invoices
          </button>
        </div>
      </div>
    );
  }

  if (!invoice) return null;

  const isPaid = invoice.status === 'PAID' || invoice.status === 'PARTIALLY_REFUNDED' || invoice.status === 'REFUNDED';
  const isCancelled = invoice.status === 'CANCELLED';

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-slate-900 flex flex-col">
      {/* PayPal Sandbox Top Header */}
      <header className="bg-white border-b border-slate-200 px-4 sm:px-8 py-3.5">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xl font-extrabold tracking-tight text-[#003087]">Pay</span>
              <span className="text-xl font-extrabold tracking-tight text-[#0079C1]">Pal</span>
            </div>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-300">
              Sandbox Simulator
            </span>
          </div>

          <button
            onClick={() => navigate('/invoices')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0070BA] hover:text-[#003087] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to DevFlow</span>
          </button>
        </div>
      </header>

      {/* Main Checkout Card */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Buyer Account & Payment Method */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-6">
          <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Hosted Sandbox Checkout
              </p>
              <h1 className="text-xl font-bold text-slate-900 mt-0.5">
                Pay Invoice {invoice.invoiceNumber}
              </h1>
              <p className="text-xs text-slate-500 mt-1">
                PayPal Reference: <span className="font-mono">{invoice.paypalInvoiceId || invoice.id}</span>
              </p>
            </div>
            <span
              className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                isPaid
                  ? 'bg-emerald-100 text-emerald-800'
                  : isCancelled
                    ? 'bg-slate-200 text-slate-700'
                    : invoice.status === 'FAILED'
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-blue-100 text-blue-800'
              }`}
            >
              {invoice.status}
            </span>
          </div>

          {actionResult && (
            <div
              className={`p-4 rounded-xl border text-xs space-y-1.5 ${
                actionResult.outcome === 'PAID'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-sm">
                {actionResult.outcome === 'PAID' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-600" />
                )}
                <span>
                  {actionResult.outcome === 'PAID'
                    ? 'Payment Approved in PayPal Sandbox'
                    : 'Sandbox Payment Declined'}
                </span>
              </div>
              <p>{actionResult.message}</p>
              {(actionResult.captureId || actionResult.webhookEventId) && (
                <div className="pt-1 font-mono text-[11px] text-slate-700 space-y-0.5">
                  {actionResult.captureId && <div>Capture ID: {actionResult.captureId}</div>}
                  {actionResult.webhookEventId && <div>Webhook Event: {actionResult.webhookEventId}</div>}
                </div>
              )}
            </div>
          )}

          {loadError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {loadError}
            </div>
          )}

          {isPaid ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-900 space-y-1">
                  <p className="font-bold text-sm">This invoice has been settled</p>
                  <p>
                    Paid on{' '}
                    {invoice.paidAt ? new Date(invoice.paidAt).toLocaleString() : 'recently'}. Net
                    settled: ${invoice.netReceivedAmount.toFixed(2)} {invoice.currency} (Fee: $
                    {invoice.feeAmount.toFixed(2)}).
                  </p>
                </div>
              </div>

              {invoice.captures.length > 0 && (
                <div className="border border-slate-200 rounded-xl p-4 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-700 uppercase tracking-wider">
                    <Receipt className="w-4 h-4 text-[#0070BA]" />
                    <span>Capture Ledger</span>
                  </div>
                  {invoice.captures.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between text-xs py-1.5 border-t border-slate-100"
                    >
                      <div>
                        <div className="font-mono font-semibold text-slate-800">{c.paypalCaptureId}</div>
                        <div className="text-slate-500">
                          {new Date(c.capturedAt).toLocaleString()} • Status: {c.status}
                        </div>
                      </div>
                      <div className="text-right font-semibold text-slate-900">
                        ${c.grossAmount.toFixed(2)} {c.currency}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <button
                onClick={() => navigate('/invoices')}
                className="w-full py-3 rounded-full bg-[#0070BA] hover:bg-[#005EA6] text-white text-sm font-bold cursor-pointer"
              >
                Return to DevFlow Invoices
              </button>
            </div>
          ) : isCancelled ? (
            <div className="p-4 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 space-y-3">
              <p className="font-semibold">This invoice was cancelled and can no longer be paid.</p>
              <button
                onClick={() => navigate('/invoices')}
                className="py-2.5 px-5 rounded-full bg-slate-800 text-white font-semibold cursor-pointer"
              >
                Return to DevFlow
              </button>
            </div>
          ) : (
            <>
              {/* Sandbox Buyer Account */}
              <div className="space-y-2">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                  Sandbox Buyer Account
                </label>
                <input
                  type="email"
                  value={buyerEmail}
                  onChange={(e) => setBuyerEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-hidden focus:ring-2 focus:ring-[#0070BA]"
                  placeholder="sb-buyer@personal.example.com"
                />
              </div>

              {/* Sandbox Funding Sources */}
              <div className="space-y-2.5">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                  Pay With (Sandbox Funding Source)
                </label>
                <div className="space-y-2">
                  {invoice.sandboxBuyerPresets.map((preset) => {
                    const selected = preset.id === selectedFundingId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSelectedFundingId(preset.id)}
                        className={`w-full text-left p-3.5 rounded-xl border transition-all flex items-center gap-3 cursor-pointer ${
                          selected
                            ? 'border-[#0070BA] bg-blue-50/70 ring-1 ring-[#0070BA]'
                            : 'border-slate-200 hover:border-slate-300 bg-white'
                        }`}
                      >
                        <div className="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center text-[#003087] shrink-0">
                          {preset.type === 'PAYPAL_BALANCE' ? (
                            <Wallet className="w-4 h-4" />
                          ) : preset.type === 'CARD' ? (
                            <CreditCard className="w-4 h-4" />
                          ) : (
                            <Building2 className="w-4 h-4" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-semibold text-slate-900">{preset.label}</div>
                          <div className="text-xs text-slate-500 truncate">{preset.detail}</div>
                        </div>
                        <div
                          className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                            selected ? 'border-[#0070BA]' : 'border-slate-300'
                          }`}
                        >
                          {selected && <div className="w-2 h-2 rounded-full bg-[#0070BA]" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {!invoice.canPay && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                  {!invoice.simulationAllowed
                    ? 'Sandbox simulation is disabled in this environment.'
                    : 'Only the project client or owner account can authorize payment on this invoice.'}
                </div>
              )}

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-2">
                <button
                  type="button"
                  disabled={!invoice.canPay || submitting}
                  onClick={() => handleSandboxPay('PAID')}
                  className="w-full py-3.5 px-6 rounded-full bg-[#FFC439] hover:bg-[#F5BA2E] disabled:opacity-50 text-[#003087] font-extrabold text-sm shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  {submitting ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  <span>
                    Complete Sandbox Purchase (${invoice.amount.toFixed(2)} {invoice.currency})
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!invoice.canPay || submitting}
                  onClick={() => handleSandboxPay('DENIED')}
                  className="w-full py-2.5 px-4 rounded-full border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 font-semibold text-xs transition-colors cursor-pointer"
                >
                  Simulate Funding Decline (INSTRUMENT_DECLINED)
                </button>
              </div>
            </>
          )}
        </div>

        {/* Right: Order & Fee Summary */}
        <aside className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">Order Summary</h2>
            <Lock className="w-4 h-4 text-slate-400" />
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Merchant</span>
              <span className="font-semibold text-slate-900">DevFlow Platform Escrow</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Project</span>
              <span className="font-semibold text-slate-900">{invoice.project.title || 'Project'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Milestone</span>
              <span className="font-semibold text-slate-900 text-right max-w-[60%]">
                {invoice.milestone.title || 'Deliverable'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Beneficiary</span>
              <span className="font-mono text-slate-700">{invoice.beneficiaryEmail}</span>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Invoice Total</span>
              <span className="font-semibold text-slate-900">
                ${invoice.amount.toFixed(2)} {invoice.currency}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Simulated PayPal Fee (2.9% + $0.30)</span>
              <span className="text-slate-600">
                ${(invoice.feeAmount > 0 ? invoice.feeAmount : invoice.estimatedFee).toFixed(2)}{' '}
                {invoice.currency}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2 text-sm font-bold text-slate-900">
              <span>Net Milestone Settlement</span>
              <span>
                $
                {(
                  invoice.amount -
                  (invoice.feeAmount > 0 ? invoice.feeAmount : invoice.estimatedFee)
                ).toFixed(2)}{' '}
                {invoice.currency}
              </span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-500 leading-relaxed">
            Simulated PayPal Sandbox environment: No real funds are transferred. Completing purchase
            records a verified <span className="font-mono">PaymentCapture</span> and{' '}
            <span className="font-mono">PAYMENT.CAPTURE.COMPLETED</span> webhook event in DevFlow.
          </div>
        </aside>
      </main>
    </div>
  );
};
