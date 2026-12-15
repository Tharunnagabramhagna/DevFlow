import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import { app } from '../src/app';
import { env } from '../src/config/env';
import { paypalService } from '../src/services/paypal.service';
import { prisma } from '../src/config/database';

vi.mock('../src/config/database', () => ({
  prisma: {
    gitHubAppInstallation: { findMany: vi.fn().mockResolvedValue([]) },
    user: { findUnique: vi.fn().mockResolvedValue({ githubId: null, githubAccessToken: null, githubUsername: null, githubScopes: null, githubConnectedAt: null }) },
    project: { findMany: vi.fn().mockResolvedValue([]) },
    payment: { create: vi.fn(), update: vi.fn() },
  },
}));

function signTestJwt(userId: string, email: string, role: Role) {
  return jwt.sign({ sub: userId, email, role, isGuest: false }, env.JWT_SECRET, { expiresIn: '1h' });
}

describe('PayPal Sandbox Setup Clarity & Admin-Only Connectivity Check', () => {
  const adminToken = signTestJwt('admin-1', 'admin@devflow.test', Role.ADMIN);
  const adminRateToken = signTestJwt('admin-rate-2', 'admin2@devflow.test', Role.ADMIN);
  const devToken = signTestJwt('dev-1', 'dev@devflow.test', Role.FREELANCER);
  const clientToken = signTestJwt('client-1', 'client@devflow.test', Role.CLIENT);

  let envSnapshot: Record<string, string | undefined>;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.gitHubAppInstallation.findMany as any).mockResolvedValue([]);
    (prisma.user.findUnique as any).mockResolvedValue({
      githubId: null,
      githubAccessToken: null,
      githubUsername: null,
      githubScopes: null,
      githubConnectedAt: null,
    });
    (prisma.project.findMany as any).mockResolvedValue([]);
    paypalService.clearVerificationStateForTests();
    envSnapshot = {
      PAYPAL_CLIENT_ID: env.PAYPAL_CLIENT_ID,
      PAYPAL_CLIENT_SECRET: env.PAYPAL_CLIENT_SECRET,
      PAYPAL_BASE_URL: env.PAYPAL_BASE_URL,
      CLIENT_URL: env.CLIENT_URL,
    };
    (env as any).PAYPAL_CLIENT_ID = undefined;
    (env as any).PAYPAL_CLIENT_SECRET = undefined;
    (env as any).PAYPAL_BASE_URL = 'https://api-m.sandbox.paypal.com';
    (env as any).CLIENT_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    paypalService.clearVerificationStateForTests();
    Object.entries(envSnapshot).forEach(([k, v]) => {
      (env as any)[k] = v;
    });
  });

  it('shows Not configured with admin checklist only for Role.ADMIN on /api/telemetry/connections', async () => {
    const devRes = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${devToken}`);
    expect(devRes.status).toBe(200);
    expect(devRes.body.paypal).toBe('not-configured');
    expect(devRes.body.paypalSetup).toMatchObject({
      status: 'not_configured',
      label: 'Not configured',
      invoiceSendingDisabled: true,
      canTestSandbox: false,
      adminChecklist: null,
    });

    const adminRes = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.paypalSetup.canTestSandbox).toBe(true);
    expect(adminRes.body.paypalSetup.adminChecklist).toMatchObject({
      envFiles: ['backend/.env', '.env'],
      variables: ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_BASE_URL', 'PAYPAL_WEBHOOK_ID'],
      sandboxBaseUrl: 'https://api-m.sandbox.paypal.com',
    });
  });

  it('blocks Developer and Client from POST /api/payments/paypal/test-sandbox with 403', async () => {
    const devRes = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${devToken}`)
      .set('Origin', 'http://localhost:3000');
    expect(devRes.status).toBe(403);

    const clientRes = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${clientToken}`)
      .set('Origin', 'http://localhost:3000');
    expect(clientRes.status).toBe(403);
  });

  it('denies guests and anonymous requests without starting OAuth', async () => {
    const guest = jwt.sign({ sub: 'local-guest', role: 'GUEST', isGuest: true }, env.JWT_SECRET);
    const verify = vi.spyOn(paypalService, 'verifySandboxConnection');
    const path = '/api/payments/paypal/test-sandbox';
    await request(app).post(path).set('Authorization', 'Bearer ' + guest).set('Origin',env.CLIENT_URL).expect(403);
    await request(app).post(path).expect(401);
    expect(verify).not.toHaveBeenCalled();
  });

  it('restricts the verification request to the exact Sandbox OAuth endpoint and forbids redirects', async () => {
    env.PAYPAL_CLIENT_ID = 'fixture-id';
    env.PAYPAL_CLIENT_SECRET = 'fixture-secret';
    env.PAYPAL_BASE_URL = 'https://api-m.sandbox.paypal.com/not-oauth';
    const fetchSpy = vi.fn(async (_url: string, _options?: RequestInit) =>
      new Response(JSON.stringify({access_token: '   '}), { status: 200 }));
    global.fetch = fetchSpy as typeof fetch;
    await expect(paypalService.verifySandboxConnection()).rejects.toMatchObject({code:'PAYPAL_LIVE_MODE_REFUSED'});
    expect(fetchSpy).not.toHaveBeenCalled();
    env.PAYPAL_BASE_URL = 'https://api-m.sandbox.paypal.com/';
    await expect(paypalService.verifySandboxConnection()).rejects.toMatchObject({code:'PAYPAL_SANDBOX_INVALID_RESPONSE'});
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token');
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({
      method:'POST', redirect:'error', body:'grant_type=client_credentials',
    });
  });

  it('returns 503 PAYPAL_NOT_CONFIGURED when credentials are missing', async () => {
    const res = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PAYPAL_NOT_CONFIGURED');
  });

  it('refuses live PayPal endpoints before any outbound fetch and transitions to Setup failed', async () => {
    (env as any).PAYPAL_CLIENT_ID = 'live_client_id_value';
    (env as any).PAYPAL_CLIENT_SECRET = 'live_client_secret_value';
    (env as any).PAYPAL_BASE_URL = 'https://api-m.paypal.com';

    const fetchSpy = vi.fn();
    global.fetch = fetchSpy as any;

    const res = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Origin', 'http://localhost:3000');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PAYPAL_LIVE_MODE_REFUSED');
    expect(fetchSpy).not.toHaveBeenCalled();

    const connRes = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(connRes.body.paypalSetup.status).toBe('failed');
    expect(connRes.body.paypalSetup.label).toBe('Setup failed');
    expect(JSON.stringify(connRes.body)).not.toContain('live_client_id_value');
    expect(JSON.stringify(connRes.body)).not.toContain('live_client_secret_value');
  });

  it('verifies Sandbox OAuth only, updates status to Verified in Sandbox, and leaks zero secrets or payments', async () => {
    (env as any).PAYPAL_CLIENT_ID = 'sb_client_id_12345';
    (env as any).PAYPAL_CLIENT_SECRET = 'sb_client_secret_67890';
    (env as any).PAYPAL_BASE_URL = 'https://api-m.sandbox.paypal.com';

    const connBefore = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(connBefore.body.paypalSetup.status).toBe('unverified');
    expect(connBefore.body.paypalSetup.label).toBe('Configured but unverified');

    const fetchSpy = vi.fn(async (url: string) => {
      expect(url).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token');
      return new Response(
        JSON.stringify({ access_token: 'secret_sb_oauth_token_value', token_type: 'Bearer', expires_in: 3200 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    global.fetch = fetchSpy as any;

    const testRes = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Origin', 'http://localhost:3000');

    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({
      status: 'verified',
      label: 'Verified in Sandbox',
      mode: 'sandbox',
      invoiceSendingDisabled: true,
    });
    const serialized = JSON.stringify(testRes.body);
    expect(serialized).not.toContain('sb_client_id_12345');
    expect(serialized).not.toContain('sb_client_secret_67890');
    expect(serialized).not.toContain('secret_sb_oauth_token_value');
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.payment.update).not.toHaveBeenCalled();
  });

  it('marks state as Setup failed on 401 OAuth rejection and rate-limits repeated admin checks', async () => {
    (env as any).PAYPAL_CLIENT_ID = 'bad_sb_id_999';
    (env as any).PAYPAL_CLIENT_SECRET = 'bad_sb_secret_999';
    (env as any).PAYPAL_BASE_URL = 'https://api-m.sandbox.paypal.com';

    global.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 })) as any;

    const res = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${adminRateToken}`)
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('PAYPAL_SANDBOX_AUTH_FAILED');
    expect(JSON.stringify(res.body)).not.toContain('bad_sb_id_999');
    expect(JSON.stringify(res.body)).not.toContain('bad_sb_secret_999');

    const connAfter = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${adminRateToken}`);
    expect(connAfter.body.paypalSetup.status).toBe('failed');
    expect(connAfter.body.paypalSetup.label).toBe('Setup failed');

    // Rate limiter allows max 5 per minute per admin user; we ran 1 above, run 4 more + 1 blocked
    for (let i = 0; i < 4; i++) {
      await request(app)
        .post('/api/payments/paypal/test-sandbox')
        .set('Authorization', `Bearer ${adminRateToken}`)
        .set('Origin', 'http://localhost:3000');
    }
    const throttled = await request(app)
      .post('/api/payments/paypal/test-sandbox')
      .set('Authorization', `Bearer ${adminRateToken}`)
      .set('Origin', 'http://localhost:3000');
    expect(throttled.status).toBe(429);
    expect(throttled.body.error.code).toBe('PAYPAL_TEST_RATE_LIMITED');
  });
});
