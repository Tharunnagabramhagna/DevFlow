// Run after building both packages. Only local, disposable PostgreSQL is accepted.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const testDb = new URL(process.env.TEST_DATABASE_URL);
assert(['postgresql:', 'postgres:'].includes(testDb.protocol));
assert(
  ['localhost', '127.0.0.1'].includes(testDb.hostname) &&
    testDb.pathname === '/devflow_test' &&
    !testDb.search,
);
const origin = 'http://127.0.0.1:5179';
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: testDb.href,
  CLIENT_URL: origin,
  JWT_SECRET: randomUUID() + randomUUID(),
  AI_PROVIDER: 'disabled',
});
// Do not inherit provider credentials from developer dotenv files.
require('../../backend/node_modules/dotenv').config = () => ({});
const express = require('../../backend/node_modules/express');
const outbound = [];
global.fetch = async (url) => {
  outbound.push(new URL(url).host);
  throw Error('Outbound network disabled');
};
const { app } = require('../../backend/dist/app');
const { prisma } = require('../../backend/dist/config/database');
let paymentWrites = 0;
prisma.$use(async (params, next) => {
  if (params.model === 'Payment' && /create|delete|update|upsert/i.test(params.action)) paymentWrites++;
  return next(params);
});
const site = express().use(express.static('frontend/dist')).use(app);
const stamp = randomUUID().slice(0, 8);
async function signup(browser, role, name) {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1440, height: 1050 },
    reducedMotion: 'reduce',
  });
  // Start from a known theme regardless of the host's browser preference.
  await context.addInitScript(() => {
    if (!localStorage.getItem('devflow_theme')) localStorage.setItem('devflow_theme', 'light');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  await page.context().route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(origin + '/')
      ? r.continue()
      : r.abort(),
  );
  page.on('pageerror', (err) => console.error(err.name, err.message));
  // Deterministic model-unavailable case even on machines with an installed model.
  await context.addInitScript(() =>
    Object.defineProperty(window, 'Summarizer', { value: undefined, configurable: true }),
  );
  await page.goto(origin + '/#/signup/' + role);
  await page.locator('input[type=text]').first().fill(name);
  await page.locator('input[type=email]').fill(role + stamp + '@example.com');
  const password = 'Local!9' + randomUUID();
  for (const field of await page.locator('input[type=password]').all()) await field.fill(password);
  await page.locator('input[type=checkbox]').first().check();
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/#/dashboard');
  if (process.argv.includes('--smoke')) {
    const login = await browser.newPage({ viewport: { width: 390, height: 844 } });
    login.setDefaultTimeout(7000);
    await login.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    await login.goto(origin + '/#/login/' + role);
    await login.getByLabel(/Email Address/).fill(role + stamp + '@example.com');
    const field = login.locator('#login-password');
    const submit = login.locator('button[type=submit]');
    await field.fill('Invalid!' + randomUUID());
    await submit.click();
    await login.getByRole('alert').waitFor();
    await field.fill(password);
    await field.press('Enter');
    await login.waitForURL('**/#/dashboard');
    await login.locator('.df').waitFor();
    await login.close();
  }
  return page;
}
async function measure(page, name) {
  await page.reload({ waitUntil: 'networkidle' });
  console.log(
    name,
    await page.evaluate(() => ({
      domReady: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd,
      requests: performance
        .getEntriesByType('resource')
        .filter((r) => r.name.includes('/api/'))
        .map((x) => new URL(x.name).pathname),
    })),
  );
}
async function checkPublicPages(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 844 }, reducedMotion: 'reduce' });
  await page.route('**/*', (r) => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
  const button = (name) => page.getByRole('button', { name, exact: true });
  for (const route of ['/', '/get-started', '/signup/developer', '/login/client']) {
    await page.goto('about:blank');
    await page.goto(origin + '/#' + route);
    await page.waitForLoadState('networkidle');
    await page.locator('h1').first().waitFor();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route + ' ' + width);
    }
    if (route === '/') {
      await button('Open menu').press('Enter');
      await button('Close menu').waitFor();
      await page.keyboard.press('Escape');
      assert(await button('Open menu').evaluate(el => el === document.activeElement));
      await button('Revision 1').press('Enter');
      await page.getByText('Locked', { exact: true }).waitFor();
      await button('Revision 2').press('Enter');
      await page.getByText('Not sent', { exact: true }).first().waitFor();
    }
  }
  await button('Forgot password?').click();
  await page.getByRole('alert').filter({ hasText: /Password reset emails are unavailable/ }).waitFor();
  await button('Continue as Guest (Client)').click();
  await page.getByText('Demo / Client', { exact: true }).waitFor();
  await page.close();
}

async function main() {
  const server = site.listen(5179, '127.0.0.1');
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined });
    await checkPublicPages(browser);
    const client = await signup(browser, 'client', 'Maya Chen');
    await journey(client, browser);
    assert.deepEqual(outbound, []);
  } finally {
    await browser?.close();
    server.close();
    await prisma.$disconnect();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
async function journey(client, browser) {
  const dev = await signup(browser, 'developer', 'Noah Patel');
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
  const field = (p, name, value) => p.getByLabel(name, { exact: true }).fill(value);
  const visible = (p, text) => p.getByText(text, { exact: false }).first().waitFor({ state: 'visible' });
  const shots = async (page, screen) => {
    for (const width of [1440, 390, 768, 320]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1050 });
      await page.evaluate(() => document.fonts.ready);
      const root = page.locator('.df');
      assert(await root.evaluate((e) => e.scrollWidth <= e.clientWidth), 'Horizontal overflow');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const height = await root.evaluate((e) => e.scrollHeight);
      await page.setViewportSize({ width, height });
      await page.screenshot({ path: 'output/playwright/' + screen + '-' + width + '.png', fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 1050 });
  };
  const paymentsBefore = await prisma.payment.count();
  const project = 'Atlas Storefront';
  const target = 'Checkout accessibility';
  const other = target + ' follow-up';
  const feedback = 'Please include the keyboard-only checkout test results.';
  await click(client, 'New project');
  await field(client, 'Project name', project);
  await client.getByLabel('Currency').selectOption('EUR');
  await click(client, 'Create project');
  await click(client, 'Invite developer');
  await field(client, 'Developer email', 'developer' + stamp + '@example.com');
  await click(client, 'Send invitation');
  await visible(client, 'Invitation saved');
  const dashboard = dev.url();
  await dev.goto(client.url());
  await visible(dev, 'This project is unavailable');
  await dev.goto(dashboard);
  await click(dev, 'Join project');
  await visible(dev, 'Waiting for the client');
  await client.reload();
  await visible(client, 'Noah Patel');
  const projectUrl = client.url();
  for (const title of [other, target]) {
    await click(client, 'New milestone');
    await field(client, 'Milestone title', title);
    await field(client, 'Amount (EUR)', '2450.75');
    await field(
      client,
      'Acceptance criteria',
      'Complete checkout using only a keyboard.\nAnnounce validation messages to screen readers.\nKeep focus visible through order confirmation.',
    );
    await click(client, 'Create milestone');
    await visible(client, 'Waiting for the developer');
    if (title === other) await client.goto(projectUrl);
  }
  const review = client.url();
  const id = review.split('/').pop();
  const expectPreviewLocked = async () => {
    const pending = client.waitForResponse((r) => r.url().endsWith('/preview'));
    await client.goto(review + '/preview');
    assert.equal((await pending).status(), 409);
    await visible(client, 'Preview requires approval');
    await client.goto(review);
  };
  await expectPreviewLocked();
  await dev.reload();
  await dev.getByRole('link').filter({ hasText: target }).filter({ hasNotText: 'follow-up' }).click();
  await visible(dev, 'Prepare revision 1');
  assert.equal(dev.url(), review);
  await dev.route(
    '**/api/milestones/' + id + '/evidence',
    (r) => r.fulfill({ status: 503, json: { error: { message: 'Unable to save this note' } } }),
    { times: 1 },
  );
  await field(dev, 'Evidence title', 'Draft for retry');
  const noteField = dev.getByLabel('Delivery note', { exact: true });
  await noteField.fill('Keep this text when the server fails.');
  await noteField.press('Tab');
  const saveButton = dev.getByRole('button', { name: 'Save evidence' });
  assert(await saveButton.evaluate((el) => el.matches(':focus-visible')));
  await saveButton.press('Enter');
  await visible(dev, 'Unable to save this note');
  assert.equal(await noteField.inputValue(), 'Keep this text when the server fails.');
  assert.equal(await dev.getByText('Evidence saved to this draft.').count(), 0);
  assert(await dev.getByRole('button', { name: 'Submit revision 1' }).isDisabled());
  await dev.getByRole('alert').getByRole('button', { name: 'Back to form' }).press('Enter');
  assert(await saveButton.evaluate((el) => el === document.activeElement));
  assert.equal(await noteField.inputValue(), 'Keep this text when the server fails.');
  const save = async (title, note) => {
    await field(dev, 'Evidence title', title);
    await field(dev, 'Delivery note', note);
    await click(dev, 'Save evidence');
    await visible(dev, 'Evidence saved to this draft');
    await dev.reload();
    await visible(dev, note);
  };
  await save('Accessibility walkthrough', 'All fields have labels. Errors are announced as they appear.');
  await click(dev, 'Submit revision 1');
  await visible(dev, 'Waiting for the client');
  await expectPreviewLocked();
  await click(client, 'Summarize on device');
  await visible(client, 'AI unavailable for revision 1');
  const stale = await client.context().newPage();
  stale.setDefaultTimeout(6500);
  await stale.goto(review);
  await visible(stale, 'Approve revision 1');
  // Only the stale tab gets a local fixture. Check that provenance follows its evidence.
  await stale.evaluate(() => {
    Object.defineProperty(window, 'Summarizer', {
      configurable: true,
      value: {
        availability: async () => 'available',
        create: async () => ({ summarize: async () => 'Demo summary', destroy() {} }),
      },
    });
  });
  await click(stale, 'Summarize on device');
  await visible(stale, 'AI summary \u00b7 Revision 1 \u00b7 Accessibility walkthrough');
  await field(client, 'Feedback', feedback);
  await click(client, 'Request changes');
  await visible(client, 'Changes requested.');
  await dev.reload();
  await visible(dev, feedback);
  await save(
    'Keyboard test report',
    '12 of 12 checks passed in Chrome. Focus stays visible through confirmation.',
  );
  await click(dev, 'Submit revision 2');
  await visible(dev, 'Waiting for the client');
  await click(stale, 'Approve revision 1');
  await visible(stale, 'Review out of date');
  await click(stale, 'Reload latest');
  await visible(stale, 'Approve revision 2');
  assert.equal(await stale.getByText('Demo summary').count(), 0);
  await measure(client, 'review');
  await visible(client, 'Approve revision 2');
  await visible(client, feedback);
  await client.getByRole('button', { name: 'Summarize on device' }).first().click();
  await visible(client, 'AI unavailable for revision 2');
  await click(client, 'Revision 1');
  assert.equal(await client.getByText('Keyboard test report').count(), 0);
  await click(client, 'Return to current delivery');
  await visible(client, 'Keyboard test report');
  await shots(client, 'review');
  const decisions = await Promise.all(
    [client, stale].map(async (page) => {
      const response = page.waitForResponse((r) => r.url().endsWith('/review'));
      await click(page, 'Approve revision 2');
      return (await response).status();
    }),
  );
  assert.deepEqual(decisions.sort(), [200, 409]);
  await client.reload();
  await client.getByRole('link', { name: 'Preview invoice' }).click();
  await visible(client, 'Not sent');
  await measure(client, 'preview');
  await visible(client, 'EUR 2,450.75');
  await shots(client, 'preview');
  await dev.reload();
  await visible(dev, 'Ready for internal preview');
  const overview = await client.context().newPage();
  await overview.goto(origin + '/#/overview');
  await overview.getByRole('link', { name: project, exact: true }).first().click({ timeout: 8000 });
  await overview.waitForURL(projectUrl, { timeout: 6000 });
  await visible(overview, 'Revision 2');
  await overview.close();
  if (process.argv.includes('--smoke')) await require('./workspace.cjs')(client, dev, browser, origin);
  const result = await prisma.milestone.findUniqueOrThrow({
    where: { id },
    include: {
      revisions: { orderBy: { number: 'asc' }, include: { approval: true } },
      project: { include: { milestones: true } },
    },
  });
  assert.equal(result.project.milestones.find((m) => m.title === other).status, 'PENDING');
  assert.equal(result.status, 'APPROVED');
  assert.deepEqual(
    result.revisions.map((r) => [r.number, r.approval.decision, r.evidence.length]),
    [
      [1, 'REJECTED', 1],
      [2, 'APPROVED', 2],
    ],
  );
  assert.equal(result.revisions[0].approval.feedback, feedback);
  for (const revision of result.revisions) {
    assert.equal(revision.approval.approvedById, result.project.clientId);
    assert.equal(revision.approval.revisionId, revision.id);
    assert.equal(revision.currency, 'EUR');
    assert.equal(revision.paymentAmount.toString(), '2450.75');
    assert.equal(revision.requirements.length, 3);
    assert(revision.approval.createdAt >= revision.submittedAt);
  }
  // Use a second project to verify currency isolation in both reporting surfaces.
  const reports = await client.context().newPage();
  reports.setDefaultTimeout(6500);
  await reports.goto(dashboard);
  await click(reports, 'New project');
  await field(reports, 'Project name', 'Reporting fixture');
  await reports.getByLabel('Currency').selectOption('USD');
  await click(reports, 'Create project');
  await click(reports, 'New milestone');
  await field(reports, 'Milestone title', 'USD milestone');
  await field(reports, 'Amount (USD)', '50');
  await field(reports, 'Acceptance criteria', 'Keep USD earnings separate from EUR.');
  await click(reports, 'Create milestone');
  await visible(reports, 'Waiting for the developer');
  const selector = reports.getByLabel('Reporting currency');
  await reports.goto(origin + '/#/overview');
  await selector.selectOption('USD');
  await selector.selectOption('EUR');
  await reports.route('**/api/telemetry?*', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await reports.goto(origin + '/#/analytics');
  await visible(reports, 'Reports could not be loaded');
  await click(reports, 'Retry');
  await selector.selectOption('USD');
  await reports.locator('main').getByText('USD 0.00', { exact: true }).first().waitFor();
  await selector.selectOption('EUR');
  await reports.locator('main').getByText('EUR 0.00', { exact: true }).first().waitFor();
  await reports.close();
  assert.equal(await prisma.payment.count(), paymentsBefore);
  assert.equal(paymentWrites, 0);
  await dev.route('**/api/milestones/' + id, (r) =>
    r.fulfill({ status: 503, json: { error: { message: 'Delivery unavailable' } } }),
  );
  await dev.reload();
  await visible(dev, 'Delivery unavailable');
  assert.equal(await dev.getByText('No saved evidence yet.').count(), 0);
  await dev.unroute('**/api/milestones/' + id);
  await click(dev, 'Retry loading');
  await visible(dev, 'Ready for internal preview');
  console.log(
    'PASS: two accounts, evidence, feedback, stale review, concurrent decisions',
    decisions,
    'payment writes',
    paymentWrites,
    'provider calls',
    outbound.length,
  );
}
