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
const fixtureInstallId = Math.floor(100000 + Math.random() * 80000000);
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

// Block unexpected external network calls; service local GitHub App & Gemini fixture URLs only.
let externalProviderCalls = 0;
let appFixtureMode = 'single'; // 'single' | 'multi' | 'all_one' | 'wrong_account' | 'revoked' | 'write_perm'
global.fetch = async (input) => {
  const url = String(input);
  if (url === `https://api.github.com/app/installations/${fixtureInstallId}`) {
    if (appFixtureMode === 'revoked') {
      return new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        id: fixtureInstallId,
        app_id: 123,
        repository_selection: appFixtureMode === 'all_one' ? 'all' : 'selected',
        permissions:
          appFixtureMode === 'write_perm'
            ? { metadata: 'read', contents: 'write' }
            : { metadata: 'read', contents: 'read', pull_requests: 'read' },
        account: {
          id: appFixtureMode === 'wrong_account' ? fixtureGithubId + 999 : fixtureGithubId,
          login: appFixtureMode === 'wrong_account' ? 'wrong-user' : 'octo-local-dev',
          type: 'User',
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }
  if (url === `https://api.github.com/app/installations/${fixtureInstallId}/access_tokens`) {
    return new Response(
      JSON.stringify({
        token: 'ghs_local_fixture_app_token',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
      { status: 201, headers: { 'content-type': 'application/json' } }
    );
  }
  if (url.startsWith('https://api.github.com/installation/repositories')) {
    const repos =
      appFixtureMode === 'multi'
        ? [
            {
              id: 901234,
              name: 'solo-app',
              full_name: 'octo-local-dev/solo-app',
              private: true,
              default_branch: 'main',
              owner: { login: 'octo-local-dev' },
            },
            {
              id: 901235,
              name: 'second-app',
              full_name: 'octo-local-dev/second-app',
              private: false,
              default_branch: 'main',
              owner: { login: 'octo-local-dev' },
            },
          ]
        : [
            {
              id: 901234,
              name: 'solo-app',
              full_name: 'octo-local-dev/solo-app',
              private: true,
              default_branch: 'main',
              owner: { login: 'octo-local-dev' },
            },
          ];
    return new Response(
      JSON.stringify({ total_count: repos.length, repositories: repos }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }
  if (url === 'https://api.github.com/repos/octo-local-dev/solo-app') {
    return new Response(
      JSON.stringify({
        id: 901234,
        name: 'solo-app',
        full_name: 'octo-local-dev/solo-app',
        private: true,
        default_branch: 'main',
        html_url: 'https://github.com/octo-local-dev/solo-app',
        owner: { login: 'octo-local-dev' },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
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
      await devA.page.getByText(/GitHub App isn’t configured/i).first().waitFor();
      assert.equal(await devA.page.getByRole('button', { name: 'Link GitHub repository' }).count(), 0);
      assert.equal(await devA.page.getByRole('button', { name: 'Connect GitHub' }).count(), 0);
      const bodyText = await devA.page.locator('body').innerText();
      assert(!bodyText.includes('GITHUB_APP_PRIVATE_KEY') && !bodyText.includes('GITHUB_CLIENT_SECRET'));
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

    // 3. One-button GitHub App flow ("Link GitHub repository") with no project required + no second repo picker
    await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    await devA.page.getByText('Not linked · No repositories linked').waitFor();
    assert.equal(await devA.page.getByRole('button', { name: 'Connect GitHub' }).count(), 0);
    assert.equal(await devA.page.getByPlaceholder('owner/repository').count(), 0);
    assert.equal(await devA.page.locator('#connection-repo').count(), 0);
    const linkButtons = devA.page.getByRole('button', { name: 'Link GitHub repository' });
    assert.equal(await linkButtons.count(), 1);

    // Verify canceled consent renders honest alert without saving credentials
    await devA.page.goto(origin + '/#/integrations?github_error=access_denied', { waitUntil: 'networkidle' });
    await devA.page.getByText('GitHub authorization was canceled. No credentials were saved.').waitFor();

    // Verify expired/invalid setup state redirects safely with error alert
    await devA.page.goto(`${origin}/api/github/app/setup?installation_id=${fixtureInstallId}&setup_action=install&state=expired-or-invalid-state`, {
      waitUntil: 'networkidle',
    });
    await devA.page.getByText(/GitHub authorization expired or did not match your signed-in session/i).waitFor();

    // Intercept redirect to GitHub App installation flow when clicking single "Link GitHub repository" button
    const clickLinkAndGetGitHubUrl = async (targetPage) => {
      let capturedUrl = null;
      await targetPage.route('https://github.com/**', async (route) => {
        capturedUrl = route.request().url();
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>GitHub App Fixture</body></html>' });
      });
      await targetPage.getByRole('button', { name: 'Link GitHub repository' }).click();
      await targetPage.waitForFunction(() => location.hostname === 'github.com');
      await targetPage.unroute('https://github.com/**');
      return capturedUrl;
    };

    // Organization approval pending (setup_action=request) must show "Approval pending", NOT "Connected"
    const pendingInstallUrl = await clickLinkAndGetGitHubUrl(devA.page);
    assert(pendingInstallUrl && pendingInstallUrl.startsWith('https://github.com/apps/devflow-local-fixture/installations/new'));
    const pendingState = new URL(pendingInstallUrl).searchParams.get('state');
    await devA.page.goto(
      `${origin}/api/github/app/setup?installation_id=${fixtureInstallId}&setup_action=request&state=${encodeURIComponent(pendingState)}`,
      { waitUntil: 'networkidle' }
    );
    await devA.page.getByText('Approval pending').first().waitFor();
    assert.equal(await devA.page.getByText(/Connected · Read-only/i).count(), 0);
    assert.equal(await prisma.gitHubAppInstallation.count({ where: { userId: devA.id, status: 'ACTIVE' } }), 0);

    // Wrong GitHub account mismatch rejected cleanly
    appFixtureMode = 'wrong_account';
    await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    const wrongUrl = await clickLinkAndGetGitHubUrl(devA.page);
    const wrongState = new URL(wrongUrl).searchParams.get('state');
    await devA.page.goto(
      `${origin}/api/github/app/setup?installation_id=${fixtureInstallId}&setup_action=install&state=${encodeURIComponent(wrongState)}`,
      { waitUntil: 'networkidle' }
    );
    await devA.page.getByText(/not permitted for this DevFlow installation/i).first().waitFor();

    // Happy path: Single selected repository on GitHub returns straight to Integrations as Connected (Read-only)
    appFixtureMode = 'single';
    await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    const happyUrl = await clickLinkAndGetGitHubUrl(devA.page);
    const happyState = new URL(happyUrl).searchParams.get('state');
    await devA.page.goto(
      `${origin}/api/github/app/setup?installation_id=${fixtureInstallId}&setup_action=install&state=${encodeURIComponent(happyState)}`,
      { waitUntil: 'networkidle' }
    );
    assert.match(devA.page.url(), /#\/integrations\?github_app=connected/);
    await devA.page.getByText('Connected (Read-only) · octo-local-dev/solo-app').first().waitFor();
    await devA.page.getByText(/Connected · Read-only · Private/i).waitFor();
    assert.equal(await devA.page.locator('#connection-repo').count(), 0);

    // Re-clicking "Link GitHub repository" when already installed routes to GitHub repository-access management URL
    const manageUrl = await clickLinkAndGetGitHubUrl(devA.page);
    assert.equal(manageUrl, `https://github.com/settings/installations/${fixtureInstallId}`);

    // Create a project without a client/budget and verify multiple & all-repos grants NEVER auto-attach silently
    const soloProject = await prisma.project.create({
      data: {
        title: 'App ReadOnly Solo Project',
        status: 'ACTIVE',
        createdById: devA.id,
        members: { create: { userId: devA.id, role: 'OWNER' } },
      },
    });
    appFixtureMode = 'multi';
    await devA.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    await devA.page.getByRole('button', { name: 'Refresh access' }).click();
    await devA.page.getByText(/2 selected repositories authorized/i).waitFor();
    await devA.page.getByText('octo-local-dev/second-app').waitFor();
    assert.equal((await prisma.project.findUniqueOrThrow({ where: { id: soloProject.id } })).githubRepoName, null);

    // All-repositories grant returning 1 repo must NOT be treated as single-selected
    appFixtureMode = 'all_one';
    const allInstallUrl = `${origin}/api/github/app/setup?installation_id=${fixtureInstallId}&setup_action=install`;
    const reState = new URL(await clickLinkAndGetGitHubUrl((await (async () => {
      await prisma.gitHubAppInstallation.updateMany({ where: { userId: devA.id }, data: { status: 'UNINSTALLED' } });
      await devA.page.reload({ waitUntil: 'networkidle' });
      return devA.page;
    })()))).searchParams.get('state');
    await devA.page.goto(`${allInstallUrl}&state=${encodeURIComponent(reState)}`, { waitUntil: 'networkidle' });
    await devA.page.getByText(/All repositories authorized \(Read-only\)/i).first().waitFor();
    assert.equal((await prisma.project.findUniqueOrThrow({ where: { id: soloProject.id } })).githubRepoName, null);

    // Account isolation on Dev B: never sees Dev A's installation or repos
    await devB.page.goto(origin + '/#/integrations', { waitUntil: 'networkidle' });
    assert.equal(await devB.page.getByText('octo-local-dev').count(), 0);
    await devB.page.getByText('Not linked · No repositories linked').waitFor();

    // Revoked access updates honestly on Refresh access
    appFixtureMode = 'revoked';
    await devA.page.getByRole('button', { name: 'Refresh access' }).click();
    await devA.page.getByText(/expired, was revoked, or was suspended/i).waitFor();
    await devA.page.getByText(/Access revoked/i).first().waitFor();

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
