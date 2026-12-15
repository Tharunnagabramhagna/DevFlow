import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubInstallationStatus, Role } from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/config/database';
import { env } from '../src/config/env';
import { hashToken, encryptSecret } from '../src/utils/crypto';

vi.mock('../src/config/database', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    oAuthState: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    oAuthExchangeCode: {
      create: vi.fn(),
    },
    gitHubAppInstallation: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    project: {
      findMany: vi.fn(),
    },
  },
}));

function signTestJwt(userId: string, email: string, role: Role = Role.DEVELOPER): string {
  return jwt.sign({ sub: userId, email, role, isGuest: false }, env.JWT_SECRET, { expiresIn: '1h' });
}

describe('Direct GitHub Authorization, Separation of States & Account Isolation', () => {
  const dev1Token = signTestJwt('user-dev-1', 'dev1@devflow.test', Role.DEVELOPER);
  const dev2Token = signTestJwt('user-dev-2', 'dev2@devflow.test', Role.DEVELOPER);

  let originalFetch: typeof global.fetch;
  let envSnapshot: Record<string, string | undefined>;

  beforeEach(() => {
    vi.clearAllMocks();
    originalFetch = global.fetch;
    envSnapshot = {
      GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID,
      GITHUB_CLIENT_SECRET: env.GITHUB_CLIENT_SECRET,
      GITHUB_CALLBACK_URL: env.GITHUB_CALLBACK_URL,
      GITHUB_APP_ID: env.GITHUB_APP_ID,
      GITHUB_APP_SLUG: env.GITHUB_APP_SLUG,
      GITHUB_APP_PRIVATE_KEY: env.GITHUB_APP_PRIVATE_KEY,
      GITHUB_APP_ALLOWED_ACCOUNT_ID: env.GITHUB_APP_ALLOWED_ACCOUNT_ID,
      CLIENT_URL: env.CLIENT_URL,
    };

    (env as any).GITHUB_CLIENT_ID = 'gh-client-id';
    (env as any).GITHUB_CLIENT_SECRET = 'gh-client-secret';
    (env as any).GITHUB_CALLBACK_URL = 'http://localhost:3001/api/auth/github/callback';
    (env as any).CLIENT_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    Object.entries(envSnapshot).forEach(([key, value]) => {
      (env as any)[key] = value;
    });
  });

  it('authorizes a signed-in developer identity with no DevFlow project, narrowest OAuth scopes, and binds state cookie', async () => {
    (prisma.oAuthState.create as any).mockResolvedValue({ id: 'os-connect-1' });

    const initRes = await request(app)
      .post('/api/github/oauth/connect')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({ returnPath: '/integrations' });

    expect(initRes.status).toBe(200);
    const authorizeUrl = new URL(initRes.body.authorizeUrl);
    expect(authorizeUrl.origin).toBe('https://github.com');
    // Least privilege: basic account authorization requests identity-only scopes (no broad repo grant)
    expect(authorizeUrl.searchParams.get('scope')).toBe('read:user user:email');
    const rawState = authorizeUrl.searchParams.get('state')!;
    expect(rawState).toBeTruthy();

    (prisma.oAuthState.findUnique as any).mockResolvedValue({
      id: 'os-connect-1',
      stateHash: hashToken(rawState),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    (prisma.oAuthState.update as any).mockResolvedValue({ id: 'os-connect-1' });
    (prisma.user.findUnique as any).mockImplementation(async ({ where }: any) => {
      if (where.id === 'user-dev-1') {
        return {
          id: 'user-dev-1',
          role: Role.DEVELOPER,
          githubId: '445566',
          githubAccessToken: null,
          githubUsername: 'noah-dev',
          githubScopes: 'read:user user:email',
          githubConnectedAt: new Date(),
        };
      }
      if (where.githubId === '445566') return null;
      return null;
    });
    (prisma.user.update as any).mockResolvedValue({ id: 'user-dev-1' });

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'gho_dev1_identity_only_token', scope: 'read:user user:email' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 445566, login: 'noah-dev', name: 'Noah Patel', avatar_url: null }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    const cbRes = await request(app)
      .get(`/api/auth/github/callback?code=gh-code&state=${encodeURIComponent(rawState)}`)
      .set('Cookie', [`devflow_oauth_state=${rawState}`]);

    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toBe('http://localhost:3000/#/integrations?github=connected');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-dev-1' },
        data: expect.objectContaining({
          githubId: '445566',
          githubAccessToken: null,
          githubUsername: 'noah-dev',
          githubScopes: 'read:user user:email',
        }),
      })
    );

    // Calling legacy OAuth repo listing with identity-only authorization must fail explicitly with 403 GITHUB_REPO_SCOPE_REQUIRED
    const legacyReposRes = await request(app)
      .get('/api/github/repos')
      .set('Authorization', `Bearer ${dev1Token}`);
    expect(legacyReposRes.status).toBe(403);
    expect(legacyReposRes.body.error.code).toBe('GITHUB_REPO_SCOPE_REQUIRED');
  });

  it('requires explicit scopeMode=repo escalation for legacy OAuth repo grant and allows another developer identity under App allowlist', async () => {
    (prisma.oAuthState.create as any).mockResolvedValue({ id: 'os-repo-1' });
    const repoInitRes = await request(app)
      .post('/api/github/oauth/connect')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({ returnPath: '/integrations', scopeMode: 'repo' });

    expect(repoInitRes.status).toBe(200);
    const repoAuthUrl = new URL(repoInitRes.body.authorizeUrl);
    expect(repoAuthUrl.searchParams.get('scope')).toBe('read:user user:email repo');
    const rawState = repoAuthUrl.searchParams.get('state')!;

    (prisma.oAuthState.findUnique as any).mockResolvedValue({
      id: 'os-repo-1',
      stateHash: hashToken(rawState),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB_REPO',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    (prisma.oAuthState.update as any).mockResolvedValue({ id: 'os-repo-1' });
    (prisma.user.findUnique as any).mockImplementation(async ({ where }: any) => {
      if (where.id === 'user-dev-1') return { id: 'user-dev-1', role: Role.DEVELOPER };
      return null;
    });

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'gho_only_identity', scope: 'read:user user:email' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 445566, login: 'noah-dev', name: 'Noah Patel', avatar_url: null }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    const insufficientCb = await request(app)
      .get(`/api/auth/github/callback?code=gh-code&state=${encodeURIComponent(rawState)}`)
      .set('Cookie', [`devflow_oauth_state=${rawState}`]);
    expect(insufficientCb.status).toBe(302);
    expect(insufficientCb.headers.location).toBe('http://localhost:3000/#/integrations?github_error=insufficient_scope');

    // Second developer outside GITHUB_APP_ALLOWED_ACCOUNT_ID still keeps identity auth while App allowlist remains enforced
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    (env as any).GITHUB_APP_ID = '5728161';
    (env as any).GITHUB_APP_SLUG = 'devflowwebsite';
    (env as any).GITHUB_APP_PRIVATE_KEY = privateKey;
    (env as any).GITHUB_APP_ALLOWED_ACCOUNT_ID = '777001';

    (prisma.gitHubAppInstallation.findMany as any).mockResolvedValue([]);
    (prisma.user.findUnique as any).mockResolvedValue({
      githubId: '888999',
      githubAccessToken: null,
      githubUsername: 'sam-other-dev',
      githubScopes: 'read:user user:email',
      githubConnectedAt: new Date(),
    });
    (prisma.project.findMany as any).mockResolvedValue([]);

    const dev2ConnRes = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${dev2Token}`);
    expect(dev2ConnRes.status).toBe(200);
    expect(dev2ConnRes.body.github.oauthLinked).toBe(true);
    expect(dev2ConnRes.body.github.oauthRepoAccess).toBe(false);
    expect(dev2ConnRes.body.github.oauthUsername).toBe('sam-other-dev');
    expect(dev2ConnRes.body.github.appRestrictedByAllowlist).toBe(true);
    expect(dev2ConnRes.body.github.appConfigured).toBe(false);
  });

  it('rejects CONNECT_GITHUB callback when state cookie is missing', async () => {
    const rawState = 'state-no-cookie';
    (prisma.oAuthState.findUnique as any).mockResolvedValue({
      id: 'os-connect-2',
      stateHash: hashToken(rawState),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    (prisma.oAuthState.update as any).mockResolvedValue({ id: 'os-connect-2' });

    const cbRes = await request(app)
      .get(`/api/auth/github/callback?code=gh-code&state=${rawState}`);

    expect(cbRes.status).toBe(401);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('never conflates GitHub sign-in with repository access', async () => {
    const rawState = 'login-only-state';
    (prisma.oAuthState.findUnique as any).mockResolvedValue({
      id: 'os-login-1',
      stateHash: hashToken(rawState),
      pkceVerifier: null,
      purpose: 'LOGIN',
      initiatingUserId: null,
      returnPath: null,
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    (prisma.oAuthState.update as any).mockResolvedValue({ id: 'os-login-1' });
    (prisma.user.findUnique as any).mockResolvedValue(null);
    (prisma.user.create as any).mockResolvedValue({
      id: 'usr-login-only',
      email: 'loginonly@example.test',
      githubId: '991122',
    });
    (prisma.oAuthExchangeCode.create as any).mockResolvedValue({ id: 'oec-1' });

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'gho_login_only', scope: 'read:user user:email' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 991122, login: 'signin-user', name: 'Sign In', avatar_url: null }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user/emails') {
        return new Response(
          JSON.stringify([{ email: 'loginonly@example.test', primary: true, verified: true }]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    const res = await request(app)
      .get(`/api/auth/github/callback?code=gh-code&state=${rawState}`)
      .set('Cookie', [`devflow_oauth_state=${rawState}`]);

    expect(res.status).toBe(302);
    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          githubId: '991122',
          githubAccessToken: null,
          githubConnectedAt: null,
          githubScopes: 'read:user user:email',
        }),
      })
    );
  });

  it('redirects canceled OAuth and App consent cleanly back to /#/integrations?github_error=...', async () => {
    const rawState = 'cancel-state';
    (prisma.oAuthState.findUnique as any).mockResolvedValue({
      id: 'os-cancel',
      stateHash: hashToken(rawState),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() - 1000), // even if expired, peek determines returnPath
    });

    const oauthCancel = await request(app).get(
      `/api/auth/github/callback?error=access_denied&state=${rawState}`
    );
    expect(oauthCancel.status).toBe(302);
    expect(oauthCancel.headers.location).toBe(
      'http://localhost:3000/#/integrations?github_error=access_denied'
    );

    (prisma.oAuthState.findUnique as any).mockResolvedValue({
      id: 'os-app-cancel',
      stateHash: hashToken(rawState),
      purpose: 'INSTALL_GITHUB_APP',
      returnPath: '/integrations',
    });

    const appCancel = await request(app)
      .get(`/api/github/app/setup?error=access_denied&state=${rawState}`)
      .set('Accept', 'text/html');
    expect(appCancel.status).toBe(302);
    expect(appCancel.headers.location).toBe(
      'http://localhost:3000/#/integrations?github_error=access_denied'
    );
  });

  it('isolates /api/telemetry/connections per user and reports honest unconfigured state', async () => {
    (env as any).GITHUB_CLIENT_ID = undefined;
    (env as any).GITHUB_CLIENT_SECRET = undefined;
    (env as any).GITHUB_APP_ID = undefined;
    (env as any).GITHUB_APP_SLUG = undefined;
    (env as any).GITHUB_APP_PRIVATE_KEY = undefined;
    (env as any).GITHUB_APP_ALLOWED_ACCOUNT_ID = undefined;

    (prisma.gitHubAppInstallation.findMany as any).mockResolvedValue([]);
    (prisma.user.findUnique as any).mockResolvedValue({
      githubId: null,
      githubAccessToken: null,
      githubUsername: null,
      githubScopes: null,
    });
    (prisma.project.findMany as any).mockResolvedValue([]);

    const unconfiguredRes = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${dev1Token}`);

    expect(unconfiguredRes.status).toBe(200);
    expect(unconfiguredRes.body.github.app).toBe('not-installed');
    expect(unconfiguredRes.body.github.appConfigured).toBe(false);
    expect(unconfiguredRes.body.github.oauthConfigured).toBe(false);
    expect(unconfiguredRes.body.github.oauthLinked).toBe(false);
    expect(unconfiguredRes.body.github.authorizedRepos).toEqual([]);

    // User 2 must only query with userId: 'user-dev-2' and never see User 1's installation or OAuth
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    (env as any).GITHUB_APP_ID = '5728161';
    (env as any).GITHUB_APP_SLUG = 'devflowwebsite';
    (env as any).GITHUB_APP_PRIVATE_KEY = privateKey;
    (env as any).GITHUB_APP_ALLOWED_ACCOUNT_ID = '777001';

    (prisma.gitHubAppInstallation.findMany as any).mockImplementation(async ({ where }: any) => {
      if (where.userId === 'user-dev-1') {
        return [
          {
            id: 'inst-1',
            installationId: 9901,
            status: GitHubInstallationStatus.ACTIVE,
            accountId: 777001,
            accountLogin: 'noah-dev',
            accountType: 'User',
            repositorySelection: 'selected',
            authorizedRepos: [{ githubRepoId: 42, fullName: 'noah-dev/private-repo', defaultBranch: 'main', isPrivate: true }],
          },
        ];
      }
      return [];
    });
    (prisma.user.findUnique as any).mockImplementation(async ({ where }: any) => {
      if (where.id === 'user-dev-1') {
        return {
          githubId: '777001',
          githubAccessToken: encryptSecret('gho_secret'),
          githubUsername: 'noah-dev',
          githubScopes: 'read:user user:email repo',
        };
      }
      return {
        githubId: null,
        githubAccessToken: null,
        githubUsername: null,
        githubScopes: null,
      };
    });

    const dev1Res = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${dev1Token}`);
    expect(dev1Res.status).toBe(200);
    expect(dev1Res.body.github.oauthLinked).toBe(true);
    expect(dev1Res.body.github.oauthUsername).toBe('noah-dev');
    expect(dev1Res.body.github.authorizedRepos).toHaveLength(1);
    expect(dev1Res.body.github.authorizedRepos[0].fullName).toBe('noah-dev/private-repo');

    const dev2Res = await request(app)
      .get('/api/telemetry/connections')
      .set('Authorization', `Bearer ${dev2Token}`);
    expect(dev2Res.status).toBe(200);
    expect(dev2Res.body.github.oauthLinked).toBe(false);
    expect(dev2Res.body.github.app).toBe('not-installed');
    expect(dev2Res.body.github.authorizedRepos).toEqual([]);
  });

  it('returns GITHUB_NOT_CONFIGURED without leaking env variable names when OAuth creds are missing', async () => {
    (env as any).GITHUB_CLIENT_ID = undefined;
    (env as any).GITHUB_CLIENT_SECRET = undefined;

    const res = await request(app)
      .post('/api/github/oauth/connect')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({ returnPath: '/integrations' });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('GITHUB_NOT_CONFIGURED');
    expect(JSON.stringify(res.body)).not.toContain('GITHUB_CLIENT_ID');
    expect(JSON.stringify(res.body)).not.toContain('GITHUB_CLIENT_SECRET');
  });

  it('rejects expired or missing-cookie OAuth callbacks and never silently links duplicate GitHub identities', async () => {
    // 1. Expired state on HTML browser callback redirects cleanly without modifying any user
    const expiredRaw = 'expired-state-123';
    (prisma.oAuthState.findUnique as any).mockResolvedValueOnce({
      id: 'os-exp',
      stateHash: hashToken(expiredRaw),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() - 60_000),
    });

    const expiredRes = await request(app)
      .get(`/api/auth/github/callback?code=gh-code&state=${expiredRaw}`)
      .set('Accept', 'text/html')
      .set('Cookie', [`devflow_oauth_state=${expiredRaw}`]);
    expect(expiredRes.status).toBe(302);
    expect(expiredRes.headers.location).toBe('http://localhost:3000/#/integrations?github_error=UNAUTHORIZED');
    expect(prisma.user.update).not.toHaveBeenCalled();

    // 2. Duplicate GitHub identity belonging to user-dev-2 cannot be linked onto user-dev-1
    const validRaw = 'dup-identity-state-123';
    (prisma.oAuthState.findUnique as any).mockResolvedValueOnce({
      id: 'os-dup',
      stateHash: hashToken(validRaw),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    (prisma.oAuthState.update as any).mockResolvedValueOnce({ id: 'os-dup' });
    (prisma.user.findUnique as any).mockImplementation(async ({ where }: any) => {
      if (where.id === 'user-dev-1') return { id: 'user-dev-1', role: Role.DEVELOPER };
      if (where.githubId === '445566') return { id: 'user-dev-2', githubId: '445566' };
      return null;
    });

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'gho_dup_token', scope: 'read:user user:email' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 445566, login: 'other-owner', name: 'Other', avatar_url: null }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    const dupRes = await request(app)
      .get(`/api/auth/github/callback?code=gh-code&state=${validRaw}`)
      .set('Accept', 'text/html')
      .set('Cookie', [`devflow_oauth_state=${validRaw}`]);
    expect(dupRes.status).toBe(302);
    expect(dupRes.headers.location).toBe('http://localhost:3000/#/integrations?github_error=github_account_in_use');
    expect(prisma.user.update).not.toHaveBeenCalled();

    // 3. Logging out clears pending devflow_oauth_state cookie and arbitrary ?error= params stay sanitized
    const rawErrState = 'sanitized-err-state';
    (prisma.oAuthState.findUnique as any).mockResolvedValueOnce({
      id: 'os-err-sanitize',
      stateHash: hashToken(rawErrState),
      pkceVerifier: null,
      purpose: 'CONNECT_GITHUB',
      initiatingUserId: 'user-dev-1',
      returnPath: '/integrations',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const rawErrorCb = await request(app)
      .get(`/api/auth/github/callback?error=raw_secret_provider_msg&state=${rawErrState}`)
      .set('Cookie', [`devflow_oauth_state=${rawErrState}`]);
    expect(rawErrorCb.status).toBe(302);
    expect(rawErrorCb.headers.location).toBe('http://localhost:3000/#/integrations?github_error=oauth_failed');

    const logoutRes = await request(app).post('/api/auth/logout');
    expect(logoutRes.status).toBe(200);
    const clearedCookies = logoutRes.headers['set-cookie'] as string[];
    expect(clearedCookies.some((c) => c.startsWith('devflow_oauth_state=;'))).toBe(true);
  });
});
