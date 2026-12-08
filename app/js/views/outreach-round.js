/** Outreach: watch and run the weekday round of `python -m outreach`: emails to the researched companies,
 * LinkedIn connection requests to their HR and a team lead, and a message to whoever accepted. */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, accountRequestSignal } from '../api.js';
import { panel, loadingState, errorState, empty, dataTable } from '../components/panel.js';
import { kpiCard } from '../components/kpi.js';
import { segmented } from '../components/segmented.js';
import { quickButton, liveRunConfirm } from '../forms.js';
import { gmailLink, linkedinLabels } from '../components/company-outreach.js';

const REFRESH_MS = 8000;
const SHOWN = 100;
const NEEDS_YOU = ['uncertain', 'conversation', 'company_replied'];
const PEOPLE_FILTERS = [['all', 'Everyone'], ['waiting', 'Waiting'], ['accepted', 'Accepted'], ['messaged', 'Messaged'], ['you', 'Need you'], ['closed', 'Closed']];
const FILTER_STATES = { waiting: ['invited'], accepted: ['connected', 'messaging'], messaged: ['messaged'], you: NEEDS_YOU,
  closed: ['withdrawn', 'not_connected', 'no_connect'] };
const EMAIL_LABELS = { gmail: 'Draft in Gmail', sent: 'Sent', local: 'Written · not in Gmail yet', needs_review: 'Needs your review',
  failed: 'Not written', sending: 'Sending…', saving_gmail: 'Saving to Gmail…', preparing: 'Writing…', existing: 'Earlier draft exists' };
const SESSION_TEXT = { 'signed-in browser': 'Signed in (saved browser session)', 'app password': 'Connected with an app password' };

const link = value => { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; } catch { return ''; } };
const when = seconds => seconds ? new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const count = (items, states) => items.filter(item => states.includes(item.state)).length;
const anchor = (href, text, cls = 'text-link') => link(href) ? h('a', { class: cls, href: link(href), target: '_blank', rel: 'noopener noreferrer', text }) : h('span', { text });

function notices(data, stale) {
  const items = stale ? [h('p', { class: 'inline-notice', role: 'alert', text: `Showing the last loaded state; refreshing failed: ${stale}` })] : [];
  if (!data.enabled) items.push(h('p', { class: 'inline-notice', role: 'status' }, 'Outreach is off, so the morning pipeline skips it and Run does nothing. Plan and Preview still work. ',
    h('a', { href: '#/files/env', text: 'Set OUTREACH=true in Settings' }), ' to turn it on.'));
  else if (data.rest_day) items.push(h('p', { class: 'inline-notice', role: 'status', text: 'It is the weekend, so rounds rest until Monday (OUTREACH_WEEKDAYS_ONLY).' }));
  if (data.paused) items.push(h('p', { class: 'inline-notice', role: 'alert', text: `LinkedIn requests and messages rest until ${when(data.paused_until)}: ${data.paused}` }));
  if (!data.browser_agent) items.push(h('p', { class: 'inline-notice', role: 'status', text: 'The LinkedIn part is Claude Code’s browser agent. Install claude to use it; until then only the emails run.' }));
  if (data.run_ids?.length) items.push(h('p', { class: 'outreach-round-running', role: 'status' }, icon('activity', 'icon icon-sm'), 'A round is running now. Its live log is in Activity.'));
  return items;
}

function kpis(data) {
  const { today, limits, people, emails } = data;
  const accepted = count(people, ['connected', 'messaging', 'messaged']);
  const attention = count(people, NEEDS_YOU) + count(emails, ['needs_review']);
  return h('div', { class: 'outreach-round-kpis' },
    kpiCard({ label: data.send_email ? 'Emails sent today' : 'Emails drafted today', value: String(today.emails), unit: `of ${limits.emails_per_day}`,
      sub: data.send_email ? 'from your Gmail' : 'saved as Gmail drafts for you to send' }),
    kpiCard({ label: 'LinkedIn requests today', value: String(today.invites), unit: `of ${limits.invites_per_day}`,
      sub: `${today.invites_week} of ${limits.invites_per_week} in the last 7 days` }),
    kpiCard({ label: 'Accepted', value: String(accepted), sub: `${count(people, ['messaged'])} messaged with the job and your résumé` }),
    kpiCard({ label: 'Need you', value: String(attention), sub: attention ? 'check these yourself; they are never retried' : 'nothing to check' }));
}

function controls(data) {
  const plan = quickButton('outreach', 'Plan today', { dry_run: true }, { confirm: { title: 'Plan today’s round?',
    body: 'Lists the emails it would write, the LinkedIn requests left today and the next companies. No browser opens and nothing is sent.', ok: 'Plan' } });
  const preview = quickButton('outreach', 'Preview LinkedIn', { preview: true, dry_run: false }, { confirm: { title: 'Preview on LinkedIn?',
    body: 'The LinkedIn browser opens. The agent picks people and checks earlier requests, but clicks nothing. No email is written.', ok: 'Preview' } });
  const run = data.enabled
    ? quickButton('outreach', 'Run now', { dry_run: false }, { tone: 'primary', confirm: liveRunConfirm(
      `${data.send_email ? 'Sends today’s emails from your Gmail' : 'Saves today’s emails as Gmail drafts'}, sends LinkedIn connection requests and messages whoever accepted, within your daily limits.`) })
    : h('a', { class: 'btn btn-primary', href: '#/files/env', text: 'Turn on outreach' });
  return panel('Run', { cls: 'span-7', sub: 'Outreach also runs by itself as the last stage of the morning pipeline when it is on.' },
    h('div', { class: 'outreach-round-actions' }, plan, preview, run),
    h('p', { class: 'muted small', text: 'Each run asks you to confirm and shows the exact command. Follow it in Activity.' }));
}

function setup(data) {
  const { limits, sessions } = data;
  const fact = (term, value, href) => [h('dt', { text: term }), h('dd', {}, value, href ? [' · ', h('a', { href, text: 'change' })] : null)];
  return panel('Sign-ins and limits', { cls: 'span-5' },
    h('dl', { class: 'outreach-round-facts' },
      fact('Gmail', SESSION_TEXT[sessions.gmail] || 'Not connected', '#/connections'),
      fact('LinkedIn', SESSION_TEXT[sessions.linkedin] || 'Not connected', '#/connections'),
      fact('Emails', `${data.send_email ? 'sent from Gmail' : 'drafts for you to send'}, ${limits.emails_per_day} a day`, '#/files/env'),
      fact('Requests', `${limits.invites_per_day} a day, ${limits.invites_per_week} a week, ${limits.people_per_company} per company`, '#/files/env'),
      fact('Withdraw', `requests pending ${limits.withdraw_after_days} days`, '#/files/env')));
}

function peopleTable(people, filter) {
  const shown = filter === 'all' ? people : people.filter(person => FILTER_STATES[filter].includes(person.state));
  if (!shown.length) return empty(people.length ? 'Nobody here yet.' : 'Nobody contacted on LinkedIn yet. Each round connects with HR and a team lead at the next companies.');
  const rows = shown.slice(0, SHOWN).map(person => h('tr', { dataset: { state: person.state } },
    h('td', {}, anchor(person.profile_url, person.name), h('span', { class: 'outreach-round-sub', text: person.title })),
    h('td', { text: person.company }),
    h('td', {}, person.job_title ? anchor(person.job_url, person.job_title) : h('span', { class: 'muted', text: 'Any role' }),
      person.job_id ? h('span', { class: 'outreach-round-sub', text: `Job ID ${person.job_id}` }) : null),
    h('td', {}, h('span', { class: NEEDS_YOU.includes(person.state) ? 'outreach-round-attention' : '', text: linkedinLabels[person.state] || person.state }),
      NEEDS_YOU.includes(person.state) && person.why ? h('span', { class: 'outreach-round-sub', text: person.why }) : null,
      person.message ? h('details', { class: 'outreach-round-message' }, h('summary', { text: 'Message sent' }), h('p', { text: person.message })) : null),
    h('td', { class: 'outreach-round-when', text: when(person.updated_at) })));
  return h('div', {}, dataTable([['Person'], ['Company'], ['Job'], ['Status'], ['Last change']], rows),
    shown.length > SHOWN ? h('p', { class: 'muted small', text: `Showing the latest ${SHOWN} of ${shown.length}.` }) : null);
}

function emailTable(emails) {
  if (!emails.length) return empty('No company email yet. Each round writes one to every researched company with a published hiring address.');
  const sorted = [...emails].sort((a, b) => (b.sent_at || b.written_at || b.updated_at) - (a.sent_at || a.written_at || a.updated_at));
  const rows = sorted.slice(0, SHOWN).map(email => h('tr', { dataset: { state: email.state } },
    h('td', { text: email.company || '—' }),
    h('td', { text: email.recipient }),
    h('td', { text: email.subject || '—' }),
    h('td', {}, h('span', { class: ['needs_review', 'failed'].includes(email.state) ? 'outreach-round-attention' : '', text: EMAIL_LABELS[email.state] || email.state }),
      email.error ? h('span', { class: 'outreach-round-sub', text: email.error }) : null),
    h('td', { class: 'outreach-round-when', text: when(email.sent_at || email.written_at || email.updated_at) }),
    h('td', { class: 'outreach-round-when' }, gmailLink(email.gmail_url) ? h('a', { class: 'text-link', href: gmailLink(email.gmail_url), target: '_blank', rel: 'noopener noreferrer', text: 'Open Gmail' }) : null)));
  return h('div', {}, dataTable([['Company'], ['To'], ['Subject'], ['Status'], ['When'], ['Gmail']], rows),
    sorted.length > SHOWN ? h('p', { class: 'muted small', text: `Showing the latest ${SHOWN} of ${sorted.length}. Every email is also on Companies.` }) : null);
}

export function renderOutreachRound() {
  const scope = accountRequestSignal();
  let data = null, stale = '', timer, ticket = 0, filter = 'all', lastControls = '', lastStamp = '';
  const top = h('div'), actions = h('div', { class: 'dash' }), people = h('div'), emails = h('div');
  const body = h('div', { class: 'outreach-round-body' }, loadingState('Loading outreach…'));
  const peoplePanel = panel('LinkedIn', { sub: 'Everyone the round asked to connect, and where each stands.' }, people);
  const emailPanel = panel('Emails', { sub: 'Pitches to the companies’ published hiring addresses, with your résumé attached.' }, emails);

  function renderPeople() {
    people.replaceChildren(segmented('Filter people', PEOPLE_FILTERS.map(([key, label]) =>
      [key, key === 'all' ? label : `${label} (${data.people.filter(person => FILTER_STATES[key].includes(person.state)).length})`]),
    filter, value => { filter = value; renderPeople(); people.querySelector(`[aria-pressed="true"]`)?.focus(); }), peopleTable(data.people, filter));
  }
  function render() {
    const stamp = JSON.stringify([data, stale]);
    if (stamp === lastStamp) return;
    lastStamp = stamp;
    if (!body.contains(top)) body.replaceChildren(top, actions, peoplePanel, emailPanel);
    top.replaceChildren(...notices(data, stale), kpis(data));
    // The run buttons stay in place while the page refreshes, so a confirmation is never cut short.
    const controlStamp = JSON.stringify([data.enabled, data.send_email, data.limits, data.sessions]);
    if (controlStamp !== lastControls) { lastControls = controlStamp; actions.replaceChildren(controls(data), setup(data)); }
    if (!people.contains(document.activeElement)) renderPeople();
    emails.replaceChildren(emailTable(data.emails));
  }
  function poll() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!body.isConnected || scope.aborted) return; load(); }, REFRESH_MS);
  }
  async function load() {
    const request = ++ticket;
    try {
      const result = await api('/api/outreach', undefined, { fresh: true });
      if (request !== ticket || scope.aborted) return;
      data = result;
      stale = '';
      render();
    } catch (error) {
      if (scope.aborted || request !== ticket) return;
      if (!data) body.replaceChildren(errorState(error.message, load));
      else { stale = error.message; render(); }
    } finally {
      if (request === ticket && !scope.aborted) poll();
    }
  }
  scope.addEventListener('abort', () => clearTimeout(timer), { once: true });
  load();
  return h('div', { class: 'page outreach-round' },
    h('header', { class: 'page-head' }, h('div', {}, h('h1', { text: 'Outreach' }),
      h('p', { class: 'lead', text: 'Emails to the companies Morrow researched, LinkedIn requests to their HR and a team lead, and the next day a message with the job and your résumé to whoever accepted.' })),
      h('a', { class: 'btn', href: '#/companies', text: 'Open Companies' })),
    body);
}
