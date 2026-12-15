// Optional, local cross-role checks run inside the two-account test.
const assert = require('node:assert/strict');
const out = 'output/playwright/';
const common = ['/overview', '/repository-projects', '/analytics', '/integrations', '/notifications', '/settings'];
const aliases = ['/projects', '/milestones', '/evidence', '/agents', '/verification', '/milestone-verification', '/invoices', '/payments'];
const clientRoutes = ['/evidence/review', '/invoices/review', '/find-developers', '/talent-pipeline', '/analytics/financial'];
const developerRoutes = ['/evidence/submit', '/invoices/earnings', '/payments/payouts', '/career-profile', '/opportunities', '/my-applications', '/analytics/development'];
// Signed-in aliases intentionally open the delivery index. Guest views retain the sample tools.
function expectedHeading(role, route) {
  const guest = role.includes('guest');
  const client = role.startsWith('client');
  if (route.startsWith('/evidence')) return guest ? (client ? 'Evidence Review' : 'Evidence Submission') : 'Projects';
  if (route.startsWith('/payments')) return guest ? (client ? 'Payment Activity & Settlements' : 'Payments & Payouts') : 'Projects';
  if (route.startsWith('/invoices')) return guest ? (client ? 'Invoices' : 'Invoices & Earnings') : 'Projects';
  if (route.startsWith('/analytics')) return client ? 'Financial Analytics' : 'Development Analytics';
  if (!guest && aliases.includes(route)) return 'Projects';
  const projects = client ? 'My Projects' : 'Projects';
  return {
    '/dashboard': guest ? 'Dashboard' : 'Projects',
    '/overview': 'Dashboard',
    '/projects': projects,
    '/repository-projects': projects,
    '/integrations': client ? 'Integrations & Merchant Services' : 'Integrations & Webhooks',
    '/notifications': 'Notifications',
    '/settings': 'Settings',
    '/milestones': 'Milestones',
    '/agents': 'AI Verification Agents',
    '/verification': 'Milestone Verification',
    '/milestone-verification': 'Milestone Verification',
    '/find-developers': 'Find Developers',
    '/talent-pipeline': 'Applications & Talent Pipeline',
    '/career-profile': 'Career Profile & Resume Studio',
    '/opportunities': 'Find Opportunities',
    '/my-applications': 'My Applications',
  }[route];
}

module.exports = async function checkWorkspace(client, dev, browser, origin) {
  const clientPage = await client.context().newPage(), developerPage = await dev.context().newPage();
  const review = client.url().replace(/\/preview$/, '');
  async function screen(page, url) {
    await page.goto(url.startsWith('http') ? url : origin + '/#' + url, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    const h = page.locator('h1').first();
    await h.waitFor({ timeout: 8500 });
    return h.innerText();
  }
  async function pair(page, url, name) {
    await screen(page, url);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1050 });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: out + name + '-' + width + '.png', fullPage: true });
    }
  }
  await pair(clientPage, '/dashboard', 'dashboard');
  await pair(clientPage, '/overview', 'overview');
  await pair(clientPage, review.replace(/\/[^/]+$/, ''), 'milestone');
  await clientPage.setViewportSize({ width: 390, height: 844 });
  await screen(clientPage, client.url());
  const menu = clientPage.getByRole('button', { name: 'Open navigation' }), close = clientPage.getByRole('button', { name: 'Close navigation' });
  await menu.press('Enter');
  await close.waitFor();
  assert(await close.evaluate(e => e === document.activeElement));
  assert(await clientPage.locator('.ws-content').evaluate(e => e.inert));
  await clientPage.keyboard.press('Escape');
  assert(await menu.evaluate(e => e === document.activeElement));
  await menu.click();
  await clientPage.getByRole('button', { name: 'Dark mode' }).click();
  assert.equal(await clientPage.locator('html').getAttribute('data-theme'), 'dark');
  await close.click();
  await clientPage.getByText('Not sent', { exact: true }).waitFor();
  await clientPage.screenshot({ path: out + 'preview-dark-390.png', fullPage: true });
  await clientPage.setViewportSize({ width: 1440, height: 1050 });
  await screen(clientPage, review);
  await clientPage.getByText('Ready for internal preview').waitFor();
  await clientPage.screenshot({ path: out + 'approved-review-dark-1440.png', fullPage: true });
  await clientPage.getByRole('button', { name: 'Light mode' }).click();
  assert.equal(await clientPage.locator('.ws-shell').evaluate(e => getComputedStyle(e).scrollBehavior), 'auto');
  console.log('PASS mobile menu keyboard, Escape restoration, color mode toggle, reduced motion');
  const visited = [], failures = [], outcomes = [];
  async function check(role, page, routes) {
    for (const route of routes) {
      try {
        // Wait for the target screen, including when React is still loading a lazy route.
        const heading = expectedHeading(role, route);
        assert(heading);
        await page.goto(origin + '/#' + route);
        await page.getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 8500 });
        assert.equal(new URL(page.url()).hash, '#' + route);
        visited.push([role, route, heading]);
      }
      catch (error) {
        failures.push([role, route, error.message.split('\n')[0]]);
      }
    }
  }
  const guestClient = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const guestDeveloper = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  for (const p of [guestClient, guestDeveloper]) {
    await p.context().route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
    await p.context().addInitScript(() => { if (!localStorage.getItem('devflow_theme'))
      localStorage.setItem('devflow_theme', 'light'); });
  }
  await screen(guestClient, '/guest/client');
  await screen(guestDeveloper, '/guest/developer');
  await guestClient.getByText('Demo / Client', { exact: true }).waitFor();
  await guestDeveloper.getByText('Demo / Developer', { exact: true }).waitFor();
  await guestDeveloper.screenshot({ path: out + 'guest-390.png', fullPage: true });
  await guestDeveloper.setViewportSize({ width: 1440, height: 1050 });
  await guestDeveloper.screenshot({ path: out + 'guest-1440.png', fullPage: true });
  await Promise.all([
    check('client', clientPage, ['/dashboard', ...common, ...clientRoutes, ...aliases]),
    check('developer', developerPage, ['/dashboard', ...common, ...developerRoutes, ...aliases]),
    check('client guest', guestClient, ['/dashboard', ...aliases, ...common, ...clientRoutes]),
    check('developer guest', guestDeveloper, ['/dashboard', ...aliases, ...common, ...developerRoutes]),
  ]);
  const counts = visited.reduce((acc, [role]) => ({ ...acc, [role]: (acc[role] || 0) + 1 }), {});
  require('node:fs').writeFileSync(out + 'routes.json', JSON.stringify(visited, null, 2));
  console.log('ROLE ROUTES', JSON.stringify(counts));
  console.log('ROUTE ERRORS', JSON.stringify(failures));
  async function action(name, fn) {
    try {
      await fn();
      outcomes.push([name, 'PASS']);
    }
    catch (e) {
      outcomes.push([name, String(e.message).split('\n')[0]]);
    }
  }
  await action('client new project validation and cancel', async () => {
    await screen(clientPage, '/dashboard');
    await clientPage.getByRole('button', { name: 'New project', exact: true }).click({ timeout: 3000 });
    const name = clientPage.getByLabel('Project name');
    assert(await name.evaluate(e => e === document.activeElement));
    await name.fill('x');
    await clientPage.getByRole('button', { name: 'Create project', exact: true }).click({ timeout: 3000 });
    assert(await name.evaluate(e => e.validity.tooShort));
    await clientPage.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 3000 });
    assert.equal(await name.count(), 0);
  });
  await action('client marketplace search input', async () => {
    await screen(clientPage, '/find-developers');
    const search = clientPage.getByPlaceholder('Keywords...');
    await search.fill('TypeScript', { timeout: 3000 });
    assert.equal(await search.inputValue(), 'TypeScript');
  });
  await action('developer opportunities search input', async () => {
    await screen(developerPage, '/opportunities');
    const search = developerPage.getByPlaceholder('Search project titles or requirements...');
    await search.fill('Accessibility', { timeout: 3000 });
    assert.equal(await search.inputValue(), 'Accessibility');
  });
  await action('developer role guard', async () => {
    await developerPage.goto(origin + '/#/talent-pipeline');
    await developerPage.getByRole('heading', { name: 'Client Workspace Only' }).waitFor({ timeout: 6000 });
    await developerPage.getByRole('button', { name: 'Return to Developer Dashboard' }).click();
    await developerPage.waitForURL('**/#/dashboard', { timeout: 6000 });
  });
  await action('guest sign-up entry', async () => {
    await screen(guestClient, '/dashboard');
    await guestClient.getByRole('button', { name: 'Create Account', exact: true }).first().click({ timeout: 3000 });
    await guestClient.waitForURL('**/#/signup/client', { timeout: 6000 });
  });
  await action('guest evidence search', async () => {
    await screen(guestDeveloper, '/evidence');
    const search = guestDeveloper.getByPlaceholder('Search evidence...', { exact: true });
    await search.fill('test', { timeout: 3000 });
    assert.equal(await search.inputValue(), 'test');
  });
  await action('notification unread filter', async () => {
    await screen(clientPage, '/notifications');
    await clientPage.getByRole('button', { name: /unread/i }).first().click({ timeout: 3000 });
  });
  await action('settings account tab', async () => {
    await screen(developerPage, '/settings');
    await developerPage.getByRole('navigation', { name: 'Settings Tabs' }).getByText(/account/i).first().click({ timeout: 3000 });
  });
  await action('GitHub integration entry', async () => {
    await screen(developerPage, '/integrations');
    assert(await developerPage.getByText(/GitHub/i).first().isVisible());
  });
  await action('desktop utility navigation using keyboard', async () => {
    await screen(clientPage, '/overview');
    const link = clientPage.getByRole('link', { name: /active projects/i }).first();
    await link.press('Enter', { timeout: 4000 });
    await clientPage.waitForURL('**/#/projects', { timeout: 6000 });
  });
  await action('client guest marketplace restrictions', async () => {
    await screen(guestClient, '/guest/client');
    await guestClient.getByRole('button', { name: /open navigation|toggle navigation/i }).first().click({ timeout: 3000 });
    await guestClient.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Find developers', exact: true }).click({ timeout: 3000 });
    await guestClient.getByText(/Live Marketplace Talent Directory Restricted/i).waitFor({ timeout: 3000 });
    assert(await guestClient.getByRole('button', { name: 'Match with AI', exact: true }).isDisabled());
  });
  await action('contrast across theme token pairs', async () => {
    await screen(clientPage, '/dashboard');
    const read = () => clientPage.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const value = k => style.getPropertyValue('--ws-' + k).trim().replace(/^#/, '').replace(/^(...)$/, x => x.split('').map(ch => ch + ch).join(''));
      const lum = hex => hex.match(/../g).map(p => parseInt(p, 16) / 255).reduce((sum, x, i) => sum + [.2126, .7152, .0722][i] * (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4), 0);
      return [['ink', 'panel', 4.5], ['muted', 'panel', 4.5], ['highlight', 'tint', 4.5], ['success', 'green', 4.5], ['attention', 'gold', 4.5], ['error', 'red', 4.5], ['focus', 'panel', 3], ['edge', 'panel', 3]].map(([a, b, target]) => {
        const vals = [lum(value(a)), lum(value(b))].sort((a, b) => b - a);
        return [a, b, +((vals[0] + 0.05) / (vals[1] + 0.05)).toFixed(2), target];
      });
    });
    const light = await read();
    await clientPage.getByRole('button', { name: 'Dark mode' }).click({ timeout: 3000 });
    const dark = await read();
    await clientPage.getByRole('button', { name: 'Light mode' }).click({ timeout: 3000 });
    console.log('CONTRAST', JSON.stringify({ light, dark }));
    assert([...light, ...dark].every(r => r[2] >= r[3]));
  });
  await action('guest restricted pipeline', async () => {
    await screen(guestClient, '/talent-pipeline');
    await guestClient.getByText(/Client Talent Pipeline Restricted/).waitFor({ timeout: 3000 });
    assert(await guestClient.getByRole('button', { name: 'New Marketplace Opportunity' }).isDisabled());
    await guestClient.screenshot({ path: out + 'pipeline-390.png' });
  });
  await action('workspace command search, empty result and Escape', async () => {
    await screen(clientPage, '/find-developers');
    await clientPage.getByRole('button', { name: 'Search workspace' }).click({ timeout: 3000 });
    const field = clientPage.getByRole('dialog').getByRole('textbox');
    await field.fill('xxyyzz_no_match', { timeout: 3000 });
    await clientPage.getByText('No matching results found').waitFor({ timeout: 3000 });
    await field.press('Escape');
    await clientPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 3000 });
  });
  await action('client pipeline open and cancel', async () => {
    await screen(clientPage, '/talent-pipeline');
    await clientPage.getByRole('button', { name: 'New Marketplace Opportunity' }).click({ timeout: 3000 });
    await clientPage.getByPlaceholder(/Milestone Escrow API/).fill('Example', { timeout: 3000 });
    await clientPage.getByRole('button', { name: 'Close Opportunity Composer' }).click({ timeout: 3000 });
  });
  await action('repository project search', async () => {
    await screen(developerPage, '/repository-projects');
    const query = developerPage.getByPlaceholder('Search projects...', { exact: true });
    await query.fill('Atlas', { timeout: 3000 });
    await developerPage.getByText('Atlas Storefront', { exact: true }).first().waitFor({ timeout: 3000 });
  });
  await action('developer resume profile and templates tabs', async () => {
    await screen(developerPage, '/career-profile');
    await developerPage.getByRole('button', { name: /Skills, GitHub/ }).click({ timeout: 3000 });
    await developerPage.getByPlaceholder(/Full-Stack TypeScript & PostgreSQL/).waitFor({ timeout: 3000 });
    await developerPage.getByRole('button', { name: /ATS Resume Templates/ }).click({ timeout: 3000 });
    await developerPage.getByRole('button', { name: /Resume Upload & AI Review/ }).click({ timeout: 3000 });
  });
  await action('mobile project list, review history, approved preview and dashboard widths', async () => {
    const project = review.replace(/\/[^/]+$/, '');
    for (const width of [320, 390, 768, 1440]) {
      await clientPage.setViewportSize({ width, height: 844 });
      for (const url of ['/dashboard', project, review, client.url(), '/overview']) {
        await screen(clientPage, url);
        const result = await clientPage.locator('.df, .ws-overview-projects').first().evaluate(e => [e.clientWidth, e.scrollWidth]);
        assert(result[0] >= result[1], JSON.stringify([width, result]));
        if (url === review) {
          await clientPage.getByRole('button', { name: 'Revision 1', exact: true }).click({ timeout: 3000 });
          await clientPage.getByText('Read-only history.', { exact: false }).waitFor({ timeout: 3000 });
          assert.equal(await clientPage.getByRole('link', { name: 'Preview invoice' }).count(), 0);
          await clientPage.getByRole('button', { name: 'Return to current delivery' }).click({ timeout: 3000 });
          await clientPage.getByRole('link', { name: 'Preview invoice' }).waitFor({ timeout: 3000 });
        }
      }
    }
  });
  await action('compact desktop navigation and skip link', async () => {
    await clientPage.setViewportSize({ width: 1440, height: 1050 });
    await screen(clientPage, '/dashboard');
    await clientPage.getByRole('button', { name: 'Collapse sidebar' }).click({ timeout: 3000 });
    await clientPage.getByRole('button', { name: 'Expand sidebar' }).click({ timeout: 3000 });
    await clientPage.getByRole('link', { name: 'Skip to content' }).press('Enter', { timeout: 3000 });
    assert(await clientPage.locator('#workspace-main').evaluate(e => document.activeElement === e));
  });
  require('node:fs').writeFileSync(out + 'actions.json', JSON.stringify(outcomes, null, 2));
  console.log('ACTIONS', JSON.stringify(outcomes));
  assert.deepEqual(failures, []);
  assert.deepEqual(outcomes.filter(row => row[1] !== 'PASS'), []);
};
