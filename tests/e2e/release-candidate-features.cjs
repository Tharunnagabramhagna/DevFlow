/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '../..');
const frontendDist = path.join(root, 'frontend/dist');
fs.mkdirSync(path.join(root, 'output/playwright'), { recursive: true });
const backendRequire = createRequire(path.join(root, 'backend/package.json'));
const express = backendRequire('express');
const { PrismaClient, Role } = backendRequire('@prisma/client');
const { chromium } = backendRequire('playwright');

// Use a pre-migrated disposable local database. Never wipe or migrate a caller's database.
const db = new URL(process.env.TEST_DATABASE_URL || '');
assert(['postgresql:', 'postgres:'].includes(db.protocol) &&
  ['127.0.0.1','localhost'].includes(db.hostname) && db.pathname === '/devflow_test' && !db.search);
const databaseUrl = db.href;
const stamp = randomUUID();

for (const key of Object.keys(process.env)) {
  if (/^(GITHUB|GEMINI|AI_PROVIDER|AI_MODEL|AI_STARTER|AI_GLOBAL|PAYPAL|GOOGLE|SMTP|OPENAI)_/.test(key)) {
    delete process.env[key];
  }
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  CLIENT_URL: 'http://127.0.0.1:5184',
  JWT_SECRET: randomUUID() + randomUUID(),
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  PAYPAL_CLIENT_ID: 'sb_rc_client_id',
  PAYPAL_CLIENT_SECRET: 'sb_rc_client_secret',
  PAYPAL_BASE_URL: 'https://api-m.sandbox.paypal.com',
  AI_PROVIDER: 'gemini',
  GEMINI_API_KEY: randomUUID(),
  AI_MODEL: 'gemini-3.5-flash',
  AI_STARTER_ALLOWANCE_PER_USER: '2',
  AI_GLOBAL_STARTER_CAP: '10',
});

require('../../backend/node_modules/dotenv').config = () => ({});

const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

async function run() {
  const secretSessionKey = randomUUID();
  let geminiReplyMode = 'ok';
  let paypalTestMode = 'ok';
  const keySources = [];
  let geminiCalls = 0;

  const paymentsBefore = await prisma.payment.count();
  const globalBefore = await prisma.aiUsageCounter.findUnique({where:{scope:'global'}});
  process.env.AI_GLOBAL_STARTER_CAP = String((globalBefore?.usedCount || 0) + 10);
  let paymentWrites = 0;
  let oauthChecks = 0;
  const {prisma: appDb} = require('../../backend/dist/config/database');
  appDb.$use(async (params,next) => {
    if (params.model === 'Payment' && /create|update|upsert|delete/i.test(params.action)) {
      paymentWrites++;
      throw Error('No payment writes allowed');
    }
    return next(params);
  });

  const { app } = require(path.join(root, 'backend/dist/app.js'));
  const { AppError } = require(path.join(root, 'backend/dist/utils/errors.js'));
  const { GeminiProvider } = require(path.join(root, 'backend/dist/modules/ai/providers/gemini.provider.js'));
  const { aiChatService } = require(path.join(root, 'backend/dist/modules/ai/aiChat.service.js'));
  const { paypalService } = require(path.join(root, 'backend/dist/services/paypal.service.js'));

  aiChatService.clearHealthStateForTests();
  paypalService.clearVerificationStateForTests();

  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    const target = String(url);
    if (target === 'https://api-m.sandbox.paypal.com/v1/oauth2/token') {
      oauthChecks++;
      assert.equal(init.method, 'POST');
      assert.equal(init.body, 'grant_type=client_credentials');
      if (paypalTestMode === 'ok') {
        return new Response(JSON.stringify({ access_token: 'fixture_sb_tok', token_type: 'Bearer', expires_in: 3000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 });
    }
    throw Error('No outbound provider requests allowed');
  };

  GeminiProvider.prototype.generateChatReply = async function ({ messages }) {
    geminiCalls += 1;
    keySources.push(this.client?.apiKey === secretSessionKey ? 'session' : 'server');
    if (geminiReplyMode === 'rate_limit') {
      throw new AppError(429, 'AI_RATE_LIMITED', 'Gemini temporary rate limit reached. Wait a moment and retry.');
    }
    const last = messages[messages.length - 1]?.content || '';
    return {
      reply: `Fixture Gemini response #${geminiCalls} for: ${last.slice(0, 40)}`,
      modelName: this.modelName || 'gemini-3.5-flash',
      promptTokens: 12,
      completionTokens: 18,
      latencyMs: 8,
    };
  };

  // Serve built frontend + API on single origin
  const hostApp = express();
  hostApp.use(express.static(frontendDist));
  hostApp.use(app);

  const server = http.createServer(hostApp);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  process.env.CLIENT_URL = origin;
  const { env } = require(path.join(root, 'backend/dist/config/env.js'));
  env.CLIENT_URL = origin;

  async function registerAccount(name, email, role) {
    email = stamp + email;
    const res = await originalFetch(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password: 'TestPass123!', role }),
    });
    const body = await res.json();
    assert.equal(res.status, 201, 'Fixture registration failed');
    return { id: body.user.id, email, name, accessToken: body.accessToken };
  }

  const adminReg = await registerAccount('Workspace Admin', 'admin-rc@devflow.test', 'DEVELOPER');
  const adminUser = await prisma.user.update({
    where: { id: adminReg.id },
    data: { role: Role.ADMIN },
  });
  const devUser = await registerAccount('Devon Maker', 'dev-rc@devflow.test', 'DEVELOPER');
  const clientUser = await registerAccount('Claire Owner', 'client-rc@devflow.test', 'CLIENT');

  const outsider = await registerAccount('Independent Developer','outside@devflow.test','DEVELOPER');
  const guest = await originalFetch(origin+'/api/auth/guest',{method:'POST'}).then(r=>r.json());
  for (const account of [devUser,clientUser,guest]) {
    const denied = await originalFetch(origin+'/api/payments/paypal/test-sandbox',{
      method:'POST', headers:{Origin:origin,Authorization:'Bearer '+account.accessToken},
    });
    assert.equal(denied.status,403);
  }
  assert.equal(oauthChecks,0);
  console.log('PASS local developer/client/guest all 403 before any OAuth request');
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.BROWSER_CHANNEL || 'chrome',
  });

  const pageErrors = [];
  const attachErrorTrap = (page) => {
    page.on('pageerror', (err) => pageErrors.push(err.name));
    page.setDefaultTimeout(10000);
    return page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  };

  try {
    // 1. ZERO-PROJECT DEVELOPER: Signed-in Milestones sidebar link, 0-project empty state, non-admin PayPal, Starter allowance & Inline BYOK
    const devCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const devPage = await devCtx.newPage();
    await attachErrorTrap(devPage);

    for (const path of ['/login/developer','/signup/client']) {
      await devPage.goto(origin+'/#'+path+'?error='+encodeURIComponent('P2022 Prisma.x /backend/src/test.ts'),{waitUntil:'networkidle'});
      await devPage.getByText(/Authentication service is temporarily unavailable/).first().waitFor();
      assert(!(await devPage.locator('body').innerText()).includes('/backend/src/test.ts'));
    }
    await devPage.goto(`${origin}/#/login/developer`, { waitUntil: 'networkidle' });
    await devPage.locator('input[type=email]').fill(devUser.email);
    await devPage.locator('input[type=password]').fill('TestPass123!');
    await devPage.locator('button[type=submit]').click();
    await devPage.waitForURL('**/#/dashboard');

    // Delivery section must be visible immediately with Milestones & Submit evidence links
    const deliveryNav = devPage.locator('nav[aria-label="Workspace"] section', { hasText: 'Delivery' });
    await deliveryNav.getByRole('link', { name: 'Milestones', exact: true }).waitFor();
    await deliveryNav.getByRole('link', { name: 'Submit evidence', exact: true }).waitFor();
    assert.equal(await devPage.locator('.ws-shortcuts').count(), 0, 'Delivery links should not be hidden inside Delivery shortcuts');

    // Click Milestones with 0 assigned projects -> honest empty state, no Create Milestone button, no demo artifacts
    await deliveryNav.getByRole('link', { name: 'Milestones', exact: true }).click();
    await devPage.waitForURL('**/#/milestones');
    await devPage.getByRole('heading', { name: 'No milestones yet' }).waitFor();
    await devPage.getByText(/not assigned to any DevFlow projects yet/i).waitFor();
    assert.equal(await devPage.getByRole('button', { name: /create milestone|new milestone/i }).count(), 0);
    await devPage.getByRole('link', { name: 'Open Projects', exact: true }).waitFor();
    await devPage.getByRole('link', { name: 'Find Opportunities', exact: true }).waitFor();
    await devPage.screenshot({ path: path.join(root, 'output/playwright/review-fixture-milestones-empty-dev.png'), fullPage: true });

    await devPage.route('**/api/projects', route => route.fulfill({status:503,json:{}}), {times:1});
    await devPage.reload({waitUntil:'networkidle'});
    await devPage.getByText('Couldn’t load milestones').waitFor();
    assert.equal(await devPage.getByText('No milestones yet').count(),0);
    await devPage.getByRole('button',{name:'Retry'}).click();
    await devPage.getByText('No milestones yet').waitFor();

    // Non-admin Developer checks Integrations -> PayPal & AI starter allowance
    await devPage.goto(`${origin}/#/integrations`, { waitUntil: 'networkidle' });
    await devPage.getByRole('button', { name: 'PayPal', exact: true }).click();
    await devPage.getByText('Configured but unverified').first().waitFor();
    await devPage.getByText(/Invoice sending disabled/i).first().waitFor();
    assert.equal(await devPage.getByRole('button', { name: /Test Sandbox connection/i }).count(), 0);
    assert.equal(await devPage.getByText('Admin Sandbox setup checklist').count(), 0);

    await devPage.getByRole('button', { name: 'AI summaries' }).click();
    await devPage.getByText('2 of 2 remaining').waitFor();
    await devPage.getByText('Configured but unverified').first().waitFor();

    // Open AI Chat: verify 2 of 2 starter allowance, 429 rate-limit vs exhaustion, exhaustion inline BYOK, removal
    await devPage.getByRole('link', { name: 'Open AI chat' }).click();
    await devPage.waitForURL('**/#/ai-chat');
    await devPage.getByText('2 of 2 remaining').waitFor();

    // Test temporary 429 rate limit first (should NOT refund-burn allowance or falsely say quota unavailable)
    geminiReplyMode = 'rate_limit';
    await devPage.getByLabel('Message Gemini').fill('Ping during rate limit');
    await devPage.getByRole('button', { name: 'Send' }).click();
    await devPage.getByText(/temporary rate limit reached/i).waitFor();
    geminiReplyMode = 'ok';
    await devPage.getByRole('button', { name: 'Retry' }).click();
    await devPage.getByText(/Fixture Gemini response #2/i).waitFor();
    await devPage.getByText('1 of 2 remaining').waitFor();

    // Use 2nd starter allowance turn -> reaches 0 of 2 remaining
    await devPage.getByLabel('Message Gemini').fill('Second starter turn');
    await devPage.getByRole('button', { name: 'Send' }).click();
    await devPage.getByText(/Fixture Gemini response #3/i).waitFor();
    await devPage.getByText('0 of 2 remaining').waitFor();
    await devPage.getByText('Your starter allowance is used up').first().waitFor();
    await devPage.screenshot({ path: path.join(root, 'output/playwright/review-fixture-ai-starter-exhausted.png'), fullPage: true });

    const exhaustedDraft = devPage.getByLabel('Message Gemini');
    await exhaustedDraft.fill('Prompt after inline session key');
    await exhaustedDraft.press('Enter');
    assert(await devPage.getByRole('button', {name:'Send',exact:true}).isDisabled());
    assert.equal(geminiCalls, 3);

    // Inline BYOK prompt directly in AI Chat after starter allowance is used up (even while server GEMINI_API_KEY is still configured!)
    await devPage.getByRole('button', { name: 'Use my Gemini key for this session' }).first().click();
    await devPage.getByText(/Google may apply usage charges/i).first().waitFor();
    const inlineInput = devPage.getByLabel('Personal Gemini key (session only)');
    assert.equal(await inlineInput.getAttribute('type'), 'password');
    await inlineInput.fill(secretSessionKey);
    await devPage.getByRole('button', { name: 'Use key for this session' }).click();
    await devPage.getByText('Personal session key active').waitFor();

    assert.equal(await exhaustedDraft.inputValue(), 'Prompt after inline session key\n');
    assert.equal(geminiCalls, 3);
    await devPage.getByRole('button', { name: 'Send' }).click();
    await devPage.getByText(/Fixture Gemini response #4/i).waitFor();
    await devPage.getByText('Session key').first().waitFor();

    await devPage.getByRole('button', { name: 'Remove session key' }).click();
    await devPage.getByText('Session Gemini key removed.').waitFor();

    assert.deepEqual(keySources, ['server','server','server','session']);

    // 2. ADMIN FLOW: Verify PayPal Sandbox Setup Clarity + Test Sandbox Connection + 401 Setup failed state
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await attachErrorTrap(adminPage);

    await adminPage.goto(`${origin}/#/login/developer`, { waitUntil: 'networkidle' });
    await adminPage.locator('input[type=email]').fill(adminUser.email);
    await adminPage.locator('input[type=password]').fill('TestPass123!');
    await adminPage.locator('button[type=submit]').click();
    await adminPage.waitForURL('**/#/dashboard');

    await adminPage.goto(`${origin}/#/integrations`, { waitUntil: 'networkidle' });
    await adminPage.getByRole('button', { name: 'PayPal', exact: true }).click();
    await adminPage.getByText('Admin Sandbox setup checklist').waitFor();
    await adminPage.getByText('PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_BASE_URL, PAYPAL_WEBHOOK_ID').waitFor();
    const oauthResponse = adminPage.waitForResponse(r=>r.url().endsWith('/payments/paypal/test-sandbox'));
    await adminPage.getByRole('button', { name: 'Test Sandbox connection' }).click();
    const setup = await (await oauthResponse).text();
    for (const value of [process.env.PAYPAL_CLIENT_ID, process.env.PAYPAL_CLIENT_SECRET,'fixture_sb_tok']) {
      assert(!setup.includes(value),'Sandbox check must return status only');
    }
    await adminPage.getByText('Verified in Sandbox').first().waitFor();
    await adminPage.screenshot({ path: path.join(root, 'output/playwright/review-fixture-paypal-admin-verified.png'), fullPage: true });

    // Trigger mocked 401 failure -> Setup failed
    paypalTestMode = 'fail';
    await adminPage.getByRole('button', { name: 'Test Sandbox connection' }).click();
    await adminPage.getByText('Setup failed').first().waitFor();

    // Fixture assigns a developer. Submit and approve the same revision in the browser.
    const clientCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const clientPage = await clientCtx.newPage();
    await attachErrorTrap(clientPage);

    await clientPage.goto(`${origin}/#/login/client`, { waitUntil: 'networkidle' });
    await clientPage.locator('input[type=email]').fill(clientUser.email);
    await clientPage.locator('input[type=password]').fill('TestPass123!');
    await clientPage.locator('button[type=submit]').click();
    await clientPage.waitForURL('**/#/dashboard');

    const proj = await prisma.project.create({
      data: {
        title: 'Milestone Sync Portal',
        status: 'ACTIVE',
        budget: 1500,
        currency: 'USD',
        createdById: clientUser.id,
        clientId: clientUser.id,
        leadDeveloperId: devUser.id,
        members: {
          create: [
            { userId: clientUser.id, role: 'OWNER' },
            { userId: devUser.id, role: 'LEAD_DEVELOPER' },
          ],
        },
        milestones: {
          create: {
            title: 'OAuth & Audit Delivery',
            description: 'Deliver auth flow tests',
            requirements: ['Unit tests pass'],
            paymentAmount: 1500,
            currency: 'USD',
            status: 'IN_PROGRESS',
            assignedDeveloperId: devUser.id,
          },
        },
      },
      include: { milestones: true },
    });
    const msId = proj.milestones[0].id;

    const privateProject = await prisma.project.create({data:{
      title:'Isolated workspace',createdById:outsider.id,leadDeveloperId:outsider.id,
      members:{create:[{userId:outsider.id,role:'LEAD_DEVELOPER'}]},
      milestones:{create:{title:'Separate account milestone',paymentAmount:10,assignedDeveloperId:outsider.id}},
    }});
    const isolatedCtx = await browser.newContext();
    const isolated = await isolatedCtx.newPage();
    await attachErrorTrap(isolated);
    await isolated.goto(origin+'/#/login/developer');
    await isolated.locator('input[type=email]').fill(outsider.email);
    await isolated.locator('input[type=password]').fill('TestPass123!');
    await isolated.locator('button[type=submit]').click();
    await isolated.waitForURL('**/#/dashboard');
    await isolated.getByRole('link',{name:'Milestones',exact:true}).click();
    await isolated.getByText('Separate account milestone').first().waitFor();
    assert.equal(await isolated.getByText('OAuth & Audit Delivery').count(),0);
    const read = await originalFetch(origin+'/api/milestones/'+msId,{headers:{Authorization:'Bearer '+outsider.accessToken}});
    assert([403,404].includes(read.status));
    await isolatedCtx.close();
    // Developer visits ProjectView (/delivery/:projectId) -> clicks View milestones -> filtered Milestones -> clicks Submit evidence -> lands on delivery workspace
    await devPage.goto(`${origin}/#/delivery/${proj.id}`, { waitUntil: 'networkidle' });
    await devPage.getByRole('link', { name: /View milestones/i }).click();
    await devPage.waitForURL(`**/#/milestones?project=${proj.id}`);
    await devPage.getByText('OAuth & Audit Delivery').first().waitFor();
    await devPage.screenshot({ path: path.join(root, 'output/playwright/review-fixture-milestones-assigned-dev.png'), fullPage: true });
    await devPage.getByRole('link',{name:'Milestones',exact:true}).click();
    await devPage.waitForURL('**/#/milestones');
    assert.equal(await devPage.getByLabel('Filter by project').inputValue(),'all');
    await devPage.getByText('Not specified').waitFor();
    assert.equal(await devPage.getByText('Separate account milestone').count(),0);
    assert.equal(await devPage.getByText(/Apollo Portal|V1.1 Release/).count(),0);
    await devPage.getByRole('link', { name: 'Submit evidence', exact: true }).last().click();
    await devPage.waitForURL(`**/#/delivery/${proj.id}/${msId}`);

    // Submit text evidence and submit revision
    await devPage.getByLabel('Evidence title', { exact: true }).fill('Auth test report');
    await devPage.getByLabel('Delivery note', { exact: true }).fill('All 20 integration tests passing locally.');
    await devPage.getByRole('button', { name: 'Save evidence' }).click();
    await devPage.getByText('Evidence saved to this draft').waitFor();
    await devPage.getByRole('button', { name: 'Submit revision 1' }).click();
    await devPage.getByText('Waiting for the client').first().waitFor();

    // Client checks sidebar 'Evidence review' -> Review delivery -> opens exact-revision review page
    await clientPage.getByRole('link', { name: 'Evidence review', exact: true }).click();
    await clientPage.waitForURL('**/#/milestones?status=review');
    await clientPage.getByText('OAuth & Audit Delivery').first().waitFor();
    await clientPage.getByRole('link', { name:'Milestones',exact:true }).click();
    await clientPage.waitForURL('**/#/milestones');
    assert.equal(await clientPage.getByLabel('Filter by status').inputValue(),'all');
    await clientPage.getByRole('link', { name: 'Review delivery' }).click();
    await clientPage.waitForURL(`**/#/delivery/${proj.id}/${msId}`);
    await clientPage.getByRole('button', { name: 'Approve revision 1' }).waitFor();

    assert.equal(await clientPage.getByText('Separate account milestone').count(),0);
    const revision = await prisma.milestoneRevision.findFirstOrThrow({where:{milestoneId:msId,number:1}});
    assert.equal(revision.submittedById,devUser.id);
    assert.equal(revision.clientId,clientUser.id);
    await clientPage.getByText('Auth test report').first().waitFor();
    await clientPage.getByRole('button',{name:'Approve revision 1'}).click();
    await clientPage.getByRole('link',{name:'Preview invoice'}).waitFor();
    const approval = await prisma.milestoneApproval.findFirstOrThrow({where:{milestoneId:msId}});
    assert.equal(approval.revisionId,revision.id);
    assert.equal(approval.approvedById,clientUser.id);
    assert.equal(await prisma.milestoneApproval.count({where:{milestone:{projectId:privateProject.id}}}),0);
    console.log('PASS delivery approval revision id, client, developer and separate workspace');
    // Mobile & dark theme sanity on signed-in Milestones + Guest isolation check
    await devPage.setViewportSize({ width: 390, height: 844 });
    await devPage.goto(`${origin}/#/milestones`, { waitUntil: 'networkidle' });
    await devPage.getByRole('heading', { name: 'Milestones' }).waitFor();
    const msOverflow = await devPage.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(msOverflow, false, 'Signed-in Milestones mobile view should not overflow');
    await devPage.screenshot({ path: path.join(root, 'output/playwright/review-fixture-milestones-mobile.png'), fullPage: true });

    const guestCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const guestPage = await guestCtx.newPage();
    await attachErrorTrap(guestPage);
    await guestPage.goto(`${origin}/#/guest/developer`, { waitUntil: 'networkidle' });
    await guestPage.getByText(/DEMO MODE/i).first().waitFor();
    await guestPage.getByRole('link', { name: 'Milestones', exact: true }).click();
    await guestPage.waitForURL('**/#/milestones');
    await guestPage.getByText(/V1\.1 RELEASE|V1\.0 Alpha/i).first().waitFor();
    assert.equal(await guestPage.getByText('OAuth & Audit Delivery').count(), 0, 'Guest demo must never leak signed-in project milestones');

    assert.equal(paymentWrites,0);
    assert.equal(oauthChecks,2);
    assert.equal(await prisma.payment.count(), paymentsBefore, 'Zero payment writes allowed');
    assert.deepEqual(pageErrors, [], 'Zero uncaught page errors expected');

    console.log('RELEASE CANDIDATE FEATURE E2E PASSED', {
      geminiCalls,
      paymentWrites: 0,
      pageErrors: 0,
    });
  } finally {
    global.fetch = originalFetch;
    await browser.close();
    server.close();
    await Promise.all([prisma.$disconnect(),appDb.$disconnect()]);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
