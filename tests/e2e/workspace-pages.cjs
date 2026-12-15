// Use the built site, isolated PostgreSQL and local credentials only.
const assert = require('node:assert/strict');
const { randomUUID, randomInt } = require('node:crypto');
const { chromium } = require('playwright');
const db = new URL(process.env.TEST_DATABASE_URL);
assert(['postgresql:', 'postgres:'].includes(db.protocol));
assert(['127.0.0.1', 'localhost'].includes(db.hostname) && db.pathname === '/devflow_test' && !db.search);
const origin = 'http://127.0.0.1:5182';
const baseline = process.argv.includes('--before');
const configured = process.argv.includes('--configured');
const output = 'output/playwright/connections/' + (baseline ? 'baseline/' : configured ? 'configured/' : 'offline/');
for (const key of Object.keys(process.env)) {
  if (/^(GITHUB|GEMINI|AI_PROVIDER|PAYPAL|GOOGLE|SMTP|OPENAI)_/.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: db.href, CLIENT_URL: origin,
  JWT_SECRET: randomUUID() + randomUUID(), AI_PROVIDER: 'disabled',
});
if (configured) Object.assign(process.env, {
  AI_PROVIDER: 'gemini', GEMINI_API_KEY: randomUUID(),
  GITHUB_CLIENT_ID: randomUUID(), GITHUB_CLIENT_SECRET: randomUUID(), GITHUB_CALLBACK_URL: origin + '/callback',
  GITHUB_APP_ID: '123', GITHUB_APP_SLUG: 'devflow-local-fixture', GITHUB_APP_ALLOWED_ACCOUNT_ID: '123',
  GITHUB_APP_PRIVATE_KEY: require('node:crypto').generateKeyPairSync('rsa', {modulusLength:2048})
    .privateKey.export({type:'pkcs8',format:'pem'}),
  PAYPAL_CLIENT_ID: randomUUID(), PAYPAL_CLIENT_SECRET: randomUUID(),
});
require('../../backend/node_modules/dotenv').config = () => ({});
const express = require('../../backend/node_modules/express');
let providerCalls = 0;
global.fetch = async () => { providerCalls++; throw Error('Offline only'); };
const { app } = require('../../backend/dist/app');
const { prisma } = require('../../backend/dist/config/database');
let paymentWrites = 0;
prisma.$use(async (params, next) => {
  if (params.model === 'Payment' && /create|delete|update|upsert/i.test(params.action)) {
    paymentWrites++;
    throw Error('No payment writes permitted');
  }
  return next(params);
});
const site = express().use(express.static('frontend/dist')).use(app);
const errors = [];
const requests = new Set();
const analytics = '/analytics/development';
const integrations = '/integrations';
async function account(browser, role, name) {
  const page = await browser.newPage({ reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC',
    viewport: {width: 1440, height: 900} });
  page.setDefaultTimeout(8000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) requests.add(url.pathname);
    return route.continue();
  });
  page.on('pageerror', error => errors.push(error.name));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Summarizer', { value: undefined, configurable: true });
    if (location.protocol === 'http:' && !localStorage.getItem('devflow_theme')) localStorage.setItem('devflow_theme', 'dark');
  });
  const email = randomUUID() + '@example.test';
  await page.goto(origin + '/#/signup/' + role);
  await page.locator('input[type=text]').first().fill(name);
  await page.locator('input[type=email]').fill(email);
  const password = randomUUID() + 'A!9';
  for (const input of await page.locator('input[type=password]').all()) await input.fill(password);
  await page.locator('input[type=checkbox]').first().check();
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/#/dashboard');
  await page.locator('.df').waitFor();
  const { id } = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { page, id };
}
async function open(page, path, theme = 'dark') {
  await page.evaluate(t => localStorage.setItem('devflow_theme', t), theme);
  await page.goto('about:blank');
  await page.goto(origin + '/#' + path, {waitUntil:'networkidle'});
  await page.locator('h1').first().waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
}
async function shots(page, name) {
  for (const width of [1440, 390, 320, 768]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => document.fonts.ready);
    if (!baseline) {
      const overflow = await page.evaluate(() => Array.from(document.querySelectorAll(
        'html, body, main, .ws-pages, .report-shell, .report-body, .connection-summary, .connection-panel, .milestone-row'
      )).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, [], name + ' ' + width + ' overflow ' + overflow.join(','));
    }
    if (width === 1440 || width === 390) await page.screenshot({path: output + name + '-' + width + '.png'});
  }
  await page.setViewportSize({width:1440,height:900});
}
async function seed(client, dev) {
  const daysAgo = days => new Date(Date.now() - days * 86400000);
  const make = (title, currency) => prisma.project.create({ data: {
    title, currency, createdById: client.id, clientId: client.id, leadDeveloperId: dev.id,
    members: { create: [{ userId: dev.id, role: 'LEAD_DEVELOPER' }, { userId: client.id, role: 'OWNER' }] },
  } });
  const atlas = await make('Atlas Storefront', 'EUR');
  const harbor = await make('Harbor Studio', 'USD');
  for (const [project, title, status, age] of [
    [atlas, 'Checkout accessibility', 'REJECTED', 1],
    [harbor, 'Component library', 'EVIDENCE_SUBMITTED', 2],
    [atlas, 'Product detail layout', 'APPROVED', 3],
    [harbor, 'Mobile navigation', 'IN_PROGRESS', 6],
    [atlas, 'Account preferences', 'PENDING', 10],
    [harbor, 'Design tokens', 'APPROVED', 35],
  ]) {
    const m = await prisma.milestone.create({data: {
      projectId: project.id, title, status, currency: project.currency, paymentAmount: 120,
      createdAt: daysAgo(age + 1), updatedAt: daysAgo(age), assignedDeveloperId: dev.id,
    }});
    if (['PENDING', 'IN_PROGRESS'].includes(status)) continue;
    const r = await prisma.milestoneRevision.create({data:{
      milestoneId: m.id, submittedById: dev.id, clientId: client.id, developerName: 'Noah Patel',
      clientName: 'Maya Chen', projectTitle: project.title, title, requirements: ['Keyboard use'],
      paymentAmount: 120, currency: project.currency, number: 1, evidence: [{title:'Local fixture'}],
      submittedAt: daysAgo(age),
    }});
    // A past rejection must drop out of the rate after resubmission.
    if (status === 'EVIDENCE_SUBMITTED') {
      const {id, ...previous} = r;
      await prisma.milestoneRevision.create({data:{...previous, number: 2, submittedAt: daysAgo(age - 1)}});
    }
    await prisma.milestoneApproval.create({data:{
      milestoneId: m.id, revisionId: r.id, approvedById: client.id, createdAt: daysAgo(age),
      decision: status === 'EVIDENCE_SUBMITTED' ? 'REJECTED' : status,
    }});
  }
  return atlas;
}
async function verify(browser, client, dev, atlas) {
  const a = dev.page, c = client.page;
  const button = (page, name) => page.getByRole('button', {name, exact:true});
  const includes = async (page, text) => page.getByText(text, { exact: true }).filter({visible:true}).first().waitFor();
  const csv = async page => {
    const download = page.waitForEvent('download');
    await button(page,'Export metrics').click();
    const body = await (await download).createReadStream();
    let rows = '';
    for await (const chunk of body) rows += chunk.toString();
    return rows.split('\r\n');
  };
  assert(!requests.has('/api/github/status') && !requests.has('/api/github/app/repositories'));
  assert(!requests.has('/api/telemetry') && !requests.has('/api/payments/summary'));
  await includes(a, '67%');
  assert.equal(await a.locator('.milestone-row').count(), 6);
  assert.equal((await csv(a)).length, 7);
  const project = a.getByRole('combobox', {name:'Project',exact:true});
  const created = a.getByRole('combobox', {name:'Created',exact:true});
  await project.selectOption({ label:'Atlas Storefront' });
  await includes(a, '50%');
  await created.selectOption('7');
  const subset = await csv(a);
  assert.equal(subset.length, 3);
  assert(subset.some(row => row.includes('Checkout accessibility')));
  assert(subset.some(row => row.includes('Product detail layout')));
  assert(!subset.join('').includes('Harbor Studio'));
  await project.selectOption({label:'Harbor Studio'});
  await includes(a, 'Not enough data');
  assert.equal(await a.locator('.report-rate strong').count(), 0);
  assert.match(await a.locator('.milestone-row').first().innerText(), /Revision 2/);
  await a.locator('.milestone-row').first().focus();
  await a.keyboard.press('Enter');
  await a.waitForURL('**/#/delivery/*/*');
  await a.getByText('Delivery review', {exact:true}).first().waitFor();
  const link = (page,name) => page.getByRole('link',{name,exact:true});
  const checkPreview = async page => {
    await link(page,'Preview invoice').click();
    await page.waitForURL('**/#/delivery/*/*/preview');
    await includes(page, 'Invoice preview');
    await includes(page, 'Product detail layout');
    await includes(page, 'Revision 1');
    await includes(page, 'Not sent');
  };
  const emptyPreview = async page => {
    await includes(page,'Client approval of the latest revision unlocks a read-only preview.');
    assert.equal(await link(page,'Preview invoice').count(), 0);
  };

  await includes(c, 'App not installed · No repositories linked');
  await includes(c, 'A project developer can link repositories.');
  await includes(c, 'Invoice sending disabled');
  await emptyPreview(c);
  assert.equal(await button(c,'Connect GitHub').count(), 0);
  assert.equal(await button(c,'Link a repository').count(), 0);
  await button(c, 'PayPal').press('Enter');
  assert(await button(c,'PayPal').evaluate(el => el.matches(':focus-visible')));
  await includes(c, configured ? 'Configured but unverified' : 'Not configured');
  await includes(c, 'PayPal Sandbox setup');
  await includes(c, 'Invoice sending disabled');
  assert.equal(await c.locator('.connection-paypal').getByRole('button',{name:/connect|enable|send|test sandbox/i}).count(),0);

  // Availability is the only browser model method exposed in these fixtures.
  const check = button(c,'Check this device');
  await check.click();
  await includes(c,'Unavailable on this device');
  await c.evaluate(() => Object.defineProperty(window,'Summarizer', {
    value:{availability: () => new Promise(resolve => { window.finishCheck = resolve; })}, configurable:true
  }));
  await check.click();
  await includes(c,'Checking this device…');
  await c.evaluate(() => window.finishCheck('downloadable'));
  await includes(c, 'Download required');
  for (const [result, label] of [['downloading','Download in progress'],['unavailable','Unavailable on this device'],
    ['error','Couldn’t check this device'],['available','Available on this device']]) {
    await c.evaluate(value => {
      window.Summarizer.availability = async () => {
        if (value === 'error') throw Error('test');
        return value;
      };
    },result);
    await check.click();
    await includes(c,label);
  }
  await button(c,'AI summaries').click();
  await includes(c, configured ? 'Provider configured' : 'Remote provider disabled');
  await includes(c,'Unverified');
  await button(c, 'Refresh').click();
  await checkPreview(c);
  const outsider = await account(browser, 'developer', 'Sam Rivera');
  const other = outsider.page;
  const failure = async (page, path, api, name) => {
    await page.route('**/api/telemetry/' + api, route => route.fulfill({status:503, json:{}}), {times:1});
    await open(page, path);
    await includes(page, 'Couldn’t load ' + name);
    assert.equal(await page.locator('.milestone-row,.connection-summary').count(), 0);
    assert.equal(await button(page,'Export metrics').count(), 0);
    await button(page,'Retry').click();
  };
  await failure(other, analytics, 'delivery', 'analytics');
  await includes(other,'No milestones yet');
  assert.equal(await button(other,'Export metrics').count(), 0);
  assert.equal(await other.getByRole('link',{name:'View projects'}).getAttribute('href'), '#/projects');
  await failure(c, integrations, 'connections', 'integrations');
  await includes(c, 'App not installed · No repositories linked');
  await link(c,'Preview invoice').waitFor();
  await c.route('**/api/milestones/*/preview', route => route.fulfill({status:503,json:{}}), {times:1});
  await button(c,'Refresh').click();
  await includes(c,'Couldn’t check invoice previews.');
  assert.equal(await link(c,'Preview invoice').count(),0);
  await button(c,'Retry').click();
  await link(c,'Preview invoice').waitFor();
  const installation = await prisma.gitHubAppInstallation.create({data:{
    userId: dev.id, installationId: randomInt(1, 2000000000), accountId: 123, accountType:'User', accountLogin:'fixture',
    authorizedRepos:{create:{githubRepoId:42,fullName:'example/atlas'}},
  }});
  await open(a,integrations);
  await includes(a,'App installed · No repositories linked');
  await checkPreview(a);
  await a.setViewportSize({width:390,height:844});
  await open(a,integrations);
  assert.equal(await button(a,'GitHub').getAttribute('aria-expanded'),'false');
  await button(a,'Check this device').click();
  await includes(a,'Unavailable on this device');
  if (configured) {
    const repo = { id:42, owner:'example', name:'atlas', fullName:'example/atlas', private:true, defaultBranch:'main' };
    const {githubAppService} = require('../../backend/dist/modules/github/github-app.service');
    // Replace only GitHub's external reads. Exercise the real authorization and project update.
    githubAppService.listInstallationRepositories = async id => {
      assert.equal(id,installation.installationId);
      return {repositories:[repo],totalCount:1,page:1,hasMore:false};
    };
    githubAppService.getInstallationRepository = async (id,owner,name) => {
      assert.deepEqual([id,owner,name],[installation.installationId,repo.owner,repo.name]);
      return repo;
    };
    await button(a,'Link a repository').press('Enter');
    const picker = a.getByRole('combobox',{name:'Project',exact:true});
    await picker.waitFor();
    await a.waitForFunction(() => document.activeElement.id === 'connection-project');
    await a.keyboard.press('Escape');
    assert(await button(a,'GitHub').evaluate(el=>el===document.activeElement));
    await button(a,'Link a repository').click();
    await picker.selectOption(atlas.id);
    await button(a,'Load repositories').click();
    await a.locator('datalist option[value="example/atlas"]').waitFor({state:'attached'});
    await a.getByPlaceholder('owner/repository').fill('example/atlas');
    await button(a,'Link repository').click();
    await includes(a,'App installed · 1 linked repository');
    const saved = await prisma.project.findUniqueOrThrow({where:{id:atlas.id}});
    assert.equal(saved.githubInstallationRecordId,installation.id);
    assert.equal(saved.githubSyncStatus,'PENDING');
    await button(a,'View repositories').click();
    await includes(a,'example/atlas');
    assert.equal(await a.locator('.connection-repo time').count(),0);
    await link(a,'View project').click();
    await a.getByRole('heading',{name:'Atlas Storefront',exact:true}).waitFor();
  } else {
    await includes(a,'Ask your administrator to check GitHub access.');
    assert.equal(await button(a,'Link a repository').count(),0);
  }
  const sync = new Date('2026-02-12T15:20:00Z');
  await prisma.project.update({where:{id:atlas.id}, data:{
    githubRepoOwner:'example', githubRepoName:'atlas', githubSyncedAt:sync, githubSyncStatus:'SYNCED',
  }});
  await open(c,integrations,'light');
  await includes(c, 'App not installed · 1 linked repository');
  await button(c,'View repositories').click();
  await includes(c, 'example/atlas');
  assert.equal(await c.locator('.connection-repo time').getAttribute('datetime'),sync.toISOString());
  await shots(c, 'repositories-light');
  await open(a, integrations);
  await includes(a,'App installed · 1 linked repository');
  await button(a,'View repositories').click();
  await includes(a, 'example/atlas');
  await open(other, integrations);
  await includes(other,'App not installed · No repositories linked');
  await emptyPreview(other);
  assert(!(await other.locator('main').innerText()).includes('example/atlas'));
  await prisma.project.update({where:{id:atlas.id}, data:{githubSyncStatus:'PENDING', githubRepoName:'replacement'}});
  await button(c,'Refresh').click();
  await includes(c,'example/replacement');
  assert.equal(await c.locator('.connection-repo time').count(),0);
  await open(a,analytics,'light');
  await shots(a,'analytics-light');
  await open(other,analytics,'light');
  await shots(other,'empty-light');
  await open(other,integrations,'light');
  await shots(other,configured ? 'configured-light' : 'integrations-light');
  if (!configured) await open(other, integrations, 'dark');
  await other.setViewportSize({width:320, height:844});
  await button(other,'Open navigation').press('Enter');
  await button(other,'Close navigation').waitFor();
  await other.keyboard.press('Escape');
  await button(other,'GitHub').press('Enter');
  assert.equal(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await button(other,'Connect GitHub').count(), configured ? 1 : 0);
  await prisma.milestone.updateMany({
    where:{projectId:atlas.id}, data:{createdAt:new Date(Date.now() - 120 * 86400000)},
  });
  await open(a, analytics);
  await project.selectOption({label:'Atlas Storefront'});
  await created.selectOption('90');
  await includes(a, 'No milestones created in this period');
  assert(await button(a, 'Export metrics').isDisabled());
  await button(a,'Show all time').click();
  await includes(a, '50%');
  // A stored approval stops qualifying if the project no longer has that client.
  await prisma.project.update({where:{id:atlas.id},data:{clientId:null}});
  await button(c,'Refresh').click();
  await includes(c,'Harbor Studio · Design tokens');
  await link(c,'Preview invoice').click();
  await includes(c,'Design tokens');
  await includes(c,'Not sent');
  if (configured) {
    // Deny setup locally before any redirect. The UI must report the error.
    await other.route('**/api/github/app/install', route => route.fulfill({status:503,json:{}}));
    await button(other,'Connect GitHub').click();
    await includes(other,'Couldn’t start GitHub setup. Try again.');
    // Personal authorization links through the existing project drawer.
    await prisma.project.create({data:{title:'Solo Studio',createdById:outsider.id,
      leadDeveloperId:outsider.id,members:{create:[{userId:outsider.id,role:'LEAD_DEVELOPER'}]}}});
    const { encryptSecret } = require('../../backend/dist/utils/crypto');
    await prisma.user.update({where:{id:outsider.id},data:{
      githubId:randomUUID(),
      githubAccessToken:encryptSecret('gho_local_fixture_' + randomUUID()),
      githubScopes:'repo',
    }});
    await other.route('**/api/github/repos*', route => route.fulfill({json:{repositories:[]}}));
    await other.setViewportSize({width:1440,height:900});
    await button(other,'Refresh').click();
    await link(other,'Link a repository').click();
    await other.waitForURL('**/#/repository-projects');
    await other.getByText('Solo Studio',{exact:true}).first().click();
    await includes(other,'GitHub Repository Binding & Sync');
    await other.getByPlaceholder('owner/repository').first().waitFor();
  }
  console.log('PASS: preview permissions, exact revision, client change, isolated repositories, local device and retry states');
  console.log('PASS: project and period scope, CSV, decision rate, isolated users, failure/retry, model states, keyboard and widths');
}

async function run(browser) {
  const client = await account(browser,'client','Maya Chen');
  const dev = await account(browser,'developer','Noah Patel');
  const a = dev.page, c = client.page;
  requests.clear();
  await open(a, analytics);
  await shots(a, 'empty');
  await open(c, integrations);
  await shots(c, configured ? 'configured' : 'integrations');
  const atlas = await seed(client, dev);
  await open(a, analytics);
  await shots(a, 'analytics');
  if (!baseline) await verify(browser, client, dev, atlas);
  assert.equal(paymentWrites, 0);
  assert.equal(providerCalls, 0);
  assert.deepEqual(errors, []);
  console.log('PASS', baseline ? 'baseline' : 'candidate', configured ? 'configured' : 'disconnected',
    'payment writes', paymentWrites, 'provider calls', providerCalls, 'page errors', errors.length);
}
(async () => {
  const server = site.listen(5182, '127.0.0.1');
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined });
    await run(browser);
  } finally {
    await browser?.close();
    server.close();
    await prisma.$disconnect();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
