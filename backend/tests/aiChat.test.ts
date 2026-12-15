import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/config/database';
import { env } from '../src/config/env';
import { GeminiProvider } from '../src/modules/ai/providers/gemini.provider';
import { AI_SESSION_KEY_COOKIE, sessionGeminiKeyStore } from '../src/modules/ai/sessionKey.store';
import { PromptSanitizer } from '../src/modules/ai/promptSanitizer';
import { CombinedEnvSchema } from '../src/config/env';

vi.mock('../src/config/database', () => ({
  prisma: {
    project: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    refreshToken: {
      updateMany: vi.fn(),
    },
  },
}));

function signTestJwt(userId: string, email: string, role: Role | 'GUEST' = Role.FREELANCER, isGuest = false) {
  return jwt.sign({ sub: userId, email, role, isGuest }, env.JWT_SECRET, { expiresIn: '1h' });
}

describe('Gemini AI Chat & Session-Only BYOK Fallback', () => {
  const dev1Token = signTestJwt('chat-user-1', 'dev1@devflow.test', Role.FREELANCER);
  const dev2Token = signTestJwt('chat-user-2', 'dev2@devflow.test', Role.FREELANCER);
  const guestToken = signTestJwt('guest-1', 'guest@devflow.test', 'GUEST', true);

  let envSnapshot: Record<string, string | undefined>;

  beforeEach(() => {
    vi.clearAllMocks();
    sessionGeminiKeyStore.clearAllForTests();
    envSnapshot = {
      AI_PROVIDER: env.AI_PROVIDER,
      GEMINI_API_KEY: env.GEMINI_API_KEY,
      AI_MODEL: env.AI_MODEL,
      CLIENT_URL: env.CLIENT_URL,
    };
    (env as any).AI_PROVIDER = 'disabled';
    (env as any).GEMINI_API_KEY = '';
    (env as any).AI_MODEL = 'gemini-3.5-flash';
    (env as any).CLIENT_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionGeminiKeyStore.clearAllForTests();
    Object.entries(envSnapshot).forEach(([key, value]) => {
      (env as any)[key] = value;
    });
  });

  it('requires authenticated non-guest users on all AI Chat endpoints', async () => {
    expect((await request(app).get('/api/ai/chat/status')).status).toBe(401);
    expect(
      (await request(app).get('/api/ai/chat/status').set('Authorization', `Bearer ${guestToken}`)).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/ai/chat')
          .set('Authorization', `Bearer ${guestToken}`)
          .send({ messages: [{ role: 'user', content: 'Hello' }] })
      ).status
    ).toBe(403);
  });

  it('never fabricates responses or falls back to mock when AI_PROVIDER is mock or disabled', async () => {
    (env as any).AI_PROVIDER = 'mock';
    (env as any).GEMINI_API_KEY = '';

    const statusRes = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.serverConfigured).toBe(false);
    expect(statusRes.body.byokAllowed).toBe(true);
    expect(statusRes.body.activeKeySource).toBe('none');

    const chatRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({ messages: [{ role: 'user', content: 'Summarize my workflow' }] });

    expect(chatRes.status).toBe(503);
    expect(chatRes.body.error.code).toBe('AI_NOT_CONFIGURED');
  });

  it('stores session key strictly in server memory bound to user, never echoes it, and clears on logout or delete', async () => {
    const fakePersonalKey = 'AIzaSyTestPersonalSessionKeyValue12345678';

    // Rejects untrusted origin
    const csrfRes = await request(app)
      .post('/api/ai/chat/session-key')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Origin', 'http://evil.example.test')
      .send({ apiKey: fakePersonalKey });
    expect(csrfRes.status).toBe(403);

    const saveRes = await request(app)
      .post('/api/ai/chat/session-key')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Origin', 'http://localhost:3000')
      .send({ apiKey: fakePersonalKey });

    expect(saveRes.status).toBe(200);
    expect(saveRes.body.active).toBe(true);
    expect(JSON.stringify(saveRes.body)).not.toContain(fakePersonalKey);
    expect(JSON.stringify(saveRes.body)).not.toContain('AIza');

    const setCookies = saveRes.headers['set-cookie'] as string[];
    const sessionCookie = setCookies.find((c) => c.startsWith(`${AI_SESSION_KEY_COOKIE}=`));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).not.toContain(fakePersonalKey);

    const cookiePair = sessionCookie!.split(';')[0];

    // Owner sees active session key (still never echoed)
    const ownerStatus = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Cookie', [cookiePair]);
    expect(ownerStatus.status).toBe(200);
    expect(ownerStatus.body.sessionKeyActive).toBe(true);
    expect(ownerStatus.body.activeKeySource).toBe('session');
    expect(JSON.stringify(ownerStatus.body)).not.toContain(fakePersonalKey);

    // Different user presenting the same cookie cannot access user 1's key
    const otherStatus = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev2Token}`)
      .set('Cookie', [cookiePair]);
    expect(otherStatus.status).toBe(200);
    expect(otherStatus.body.sessionKeyActive).toBe(false);
    expect(otherStatus.body.activeKeySource).toBe('none');

    // Logout clears session key
    await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', [cookiePair]);

    const afterLogout = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Cookie', [cookiePair]);
    expect(afterLogout.body.sessionKeyActive).toBe(false);

    // Re-save and verify explicit DELETE removal
    const save2 = await request(app)
      .post('/api/ai/chat/session-key')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Origin', 'http://localhost:3000')
      .send({ apiKey: fakePersonalKey });
    const cookie2 = (save2.headers['set-cookie'] as string[])[0].split(';')[0];

    const delRes = await request(app)
      .delete('/api/ai/chat/session-key')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', [cookie2]);
    expect(delRes.status).toBe(200);
    expect(delRes.body.active).toBe(false);

    const afterDelete = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Cookie', [cookie2]);
    expect(afterDelete.body.sessionKeyActive).toBe(false);
  });

  it('disables BYOK when app-managed server key is configured', async () => {
    (env as any).AI_PROVIDER = 'gemini';
    (env as any).GEMINI_API_KEY = 'AIzaSyServerManagedKey123456789012345';

    const statusRes = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`);
    expect(statusRes.body.serverConfigured).toBe(true);
    expect(statusRes.body.byokAllowed).toBe(false);
    expect(statusRes.body.activeKeySource).toBe('server');

    const saveRes = await request(app)
      .post('/api/ai/chat/session-key')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Origin', 'http://localhost:3000')
      .send({ apiKey: 'AIzaSyPersonalShouldBeBlocked1234567890' });
    expect(saveRes.status).toBe(409);
    expect(saveRes.body.error.code).toBe('AI_APP_KEY_CONFIGURED');
  });

  it('verifies project access server-side and excludes repository content unless explicitly selected', async () => {
    (env as any).AI_PROVIDER = 'gemini';
    (env as any).GEMINI_API_KEY = 'AIzaSyServerManagedKey123456789012345';

    const spy = vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockResolvedValue({
      reply: 'Here is a read-only checklist. Note: [REDACTED_GEMINI_KEY]',
      modelName: 'gemini-3.5-flash',
      promptTokens: 25,
      completionTokens: 15,
      latencyMs: 12,
    });

    // Unauthorized project denied with 403
    (prisma.project.findUnique as any).mockResolvedValueOnce({
      id: '11111111-1111-4111-8111-111111111111',
      title: 'Secret Project',
      isArchived: false,
      createdById: 'other-owner',
      clientId: 'other-client',
      leadDeveloperId: 'other-dev',
      members: [],
    });

    const deniedRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({
        messages: [{ role: 'user', content: 'Review this project' }],
        projectId: '11111111-1111-4111-8111-111111111111',
        includeContext: { milestones: true, repositorySummary: true },
      });
    expect(deniedRes.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();

    // Authorized project with default includeContext sends NO repository data
    (prisma.project.findUnique as any).mockResolvedValueOnce({
      id: '22222222-2222-4222-8222-222222222222',
      title: 'Atlas Storefront',
      status: 'ACTIVE',
      isArchived: false,
      createdById: 'chat-user-1',
      clientId: null,
      leadDeveloperId: 'chat-user-1',
      githubRepoOwner: 'private-org',
      githubRepoName: 'secret-repo',
      githubCachedData: { commits: [{ shortSha: 'abc1234', message: 'secret commit', author: 'a', date: '2026-01-01' }] },
      members: [],
    });

    const okRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({
        messages: [{ role: 'user', content: 'Draft acceptance criteria' }],
        projectId: '22222222-2222-4222-8222-222222222222',
      });

    expect(okRes.status).toBe(200);
    expect(okRes.body.contextIncluded.repositoryIncluded).toBe(false);
    const callArg = spy.mock.calls[0][0];
    expect(callArg.systemInstruction).not.toContain('secret-repo');
    expect(callArg.systemInstruction).not.toContain('secret commit');
    expect(callArg.systemInstruction).toContain('strictly read-only');
  });

  it('enforces request-size limits, per-user rate limits, and surfaces invalid-key and quota errors', async () => {
    (env as any).AI_PROVIDER = 'gemini';
    (env as any).GEMINI_API_KEY = 'AIzaSyServerManagedKey123456789012345';

    const oversize = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${dev1Token}`)
      .send({ messages: [{ role: 'user', content: 'x'.repeat(4001) }] });
    expect(oversize.status).toBe(400);
    expect(oversize.body.error.code).toBe('VALIDATION_ERROR');

    // Invalid key error classification
    const genSpy = vi.spyOn(GeminiProvider.prototype, 'generateChatReply');
    genSpy.mockRejectedValueOnce(
      Object.assign(new Error('API_KEY_INVALID'), { status: 401 })
    );
    // Test real error mapping by calling provider with mocked client throwing API_KEY_INVALID
    genSpy.mockRestore();

    const provider = new GeminiProvider('AIzaSyFakeKey1234567890123456789012345', 'gemini-3.5-flash');
    (provider as any).client = {
      models: {
        generateContent: vi.fn().mockRejectedValueOnce(new Error('400 API_KEY_INVALID')),
      },
    };
    await expect(
      provider.generateChatReply({
        messages: [{ role: 'user', content: 'Hi' }],
        systemInstruction: 'System',
      })
    ).rejects.toMatchObject({ code: 'AI_INVALID_KEY', statusCode: 401 });

    (provider as any).client = {
      models: {
        generateContent: vi.fn().mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED quota exceeded')),
      },
    };
    await expect(
      provider.generateChatReply({
        messages: [{ role: 'user', content: 'Hi' }],
        systemInstruction: 'System',
      })
    ).rejects.toMatchObject({ code: 'AI_QUOTA_EXCEEDED', statusCode: 429 });

    // Per-user rate limit check (isolated user ID)
    const rateUserToken = signTestJwt('rate-limit-user', 'rate@devflow.test', Role.DEVELOPER);
    vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockResolvedValue({
      reply: 'ok',
      modelName: 'gemini-3.5-flash',
      latencyMs: 5,
    });

    for (let i = 0; i < 12; i++) {
      const r = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', `Bearer ${rateUserToken}`)
        .send({ messages: [{ role: 'user', content: 'ping' }] });
      expect(r.status).toBe(200);
    }
    const limited = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${rateUserToken}`)
      .send({ messages: [{ role: 'user', content: 'ping 13' }] });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('AI_RATE_LIMITED');
  });

  it('supports runtime AI_MODEL overrides, unverified startup health, stale cookie cleanup after restart, bounded store eviction, and AIza redaction', async () => {
    // 1. Model override works via env without code edits, and blank AI_MODEL falls back cleanly
    const blankModelEnv = CombinedEnvSchema.safeParse({
      NODE_ENV: 'test',
      PORT: 3001,
      DATABASE_URL: 'postgresql://devflow:devflow@localhost:5433/devflow?schema=public',
      JWT_SECRET: 'devflow_local_jwt_auth_signing_token_2026_d8f7a1e3b5c9',
      CLIENT_URL: 'http://localhost:3000',
      AI_MODEL: '   ',
    });
    expect(blankModelEnv.success).toBe(true);
    if (blankModelEnv.success) {
      expect(blankModelEnv.data.AI_MODEL).toBe('gemini-3.5-flash');
    }

    (env as any).AI_PROVIDER = 'gemini';
    (env as any).GEMINI_API_KEY = 'AIzaSyRuntimeModelKey123456789012345';
    (env as any).AI_MODEL = 'gemini-2.5-flash';

    const statusRes = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.model).toBe('gemini-2.5-flash');
    expect(statusRes.body.providerHealthVerified).toBe(false);
    expect(statusRes.body.sessionStoreScope).toBe('single-instance-memory');
    expect(JSON.stringify(statusRes.body)).not.toContain('AIza');

    // 2. Restart / multi-instance miss clears stale cookie and fails closed (never falls back to mock)
    (env as any).AI_PROVIDER = 'disabled';
    (env as any).GEMINI_API_KEY = '';
    const staleStatus = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Cookie', [`${AI_SESSION_KEY_COOKIE}=stale_cookie_after_restart`]);
    expect(staleStatus.status).toBe(200);
    expect(staleStatus.body.sessionKeyActive).toBe(false);
    expect(staleStatus.body.activeKeySource).toBe('none');
    const clearedCookies = (staleStatus.headers['set-cookie'] || []) as string[];
    expect(clearedCookies.some((c) => c.includes(`${AI_SESSION_KEY_COOKIE}=`))).toBe(true);

    const staleChat = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${dev1Token}`)
      .set('Cookie', [`${AI_SESSION_KEY_COOKIE}=stale_cookie_after_restart`])
      .send({ messages: [{ role: 'user', content: 'Hello after restart' }] });
    expect(staleChat.status).toBe(503);
    expect(staleChat.body.error.code).toBe('AI_NOT_CONFIGURED');

    // 3. Bounded memory cap (500 max entries) & TTL expiration
    let firstSessionId = '';
    for (let i = 0; i < 505; i++) {
      const saved = sessionGeminiKeyStore.set(`bounded-user-${i}`, `AIzaSyBoundedTestKeyValue_${i}_012345`);
      if (i === 0) firstSessionId = saved.sessionId;
    }
    expect(sessionGeminiKeyStore.resolve(firstSessionId, 'bounded-user-0')).toBeNull();

    const shortLived = sessionGeminiKeyStore.set('exp-user', 'AIzaSyShortLivedTestKey0123456789', -5);
    expect(sessionGeminiKeyStore.resolve(shortLived.sessionId, 'exp-user')).toBeNull();

    // 4. Key redaction covers AIza keys of varied length
    const redacted = PromptSanitizer.scrubSecrets('My leaked test key is AIzaShortOrLongKeyExample12345');
    expect(redacted).not.toContain('AIzaShortOrLongKeyExample12345');
    expect(redacted).toContain('[REDACTED_GEMINI_KEY]');
  });
});
