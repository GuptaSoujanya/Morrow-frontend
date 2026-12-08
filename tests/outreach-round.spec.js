import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const now = 1796700000;
const person = (name, state, extra = {}) => ({ person_id: `https://www.linkedin.com/in/${name.toLowerCase()}/`, company_id: 'b'.repeat(24),
  company: 'Beta Systems', name, title: 'Talent Acquisition', profile_url: `https://www.linkedin.com/in/${name.toLowerCase()}/`, group: 'hr',
  state, why: '', job_id: 'b1', job_title: 'Backend Engineer', job_url: 'https://beta.example/jobs/9', invited_at: now - 86400,
  accepted_at: 0, messaged_at: 0, updated_at: now, message: '', ...extra });
const round = (extra = {}) => ({
  enabled: true, send_email: true, rest_day: false, browser_agent: true, paused: '', paused_until: 0, run_ids: [],
  sessions: { gmail: 'signed-in browser', linkedin: 'signed-in browser' },
  limits: { emails_per_day: 15, email_gap_s: 120, invites_per_day: 10, invites_per_week: 50, people_per_company: 3, withdraw_after_days: 21 },
  today: { emails: 4, invites: 6, invites_week: 22 },
  people: [person('Priya', 'messaged', { message: 'Hi Priya, thank you for connecting!' }), person('Raj', 'uncertain', { why: 'The message may or may not have gone; check the conversation.' }),
    person('Anu', 'invited')],
  emails: [{ draft_id: 'd0', company: 'Gamma Retail Private Limited', recipient: 'talent-acquisition.india@gamma-retail.example', state: 'needs_review',
    subject: 'Backend Engineer application: Python services, Kafka pipelines and on-call experience at scale', updated_at: now - 60, written_at: now - 900,
    error: 'Gmail opened with existing message text. Review the compose window before retrying; it is not sent again automatically.', gmail_url: '' },
  { draft_id: 'd1', company: 'Beta Systems', recipient: 'careers@beta.example', state: 'sent', subject: 'Backend Engineer application',
    error: '', updated_at: now, written_at: now - 600, sent_at: now, gmail_url: 'https://mail.google.com/mail/u/?authuser=a%40gmail.com#sent/FMfcg' }],
  ...extra });

async function serve(page, data) {
  const runs = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/outreach') return route.fulfill({ json: data() });
    if (url.pathname === '/api/preview') return route.fulfill({ json: { shown: 'venv/bin/python -m outreach --dry-run' } });
    if (url.pathname === '/api/run') { runs.push(route.request().postDataJSON()); return route.fulfill({ status: 409, json: { error: 'Read-only UI test: no real actions.' } }); }
    if (!['GET', 'HEAD'].includes(route.request().method())) return route.fulfill({ status: 409, json: { error: 'Read-only UI test: no real actions.' } });
    return route.continue();
  });
  return runs;
}

test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }); });

for (const width of [1440, 768, 375]) test(`the outreach tab shows the round at ${width}px`, async ({ page }) => {
  await serve(page, () => round());
  await page.setViewportSize({ width, height: 960 });
  await page.goto('/#/reach-out');
  await expect(page.getByRole('heading', { name: 'Outreach', level: 1 })).toBeVisible();
  const kpis = page.locator('.outreach-round-kpis .kpi');
  await expect(kpis).toHaveCount(4);
  await expect(kpis.nth(0)).toContainText('Emails sent today');
  await expect(kpis.nth(0)).toContainText('of 15');
  await expect(kpis.nth(1)).toContainText('22 of 50 in the last 7 days');
  await expect(kpis.nth(3)).toContainText('2');
  await expect(page.locator('.outreach-round-facts')).toContainText('Signed in (saved browser session)');
  await expect(page.getByRole('button', { name: 'Run now' })).toBeVisible();
  const emails = page.locator('section', { has: page.getByRole('heading', { name: 'Emails' }) });
  await expect(emails.getByRole('link', { name: 'Open Gmail' })).toHaveAttribute('href', /#sent\/FMfcg$/);
  // Long subjects and reasons wrap: the date and Gmail columns stay on screen without scrolling sideways.
  if (width >= 768) for (const wrap of await page.locator('.outreach-round .table-wrap').all())
    expect(await wrap.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('.outreach-round').analyze()).violations).toEqual([]);
});

test('filters show who needs you and the message each person was sent', async ({ page }) => {
  await serve(page, () => round());
  await page.goto('/#/reach-out');
  const people = page.locator('section', { has: page.getByRole('heading', { name: 'LinkedIn' }) });
  await expect(people.locator('tbody tr')).toHaveCount(3);
  await people.getByRole('button', { name: 'Need you (1)' }).click();
  await expect(people.locator('tbody tr')).toHaveCount(1);
  await expect(people.locator('tbody tr')).toContainText('Check the conversation');
  await expect(people.locator('tbody tr')).toContainText('may or may not have gone');
  await people.getByRole('button', { name: 'Messaged (1)' }).click();
  await people.getByText('Message sent').click();
  await expect(people.locator('tbody tr')).toContainText('Hi Priya, thank you for connecting!');
});

test('every run shows its command first and nothing starts without confirming', async ({ page }) => {
  const runs = await serve(page, () => round());
  await page.goto('/#/reach-out');
  await page.getByRole('button', { name: 'Plan today' }).click();
  const dialog = page.locator('#confirm');
  await expect(dialog).toContainText('No browser opens and nothing is sent.');
  await expect(dialog).toContainText('python -m outreach --dry-run');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).not.toBeVisible();
  expect(runs).toEqual([]);
  await page.getByRole('button', { name: 'Plan today' }).click();
  await dialog.getByRole('button', { name: 'Plan' }).click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({ action: 'outreach', options: { dry_run: true } });
});

test('outreach that is off, paused or running says so and offers to turn it on', async ({ page }) => {
  await serve(page, () => round({ enabled: false, send_email: false, paused: 'LinkedIn warned: weekly limit', paused_until: now + 86400,
    run_ids: ['run-1'], browser_agent: false, sessions: { gmail: '', linkedin: 'signed-in browser' } }));
  await page.goto('/#/reach-out');
  await expect(page.getByText('Outreach is off, so the morning pipeline skips it')).toBeVisible();
  await expect(page.getByText(/rest until .*: LinkedIn warned: weekly limit/)).toBeVisible();
  await expect(page.getByText('A round is running now.')).toBeVisible();
  await expect(page.getByText('Install claude to use it')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Turn on outreach' })).toHaveAttribute('href', '#/files/env');
  await expect(page.locator('.outreach-round-kpis .kpi').first()).toContainText('Emails drafted today');
  await expect(page.locator('.outreach-round-facts')).toContainText('Not connected');
});

test('the sidebar opens the tab and a refresh shows new people without reloading', async ({ page }) => {
  let data = round({ people: [] });
  await serve(page, () => data);
  await page.goto('/#/overview');
  await page.locator('#nav').getByRole('link', { name: 'Outreach' }).click();
  await expect(page).toHaveURL(/#\/reach-out$/);
  await expect(page.getByText('Nobody contacted on LinkedIn yet.')).toBeVisible();
  data = round();
  await expect(page.locator('section', { has: page.getByRole('heading', { name: 'LinkedIn' }) }).locator('tbody tr')).toHaveCount(3, { timeout: 15000 });
});
