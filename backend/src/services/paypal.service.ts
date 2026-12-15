import crypto from 'crypto';
import { env } from '../config/env';
import { AppError, BadRequestError, InternalServerError, UnauthorizedError } from '../utils/errors';
import logger from '../utils/logger';

export type PayPalSetupStatus = 'not_configured' | 'unverified' | 'verified' | 'failed';

export interface PayPalSetupState {
  status: PayPalSetupStatus;
  label: 'Not configured' | 'Configured but unverified' | 'Verified in Sandbox' | 'Setup failed';
  sandboxEndpoint: boolean;
  invoiceSendingDisabled: boolean;
  simulated?: boolean;
  verifiedAt: string | null;
  diagnostic: string | null;
}

const SANDBOX_ALLOWED_ORIGINS = new Set([
  'https://api-m.sandbox.paypal.com',
  'https://api.sandbox.paypal.com',
]);

export function isPayPalSandboxUrl(urlString?: string): boolean {
  if (!urlString) return false;
  try {
    const url = new URL(urlString);
    return SANDBOX_ALLOWED_ORIGINS.has(url.origin) && url.href === url.origin + '/';
  } catch {
    return false;
  }
}

export interface PayPalOAuthToken {
  access_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number; // Timestamp in ms
}

export interface PayPalInvoiceItem {
  name: string;
  quantity: string;
  unit_amount: {
    currency_code: string;
    value: string;
  };
  description?: string;
}

export interface CreateInvoicePayload {
  invoiceNumber: string;
  currency: string;
  recipientEmail: string;
  recipientName?: string;
  items: PayPalInvoiceItem[];
  memo?: string;
  note?: string;
}

export interface PayPalInvoiceResponse {
  id: string;
  status: string;
  href?: string;
  detail?: {
    invoice_number: string;
    invoice_date: string;
    currency_code: string;
  };
}

export interface VerifyWebhookParams {
  authAlgo: string;
  certUrl: string;
  transmissionId: string;
  transmissionSig: string;
  transmissionTime: string;
  webhookId?: string;
  webhookEvent: Record<string, unknown>;
}

export class PayPalService {
  private clientIdOverride?: string;
  private clientSecretOverride?: string;
  private baseUrlOverride?: string;
  private cachedToken: PayPalOAuthToken | null = null;
  private cachedFingerprint: string | null = null;
  private verificationState: {
    fingerprint: string;
    status: 'verified' | 'failed';
    verifiedAt: string | null;
    diagnostic: string | null;
  } | null = null;

  get baseUrl(): string {
    return this.baseUrlOverride !== undefined
      ? this.baseUrlOverride
      : env.PAYPAL_BASE_URL || 'https://api-m.sandbox.paypal.com';
  }

  set baseUrl(value: string) {
    this.baseUrlOverride = value;
  }

  get clientId(): string | undefined {
    return this.clientIdOverride !== undefined ? this.clientIdOverride : env.PAYPAL_CLIENT_ID;
  }

  set clientId(value: string | undefined) {
    this.clientIdOverride = value;
  }

  get clientSecret(): string | undefined {
    return this.clientSecretOverride !== undefined
      ? this.clientSecretOverride
      : env.PAYPAL_CLIENT_SECRET;
  }

  set clientSecret(value: string | undefined) {
    this.clientSecretOverride = value;
  }

  private getConfig(): { baseUrl: string; clientId?: string; clientSecret?: string } {
    return {
      baseUrl: this.baseUrl,
      clientId: this.clientId,
      clientSecret: this.clientSecret,
    };
  }

  private getConfigFingerprint(): string {
    const { baseUrl, clientId, clientSecret } = this.getConfig();
    return crypto
      .createHash('sha256')
      .update(`${clientId?.trim() || ''}:${clientSecret?.trim() || ''}:${baseUrl}`)
      .digest('hex');
  }

  /**
   * Returns true if valid PayPal credentials are configured.
   * Rejects undefined, empty strings, whitespace-only values, and template/example placeholders.
   */
  isConfigured(): boolean {
    const { clientId, clientSecret } = this.getConfig();
    const id = clientId?.trim();
    const secret = clientSecret?.trim();

    if (!id || !secret) {
      return false;
    }

    const isPlaceholder = (val: string): boolean => {
      const lower = val.toLowerCase();
      return (
        lower.startsWith('your_paypal_') ||
        lower.startsWith('your_') ||
        lower.includes('placeholder') ||
        lower === 'example' ||
        lower.includes('example_')
      );
    };

    if (isPlaceholder(id) || isPlaceholder(secret)) {
      return false;
    }

    return true;
  }

  /**
   * Returns true when real PayPal credentials are not configured and the built-in
   * PayPal Sandbox Simulator is explicitly enabled via PAYPAL_SIMULATION_ENABLED=true.
   */
  isSimulationEnabled(): boolean {
    if (this.isConfigured()) {
      return false;
    }
    return Boolean(env.PAYPAL_SIMULATION_ENABLED);
  }

  private getSandboxHostedInvoiceUrl(invoiceId: string): string {
    const clientUrl = (env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');
    return `${clientUrl}/#/paypal-sandbox/invoice/${encodeURIComponent(invoiceId)}`;
  }

  getSetupState(): PayPalSetupState {
    const { baseUrl } = this.getConfig();
    const sandboxEndpoint = isPayPalSandboxUrl(baseUrl);
    if (!this.isConfigured()) {
      if (this.isSimulationEnabled()) {
        return {
          status: 'verified',
          label: 'Verified in Sandbox',
          sandboxEndpoint: true,
          invoiceSendingDisabled: false,
          simulated: true,
          verifiedAt: new Date().toISOString(),
          diagnostic: 'Built-in PayPal Sandbox Simulator is active.',
        };
      }
      return {
        status: 'not_configured',
        label: 'Not configured',
        sandboxEndpoint,
        invoiceSendingDisabled: true,
        verifiedAt: null,
        diagnostic: null,
      };
    }

    const fingerprint = this.getConfigFingerprint();
    if (this.verificationState && this.verificationState.fingerprint === fingerprint) {
      return {
        status: this.verificationState.status,
        label: this.verificationState.status === 'verified' ? 'Verified in Sandbox' : 'Setup failed',
        sandboxEndpoint,
        invoiceSendingDisabled: true,
        verifiedAt: this.verificationState.verifiedAt,
        diagnostic: this.verificationState.diagnostic,
      };
    }

    return {
      status: 'unverified',
      label: 'Configured but unverified',
      sandboxEndpoint,
      invoiceSendingDisabled: true,
      verifiedAt: null,
      diagnostic: sandboxEndpoint
        ? null
        : 'Configured PAYPAL_BASE_URL is not a PayPal Sandbox endpoint.',
    };
  }

  /**
   * Admin-only explicit PayPal Sandbox connectivity check.
   * Refuses live endpoints, performs OAuth client-credentials verification only,
   * never creates or sends invoices or moves money, and never returns or logs secrets.
   */
  async verifySandboxConnection(): Promise<PayPalSetupState> {
    const { baseUrl, clientId, clientSecret } = this.getConfig();
    const fingerprint = this.getConfigFingerprint();

    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'PAYPAL_NOT_CONFIGURED',
        'PayPal Sandbox credentials are not configured on this server.'
      );
    }

    if (!isPayPalSandboxUrl(baseUrl)) {
      const diagnostic = 'Live PayPal endpoints are refused. Set PAYPAL_BASE_URL to https://api-m.sandbox.paypal.com.';
      this.verificationState = {
        fingerprint,
        status: 'failed',
        verifiedAt: null,
        diagnostic,
      };
      throw new AppError(400, 'PAYPAL_LIVE_MODE_REFUSED', diagnostic);
    }

    const authHeader = Buffer.from(`${clientId!.trim()}:${clientSecret!.trim()}`).toString('base64');

    try {
      const endpoint = new URL('/v1/oauth2/token', baseUrl);
      const response = await fetch(endpoint.href, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        const diagnostic =
          response.status === 401 || response.status === 403
            ? 'PayPal Sandbox rejected the configured client credentials. Check PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET.'
            : `PayPal Sandbox returned HTTP ${response.status} during OAuth check.`;
        this.verificationState = {
          fingerprint,
          status: 'failed',
          verifiedAt: null,
          diagnostic,
        };
        logger.warn('PayPal Sandbox verification rejected', { status: response.status });
        throw new AppError(
          response.status === 401 || response.status === 403 ? 401 : 502,
          'PAYPAL_SANDBOX_AUTH_FAILED',
          diagnostic
        );
      }

      const data = (await response.json()) as { access_token?: string };
      if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
        const diagnostic = 'PayPal Sandbox OAuth response did not include an access token.';
        this.verificationState = {
          fingerprint,
          status: 'failed',
          verifiedAt: null,
          diagnostic,
        };
        throw new AppError(502, 'PAYPAL_SANDBOX_INVALID_RESPONSE', diagnostic);
      }

      const verifiedAt = new Date().toISOString();
      this.verificationState = {
        fingerprint,
        status: 'verified',
        verifiedAt,
        diagnostic: null,
      };
      return this.getSetupState();
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      const diagnostic = 'Unable to reach the PayPal Sandbox OAuth endpoint. Verify network connectivity and retry.';
      this.verificationState = {
        fingerprint,
        status: 'failed',
        verifiedAt: null,
        diagnostic,
      };
      logger.warn('PayPal Sandbox connection check failed');
      throw new AppError(502, 'PAYPAL_SANDBOX_UNREACHABLE', diagnostic);
    }
  }

  clearVerificationStateForTests(): void {
    this.verificationState = null;
    this.cachedToken = null;
    this.cachedFingerprint = null;
  }

  /**
   * Acquires or reuses an OAuth 2.0 access token with an expiration buffer.
   */
  async getAccessToken(): Promise<string> {
    const { baseUrl, clientId, clientSecret } = this.getConfig();
    const fingerprint = this.getConfigFingerprint();

    // Return cached token if valid (with 60-second safety buffer)
    if (
      this.cachedToken &&
      this.cachedFingerprint === fingerprint &&
      Date.now() < this.cachedToken.expires_at - 60000
    ) {
      return this.cachedToken.access_token;
    }

    if (!this.isConfigured()) {
      if (env.NODE_ENV === 'test' || this.isSimulationEnabled()) {
        // Safe mock token for testing and PayPal Sandbox Simulator without live credentials
        return `mock_sandbox_access_token_${crypto.randomBytes(6).toString('hex')}`;
      }
      throw new InternalServerError('PayPal API credentials are not configured');
    }

    const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    try {
      const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Failed to acquire PayPal OAuth token', { status: response.status, errorText });
        throw new UnauthorizedError('PayPal OAuth authentication failed');
      }

      const data = (await response.json()) as { access_token: string; token_type: string; expires_in: number };
      this.cachedFingerprint = fingerprint;
      this.cachedToken = {
        access_token: data.access_token,
        token_type: data.token_type,
        expires_in: data.expires_in,
        expires_at: Date.now() + data.expires_in * 1000,
      };

      return this.cachedToken.access_token;
    } catch (err: any) {
      if (err instanceof UnauthorizedError) throw err;
      logger.error('PayPal OAuth request error', { error: err.message });
      throw new InternalServerError('Failed to connect to PayPal OAuth service');
    }
  }

  /**
   * Creates a draft invoice in PayPal Invoicing v2.
   * Includes idempotency key header: PayPal-Request-Id.
   */
  async createInvoice(payload: CreateInvoicePayload, idempotencyKey: string): Promise<PayPalInvoiceResponse> {
    const token = await this.getAccessToken();

    if (this.isSimulationEnabled() || (!this.isConfigured() && env.NODE_ENV === 'test')) {
      const invoiceId = this.isSimulationEnabled()
        ? `INV2-SBX-${crypto.randomUUID().slice(0, 8).toUpperCase()}`
        : `INV2-MOCK-${Date.now()}`;
      return {
        id: invoiceId,
        status: 'DRAFT',
        href: this.isSimulationEnabled()
          ? this.getSandboxHostedInvoiceUrl(invoiceId)
          : `https://www.sandbox.paypal.com/invoice/payerView/details/${invoiceId}`,
        detail: {
          invoice_number: payload.invoiceNumber,
          invoice_date: new Date().toISOString().split('T')[0],
          currency_code: payload.currency,
        },
      };
    }

    const body = {
      detail: {
        invoice_number: payload.invoiceNumber,
        invoice_date: new Date().toISOString().split('T')[0],
        currency_code: payload.currency,
        note: payload.note || 'DevFlow Milestone Delivery Invoice',
        memo: payload.memo || 'Milestone delivery via DevFlow',
      },
      invoicer: {
        name: {
          given_name: 'DevFlow',
          surname: 'Platform',
        },
      },
      primary_recipients: [
        {
          billing_info: {
            email_address: payload.recipientEmail,
            name: {
              given_name: payload.recipientName || 'Client',
            },
          },
        },
      ],
      items: payload.items,
    };

    const response = await fetch(`${this.baseUrl}/v2/invoicing/invoices`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'PayPal-Request-Id': idempotencyKey,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('PayPal invoice creation failed', { status: response.status, errorText });
      throw new BadRequestError(`PayPal invoice creation failed: ${errorText}`);
    }

    return (await response.json()) as PayPalInvoiceResponse;
  }

  /**
   * Sends a draft invoice to the recipient.
   */
  async sendInvoice(invoiceId: string): Promise<{ success: boolean; invoiceUrl?: string }> {
    const token = await this.getAccessToken();

    if (this.isSimulationEnabled() || (!this.isConfigured() && env.NODE_ENV === 'test')) {
      return {
        success: true,
        invoiceUrl: this.isSimulationEnabled()
          ? this.getSandboxHostedInvoiceUrl(invoiceId)
          : `https://www.sandbox.paypal.com/invoice/payerView/details/${invoiceId}`,
      };
    }

    const response = await fetch(`${this.baseUrl}/v2/invoicing/invoices/${invoiceId}/send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ send_to_recipient: true }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('PayPal invoice send failed', { invoiceId, status: response.status, errorText });
      throw new BadRequestError(`PayPal invoice send failed: ${errorText}`);
    }

    const invoiceUrl = `https://www.sandbox.paypal.com/invoice/payerView/details/${invoiceId}`;
    return { success: true, invoiceUrl };
  }

  /**
   * Retrieves an invoice from PayPal by its ID.
   */
  async getInvoice(invoiceId: string): Promise<any> {
    const token = await this.getAccessToken();

    if (this.isSimulationEnabled() || (!this.isConfigured() && env.NODE_ENV === 'test')) {
      return {
        id: invoiceId,
        status: 'SENT',
        detail: { invoice_number: 'INV-SBX-PREVIEW', currency_code: 'USD' },
      };
    }

    const response = await fetch(`${this.baseUrl}/v2/invoicing/invoices/${invoiceId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new BadRequestError(`Failed to fetch PayPal invoice: ${errorText}`);
    }

    return await response.json();
  }

  /**
   * Cancels an unpaid invoice in PayPal.
   */
  async cancelInvoice(invoiceId: string, reason?: string): Promise<{ success: boolean }> {
    const token = await this.getAccessToken();

    if (this.isSimulationEnabled() || (!this.isConfigured() && env.NODE_ENV === 'test')) {
      return { success: true };
    }

    const response = await fetch(`${this.baseUrl}/v2/invoicing/invoices/${invoiceId}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject: 'Invoice Cancelled',
        note: reason || 'Cancelled by project administrator',
        send_to_recipient: true,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('PayPal invoice cancellation failed', { invoiceId, errorText });
      throw new BadRequestError(`PayPal invoice cancel failed: ${errorText}`);
    }

    return { success: true };
  }

  /**
   * Refunds a captured payment.
   * Dispatched with PayPal-Request-Id matching the client's idempotency key.
   */
  async refundCapture(
    captureId: string,
    params: {
      amount: string;
      currency: string;
      note?: string;
    },
    idempotencyKey: string
  ): Promise<{ id: string; status: string; net_amount_breakdown?: any }> {
    const token = await this.getAccessToken();

    if (this.isSimulationEnabled() || (!this.isConfigured() && env.NODE_ENV === 'test')) {
      return {
        id: `REFUND-SBX-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        status: 'COMPLETED',
        net_amount_breakdown: {
          gross_amount: { value: params.amount, currency_code: params.currency },
          paypal_fee: { value: '0.00', currency_code: params.currency },
          net_amount: { value: params.amount, currency_code: params.currency },
        },
      };
    }

    const response = await fetch(`${this.baseUrl}/v2/payments/captures/${captureId}/refund`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'PayPal-Request-Id': idempotencyKey,
      },
      body: JSON.stringify({
        amount: {
          value: params.amount,
          currency_code: params.currency,
        },
        note_to_payer: params.note || 'Milestone refund issued via DevFlow',
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('PayPal capture refund failed', { captureId, status: response.status, errorText });
      throw new BadRequestError(`PayPal refund failed: ${errorText}`);
    }

    return await response.json();
  }

  /**
   * Verifies PayPal webhook signature via PayPal REST endpoint.
   * /v1/notifications/verify-webhook-signature
   */
  async verifyWebhookSignature(params: VerifyWebhookParams): Promise<boolean> {
    if (this.isSimulationEnabled() || (!this.isConfigured() && env.NODE_ENV === 'test')) {
      // In simulation/test mode without credentials: verify required headers are present
      return Boolean(params.authAlgo && params.certUrl && params.transmissionId && params.transmissionSig);
    }

    const webhookId = params.webhookId || env.PAYPAL_WEBHOOK_ID;
    if (!webhookId) {
      logger.warn('PAYPAL_WEBHOOK_ID is not configured; rejecting webhook verification');
      return false;
    }

    const token = await this.getAccessToken();

    try {
      const response = await fetch(`${this.baseUrl}/v1/notifications/verify-webhook-signature`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          auth_algo: params.authAlgo,
          cert_url: params.certUrl,
          transmission_id: params.transmissionId,
          transmission_sig: params.transmissionSig,
          transmission_time: params.transmissionTime,
          webhook_id: webhookId,
          webhook_event: params.webhookEvent,
        }),
      });

      if (!response.ok) {
        logger.error('Webhook signature verification call failed', { status: response.status });
        return false;
      }

      const data = (await response.json()) as { verification_status: string };
      return data.verification_status === 'SUCCESS';
    } catch (err: any) {
      logger.error('Webhook signature verification error', { error: err.message });
      return false;
    }
  }
}

export const paypalService = new PayPalService();

