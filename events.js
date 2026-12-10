/* ViperSo — Events: trips, parties, weekends… with shared expenses (who owes whom), notes and links.
   Loaded before app.js; uses its helpers (data, esc, openSheet, …) at call time. */
'use strict';

const PLAN_ICONS = {
  party: '<path d="M4 20.5 8.6 8.6l6.8 6.8z"/><path d="M7 15l2 2M10.5 4.5c.8 1 .6 2.2-.3 2.9M19.5 13.5c-1-.8-2.2-.6-2.9.3M14 7.5c1.6-1.5 3.3-1.7 4.5-.5M15.5 3.5v.01M20.5 8.5v.01M17.5 3.8l.7-.7"/>',
  beach: '<path d="M3.5 12a8.5 8.5 0 0 1 17 0z"/><path d="M12 3.5V12M12 12l-1 9M4 21h16"/><path d="M8 12c0-4 1.8-7 4-8.5M16 12c0-4-1.8-7-4-8.5"/>',
  mountain: '<path d="M2.5 20 9 8l4.5 7.5L16 11.5 21.5 20z"/><path d="m6.6 12.4 1.6 1.1L9.6 12l1.6 1.1"/>',
  birthday: '<rect x="4" y="11" width="16" height="9.5" rx="1.5"/><path d="M4 15.5c1.3 1 2.7 1 4 0s2.7-1 4 0 2.7 1 4 0 2.7-1 4 0M12 11V8"/><path d="M12 3.5c1 1 1 2.6 0 3-1-.4-1-2 0-3z"/>',
  dinner: '<path d="M6 3v5a3 3 0 0 0 6 0V3M9 3v18"/><path d="M18 21V3c-2.2 1.4-3.2 4-3.2 8H18"/>',
  camping: '<path d="M2.5 20.5 12 5l9.5 15.5z"/><path d="M9.5 20.5 12 15.5l2.5 5M10 2.5l2 2.5 2-2.5"/>',
  travel: '<rect x="3.5" y="7" width="17" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M8.5 10.5v6M15.5 10.5v6"/>',
  christmas: '<path d="M12 3 7.5 9h3L6.5 14.5H10L5.5 19.5h13L14 14.5h3.5L13.5 9h3z"/><path d="M12 19.5V22"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  ski: '<path d="M12 2.5v19M3.8 7.3l16.4 9.4M3.8 16.7l16.4-9.4"/><path d="m9.5 4 2.5 2 2.5-2M9.5 20l2.5-2 2.5 2"/>',
  music: '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  sport: '<circle cx="12" cy="12" r="9"/><path d="m12 7.5 4.3 3.1-1.6 5h-5.4l-1.6-5z"/><path d="M12 3v4.5M16.3 10.6l4.3-1.4M14.7 15.6l2.6 3.7M9.3 15.6l-2.6 3.7M7.7 10.6 3.4 9.2"/>',
};
// Events made before the icons stored an emoji: same picture, as a line icon.
const EMOJI_TO_ICON = {"🎉": "party", "🏖️": "beach", "⛰️": "mountain", "🎂": "birthday", "🍽️": "dinner", "🏕️": "camping", "✈️": "travel", "🎄": "christmas", "🏠": "home", "🎿": "ski", "🎵": "music", "⚽": "sport"};
const planIconKey = (p) => (PLAN_ICONS[p.icon] ? p.icon : EMOJI_TO_ICON[p.emoji] || 'party');
const iconSVG = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PLAN_ICONS[k] || PLAN_ICONS.party}</svg>`;
const planIcon = (p, big = false) => `<span class="plan-icon${big ? ' big' : ''}">${iconSVG(planIconKey(p))}</span>`;

const planById = (id) => data.plans.find((p) => p.id === id);
const currentPlan = () => planById(ui.planId);
const cents = (n) => Math.round(n * 100);

/* ---------- money maths ---------- */
// For each person: what they paid, what their share is, and the difference (+ = is owed money).
function planBalances(plan) {
  const b = Object.fromEntries(plan.people.map((p) => [p, { paid: 0, share: 0 }]));
  const ensure = (p) => (b[p] ||= { paid: 0, share: 0 });
  for (const x of plan.expenses) {
    const split = x.split.length ? x.split : plan.people;
    const total = cents(x.amount);
    ensure(x.paidBy).paid += total;
    // split the cents fairly: the first people absorb the leftover cent(s)
    const base = Math.floor(total / split.length);
    let rest = total - base * split.length;
    split.forEach((p) => { ensure(p).share += base + (rest-- > 0 ? 1 : 0); });
  }
  return Object.entries(b).map(([name, v]) => ({ name, paid: v.paid / 100, share: v.share / 100, net: (v.paid - v.share) / 100 }));
}
// Fewest payments to get everyone back to zero.
function settleUp(balances) {
  const cred = balances.filter((b) => b.net > 0.004).map((b) => ({ name: b.name, v: cents(b.net) })).sort((a, b) => b.v - a.v);
  const debt = balances.filter((b) => b.net < -0.004).map((b) => ({ name: b.name, v: -cents(b.net) })).sort((a, b) => b.v - a.v);
  const out = [];
  let i = 0, j = 0;
  while (i < debt.length && j < cred.length) {
    const v = Math.min(debt[i].v, cred[j].v);
    if (v > 0) out.push({ from: debt[i].name, to: cred[j].name, amount: v / 100 });
    debt[i].v -= v; cred[j].v -= v;
    if (!debt[i].v) i++;
    if (!cred[j].v) j++;
  }
  return out;
}
const planTotal = (plan) => plan.expenses.filter((x) => !x.transfer).reduce((s, x) => s + x.amount, 0);

function planDates(p) {
  if (!p.start) return '';
  const o = { day: 'numeric', month: 'short' };
  const a = parseYmd(p.start).toLocaleDateString(locale, o);
  if (!p.end || p.end === p.start) return a;
  return `${a} – ${parseYmd(p.end).toLocaleDateString(locale, o)}`;
}
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : 'https://' + u.replace(/^\/+/, ''));

/* ---------- views ---------- */
function viewEvents() {
  const plan = currentPlan();
  return plan ? viewPlan(plan) : viewPlanList();
}

function viewPlanList() {
  const t0 = today();
  const isPast = (p) => (p.end || p.start) && (p.end || p.start) < t0;
  const upcoming = data.plans.filter((p) => !isPast(p)).sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999'));
  const past = data.plans.filter(isPast).sort((a, b) => (b.end || b.start).localeCompare(a.end || a.start));
  const card = (p) => {
    const owed = settleUp(planBalances(p)).length;
    return `<button class="item" data-action="open-plan" data-id="${p.id}">
      ${planIcon(p)}
      <div class="grow">
        <div class="title ellipsis">${esc(p.name)}</div>
        <div class="sub ellipsis">${[planDates(p), `${p.people.length} ${p.people.length === 1 ? 'person' : 'people'}`, owed ? `${owed} to settle` : '', p.space ? 'shared' : ''].filter(Boolean).map(esc).join(' · ')}</div>
      </div>
      <span class="amount small">${p.expenses.length ? fmtMoney(planTotal(p)) : ''}</span>
    </button>`;
  };
  if (!data.plans.length) {
    return `<div class="card" style="text-align:center;padding:28px 20px">
      <span class="plan-icon big" style="margin:0 auto">${iconSVG('beach')}</span>
      <h3 style="margin:8px 0 6px">Plan something together</h3>
      <p class="muted" style="margin:0 0 18px">A weekend, a trip, a birthday… Add who's coming, share expenses and see who owes whom. Keep notes and useful links in one place.</p>
      <button class="btn primary" data-action="new-plan" style="width:100%">Create an event</button>
    </div>`;
  }
  return `
    ${upcoming.length ? `<div class="list">${upcoming.map(card).join('')}</div>` : ''}
    ${past.length ? `<div class="section-title">Past</div><div class="list">${past.map(card).join('')}</div>` : ''}`;
}

function viewPlan(p) {
  const tab = ui.planTab;
  const bal = planBalances(p);
  const total = planTotal(p);
  let body = '';

  if (tab === 'expenses') {
    const xs = [...p.expenses].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id.localeCompare(a.id));
    body = xs.length ? `<div class="list">${xs.map((x) => {
      const split = x.split.length ? x.split : p.people;
      const who = x.transfer ? `${x.paidBy} → ${split[0]}` : `Paid by ${x.paidBy} · ${split.length === p.people.length ? 'split with everyone' : 'for ' + split.join(', ')}`;
      return `<button class="item" data-action="edit-plan-expense" data-id="${x.id}">
        <div class="grow"><div class="title ellipsis">${x.transfer ? '↔︎ Reimbursement' : esc(x.title)}</div>
        <div class="sub ellipsis">${esc(who)}${x.date ? ' · ' + esc(fmtDay(x.date)) : ''}</div></div>
        <span class="amount ${x.transfer ? 'muted' : ''}">${fmtMoney(x.amount)}</span></button>`;
    }).join('')}</div>` : `<div class="list"><div class="empty">No expenses yet.<br>Tap + to add who paid what.</div></div>`;
  }

  if (tab === 'balances') {
    const max = Math.max(...bal.map((b) => Math.abs(b.net)), 1);
    const moves = settleUp(bal);
    body = `
      <div class="list">${bal.map((b) => `
        <div class="item" style="display:block">
          <div class="row"><span class="grow title">${esc(b.name)}</span>
            <span class="amount ${b.net > 0.004 ? 'pos' : b.net < -0.004 ? 'neg' : 'muted'}">${Math.abs(b.net) < 0.005 ? 'settled' : fmtMoney(b.net, { sign: true })}</span></div>
          <div class="sub">Paid ${fmtMoney(b.paid)} · share ${fmtMoney(b.share)}</div>
          <div class="netbar"><span class="${b.net >= 0 ? 'pos' : 'neg'}" style="width:${(Math.abs(b.net) / max) * 50}%"></span></div>
        </div>`).join('')}</div>
      <div class="section-title">How to settle up</div>
      <div class="list">${moves.length ? moves.map((m, i) => `
        <div class="item">
          <div class="grow"><div class="title">${esc(m.from)} → ${esc(m.to)}</div><div class="sub">${fmtMoney(m.amount)}</div></div>
          <button class="chip" data-action="settle" data-i="${i}">Mark paid</button>
        </div>`).join('') : '<div class="empty">Everyone is even.</div>'}</div>
      <div class="actions"><button class="btn" data-action="share-plan">Share summary</button></div>`;
  }

  if (tab === 'info') {
    body = `
      <div class="section-title">Notes</div>
      <textarea class="notes" data-plan-notes placeholder="Address, door code, what to bring, ideas…">${esc(p.notes)}</textarea>
      <div class="section-title">Links<button data-action="add-link">+ Add</button></div>
      <div class="list">${p.links.length ? p.links.map((l) => `
        <div class="item">
          <span class="pick-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg></span>
          <a class="grow" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:none;min-width:0">
            <div class="title ellipsis">${esc(l.title || l.url)}</div><div class="sub ellipsis">${esc(l.url.replace(/^https?:\/\//, ''))}</div></a>
          <button class="icon-btn" data-action="copy-link" data-id="${l.id}" aria-label="Copy link">⧉</button>
          <button class="icon-btn" data-action="del-link" data-id="${l.id}" aria-label="Remove link">✕</button>
        </div>`).join('') : '<div class="empty">Booking, tickets, a shared album, the playlist…</div>'}</div>
      <div class="actions"><button class="btn" data-action="share-plan">Share event</button></div>`;
  }

  return `
    <button class="back" data-action="close-plan">${CHEV_L}<span>Events</span></button>
    <div class="card plan-head">
      <div class="row">
        ${planIcon(p, true)}
        <div class="grow"><div class="plan-name">${esc(p.name)}</div><div class="small muted">${esc(planDates(p) || 'No date')}</div></div>
        <div class="row" style="gap:6px;flex-direction:column;align-items:stretch">
          <button class="chip" data-action="invite-plan">${p.space ? 'Invite' : 'Share'}</button>
          <button class="chip" data-action="edit-plan">Edit</button>
        </div>
      </div>
      <div class="chips" style="margin-top:12px">${p.people.map((x) => `<span class="pill">${esc(x)}</span>`).join('')}</div>
      <div class="split" style="display:flex;gap:12px;margin-top:12px">
        <div class="stat"><div class="small muted">Total spent</div><div class="amount">${fmtMoney(total)}</div></div>
        <div class="stat"><div class="small muted">Per person</div><div class="amount">${p.people.length ? fmtMoney(total / p.people.length) : '—'}</div></div>
      </div>
    </div>
    <div class="segmented">
      ${[['expenses', 'Expenses'], ['balances', 'Balances'], ['info', 'Notes & links']].map(([k, l]) => `<button data-action="plan-tab" data-t="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}
    </div>
    ${body}`;
}

/* ---------- forms ---------- */
function planForm(plan) {
  const isEdit = !!plan;
  const household = data.settings.people.filter(Boolean);
  plan = plan || { name: '', icon: 'party', start: '', end: '', people: [...household] };
  const curIcon = planIconKey(plan);
  const guests = plan.people.filter((p) => !household.includes(p));
  const used = new Set(isEdit ? plan.expenses.flatMap((x) => [x.paidBy, ...x.split]) : []);
  openSheet(`
    <form>
      <h3>${isEdit ? 'Edit event' : 'New event'}</h3>
      <div class="icon-pick" id="icon-pick" role="group" aria-label="Picture">${Object.keys(PLAN_ICONS).map((k) => `<button type="button" data-k="${k}" aria-label="${k}" aria-pressed="${k === curIcon}">${iconSVG(k)}</button>`).join('')}</div>
      <input type="hidden" name="icon" value="${curIcon}">
      <label class="field"><span>Name</span><input name="name" required value="${esc(plan.name)}" placeholder="e.g. Weekend in Annecy" autofocus></label>
      <div class="field-row">
        <label class="field"><span>From (optional)</span><input name="start" type="date" value="${plan.start || ''}"></label>
        <label class="field"><span>To</span><input name="end" type="date" value="${plan.end || ''}"></label>
      </div>
      <div class="field"><span>Who's in?</span>
        <div class="chips" id="people-pick">${household.map((p) => `<button type="button" class="chip" data-p="${esc(p)}" aria-pressed="${plan.people.includes(p)}">${esc(p)}</button>`).join('')}</div>
      </div>
      <label class="field"><span>Other people (friends, family… comma separated)</span>
        <input name="guests" value="${esc(guests.join(', '))}" placeholder="e.g. Sam, Léa, Jo"></label>
      ${actions(isEdit)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') {
      if (!confirm(`Delete "${plan.name}" and all its expenses?`)) return false;
      const idx = data.plans.indexOf(plan);
      data.plans.splice(idx, 1);
      ui.planId = null;
      toast('Event deleted', () => data.plans.splice(idx, 0, plan));
      return;
    }
    const chosen = [...$('#people-pick').querySelectorAll('[aria-pressed="true"]')].map((b) => b.dataset.p);
    const others = fd.guests.split(',').map((x) => x.trim()).filter(Boolean);
    const people = [...new Set([...chosen, ...others])];
    const missing = [...used].filter((p) => !people.includes(p));
    if (missing.length) { toast(`${missing.join(', ')} still has expenses here`); return false; }
    if (!people.length) { toast('Add at least one person'); return false; }
    let end = fd.end;
    if (fd.start && end && end < fd.start) end = fd.start;
    const next = { name: fd.name.trim(), icon: fd.icon, start: fd.start, end: fd.start ? end : '', people };
    if (!next.name) return false;
    if (isEdit) { delete plan.emoji; Object.assign(plan, next); }
    else {
      const p = { id: uid(), ...next, notes: '', links: [], expenses: [], createdAt: Date.now() };
      data.plans.push(p);
      ui.planId = p.id; ui.planTab = 'expenses';
    }
  });
  $('#icon-pick').onclick = (e) => {
    const b = e.target.closest('[data-k]'); if (!b) return;
    $('#icon-pick').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    $('#sheet [name=icon]').value = b.dataset.k;
  };
  $('#people-pick').onclick = (e) => {
    const b = e.target.closest('[data-p]'); if (b) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
  };
}

function planExpenseForm(plan, x) {
  const isEdit = !!x;
  if (x?.transfer) return transferForm(plan, x);
  const me = Sync.meFor(plan) || data.settings.people[0];
  x = x || { title: '', amount: '', paidBy: plan.people.includes(me) ? me : plan.people[0], split: [...plan.people], date: today() };
  const split = x.split.length ? x.split : plan.people;
  openSheet(`
    <form>
      <h3>${isEdit ? 'Edit expense' : 'New expense'}</h3>
      <label class="field"><span>What for?</span><input name="title" required value="${esc(x.title)}" placeholder="e.g. Groceries, Airbnb, fuel" autofocus></label>
      <div class="field-row">
        <label class="field"><span>Amount (${esc(data.settings.currency)})</span><input name="amount" inputmode="decimal" required value="${x.amount}" placeholder="0.00"></label>
        <label class="field"><span>Date</span><input name="date" type="date" value="${x.date || ''}"></label>
      </div>
      <label class="field"><span>Paid by</span><select name="paidBy">${plan.people.map((p) => `<option ${p === x.paidBy ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label>
      <div class="field"><span>For whom? <button type="button" class="link-btn" id="split-all">All</button></span>
        <div class="chips" id="split-pick">${plan.people.map((p) => `<button type="button" class="chip" data-p="${esc(p)}" aria-pressed="${split.includes(p)}">${esc(p)}</button>`).join('')}</div>
        <div class="small muted" id="split-info" style="margin-top:8px"></div>
      </div>
      ${actions(isEdit)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') {
      const idx = plan.expenses.indexOf(x);
      plan.expenses.splice(idx, 1);
      toast('Expense deleted', () => plan.expenses.splice(idx, 0, x));
      return;
    }
    const amount = parseFloat(String(fd.amount).replace(',', '.').replace(/\s/g, ''));
    if (!(amount > 0)) { toast('Enter an amount'); return false; }
    const chosen = [...$('#split-pick').querySelectorAll('[aria-pressed="true"]')].map((b) => b.dataset.p);
    if (!chosen.length) { toast('Pick at least one person'); return false; }
    const next = { title: fd.title.trim(), amount: Math.round(amount * 100) / 100, paidBy: fd.paidBy, split: chosen, date: fd.date };
    if (isEdit) Object.assign(x, next); else plan.expenses.push({ id: uid(), ...next });
  });
  const info = () => {
    const n = $('#split-pick').querySelectorAll('[aria-pressed="true"]').length;
    const a = parseFloat(String($('#sheet [name=amount]').value).replace(',', '.')) || 0;
    $('#split-info').textContent = n ? `${fmtMoney(a / n)} each · ${n} ${n === 1 ? 'person' : 'people'}` : 'Nobody selected';
  };
  $('#split-pick').onclick = (e) => {
    const b = e.target.closest('[data-p]'); if (b) { b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); info(); }
  };
  $('#split-all').onclick = () => { $('#split-pick').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'true')); info(); };
  $('#sheet [name=amount]').oninput = info;
  info();
}

function transferForm(plan, x) {
  openSheet(`
    <form>
      <h3>Reimbursement</h3>
      <p class="muted" style="margin-top:-6px">${esc(x.paidBy)} paid back ${esc(x.split[0])}.</p>
      <label class="field"><span>Amount (${esc(data.settings.currency)})</span><input name="amount" inputmode="decimal" required value="${x.amount}"></label>
      ${actions(true)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') { plan.expenses.splice(plan.expenses.indexOf(x), 1); return; }
    const amount = parseFloat(String(fd.amount).replace(',', '.'));
    if (!(amount > 0)) return false;
    x.amount = Math.round(amount * 100) / 100;
  });
}

function linkForm(plan) {
  openSheet(`
    <form>
      <h3>Add a link</h3>
      <label class="field"><span>Link</span><input name="url" required inputmode="url" autocapitalize="off" placeholder="https://…" autofocus></label>
      <label class="field"><span>Name (optional)</span><input name="title" placeholder="e.g. Airbnb booking"></label>
      ${actions(false)}
    </form>`, (fd) => {
    const url = fd.url.trim();
    if (!url) return false;
    plan.links.push({ id: uid(), url: safeUrl(url), title: fd.title.trim() });
  });
  // paste-friendly: if the clipboard has a link, offer it
  navigator.clipboard?.readText?.().then((t) => { if (/^https?:\/\/\S+$/.test(t.trim()) && !$('#sheet [name=url]').value) $('#sheet [name=url]').placeholder = t.trim(); }).catch(() => {});
}

/* ---------- sharing ---------- */
function planSummary(p) {
  const bal = planBalances(p);
  const moves = settleUp(bal);
  const lines = [`${p.name}${p.start ? ` (${planDates(p)})` : ''}`];
  if (p.expenses.length) {
    lines.push('', `Total spent: ${fmtMoney(planTotal(p))}`, '', 'Balances:');
    bal.forEach((b) => lines.push(`• ${b.name}: ${Math.abs(b.net) < 0.005 ? 'settled' : fmtMoney(b.net, { sign: true })}`));
    lines.push('', moves.length ? 'To settle up:' : 'Everyone is even.');
    moves.forEach((m) => lines.push(`• ${m.from} → ${m.to}: ${fmtMoney(m.amount)}`));
  }
  if (p.notes.trim()) lines.push('', 'Notes:', p.notes.trim());
  if (p.links.length) { lines.push('', 'Links:'); p.links.forEach((l) => lines.push(`• ${l.title ? l.title + ': ' : ''}${l.url}`)); }
  return lines.join('\n');
}
async function sharePlan(p) {
  const text = planSummary(p);
  try {
    if (navigator.share) { await navigator.share({ title: p.name, text }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); toast('Summary copied: paste it in your group chat'); }
  catch { toast('Could not share on this device'); }
}

/* ---------- actions (called from app.js click handler) ---------- */
function eventsAction(action, el) {
  const p = currentPlan();
  switch (action) {
    case 'new-plan': planForm(); return true;
    case 'open-plan': ui.planId = el.dataset.id; ui.planTab = 'expenses'; render(); window.scrollTo(0, 0); return true;
    case 'close-plan': ui.planId = null; render(); return true;
    case 'edit-plan': planForm(p); return true;
    case 'plan-tab': ui.planTab = el.dataset.t; render(); return true;
    case 'edit-plan-expense': planExpenseForm(p, p.expenses.find((x) => x.id === el.dataset.id)); return true;
    case 'add-link': linkForm(p); return true;
    case 'del-link': {
      const l = p.links.find((x) => x.id === el.dataset.id);
      const idx = p.links.indexOf(l);
      p.links.splice(idx, 1); save(); render();
      toast('Link removed', () => p.links.splice(idx, 0, l));
      return true;
    }
    case 'copy-link': {
      const l = p.links.find((x) => x.id === el.dataset.id);
      navigator.clipboard?.writeText(l.url).then(() => toast('Link copied'), () => toast('Could not copy'));
      return true;
    }
    case 'settle': {
      const m = settleUp(planBalances(p))[+el.dataset.i];
      if (!m) return true;
      const x = { id: uid(), title: 'Reimbursement', amount: m.amount, paidBy: m.from, split: [m.to], date: today(), transfer: true };
      p.expenses.push(x); save(); render();
      toast(`${m.from} paid ${m.to} back`, () => p.expenses.splice(p.expenses.indexOf(x), 1));
      return true;
    }
    case 'share-plan': sharePlan(p); return true;
    case 'invite-plan': Sync.invitePlan(p).then(render); return true;
  }
  return false;
}
function eventsFab() {
  const p = currentPlan();
  if (!p) return planForm();
  if (ui.planTab === 'info') return linkForm(p);
  return planExpenseForm(p);
}

// Notes save as you type.
let notesTimer;
document.addEventListener('input', (e) => {
  if (!e.target.matches('[data-plan-notes]')) return;
  const p = currentPlan(); if (!p) return;
  p.notes = e.target.value;
  clearTimeout(notesTimer);
  notesTimer = setTimeout(save, 400);
});
