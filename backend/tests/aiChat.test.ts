import { z } from 'zod';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/config/database';
import { env } from '../src/config/env';
import { GeminiProvider } from '../src/modules/ai/providers/gemini.provider';
import { aiChatService } from '../src/modules/ai/aiChat.service';
import { AI_SESSION_KEY_COOKIE, sessionGeminiKeyStore } from '../src/modules/ai/sessionKey.store';
import { PromptSanitizer } from '../src/modules/ai/promptSanitizer';
import { CombinedEnvSchema } from '../src/config/env';
import { AppError } from '../src/utils/errors';

vi.mock('../src/config/database', () => ({
  prisma: {
    project: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    refreshToken: {
      updateMany: vi.fn(),
    },
    aiUsageCounter: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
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
    aiChatService.clearHealthStateForTests();
    (prisma.aiUsageCounter.findMany as any).mockResolvedValue([]);
    envSnapshot = {
      AI_PROVIDER: env.AI_PROVIDER,
      GEMINI_API_KEY: env.GEMINI_API_KEY,
      AI_MODEL: env.AI_MODEL,
      AI_STARTER_ALLOWANCE_PER_USER: String(env.AI_STARTER_ALLOWANCE_PER_USER),
      AI_GLOBAL_STARTER_CAP: String(env.AI_GLOBAL_STARTER_CAP),
      CLIENT_URL: env.CLIENT_URL,
    };
    (env as any).AI_PROVIDER = 'disabled';
    (env as any).GEMINI_API_KEY = '';
    (env as any).AI_MODEL = 'gemini-3.5-flash';
    // Tests exercising the shared provider must opt into both caps.
    (env as any).AI_STARTER_ALLOWANCE_PER_USER = 20;
    (env as any).AI_GLOBAL_STARTER_CAP = 100;
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    (env as any).CLIENT_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionGeminiKeyStore.clearAllForTests();
    aiChatService.clearHealthStateForTests();
    (env as any).AI_PROVIDER = envSnapshot.AI_PROVIDER;
    (env as any).GEMINI_API_KEY = envSnapshot.GEMINI_API_KEY;
    (env as any).AI_MODEL = envSnapshot.AI_MODEL;
    (env as any).AI_STARTER_ALLOWANCE_PER_USER = Number(envSnapshot.AI_STARTER_ALLOWANCE_PER_USER || 0);
    (env as any).AI_GLOBAL_STARTER_CAP = Number(envSnapshot.AI_GLOBAL_STARTER_CAP || 0);
    (env as any).CLIENT_URL = envSnapshot.CLIENT_URL;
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

  it.each([[0, 0], [2, 0], [0, 5]])('blocks shared chat and agents with caps %i / %i without touching counters', async (perUser, global) => {
    Object.assign(env, { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'fixture-shared-key',
      AI_STARTER_ALLOWANCE_PER_USER: perUser, AI_GLOBAL_STARTER_CAP: global });
    const chat = vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockRejectedValue(Error('unexpected dispatch'));
    const status = await aiChatService.getStatus('chat-user-1');
    expect(status).toMatchObject({ serverConfigured: true, activeKeySource: 'none', byokAllowed: true,
      starterAllowance: { enabled: false, blockedReason: expect.stringContaining('must be positive') } });
    const res = await request(app).post('/api/ai/chat').set('Authorization', `Bearer ${dev1Token}`)
      .send({ messages: [{role: 'user', content: 'Check'}] });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_STARTER_DISABLED');
    const structured = new GeminiProvider('fixture-shared-key');
    const generateContent = vi.fn();
    (structured as any).client = { models: { generateContent } };
    await expect(structured.generateStructured('test', 'test', z.object({}), { actorId: 'chat-user-1' }))
      .rejects.toMatchObject({ code: 'AI_STARTER_DISABLED' });
    expect(generateContent).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
    expect(prisma.aiUsageCounter.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['read', 'reservation'])('blocks shared dispatch on %s failure and hides store details', async phase => {
    Object.assign(env, { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'fixture-shared-key' });
    const chat = vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockRejectedValue(Error('unexpected dispatch'));
    const failure = Error('fixture database detail');
    if (phase === 'read') {
      vi.mocked(prisma.aiUsageCounter.findMany).mockRejectedValue(failure);
      expect(await aiChatService.getStatus('chat-user-1')).toMatchObject({
        activeKeySource: 'none', byokAllowed: true,
        starterAllowance: { enabled: false, blockedReason: expect.stringContaining('usage counters') },
      });
    } else {
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(failure);
    }
    const res = await request(app).post('/api/ai/chat').set('Authorization', `Bearer ${dev1Token}`)
      .send({ keySource: 'server', messages: [{role: 'user', content: 'Check'}] });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_COUNTER_UNAVAILABLE');
    expect(res.text).not.toContain(failure.message);
    expect(chat).not.toHaveBeenCalled();
  });

  it('disables BYOK while shared capacity is available', async () => {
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

  it('distinguishes temporary 429 rate limits from shared quota exhaustion and unlocks session BYOK explicitly on quota exhaustion', async () => {
    const rateOnlyToken = signTestJwt('quota-rate-user', 'qr@devflow.test', Role.FREELANCER);
    (env as any).AI_PROVIDER = 'gemini';
    (env as any).GEMINI_API_KEY = 'AIzaSyQuotaRateDistinctionKey1234567890';

    // Temporary 429 rate limit -> returns AI_RATE_LIMITED, does NOT mark shared quota unavailable
    const rateSpy = vi
      .spyOn(GeminiProvider.prototype, 'generateChatReply')
      .mockRejectedValueOnce(new AppError(429, 'AI_RATE_LIMITED', 'Gemini temporary rate limit reached. Wait a moment and retry.'));

    const rateRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${rateOnlyToken}`)
      .send({ messages: [{ role: 'user', content: 'Hello rate limit' }] });

    expect(rateRes.status).toBe(429);
    expect(rateRes.body.error.code).toBe('AI_RATE_LIMITED');
    expect(rateSpy).toHaveBeenCalledTimes(1);

    const statusAfterRate = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${rateOnlyToken}`);
    expect(statusAfterRate.body.sharedQuotaUnavailable).toBe(false);
    expect(statusAfterRate.body.byokAllowed).toBe(false);

    // Permanent quota error -> marks sharedQuotaUnavailable=true and enables session key fallback even with server key set
    vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockRejectedValueOnce(
      new AppError(429, 'AI_QUOTA_EXCEEDED', 'You exceeded your current quota, please check billing.')
    );

    const quotaRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${rateOnlyToken}`)
      .send({ messages: [{ role: 'user', content: 'Trigger quota exhaustion' }] });

    expect(quotaRes.status).toBe(429);
    expect(quotaRes.body.error.code).toBe('AI_QUOTA_EXCEEDED');
    expect(quotaRes.body.error.message).toContain("DevFlow's shared Gemini quota is unavailable");

    const statusAfterQuota = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${rateOnlyToken}`);
    expect(statusAfterQuota.body.sharedQuotaUnavailable).toBe(true);
    expect(statusAfterQuota.body.byokAllowed).toBe(true);
    expect(statusAfterQuota.body.activeKeySource).toBe('none');

    // User must explicitly supply their own session key (never silent fallback)
    const blockedRetry = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${rateOnlyToken}`)
      .send({ messages: [{ role: 'user', content: 'Still blocked without session key' }] });
    expect(blockedRetry.status).toBe(429);
    expect(blockedRetry.body.error.code).toBe('AI_QUOTA_EXCEEDED');

    const personalKey = 'AIzaSyExplicitQuotaFallbackKey1234567890';
    const saveKeyRes = await request(app)
      .post('/api/ai/chat/session-key')
      .set('Authorization', `Bearer ${rateOnlyToken}`)
      .set('Origin', 'http://localhost:3000')
      .send({ apiKey: personalKey });
    expect(saveKeyRes.status).toBe(200);
    const cookie = (saveKeyRes.headers['set-cookie'] as string[])[0].split(';')[0];

    vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockResolvedValueOnce({
      reply: 'Answered via explicit session key',
      modelName: 'gemini-3.5-flash',
      latencyMs: 9,
    });

    const recoveredRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${rateOnlyToken}`)
      .set('Cookie', [cookie])
      .send({ keySource: 'session', messages: [{ role: 'user', content: 'Works with my key' }] });
    expect(recoveredRes.status).toBe(200);
    expect(recoveredRes.body.keySource).toBe('session');
    expect(JSON.stringify(recoveredRes.body)).not.toContain(personalKey);
  });

  it('enforces starter allowance and global cap atomically under parallel requests and refunds explicit provider rejections', async () => {
    const budgetUserToken = signTestJwt('starter-user-1', 'starter1@devflow.test', Role.FREELANCER);
    (env as any).AI_PROVIDER = 'gemini';
    (env as any).GEMINI_API_KEY = 'AIzaSyServerStarterAllowanceKey12345678';
    (env as any).AI_STARTER_ALLOWANCE_PER_USER = 2;
    (env as any).AI_GLOBAL_STARTER_CAP = 5;

    const counters = new Map<string, number>();

    (prisma.aiUsageCounter.findMany as any).mockImplementation(async () => {
      return Array.from(counters.entries()).map(([scope, usedCount]) => ({ scope, usedCount }));
    });

    (prisma.$transaction as any).mockImplementation(async (fn: any) => {
      const tx = {
        $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join(' ');
          if (sql.includes('INSERT INTO "ai_usage_counters"')) {
            const scope = String(values[0]);
            if (!counters.has(scope)) counters.set(scope, 0);
            return 1;
          }
          if (sql.includes('GREATEST(0, "usedCount" - 1)')) {
            const scope = String(values[0]);
            counters.set(scope, Math.max(0, (counters.get(scope) ?? 0) - 1));
            return 1;
          }
          return 0;
        }),
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const scope = String(values[0]);
          const limit = Number(values[1]);
          const cur = counters.get(scope) ?? 0;
          if (cur >= limit) return [];
          counters.set(scope, cur + 1);
          return [{ usedCount: cur + 1 }];
        }),
      };
      return fn(tx);
    });

    // Initial status shows 2 of 2 remaining and unverified health
    const initialStatus = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${budgetUserToken}`);
    expect(initialStatus.status).toBe(200);
    expect(initialStatus.body.providerHealthVerified).toBe(false);
    expect(initialStatus.body.starterAllowance).toMatchObject({
      enabled: true,
      perUserLimit: 2,
      used: 0,
      remaining: 2,
      userExhausted: false,
    });

    // Send 5 parallel requests when per-user starter allowance is 2
    const providerSpy = vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return {
        reply: 'Starter response',
        modelName: 'gemini-3.5-flash',
        latencyMs: 15,
      };
    });

    const parallelResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        request(app)
          .post('/api/ai/chat')
          .set('Authorization', `Bearer ${budgetUserToken}`)
          .send({ messages: [{ role: 'user', content: `Parallel ping ${i}` }] })
      )
    );

    const successes = parallelResults.filter((r) => r.status === 200);
    const exhausted = parallelResults.filter((r) => r.status === 429 && r.body.error?.code === 'AI_STARTER_EXHAUSTED');
    expect(successes).toHaveLength(2);
    expect(exhausted).toHaveLength(3);
    expect(providerSpy).toHaveBeenCalledTimes(2);
    expect(counters.get('user:starter-user-1')).toBe(2);

    // After exhaustion, status reflects 0 remaining, byokAllowed=true, activeKeySource='none', providerHealthVerified=true
    const afterExhaustion = await request(app)
      .get('/api/ai/chat/status')
      .set('Authorization', `Bearer ${budgetUserToken}`);
    expect(afterExhaustion.body.providerHealthVerified).toBe(true);
    expect(afterExhaustion.body.byokAllowed).toBe(true);
    expect(afterExhaustion.body.activeKeySource).toBe('none');
    expect(afterExhaustion.body.starterAllowance).toMatchObject({
      enabled: true,
      perUserLimit: 2,
      used: 2,
      remaining: 0,
      userExhausted: true,
    });

    // Global cap reached for another user blocks with AI_GLOBAL_CAP_EXCEEDED
    counters.set('global', 5);
    const otherUser = signTestJwt('starter-user-2', 'starter2@devflow.test', Role.CLIENT);
    const globalBlocked = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${otherUser}`)
      .send({ messages: [{ role: 'user', content: 'Global cap test' }] });
    expect(globalBlocked.status).toBe(429);
    expect(globalBlocked.body.error.code).toBe('AI_GLOBAL_CAP_EXCEEDED');

    // A definite rejection refunds the reserved starter slot for user with remaining allowance
    counters.set('global', 0);
    const refundUser = signTestJwt('starter-user-3', 'starter3@devflow.test', Role.FREELANCER);
    vi.spyOn(GeminiProvider.prototype, 'generateChatReply').mockRejectedValueOnce(
      new AppError(429, 'AI_RATE_LIMITED', 'Request rejected')
    );
    const failedCall = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${refundUser}`)
      .send({ messages: [{ role: 'user', content: 'Should refund' }] });
    expect(failedCall.status).toBe(429);
    expect(counters.get('user:starter-user-3')).toBe(0);
  });
});
