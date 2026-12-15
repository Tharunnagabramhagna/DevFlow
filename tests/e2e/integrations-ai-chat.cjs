// End-to-end browser verification for Direct GitHub Auth (no project required) and Gemini AI Chat + Session-Only BYOK.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { chromium } = require('playwright');

// --migration13 requires a separate disposable devflow_test13 with only the first 13 migrations.
const migration13 = process.argv.includes('--migration13');
const db = new URL(process.env.TEST_DATABASE_URL || '');
assert(['postgresql:', 'postgres:'].includes(db.protocol));
assert(['127.0.0.1', 'localhost'].includes(db.hostname) && db.pathname === (migration13 ? '/devflow_test13' : '/devflow_test') && !db.search);

const configuredMode = migration13 || process.argv.includes('--configured');
const offlineMode = process.argv.includes('--offline');
const origin = 'http://127.0.0.1:5183';
const outputDir = 'output/playwright/release-candidate/';
fs.mkdirSync(outputDir, { recursive: true });

for (const key of Object.keys(process.env)) {
  if (/^(GITHUB|GEMINI|AI_PROVIDER|AI_MODEL|PAYPAL|GOOGLE|SMTP|OPENAI)_/.test(key)) delete process.env[key];
}

const rsaKey = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
});
const fixtureGithubId = Math.floor(10000000 + Math.random() * 80000000);
const dummyServerGeminiKey = randomUUID();

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: db.href,
  CLIENT_URL: origin,
  JWT_SECRET: randomUUID() + randomUUID(),
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  AI_STARTER_ALLOWANCE_PER_USER: configuredMode && !migration13 ? '2' : '0',
  AI_GLOBAL_STARTER_CAP: configuredMode && !migration13 ? '1000000' : '0',
  AI_PROVIDER: configuredMode ? 'gemini' : 'disabled',
  AI_MODEL: configuredMode ? 'gemini-2.5-flash' : 'gemini-3.5-flash',
  ...(configuredMode ? { GEMINI_API_KEY: dummyServerGeminiKey } : {}),
  ...(offlineMode
    ? {}
    : {
        GITHUB_CLIENT_ID: 'local_gh_client_id',
        GITHUB_CLIENT_SECRET: 'local_gh_client_secret',
        GITHUB_CALLBACK_URL: origin + '/api/auth/github/callback',
        GITHUB_APP_ID: '123',
        GITHUB_APP_SLUG: 'devflow-local-fixture',
        GITHUB_APP_ALLOWED_ACCOUNT_ID: String(fixtureGithubId),
        GITHUB_APP_PRIVATE_KEY: rsaKey,
      }),
});

require('../../backend/node_modules/dotenv').config = () => ({});
// Freeze fixture settings before Prisma can discover a local dotenv file.
const { env } = require('../../backend/dist/config/env');
const express = require('../../backend/node_modules/express');

// Intercept only GeminiProvider's SDK transport so real scrubbing, AbortSignal, timeout, and error classification execute locally with zero outbound network calls.
let geminiMode = 'ok';
let lastGeminiApiKey = null;
let geminiCalls = 0;
let pauseResolver = null;
const { GeminiProvider } = require('../../backend/dist/modules/ai/providers/gemini.provider');
const origGenerateChatReply = GeminiProvider.prototype.generateChatReply;
GeminiProvider.prototype.generateChatReply = function (params) {
  const realKey = this.client?.apiKey || this.client?.apiClient?.clientOptions?.apiKey || null;
  if (this.client) {
    this.client = {
      models: {
        generateContent: async (args) => {
          geminiCalls++;
          lastGeminiApiKey = realKey;
          if (geminiMode === 'invalid_key') {
            const err = new Error('API key not valid. Please pass a valid API key.');
            err.status = 400;
            throw err;
          }
          if (geminiMode === 'pause') {
            await new Promise((resolve, reject) => {
              pauseResolver = resolve;
              const sig = args?.config?.abortSignal;
              if (sig) {
                sig.addEventListener('abort', () => {
                  const abortErr = new Error('The operation was aborted.');
                  abortErr.name = 'AbortError';
                  reject(abortErr);
                }, { once: true });
              }
            });
          }
          return {
            text: `Read-only Gemini guidance from fixture (model=${args.model}, sys=${args.config?.systemInstruction?.includes('OptInProjectTitle') ? 'with-project' : 'messages-only'}).`,
            usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 22 },
          };
        },
      },
    };
  }
  return origGenerateChatReply.call(this, params);
};

// Block unexpected external network calls; service local OAuth token/user and public metadata fixture URLs only.
let externalProviderCalls = 0;
let lastPublicFetchAuthHeader = null;
let publicSyncRev = 0;
global.fetch = async (input, init) => {
  const url = String(input);
  if (url === 'https://github.com/login/oauth/access_token') {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'gho_local_fixture_token_12345',
        scope: 'read:user user:email',
        token_type: 'bearer',
      }),
    };
  }
  if (url === 'https://api.github.com/user') {
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'x-oauth-scopes': 'read:user, user:email' }),
      json: async () => ({
        id: fixtureGithubId,
        login: 'octo-local-dev',
        name: 'Octo Local Developer',
        email: 'octo@example.test',
        avatar_url: `https://avatars.githubusercontent.com/u/${fixtureGithubId}?v=4`,
      }),
    };
  }
  if (url === 'https://api.github.com/repos/octo-local-dev/secret-private') {
    lastPublicFetchAuthHeader = new Headers(init?.headers).get('Authorization');
    return new Response(JSON.stringify({ message: 'Not Found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url === 'https://api.github.com/repos/octo-local-dev/public-notes') {
    lastPublicFetchAuthHeader = new Headers(init?.headers).get('Authorization');
    return new Response(
      JSON.stringify({
        id: 901234,
        name: 'public-notes',
        full_name: 'octo-local-dev/public-notes',
        private: false,
        default_branch: 'main',
        html_url: 'https://github.com/octo-local-dev/public-notes',
        description: 'Public fixture repository',
        language: 'TypeScript',
        open_issues_count: 0,
        pushed_at: '2026-12-10T10:00:00Z',
        owner: { login: 'octo-local-dev' },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }
  if (url.startsWith('https://api.github.com/repos/octo-local-dev/public-notes/commits?')) {
    publicSyncRev++;
    return new Response(
      JSON.stringify([
        {
          sha: `abcdef123456789000000000000000000000000${publicSyncRev}`,
          html_url: 'https://github.com/octo-local-dev/public-notes/commit/abcdef1',
          commit: { message: `Public fixture commit #${publicSyncRev}`, author: { name: 'Octo', date: '2026-12-10T10:00:00Z' } },
          author: { login: 'octo-local-dev', avatar_url: null },
        },
      ]),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }
  if (url.startsWith('https://api.github.com/repos/octo-local-dev/public-notes/commits/')) {
    return new Response(JSON.stringify({ stats: { additions: 3, deletions: 1 }, files: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (
    url.startsWith('https://api.github.com/repos/octo-local-dev/public-notes/pulls?') ||
    url.startsWith('https://api.github.com/repos/octo-local-dev/public-notes/issues?')
  ) {
    return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  externalProviderCalls++;
  throw new Error('Unexpected external provider call: ' + url);
};

const { app } = require('../../backend/dist/app');
const { prisma } = require('../../backend/dist/config/database');

let paymentWrites = 0;
let counterReads = 0;
prisma.$use(async (params, next) => {
  if (params.model === 'AiUsageCounter') counterReads++;
  if (params.model === 'Payment' && /create|delete|update|upsert/i.test(params.action)) {
    paymentWrites++;
    throw new Error('No payment writes permitted');
  }
  return next(params);
});

const site = express().use(express.static('frontend/dist')).use(app);
const pageErrors = [];

async function createSignedUpUser(browser, role, name) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  await page.route('**/*', (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.origin !== origin) {
      return route.abort();
    }
    return route.continue();
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.addInitScript(() => {
    if (location.protocol === 'http:' && !localStorage.getItem('devflow_theme')) {
      localStorage.setItem('devflow_theme', 'dark');
    }
  });

  const email = randomUUID() + '@example.test';
  const password = randomUUID() + 'A!9';
  await page.goto(origin + '/#/signup/' + role);
  await page.locator('input[type=text]').first().fill(name);
  await page.locator('input[type=email]').fill(email);
  for (const input of await page.locator('input[type=password]').all()) {
    await input.fill(password);
  }
  await page.locator('input[type=checkbox]').first().check();
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/#/dashboard');
  await page.locator('.df').waitFor();
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { context, page, id: user.id, email, password };
}

(async () => {
  const server = await new Promise((resolve) => {
    const s = site.listen(5183, '127.0.0.1', () => resolve(s));
  });
  const launch = process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {};
  const browser = await chromium.launch({ headless: true, ...launch });

  try {
    // Two independent developers: Dev A (no project initially!) and Outsider B
    const devA = await createSignedUpUser(browser, 'developer', 'Dev Alpha');
    const devB = await createSignedUpUser(browser, 'developer', 'Dev Beta');

    // 0. Regression: login/signup pages never render raw Prisma errors or paths from URL ?error=
    const rawLeakedQuery = encodeURIComponent(
      'Invalid `this.prisma.user.findUnique()` invocation in C:\\DevFlow\\backend\\src\\modules\\auth\\auth.service.ts:1319:49 The column `users.githubScopes` does not exist'
    );
    await devA.page.goto(origin + '/#/login/developer?error=' + rawLeakedQuery, { waitUntil: 'networkidle' });
    await devA.page.getByText('Authentication service is temporarily unavailable. Please try again shortly.').waitFor();
    const loginText = await devA.page.locator('body').innerText();
    assert.equal(/prisma|githubScopes|auth\.service\.ts|C:\\/i.test(loginText), false);

    if (migration13) {
      const { aiChatService } = require('../../backend/dist/modules/ai/aiChat.service');
      const { page, id } = devA;
      assert.equal((await prisma.$queryRaw`SELECT count(*)::int AS count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)[0].count, 13);
      assert.equal((await prisma.$queryRaw`SELECT to_regclass('public.ai_usage_counters') IS NULL AS missing`)[0].missing, true);
      for (const [perUser, global] of [[0,0], [2,0], [0,5], [2,5]]) {
        env.AI_STARTER_ALLOWANCE_PER_USER = perUser;
        env.AI_GLOBAL_STARTER_CAP = global;
        const missing = perUser > 0 && global > 0;
        const reason = missing ? /usage counters could not be accessed/ : /both the one-time per-user allowance and the global cap must be positive/i;
        await page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: 'AI summaries' }).click();
        await page.getByText(reason).waitFor();
        await page.getByRole('link', { name: 'Open AI chat' }).click();
        await page.getByText(reason).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).isEnabled(), false);
        await assert.rejects(aiChatService.sendMessage({id,role:'FREELANCER'}, {
          keySource: 'server', messages: [{role:'user', content:'Local check'}],
        }), e => e.code === (missing ? 'AI_COUNTER_UNAVAILABLE' : 'AI_STARTER_DISABLED'));
        assert.equal(geminiCalls, 0);
        assert.equal(counterReads > 0, missing);
      }
      const personal = randomUUID();
      await page.getByRole('button', { name: 'Use my Gemini key for this session' }).click();
      await page.getByLabel('Personal Gemini key (session only)').fill(personal);
      await page.getByRole('button', { name: 'Use key for this session' }).click();
      await page.getByText('Personal session key active').first().waitFor();
      await page.getByLabel('Message Gemini').fill('Personal fixture turn');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByText(/Read-only Gemini guidance from fixture/).waitFor();
      assert.equal(geminiCalls, 1);
      assert(lastGeminiApiKey === personal);
      assert.equal(paymentWrites, 0);
      assert.equal(externalProviderCalls, 0);
      assert.deepEqual(pageErrors, []);
      console.log('PASS migration 13, both status pages, no disabled counter reads, zero shared calls, one explicit personal turn');
      return;
    }

    // 1. Offline mode (no GitHub / Gemini credentials) checks honest unconfigured states and exits cleanly
    if (offlineMode) {
      await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
      await devA.page.getByText(/GitHub sign-in isn’t configured/i).first().waitFor();
      assert.equal(await devA.page.getByRole('button', { name: 'Connect GitHub' }).count(), 0);
      assert.equal(await devA.page.getByRole('button', { name: /Install GitHub App/i }).count(), 0);
      const bodyText = await devA.page.locator('body').innerText();
      assert(!bodyText.includes('GITHUB_CLIENT_ID') && !bodyText.includes('GITHUB_CLIENT_SECRET'));
      await devA.page.getByRole('button', { name: 'AI summaries' }).click();
      await devA.page.getByText('App-managed key not configured (gemini-3.5-flash)').waitFor();
      await devA.page.getByRole('link', { name: 'Open AI chat' }).click();
      await devA.page.waitForURL('**/#/ai-chat');
      await devA.page.getByText('Gemini not configured').waitFor();
      assert(await devA.page.getByRole('button', { name: 'Send' }).isDisabled());
      assert.equal(paymentWrites, 0);
      assert.equal(externalProviderCalls, 0);
      assert.deepEqual(pageErrors, []);
      console.log('INTEGRATIONS + AI CHAT E2E PASSED (offline mode)');
      return;
    }

    // 2. Configured App-managed Gemini mode checks runtime AI_MODEL override and disables BYOK
    if (configuredMode) {
      await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
      await devA.page.getByRole('button', { name: 'AI summaries' }).click();
      await devA.page.getByText('App-managed key configured (gemini-2.5-flash)').waitFor();
      assert.equal(await devA.page.getByRole('button', { name: 'Use my Gemini key for this session' }).count(), 0);
      await devA.page.getByRole('link', { name: 'Open AI chat' }).click();
      await devA.page.waitForURL('**/#/ai-chat');
      await devA.page.getByText('App-managed Gemini key').waitFor();
      await devA.page.getByText(/One-time starter allowance/i).waitFor();
      await devA.page.getByText('gemini-2.5-flash').first().waitFor();
      await devA.page.getByLabel('Message Gemini').fill('Check overridden model');
      await devA.page.getByRole('button', { name: 'Send' }).click();
      await devA.page.getByText('Read-only Gemini guidance from fixture (model=gemini-2.5-flash, sys=messages-only).').waitFor();
      assert.equal(lastGeminiApiKey, dummyServerGeminiKey);
      assert.equal(paymentWrites, 0);
      assert.equal(externalProviderCalls, 0);
      assert.deepEqual(pageErrors, []);
      console.log('INTEGRATIONS + AI CHAT E2E PASSED (configured mode)');
      return;
    }

    // 3. Default BYOK + Direct GitHub Connection WITHOUT a DevFlow project + Separate Public Repo Linking
    await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    await devA.page.getByText('Not connected · No repositories linked').waitFor();
    await devA.page.getByText('1. Account connection').waitFor();
    assert.equal(await devA.page.getByRole('button', { name: /Install GitHub App/i }).count(), 0);
    await devA.page.getByRole('button', { name: 'Connect GitHub' }).first().waitFor();

    // Verify canceled consent renders honest alert without saving credentials
    await devA.page.goto(origin + '/#/integrations?github_error=access_denied', { waitUntil: 'networkidle' });
    await devA.page.getByText('GitHub authorization was canceled. No credentials were saved.').waitFor();

    // Verify expired/invalid callback state redirects safely with error alert without linking
    await devA.page.goto(`${origin}/api/auth/github/callback?code=bad&state=expired-or-invalid-state`, {
      waitUntil: 'networkidle',
    });
    await devA.page.getByText(/GitHub authorization expired or did not match your signed-in session/i).waitFor();

    // Intercept redirect to github.com/login/oauth/authorize when clicking main "Connect GitHub" action
    let interceptedOAuthUrl = null;
    await devA.page.route('https://github.com/**', async (route) => {
      interceptedOAuthUrl = route.request().url();
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Local GitHub Mock Consent</body></html>' });
    });
    await devA.page.locator('#github-panel').getByRole('button', { name: 'Connect GitHub' }).click();
    await devA.page.waitForFunction(() => location.hostname === 'github.com');
    assert(interceptedOAuthUrl && interceptedOAuthUrl.startsWith('https://github.com/login/oauth/authorize'));
    const parsedAuthorize = new URL(interceptedOAuthUrl);
    assert.equal(parsedAuthorize.searchParams.get('scope'), 'read:user user:email');
    const oauthState = parsedAuthorize.searchParams.get('state');
    assert(oauthState, 'Expected non-empty one-time OAuth state');

    // Complete real callback with one-time cookie + state bound to Dev A
    await devA.page.unroute('https://github.com/**');
    await devA.page.goto(
      `${origin}/api/auth/github/callback?code=local_fixture_code&state=${encodeURIComponent(oauthState)}`,
      { waitUntil: 'networkidle' }
    );
    assert.match(devA.page.url(), /#\/integrations\?github=connected/);
    await devA.page.getByText(/Connected as @octo-local-dev/).first().waitFor();
    const devARow = await prisma.user.findUniqueOrThrow({ where: { id: devA.id } });
    assert.equal(devARow.githubAccessToken, null);
    assert.equal(devARow.githubScopes, 'read:user user:email');

    // Account isolation & Duplicate GitHub identity rejection on Dev B
    await devB.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    assert.equal(await devB.page.getByText('@octo-local-dev').count(), 0);
    let devBOAuthUrl = null;
    await devB.page.route('https://github.com/**', async (route) => {
      devBOAuthUrl = route.request().url();
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Dev B Consent</body></html>' });
    });
    await devB.page.locator('#github-panel').getByRole('button', { name: 'Connect GitHub' }).click();
    await devB.page.waitForFunction(() => location.hostname === 'github.com');
    const devBState = new URL(devBOAuthUrl).searchParams.get('state');
    await devB.page.unroute('https://github.com/**');
    await devB.page.goto(
      `${origin}/api/auth/github/callback?code=local_fixture_dup&state=${encodeURIComponent(devBState)}`,
      { waitUntil: 'networkidle' }
    );
    await devB.page.getByText(/already connected to a different DevFlow user/i).waitFor();
    const devBRow = await prisma.user.findUniqueOrThrow({ where: { id: devB.id } });
    assert.equal(devBRow.githubId, null);

    // Public vs. Private repository linking on an eligible Dev A project (without GitHub App or OAuth repo scope)
    const soloProject = await prisma.project.create({
      data: {
        title: 'Public Notes Personal Project',
        status: 'ACTIVE',
        createdById: devA.id,
        members: { create: { userId: devA.id, role: 'OWNER' } },
      },
    });
    await devA.page.reload({ waitUntil: 'networkidle' });
    await devA.page.locator('#connection-public-project').selectOption(soloProject.id);
    await devA.page.locator('#connection-public-repo').fill('octo-local-dev/secret-private');
    await devA.page.locator('#github-panel').getByRole('button', { name: 'Link a public repository' }).click();
    await devA.page.getByText(/not found or is not publicly accessible/i).first().waitFor();
    assert.equal(lastPublicFetchAuthHeader, null);
    assert.equal((await prisma.project.findUniqueOrThrow({ where: { id: soloProject.id } })).githubRepoName, null);

    await devA.page.locator('#connection-public-repo').fill('octo-local-dev/public-notes');
    await devA.page.locator('#github-panel').getByRole('button', { name: 'Link a public repository' }).click();
    await devA.page.getByText('Public metadata link · Ownership not verified').waitFor();
    assert.equal(lastPublicFetchAuthHeader, null);
    const linkedSolo = await prisma.project.findUniqueOrThrow({ where: { id: soloProject.id } });
    assert.equal(linkedSolo.githubRepoName, 'public-notes');
    assert.equal(linkedSolo.githubVisibility, 'public');
    assert.equal(linkedSolo.githubInstallationRecordId, null);
    await devA.page.getByRole('button', { name: 'Sync' }).click();
    await devA.page.getByText(/Last successful sync/i).waitFor();

    // Public link alone must NOT grant client approval or invoice preview eligibility on a planning milestone
    const soloMilestone = await prisma.milestone.create({
      data: {
        projectId: soloProject.id,
        title: 'Public Repo Planning Item',
        requirements: ['Verify public metadata boundary'],
        paymentAmount: 0,
        currency: 'USD',
        status: 'PENDING',
      },
    });
    const previewAttempt = await devA.page.evaluate(async (msId) => {
      const ref = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' }).then((r) => r.json());
      const res = await fetch('/api/milestones/' + msId + '/preview', {
        headers: { Authorization: 'Bearer ' + ref.accessToken },
      });
      return res.status;
    }, soloMilestone.id);
    assert.equal(previewAttempt, 409);

    // 2. Gemini Integrations Setup + Session-Only BYOK Fallback + AI Chat
    const secretSessionKey = 'AIzaSyLocalSessionTestKey000123456789';
    await devA.page.getByRole('button', { name: 'AI summaries' }).click();
    await devA.page.getByText('Check this device').waitFor();
    await devA.page.getByText('App-managed key not configured (gemini-3.5-flash)').waitFor();
    await devA.page.getByRole('button', { name: 'Use my Gemini key for this session' }).click();

    const keyInput = devA.page.getByLabel('Personal Gemini API key (session only)');
    assert.equal(await keyInput.getAttribute('type'), 'password');
    await keyInput.fill(secretSessionKey);
    await devA.page.getByRole('button', { name: 'Use key for this session' }).click();
    await devA.page.getByText('Personal Gemini key active for this session').waitFor();

    // Verify BYOK secret is NEVER in localStorage, sessionStorage, DOM text, or DB
    const storageLeak = await devA.page.evaluate((secret) => {
      const ls = JSON.stringify(localStorage);
      const ss = JSON.stringify(sessionStorage);
      const bodyText = document.body.innerText;
      return ls.includes(secret) || ss.includes(secret) || bodyText.includes(secret);
    }, secretSessionKey);
    assert.equal(storageLeak, false, 'Session BYOK key must never appear in browser storage or DOM');

    await devA.page.screenshot({ path: outputDir + 'integrations-byok-desktop-dark.png' });

    // Seed an authorized project owned by Dev A (OptInProjectTitle) and a secret unrelated project owned by Dev B
    const projectA = await prisma.project.create({
      data: {
        title: 'OptInProjectTitle',
        description: 'Client delivery verification',
        status: 'ACTIVE',
        budget: 2500,
        createdById: devA.id,
        leadDeveloperId: devA.id,
        milestones: { create: { title: 'API Handshake', paymentAmount: 2500, status: 'PENDING' } },
      },
    });
    await prisma.project.create({
      data: {
        title: 'BetaSecretProject',
        status: 'ACTIVE',
        budget: 999,
        createdById: devB.id,
        leadDeveloperId: devB.id,
      },
    });

    // Navigate via Open AI chat link
    await devA.page.getByRole('link', { name: 'Open AI chat' }).click();
    await devA.page.waitForURL('**/#/ai-chat');
    await devA.page.getByText('Personal session key active').waitFor();
    await devA.page.getByText('No DevFlow project, milestone, or repository data').waitFor();

    // Dev A must not see BetaSecretProject in project picker
    const optionTexts = await devA.page.locator('#ai-chat-project option').allInnerTexts();
    assert(!optionTexts.some((t) => t.includes('BetaSecretProject')));
    assert(optionTexts.some((t) => t.includes('OptInProjectTitle')));

    // Send messages-only chat turn first
    await devA.page.getByLabel('Message Gemini').fill('Draft milestone review checklist');
    await devA.page.getByRole('button', { name: 'Send' }).click();
    await devA.page.getByText('Read-only Gemini guidance from fixture (model=gemini-3.5-flash, sys=messages-only).').waitFor();
    assert.equal(lastGeminiApiKey, secretSessionKey);
    assert.equal(geminiCalls, 1);

    // Select project context explicitly and verify preview updates + reply reflects opted-in context
    await devA.page.locator('#ai-chat-project').selectOption(projectA.id);
    await devA.page.getByLabel('Include milestone titles & approval status summary').check();
    await devA.page.getByText('Milestone titles & statuses').waitFor();
    await devA.page.getByLabel('Message Gemini').fill('Review milestone scope');
    await devA.page.getByRole('button', { name: 'Send' }).click();
    await devA.page.getByText('Read-only Gemini guidance from fixture (model=gemini-3.5-flash, sys=with-project).').waitFor();

    await devA.page.screenshot({ path: outputDir + 'ai-chat-desktop-dark.png' });

    // Error + Retry flow (invalid key error -> Alert -> Retry succeeds)
    geminiMode = 'invalid_key';
    await devA.page.getByLabel('Message Gemini').fill('Trigger invalid key alert');
    await devA.page.getByRole('button', { name: 'Send' }).click();
    await devA.page.getByText(/Gemini rejected the active API key/i).waitFor();
    geminiMode = 'ok';
    await devA.page.getByRole('button', { name: 'Retry' }).click();
    await devA.page.getByText('Read-only Gemini guidance from fixture (model=gemini-3.5-flash, sys=with-project).').nth(1).waitFor();

    // Stop/Cancel flow
    geminiMode = 'pause';
    await devA.page.getByLabel('Message Gemini').fill('Cancel this request');
    await devA.page.getByRole('button', { name: 'Send' }).click();
    await devA.page.getByRole('button', { name: 'Stop' }).click();
    await devA.page.getByText('Request canceled.').waitFor();
    geminiMode = 'ok';
    if (pauseResolver) pauseResolver();

    // Mobile responsive check (390px, light mode) on AI Chat & Integrations
    await devA.page.evaluate(() => localStorage.setItem('devflow_theme', 'light'));
    await devA.page.reload({ waitUntil: 'networkidle' });
    await devA.page.setViewportSize({ width: 390, height: 844 });
    const chatOverflow = await devA.page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(chatOverflow, false, 'AI Chat mobile light view should not overflow horizontally');
    await devA.page.screenshot({ path: outputDir + 'ai-chat-mobile-light.png' });

    await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    await devA.page.getByRole('heading', { name: 'Integrations' }).waitFor();
    await devA.page.getByText('Service connections').waitFor();
    const intOverflow = await devA.page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(intOverflow, false, 'Integrations mobile light view should not overflow horizontally');
    await devA.page.screenshot({ path: outputDir + 'integrations-mobile-light.png' });

    // Sign out via Sidebar (verifying logout clears server-side session Gemini key!)
    await devA.page.setViewportSize({ width: 1440, height: 900 });
    await devA.page.getByRole('button', { name: 'Sign out' }).click();
    await devA.page.waitForURL('**/#/login/developer');

    // Re-login as Dev A and confirm session Gemini key was cleared on logout
    await devA.page.locator('input[type=email]').fill(devA.email);
    await devA.page.locator('input[type=password]').fill(devA.password);
    await devA.page.locator('button[type=submit]').click();
    await devA.page.waitForURL('**/#/dashboard');
    await devA.page.goto(origin + '/#/ai-chat', { waitUntil: 'networkidle' });
    await devA.page.getByText('Gemini not configured').waitFor();

    assert.equal(paymentWrites, 0, 'Zero payment writes allowed');
    assert.equal(externalProviderCalls, 0, 'Zero unexpected external provider calls allowed');
    assert.deepEqual(pageErrors, [], 'Zero uncaught page errors expected');

    console.log('INTEGRATIONS + AI CHAT E2E PASSED');
    console.log({ geminiCalls, paymentWrites, externalProviderCalls, pageErrors });
  } finally {
    await browser.close();
    server.close();
    await prisma.$disconnect();
  }
})();
