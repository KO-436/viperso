/* ViperSo — money, calendar, groceries, tasks, events.
   Plain JS, no build step. Data lives on the device (localStorage). */
'use strict';

/* ================= storage ================= */
const STORE_KEY = 'orga.v1'; // storage name kept from the app's first name, so existing data stays
const DEFAULT_DATA = () => ({
  transactions: [],   // {id, type:'in'|'out', amount, label, category, date, who}
  events: [],         // {id, title, date, time, end, notes, who}
  groceries: [],      // {id, name, qty, done, addedAt}
  groceryHistory: [], // names used before, for suggestions
  tasks: [],          // {id, title, due, done, who, doneAt}
  plans: [],          // shared "Events" (trips, parties…): see events.js
  calendars: [],      // imported .ics calendars: {id, name, color, count, importedAt}; their events carry `cal`
  settings: {
    currency: '€',
    people: ['Me'],   // everyone in the household, as many as you like
    startingBalance: 0,
    expenseCategories: ['Groceries', 'Rent', 'Bills', 'Transport', 'Eating out', 'Health', 'Leisure', 'Shopping', 'Other'],
    incomeCategories: ['Salary', 'Refund', 'Gift', 'Other'],
    taskCategories: ['Home', 'Admin', 'Errands', 'Health'],
  },
});

let data = load();
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return DEFAULT_DATA();
    const parsed = JSON.parse(raw);
    const base = DEFAULT_DATA();
    const merged = { ...base, ...parsed, settings: { ...base.settings, ...(parsed.settings || {}) } };
    const ppl = merged.settings.people;
    if (ppl.length === 2 && ppl[0] === 'Me' && ppl[1] === 'Partner') merged.settings.people = ['Me']; // old default
    merged.settings.people = merged.settings.people.filter(Boolean);
    return merged;
  } catch {
    return DEFAULT_DATA();
  }
}
function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(data));
  Sync.onSave(); // share the change (sync.js), if this phone is linked
}

/* ================= helpers ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const locale = 'en-GB'; // UI language for dates & numbers (e.g. 'fr-FR')

function fmtMoney(n, { sign = false } = {}) {
  const cur = data.settings.currency;
  const abs = Math.abs(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const s = n < 0 ? '−' : sign && n > 0 ? '+' : '';
  return ['$', '£'].includes(cur) ? `${s}${cur}${abs}` : `${s}${abs} ${cur}`;
}
function fmtDay(s, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  const t = today();
  if (s === t) return 'Today';
  if (s === addDays(t, 1)) return 'Tomorrow';
  if (s === addDays(t, -1)) return 'Yesterday';
  return parseYmd(s).toLocaleDateString(locale, opts);
}
const monthKey = (s) => s.slice(0, 7);
const monthLabel = (key) => { const [y, m] = key.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' }); };

const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const CHEV_L = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m15 6-6 6 6 6"/></svg>';
const CHEV_R = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>';

/* ================= toast with undo ================= */
let toastTimer;
function toast(msg, undo) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  el.classList.add('show');
  if (undo) el.querySelector('button').onclick = () => { undo(); save(); render(); el.classList.remove('show'); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

/* ================= routing ================= */
const TITLES = { home: 'Today', money: 'Money', calendar: 'Calendar', groceries: 'Groceries', tasks: 'Tasks', events: 'Events' };
const ui = {
  tab: 'home',
  calMonth: today().slice(0, 7),
  calSelected: today(),
  taskFilter: 'open',
  taskCat: '',            // '' = all categories
  moneyMonth: today().slice(0, 7),
  moneyMode: 'list',      // 'list' | 'recap'
  recapPeriod: 'month',   // 'month' | '3m' | 'year' | 'all'
  recapBy: 'category',    // 'category' | 'who'
  recapFocus: null,       // a category / person name to zoom into
  planId: null,           // open event in the Events tab
  planTab: 'expenses',
};
function setTab(tab) {
  if (!TITLES[tab]) tab = 'home';
  if (tab === 'events' && ui.tab === 'events') ui.planId = null; // tapping the tab again goes back to the list
  ui.tab = tab;
  if (location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => setTab(location.hash.slice(1)));

/* ================= render ================= */
function render() {
  $('#view-title').textContent = TITLES[ui.tab];
  document.title = ui.tab === 'home' ? 'ViperSo' : `${TITLES[ui.tab]} · ViperSo`;
  document.querySelectorAll('.tabbar button').forEach((b) => b.dataset.tab === ui.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#fab').hidden = ui.tab === 'groceries';
  $('#view').innerHTML = VIEWS[ui.tab]();
  $('#view-title').style.visibility = ui.tab === 'events' && ui.planId ? 'hidden' : '';
}

/* ---------- money calculations ---------- */
const signed = (t) => (t.type === 'in' ? t.amount : -t.amount);
function balance() {
  return data.transactions.reduce((s, t) => s + signed(t), Number(data.settings.startingBalance) || 0);
}
function monthTotals(key) {
  let inc = 0, out = 0;
  for (const t of data.transactions) if (monthKey(t.date) === key) t.type === 'in' ? (inc += t.amount) : (out += t.amount);
  return { inc, out };
}

/* ---------- shared row renderers ---------- */
function taskRow(t) {
  const t0 = today();
  const late = !t.done && t.due && t.due < t0;
  const meta = [];
  if (t.due) meta.push(`<span class="pill ${late ? 'late' : t.due === t0 ? 'accent' : ''}">${esc(fmtDay(t.due))}</span>`);
  if (t.category) meta.push(`<span class="pill cat">${esc(t.category)}</span>`);
  if (t.who) meta.push(`<span class="pill">${esc(t.who)}</span>`);
  return `<div class="item ${t.done ? 'done' : ''}">
    <button class="check" data-action="toggle-task" data-id="${t.id}" aria-label="${t.done ? 'Mark not done' : 'Mark done'}">${CHECK_SVG}</button>
    <button class="grow" style="all:unset;flex:1;min-width:0;cursor:pointer" data-action="edit-task" data-id="${t.id}">
      <div class="title">${esc(t.title)}</div>
      ${meta.length ? `<div class="row" style="gap:6px;margin-top:4px">${meta.join('')}</div>` : ''}
    </button>
  </div>`;
}
const calOf = (e) => (e.cal ? data.calendars.find((c) => c.id === e.cal) : null);
function eventRow(e, showDate = false, day = e.date) {
  const cal = calOf(e);
  const ppl = evPeople(e);
  return `<button class="item" data-action="edit-event" data-id="${e.id}">
    <span class="time" ${cal ? `style="color:${cal.color}"` : ''}>${evTime(e, day)}</span>
    <div class="grow">
      <div class="title ellipsis">${esc(e.title)}</div>
      <div class="sub ellipsis">${[showDate ? fmtDay(e.date) : '', evSpan(e), cal?.name, ppl.length ? 'With ' + ppl.join(', ') : '', e.notes].filter(Boolean).map(esc).join(' · ')}</div>
    </div>
  </button>`;
}
function txRow(t) {
  return `<button class="item" data-action="edit-tx" data-id="${t.id}">
    <div class="grow">
      <div class="title ellipsis">${esc(t.label || t.category)}</div>
      <div class="sub ellipsis">${[t.label ? t.category : '', fmtDay(t.date), t.who].filter(Boolean).map(esc).join(' · ')}</div>
    </div>
    <span class="amount ${t.type === 'in' ? 'pos' : ''}">${fmtMoney(signed(t), { sign: true })}</span>
  </button>`;
}
const sortEvents = (a, b) => (a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00'));
// Calendar entries: people involved (older entries had a single `who`), and the days they cover.
const evPeople = (e) => e.people || (e.who ? [e.who] : []);
const evEnd = (e) => (e.endDate && e.endDate > e.date ? e.endDate : e.date);
const evOn = (e, day) => day >= e.date && day <= evEnd(e);
// Time column for a given day: "14:30" + end below, "All day", or the start/end of a multi-day entry.
function evTime(e, day) {
  const multi = evEnd(e) !== e.date;
  if (!e.time) return 'All day';
  if (multi && day !== e.date) return day === evEnd(e) && e.endTime ? `<small>until</small>${esc(e.endTime)}` : 'All day';
  return esc(e.time) + (e.endTime && !multi ? `<small>${esc(e.endTime)}</small>` : multi ? '<small>→</small>' : '');
}
function evSpan(e) {
  if (evEnd(e) === e.date) return '';
  const o = { day: 'numeric', month: 'short' };
  return `${parseYmd(e.date).toLocaleDateString(locale, o)} → ${parseYmd(evEnd(e)).toLocaleDateString(locale, o)}`;
}

/* ---------- views ---------- */
const VIEWS = {
  home() {
    const t0 = today();
    const hour = new Date().getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const dateStr = new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
    const { out } = monthTotals(t0.slice(0, 7));
    const toBuy = data.groceries.filter((g) => !g.done).length;
    const openTasks = data.tasks.filter((t) => !t.done);
    const dueTasks = openTasks.filter((t) => t.due && t.due <= t0).sort((a, b) => a.due.localeCompare(b.due));
    const todayEvents = data.events.filter((e) => evOn(e, t0)).sort(sortEvents);
    const upcoming = data.events.filter((e) => e.date > t0 && e.date <= addDays(t0, 7)).sort(sortEvents).slice(0, 4);
    const bal = balance();

    return `
      <p class="greeting">${hello} · ${esc(dateStr)}</p>
      ${Sync.enabled ? `<div class="ring-row">
        <button class="ring-btn" data-action="sync-ring" aria-label="Ring the others at home"><span class="ring-snake"><img src="icons/ring.png" alt=""></span><span class="grow"><b>Ring the others</b><span class="small">${Sync.homeShared ? 'Their phones rattle' : 'Share your home first'}</span></span></button>
        <div class="ring-sound">
          <span class="small" id="ring-sound-label">${ringMuted() ? 'Rings off' : 'Rings on'}</span>
          <button class="switch" role="switch" data-action="ring-mute" aria-checked="${!ringMuted()}" aria-labelledby="ring-sound-label"></button>
        </div>
      </div>` : ''}
      <div class="home-grid">
        <button class="tile" data-goto="money"><span class="label">Balance</span><span class="value ${bal < 0 ? 'neg' : ''}">${fmtMoney(bal)}</span><span class="small muted">${fmtMoney(-out)} this month</span></button>
        <button class="tile" data-goto="groceries"><span class="label">To buy</span><span class="value">${toBuy}</span><span class="small muted">${toBuy === 1 ? 'item' : 'items'} on the list</span></button>
        <button class="tile" data-goto="tasks"><span class="label">Tasks</span><span class="value">${openTasks.length}</span><span class="small muted">${dueTasks.length ? `<span class="neg">${dueTasks.length} due</span>` : 'nothing due'}</span></button>
        <button class="tile" data-goto="calendar"><span class="label">Today</span><span class="value">${todayEvents.length}</span><span class="small muted">${todayEvents.length === 1 ? 'event' : 'events'}</span></button>
      </div>

      <div class="section-title">Today's plan</div>
      <div class="list">${todayEvents.length ? todayEvents.map((e) => eventRow(e, false, t0)).join('') : '<div class="empty">Nothing planned today.</div>'}</div>

      ${dueTasks.length ? `<div class="section-title">Due tasks</div><div class="list">${dueTasks.map(taskRow).join('')}</div>` : ''}

      ${upcoming.length ? `<div class="section-title">Next 7 days</div><div class="list">${upcoming.map((e) => eventRow(e, true)).join('')}</div>` : ''}
    `;
  },

  money() {
    const key = ui.moneyMonth;
    const { inc, out } = monthTotals(key);
    const txs = data.transactions.filter((t) => monthKey(t.date) === key).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
    const byCat = {};
    txs.filter((t) => t.type === 'out').forEach((t) => (byCat[t.category] = (byCat[t.category] || 0) + t.amount));
    const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    const max = cats[0]?.[1] || 1;
    const bal = balance();
    const isCurrent = key === today().slice(0, 7);

    // group by day
    const groups = [];
    for (const t of txs) {
      if (!groups.length || groups.at(-1).date !== t.date) groups.push({ date: t.date, items: [] });
      groups.at(-1).items.push(t);
    }

    const modeSwitch = `<div class="segmented">
        <button data-action="money-mode" data-m="list" aria-pressed="${ui.moneyMode === 'list'}">Transactions</button>
        <button data-action="money-mode" data-m="recap" aria-pressed="${ui.moneyMode === 'recap'}">Recap</button></div>`;
    if (ui.moneyMode === 'recap') return modeSwitch + viewRecap();

    return `
      ${modeSwitch}
      <div class="card balance-card">
        <h2>Current balance</h2>
        <div class="big ${bal < 0 ? 'neg' : ''}">${fmtMoney(bal)}</div>
        <div class="split">
          <div><div class="small muted">In · ${esc(monthLabel(key).split(' ')[0])}</div><div class="amount pos">${fmtMoney(inc, { sign: true })}</div></div>
          <div><div class="small muted">Out · ${esc(monthLabel(key).split(' ')[0])}</div><div class="amount">${fmtMoney(-out)}</div></div>
        </div>
      </div>

      <div class="cal-head" style="margin:4px 4px 8px">
        <button class="icon-btn" data-action="money-month" data-step="-1" aria-label="Previous month">${CHEV_L}</button>
        <strong style="text-transform:capitalize">${esc(monthLabel(key))}</strong>
        <button class="icon-btn" data-action="money-month" data-step="1" aria-label="Next month" ${isCurrent ? 'disabled style="opacity:.3"' : ''}>${CHEV_R}</button>
      </div>

      ${cats.length ? `<div class="card"><h2>Spending by category</h2>${cats.map(([c, v]) => `
        <button class="cat-row" data-action="recap-open" data-by="category" data-v="${esc(c)}"><div class="row"><span class="grow">${esc(c)}</span><span class="amount small">${fmtMoney(v)}</span></div>
        <div class="bar"><span style="width:${(v / max) * 100}%"></span></div></button>`).join('')}</div>` : ''}

      ${groups.length ? groups.map((g) => `<div class="section-title">${esc(fmtDay(g.date, { weekday: 'long', day: 'numeric', month: 'long' }))}</div><div class="list">${g.items.map(txRow).join('')}</div>`).join('')
        : '<div class="list"><div class="empty">No transactions this month.<br>Tap + to add one.</div></div>'}
    `;
  },

  calendar() {
    const [y, m] = ui.calMonth.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const offset = (first.getDay() + 6) % 7; // Monday first
    const start = new Date(y, m - 1, 1 - offset);
    const t0 = today();
    const eventsByDay = {};
    const gridFrom = ymd(start), gridTo = addDays(gridFrom, 41);
    data.events.forEach((e) => {
      if (evEnd(e) < gridFrom || e.date > gridTo) return;
      for (let s = e.date > gridFrom ? e.date : gridFrom, n = 0; s <= evEnd(e) && s <= gridTo && n < 62; s = addDays(s, 1), n++) (eventsByDay[s] ||= []).push(calOf(e)?.color || '');
    });
    const tasksByDay = {};
    data.tasks.filter((t) => t.due && !t.done).forEach((t) => (tasksByDay[t.due] = (tasksByDay[t.due] || 0) + 1));
    const planOn = (s) => data.plans.filter((p) => p.start && s >= p.start && s <= (p.end || p.start));

    const dows = [];
    for (let i = 0; i < 7; i++) dows.push(new Date(2024, 0, 1 + i).toLocaleDateString(locale, { weekday: 'narrow' }));
    let cells = '';
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const s = ymd(d);
      if (i >= 35 && d.getMonth() !== m - 1) break;
      const cls = ['cal-day', d.getMonth() !== m - 1 && 'other', s === t0 && 'today', s === ui.calSelected && 'selected'].filter(Boolean).join(' ');
      const dots = [...new Set(eventsByDay[s] || [])].slice(0, 3).map((c) => (c ? `<i style="background:${c}"></i>` : '<i></i>')).join('') + (tasksByDay[s] ? '<i class="task"></i>' : '') + (planOn(s).length ? '<i class="plan"></i>' : '');
      cells += `<button class="${cls}" data-action="select-day" data-date="${s}"><span>${d.getDate()}</span><span class="cal-dots">${dots}</span></button>`;
    }

    const sel = ui.calSelected;
    const dayEvents = data.events.filter((e) => evOn(e, sel)).sort(sortEvents);
    const dayTasks = data.tasks.filter((t) => t.due === sel);
    const dayPlans = planOn(sel);

    return `
      <div class="card">
        <div class="cal-head">
          <button class="icon-btn" data-action="cal-month" data-step="-1" aria-label="Previous month">${CHEV_L}</button>
          <button style="all:unset;cursor:pointer" data-action="cal-today"><strong style="text-transform:capitalize">${esc(monthLabel(ui.calMonth))}</strong></button>
          <button class="icon-btn" data-action="cal-month" data-step="1" aria-label="Next month">${CHEV_R}</button>
        </div>
        <div class="cal-grid">${dows.map((d) => `<div class="dow">${esc(d)}</div>`).join('')}${cells}</div>
      </div>
      <div class="section-title"><span style="text-transform:none;letter-spacing:0;font-size:15px;color:var(--text)">${esc(fmtDay(sel, { weekday: 'long', day: 'numeric', month: 'long' }))}</span><button data-action="calendars">${data.calendars.length ? 'Calendars' : 'Import calendar'}</button></div>
      ${dayPlans.length ? `<div class="list">${dayPlans.map((p) => `<button class="item" data-action="goto-plan" data-id="${p.id}">${planIcon(p)}<div class="grow"><div class="title ellipsis">${esc(p.name)}</div><div class="sub">${esc(planDates(p))} · ${p.people.length} people</div></div></button>`).join('')}</div>` : ''}
      <div class="list">${dayEvents.length ? dayEvents.map((e) => eventRow(e, false, sel)).join('') : `<div class="empty">${dayPlans.length ? 'Nothing else planned.' : 'Nothing planned.'}</div>`}</div>
      ${dayTasks.length ? `<div class="section-title">Tasks due</div><div class="list">${dayTasks.map(taskRow).join('')}</div>` : ''}
    `;
  },

  groceries() {
    const open = data.groceries.filter((g) => !g.done);
    const done = data.groceries.filter((g) => g.done);
    const onList = new Set(open.map((g) => g.name.toLowerCase()));
    const suggestions = data.groceryHistory.filter((n) => !onList.has(n.toLowerCase())).slice(0, 12);
    const row = (g) => `<div class="item ${g.done ? 'done' : ''}">
      <button class="check" data-action="toggle-grocery" data-id="${g.id}" aria-label="${g.done ? 'Put back on list' : 'Got it'}">${CHECK_SVG}</button>
      <button style="all:unset;flex:1;min-width:0;cursor:pointer" data-action="edit-grocery" data-id="${g.id}">
        <span class="title">${esc(g.name)}</span>${g.qty ? ` <span class="muted small">· ${esc(g.qty)}</span>` : ''}
      </button>
    </div>`;
    return `
      <form class="quick-add" data-form="grocery-quick">
        <input name="name" placeholder="Add an item… (e.g. milk x2)" autocomplete="off" enterkeyhint="done">
        <button type="submit">Add</button>
      </form>
      <div class="list">${open.length ? open.map(row).join('') : '<div class="empty">The list is empty.</div>'}</div>
      ${suggestions.length ? `<div class="section-title">Buy again</div><div class="chips" style="margin:0 2px 8px">${suggestions.map((n) => `<button class="chip" data-action="re-add" data-name="${esc(n)}">+ ${esc(n)}</button>`).join('')}</div>` : ''}
      ${done.length ? `<div class="section-title">In the cart (${done.length})<button data-action="clear-groceries">Clear</button></div><div class="list">${done.map(row).join('')}</div>` : ''}
    `;
  },

  tasks() {
    const people = data.settings.people.filter(Boolean);
    const f = ui.taskFilter;
    let list = data.tasks.filter((t) => (f === 'done' ? t.done : !t.done));
    if (people.includes(f)) list = data.tasks.filter((t) => !t.done && t.who === f);
    const cats = taskCategories();
    if (!cats.includes(ui.taskCat)) ui.taskCat = '';
    if (ui.taskCat) list = list.filter((t) => t.category === ui.taskCat);
    const count = (c) => data.tasks.filter((t) => !t.done && t.category === c).length;
    list.sort((a, b) => f === 'done' ? (b.doneAt || 0) - (a.doneAt || 0) : (a.due || '9999').localeCompare(b.due || '9999'));
    const filters = [['open', 'To do'], ...people.map((p) => [p, p]), ['done', 'Done']];
    return `
      <form class="quick-add" data-form="task-quick">
        <input name="title" placeholder="${ui.taskCat ? `Add to ${esc(ui.taskCat)}…` : 'Add a task…'}" autocomplete="off" enterkeyhint="done">
        <button type="submit">Add</button>
      </form>
      <div class="segmented scroll">${filters.map(([k, l]) => `<button data-action="task-filter" data-f="${esc(k)}" aria-pressed="${f === k}">${esc(l)}</button>`).join('')}</div>
      <div class="chips cat-filter">
        <button class="chip" data-action="task-cat" data-c="" aria-pressed="${!ui.taskCat}">All</button>
        ${cats.map((c) => `<button class="chip" data-action="task-cat" data-c="${esc(c)}" aria-pressed="${ui.taskCat === c}">${esc(c)}${count(c) ? ` <span class="muted">${count(c)}</span>` : ''}</button>`).join('')}
        <button class="chip new" data-action="task-cat-new">+ Category</button>
      </div>
      <div class="list">${list.length ? list.map(taskRow).join('') : `<div class="empty">${f === 'done' ? 'Nothing done yet.' : 'All clear!'}</div>`}</div>
      ${f === 'done' && list.length ? '<div class="actions"><button class="btn ghost" data-action="clear-done-tasks">Delete completed tasks</button></div>' : ''}
    `;
  },
};

VIEWS.events = viewEvents;

/* ---------- money recap ---------- */
function recapRange() {
  const t0 = today();
  switch (ui.recapPeriod) {
    case 'month': return { from: t0.slice(0, 7) + '-01', label: 'this month' };
    case '3m': return { from: shiftMonth(t0.slice(0, 7), -2) + '-01', label: 'the last 3 months' };
    case 'year': return { from: t0.slice(0, 4) + '-01-01', label: 'this year' };
    default: return { from: '0000', label: 'all time' };
  }
}
function viewRecap() {
  const { from, label } = recapRange();
  const by = ui.recapBy;
  const keyOf = (t) => (by === 'who' ? t.who || 'Shared / not set' : t.category || 'Other');
  const inRange = data.transactions.filter((t) => t.date >= from);
  const out = inRange.filter((t) => t.type === 'out');
  const spent = out.reduce((s, t) => s + t.amount, 0);
  const earned = inRange.filter((t) => t.type === 'in').reduce((s, t) => s + t.amount, 0);

  const periods = [['month', 'Month'], ['3m', '3 months'], ['year', 'Year'], ['all', 'All time']];
  const controls = `
    <div class="chips" style="margin:0 2px 12px">${periods.map(([k, l]) => `<button class="chip" data-action="recap-period" data-p="${k}" aria-pressed="${ui.recapPeriod === k}">${l}</button>`).join('')}</div>`;

  // zoomed into one category / person
  if (ui.recapFocus != null) {
    const f = ui.recapFocus;
    const txs = out.filter((t) => keyOf(t) === f).sort((a, b) => b.date.localeCompare(a.date));
    const total = txs.reduce((s, t) => s + t.amount, 0);
    // month by month over the last 12 months, whatever the period, to show the trend
    const months = [];
    for (let i = 11; i >= 0; i--) months.push(shiftMonth(today().slice(0, 7), -i));
    const perMonth = months.map((m) => data.transactions.filter((t) => t.type === 'out' && keyOf(t) === f && monthKey(t.date) === m).reduce((s, t) => s + t.amount, 0));
    const max = Math.max(...perMonth, 1);
    const withData = perMonth.filter((v) => v > 0);
    const avg = withData.length ? withData.reduce((a, b) => a + b, 0) / withData.length : 0;
    const second = by === 'who' ? (t) => t.category || 'Other' : (t) => t.who || 'Shared / not set';
    const split = {};
    txs.forEach((t) => { const k = second(t); split[k] = (split[k] || 0) + t.amount; });
    return `
      <button class="back" data-action="recap-back">${CHEV_L}<span>All ${by === 'who' ? 'people' : 'categories'}</span></button>
      ${controls}
      <div class="card">
        <h2>${esc(f)} · ${esc(label)}</h2>
        <div class="big">${fmtMoney(total)}</div>
        <div class="small muted">${txs.length} ${txs.length === 1 ? 'expense' : 'expenses'}${spent ? ` · ${Math.round((total / spent) * 100)}% of all spending` : ''}${avg ? ` · about ${fmtMoney(avg)} a month` : ''}</div>
        <div class="month-chart">${months.map((m, i) => `<div title="${esc(monthLabel(m))}: ${fmtMoney(perMonth[i])}"><span style="height:${(perMonth[i] / max) * 100}%"></span><em>${esc(new Date(+m.slice(0, 4), +m.slice(5) - 1, 1).toLocaleDateString(locale, { month: 'narrow' }))}</em></div>`).join('')}</div>
      </div>
      ${Object.keys(split).length > 1 ? `<div class="card"><h2>${by === 'who' ? 'By category' : 'By person'}</h2>${Object.entries(split).sort((a, b) => b[1] - a[1]).map(([k, v]) => `
        <div class="cat-row"><div class="row"><span class="grow">${esc(k)}</span><span class="amount small">${fmtMoney(v)}</span></div>
        <div class="bar"><span style="width:${(v / total) * 100}%"></span></div></div>`).join('')}</div>` : ''}
      <div class="section-title">Expenses</div>
      <div class="list">${txs.length ? txs.map(txRow).join('') : '<div class="empty">Nothing in this period.</div>'}</div>`;
  }

  const groups = {};
  out.forEach((t) => { const k = keyOf(t); (groups[k] ||= { total: 0, n: 0 }); groups[k].total += t.amount; groups[k].n++; });
  const rows = Object.entries(groups).sort((a, b) => b[1].total - a[1].total);
  const max = rows[0]?.[1].total || 1;
  return `
    ${controls}
    <div class="card balance-card">
      <h2>Spent ${esc(label)}</h2>
      <div class="big">${fmtMoney(spent)}</div>
      <div class="split">
        <div><div class="small muted">Earned</div><div class="amount pos">${fmtMoney(earned, { sign: true })}</div></div>
        <div><div class="small muted">Saved</div><div class="amount ${earned - spent < 0 ? 'neg' : ''}">${fmtMoney(earned - spent, { sign: true })}</div></div>
      </div>
    </div>
    <div class="segmented">
      <button data-action="recap-by" data-by="category" aria-pressed="${by === 'category'}">By category</button>
      <button data-action="recap-by" data-by="who" aria-pressed="${by === 'who'}">By person</button>
    </div>
    <div class="list">${rows.length ? rows.map(([k, v]) => `
      <button class="item" data-action="recap-focus" data-v="${esc(k)}" style="display:block">
        <div class="row"><span class="grow title ellipsis">${esc(k)}</span><span class="amount">${fmtMoney(v.total)}</span></div>
        <div class="row small muted" style="margin-top:2px"><span class="grow">${v.n} ${v.n === 1 ? 'expense' : 'expenses'}</span><span>${Math.round((v.total / spent) * 100)}%</span></div>
        <div class="bar"><span style="width:${(v.total / max) * 100}%"></span></div>
      </button>`).join('') : '<div class="empty">No expenses in this period.</div>'}</div>`;
}

/* ================= bottom sheet ================= */
function openSheet(html, onSubmit) {
  const sheet = $('#sheet');
  sheet.innerHTML = html;
  sheet.hidden = false;
  $('#sheet-backdrop').hidden = false;
  const form = sheet.querySelector('form');
  if (form && onSubmit) {
    form.onsubmit = (e) => {
      e.preventDefault();
      const raw = new FormData(form);
      const fd = Object.fromEntries(raw);
      if (onSubmit(fd, e.submitter, raw) !== false) { closeSheet(); save(); render(); }
    };
  }
  const first = sheet.querySelector('[autofocus]');
  if (first && matchMedia('(pointer:fine)').matches) first.focus();
}
function closeSheet() {
  $('#sheet').hidden = true;
  $('#sheet').onclick = null;
  $('#sheet-backdrop').hidden = true;
  $('#sheet').innerHTML = '';
}
$('#sheet-backdrop').onclick = closeSheet;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

const peopleOptions = (sel) => `<option value="">—</option>` + data.settings.people.filter(Boolean).map((p) => `<option ${p === sel ? 'selected' : ''}>${esc(p)}</option>`).join('');
const actions = (isEdit) => `<div class="actions">
  ${isEdit ? '<button type="submit" class="btn danger" name="_delete" value="1">Delete</button>' : ''}
  <button type="button" class="btn" data-action="close-sheet">Cancel</button>
  <button type="submit" class="btn primary">${isEdit ? 'Save' : 'Add'}</button>
</div>`;

function removeWithUndo(listName, item, label) {
  const arr = data[listName];
  const idx = arr.indexOf(item);
  arr.splice(idx, 1);
  toast(`${label} deleted`, () => arr.splice(idx, 0, item));
}

/* ---------- transaction form ---------- */
function txForm(tx) {
  const isEdit = !!tx;
  tx = tx || { type: 'out', amount: '', label: '', category: '', date: today(), who: '' };
  const catOptions = (type) => (type === 'in' ? data.settings.incomeCategories : data.settings.expenseCategories)
    .map((c) => `<option ${c === tx.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
  openSheet(`
    <form>
      <h3>${isEdit ? 'Edit transaction' : 'New transaction'}</h3>
      <div class="segmented" id="tx-type">
        <button type="button" data-type="out" aria-pressed="${tx.type === 'out'}">Expense</button>
        <button type="button" data-type="in" aria-pressed="${tx.type === 'in'}">Income</button>
      </div>
      <input type="hidden" name="type" value="${tx.type}">
      <label class="field"><span>Amount (${esc(data.settings.currency)})</span>
        <input class="amount-input" name="amount" type="text" inputmode="decimal" required placeholder="0.00" value="${tx.amount === '' ? '' : tx.amount}" autofocus></label>
      <label class="field"><span>Description</span><input name="label" value="${esc(tx.label)}" placeholder="e.g. Supermarket"></label>
      <div class="field-row">
        <label class="field"><span>Category</span><select name="category">${catOptions(tx.type)}</select></label>
        <label class="field"><span>Date</span><input name="date" type="date" value="${tx.date}" required></label>
      </div>
      <label class="field"><span>Who</span><select name="who">${peopleOptions(tx.who)}</select></label>
      ${actions(isEdit)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') { removeWithUndo('transactions', tx, 'Transaction'); return; }
    const amount = parseFloat(String(fd.amount).replace(',', '.').replace(/\s/g, ''));
    if (!(amount > 0)) { toast('Enter an amount'); return false; }
    const next = { type: fd.type, amount: Math.round(amount * 100) / 100, label: fd.label.trim(), category: fd.category, date: fd.date, who: fd.who };
    if (isEdit) Object.assign(tx, next); else data.transactions.push({ id: uid(), ...next });
    ui.moneyMonth = monthKey(fd.date);
  });
  $('#tx-type').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    tx.type = b.dataset.type;
    $('#tx-type').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    $('#sheet [name=type]').value = tx.type;
    tx.category = '';
    $('#sheet [name=category]').innerHTML = catOptions(tx.type);
  };
}

/* ---------- event form ---------- */
function eventForm(ev, date) {
  const isEdit = !!ev;
  ev = ev || { title: '', date: date || ui.calSelected || today(), time: '', endTime: '', endDate: '', notes: '', people: [] };
  const household = data.settings.people.filter(Boolean);
  const ppl = evPeople(ev);
  const others = ppl.filter((p) => !household.includes(p));
  openSheet(`
    <form>
      <h3>${isEdit ? 'Edit calendar entry' : 'New calendar entry'}</h3>
      <label class="field"><span>Title</span><input name="title" required value="${esc(ev.title)}" placeholder="e.g. Dentist" autofocus></label>
      <div class="field-row">
        <label class="field"><span>Starts</span><input name="date" type="date" required value="${ev.date}"></label>
        <label class="field"><span>Time</span><input name="time" type="time" value="${ev.time || ''}"></label>
      </div>
      <div class="field-row">
        <label class="field"><span>Ends</span><input name="endDate" type="date" value="${ev.endDate && ev.endDate !== ev.date ? ev.endDate : ''}"></label>
        <label class="field"><span>Time</span><input name="endTime" type="time" value="${ev.endTime || ''}"></label>
      </div>
      <div class="chips" style="margin:-6px 0 14px" id="dur-chips">
        <button type="button" class="chip" data-m="30">30 min</button>
        <button type="button" class="chip" data-m="60">1 h</button>
        <button type="button" class="chip" data-m="120">2 h</button>
        <button type="button" class="chip" data-m="allday">All day</button>
      </div>
      <div class="field"><span>Who's in?</span>
        <div class="chips" id="ev-people">${household.map((p) => `<button type="button" class="chip" data-p="${esc(p)}" aria-pressed="${ppl.includes(p)}">${esc(p)}</button>`).join('')}</div>
      </div>
      <label class="field"><span>Others (comma separated)</span><input name="others" value="${esc(others.join(', '))}" placeholder="e.g. Grandma, Léa"></label>
      <label class="field"><span>Notes</span><textarea name="notes" placeholder="Address, things to bring…">${esc(ev.notes)}</textarea></label>
      ${isEdit ? `<div class="chips" style="margin:-4px 0 14px">
        <a class="chip" href="${esc(ICS.googleLink({ ...ev, people: evPeople(ev) }))}" target="_blank" rel="noopener">+ Google Calendar</a>
        <button type="button" class="chip" data-action="ics-one" data-id="${ev.id}">⬇ .ics (Infomaniak, Apple…)</button></div>` : ''}
      ${actions(isEdit)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') { removeWithUndo('events', ev, 'Event'); return; }
    const chosen = [...$('#ev-people').querySelectorAll('[aria-pressed="true"]')].map((b) => b.dataset.p);
    const people = [...new Set([...chosen, ...fd.others.split(',').map((x) => x.trim()).filter(Boolean)])];
    let endDate = fd.endDate && fd.endDate > fd.date ? fd.endDate : '';
    let endTime = fd.time ? fd.endTime : '';
    if (endTime && !endDate && endTime <= fd.time) endTime = ''; // an end before the start on the same day: ignore it
    const next = { title: fd.title.trim(), date: fd.date, time: fd.time, endDate, endTime, notes: fd.notes.trim(), people };
    if (!next.title) return false;
    if (isEdit) { delete ev.who; Object.assign(ev, next); } else data.events.push({ id: uid(), ...next });
    ui.calSelected = fd.date; ui.calMonth = fd.date.slice(0, 7);
  });
  $('#ev-people').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); };
  $('#dur-chips').onclick = (e) => {
    const b = e.target.closest('[data-m]'); if (!b) return;
    const f = (n) => $(`#sheet [name=${n}]`);
    if (b.dataset.m === 'allday') { f('time').value = ''; f('endTime').value = ''; return; }
    if (!f('time').value) f('time').value = '09:00';
    const [h, m] = f('time').value.split(':').map(Number);
    const end = new Date(2000, 0, 1, h, m + +b.dataset.m);
    f('endTime').value = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
    f('endDate').value = end.getDate() > 1 ? addDays(f('date').value, 1) : '';
  };
}
function downloadFile(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const fileSafe = (s) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'event';
function exportCalendar(includeImported) {
  const entries = data.events.filter((e) => includeImported || !e.cal);
  if (!entries.length) return toast('No calendar entries to export');
  downloadFile(`viperso-calendar-${today()}.ics`, ICS.toICS(entries.map((e) => ({ ...e, people: evPeople(e) })), 'ViperSo'), 'text/calendar');
  toast(`${entries.length} entries exported`);
}

/* ---------- task form ---------- */
function taskForm(task) {
  const isEdit = !!task;
  task = task || { title: '', due: '', who: '', category: ui.taskCat || '' };
  const t0 = today();
  openSheet(`
    <form>
      <h3>${isEdit ? 'Edit task' : 'New task'}</h3>
      <label class="field"><span>Task</span><input name="title" required value="${esc(task.title)}" placeholder="e.g. Call the plumber" autofocus></label>
      <label class="field"><span>Due date</span><input name="due" type="date" value="${task.due || ''}"></label>
      <div class="chips" style="margin:-6px 0 14px" id="due-chips">
        <button type="button" class="chip" data-d="${t0}">Today</button>
        <button type="button" class="chip" data-d="${addDays(t0, 1)}">Tomorrow</button>
        <button type="button" class="chip" data-d="${addDays(t0, 7)}">In a week</button>
        <button type="button" class="chip" data-d="">No date</button>
      </div>
      <label class="field"><span>Who</span><select name="who">${peopleOptions(task.who)}</select></label>
      <label class="field"><span>Category</span><input name="category" value="${esc(task.category || '')}" placeholder="None. Pick one or type a new one" autocomplete="off"></label>
      <div class="chips" style="margin:-6px 0 14px" id="cat-chips">${taskCategories().map((c) => `<button type="button" class="chip" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      ${actions(isEdit)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') { removeWithUndo('tasks', task, 'Task'); return; }
    const category = addTaskCategory(fd.category);
    const next = { title: fd.title.trim(), due: fd.due, who: fd.who, category };
    if (!next.title) return false;
    if (isEdit) Object.assign(task, next); else data.tasks.push({ id: uid(), done: false, ...next });
  });
  $('#due-chips').onclick = (e) => { const b = e.target.closest('[data-d]'); if (b) $('#sheet [name=due]').value = b.dataset.d; };
  $('#cat-chips').onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) $('#sheet [name=category]').value = b.dataset.c; };
}
// Task categories: the list from Settings plus any still used by a task.
function taskCategories() {
  const list = [...(data.settings.taskCategories || [])];
  data.tasks.forEach((t) => { if (t.category && !list.includes(t.category)) list.push(t.category); });
  return list;
}
function addTaskCategory(name) {
  name = (name || '').trim();
  if (!name) return '';
  name = name.charAt(0).toUpperCase() + name.slice(1);
  const existing = taskCategories().find((c) => c.toLowerCase() === name.toLowerCase());
  if (existing) return existing;
  (data.settings.taskCategories ||= []).push(name);
  return name;
}
function newTaskCategoryForm() {
  openSheet(`
    <form>
      <h3>New task category</h3>
      <label class="field"><span>Name</span><input name="name" required placeholder="e.g. Kids, Garden, Work" autofocus></label>
      ${actions(false)}
    </form>`, (fd) => {
    const c = addTaskCategory(fd.name);
    if (!c) return false;
    ui.taskCat = c;
  });
}

/* ---------- grocery helpers ---------- */
function parseGrocery(text) {
  // "milk x2", "2 milk", "eggs 12" → name + qty
  let name = text.trim(), qty = '';
  let m = name.match(/^(.*?)\s*[x×*]\s*(\d+[\w.,]*)$/i) || name.match(/^(.*?)\s+(\d+[\w.,]*\s*(?:g|kg|l|ml|cl)?)$/i);
  if (m) { name = m[1]; qty = m[2]; }
  else if ((m = name.match(/^(\d+[\w.,]*)\s+(.+)$/))) { qty = m[1]; name = m[2]; }
  return { name: name.charAt(0).toUpperCase() + name.slice(1), qty };
}
function addGrocery(text) {
  const { name, qty } = parseGrocery(text);
  if (!name) return;
  const existing = data.groceries.find((g) => g.name.toLowerCase() === name.toLowerCase());
  if (existing) { existing.done = false; if (qty) existing.qty = qty; }
  else data.groceries.push({ id: uid(), name, qty, done: false, addedAt: Date.now() });
  data.groceryHistory = [name, ...data.groceryHistory.filter((n) => n.toLowerCase() !== name.toLowerCase())].slice(0, 60);
}
function groceryForm(g) {
  openSheet(`
    <form>
      <h3>Edit item</h3>
      <div class="field-row">
        <label class="field" style="flex:2"><span>Item</span><input name="name" required value="${esc(g.name)}"></label>
        <label class="field"><span>Quantity</span><input name="qty" value="${esc(g.qty)}" placeholder="e.g. 2"></label>
      </div>
      ${actions(true)}
    </form>`, (fd, submitter) => {
    if (submitter?.name === '_delete') { removeWithUndo('groceries', g, 'Item'); return; }
    g.name = fd.name.trim() || g.name; g.qty = fd.qty.trim();
  });
}

/* ---------- settings ---------- */
function settingsForm() {
  const s = data.settings;
  openSheet(`
    <form>
      <h3>Settings</h3>
      <div class="field"><span>Appearance (this phone)</span>
        <div class="segmented" id="theme-pick" style="margin:0">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button type="button" data-action="set-theme" data-t="${k}" aria-pressed="${themeChoice() === k}">${l}</button>`).join('')}</div>
        <span class="small muted" style="display:block;margin-top:6px">Auto follows the phone's own light/dark setting.</span>
      </div>
      <div class="field"><span>People at home</span>
        <div id="people-list">${s.people.map((p) => personInput(p)).join('')}</div>
        <button type="button" class="btn ghost" id="add-person" style="padding:8px 0;width:auto">+ Add someone</button>
      </div>
      <div class="field-row">
        <label class="field"><span>Currency</span><input name="currency" value="${esc(s.currency)}" maxlength="4"></label>
        <label class="field"><span>Starting balance</span><input name="startingBalance" inputmode="decimal" value="${s.startingBalance || 0}"></label>
      </div>
      <label class="field"><span>Expense categories (comma separated)</span><textarea name="exp">${esc(s.expenseCategories.join(', '))}</textarea></label>
      <label class="field"><span>Income categories</span><input name="inc" value="${esc(s.incomeCategories.join(', '))}"></label>
      <label class="field"><span>Task categories</span><input name="taskcats" value="${esc((s.taskCategories || []).join(', '))}"></label>
      <div class="actions"><button type="button" class="btn" data-action="close-sheet">Cancel</button><button type="submit" class="btn primary">Save</button></div>

      <div class="section-title" style="margin-top:28px">Sharing</div>
      ${Sync.settingsHTML()}

      <div class="section-title" style="margin-top:28px">Calendars</div>
      <div class="actions"><button type="button" class="btn" data-action="calendars">Import from Google / Infomaniak…</button></div>

      <div class="section-title" style="margin-top:28px">Backup</div>
      <p class="small muted" style="margin:0 4px 10px">A copy of everything stays on this phone, so ViperSo works offline. Export a backup file now and then.</p>
      <div class="actions">
        <button type="button" class="btn" data-action="export">Export</button>
        <label class="btn" style="text-align:center;cursor:pointer">Import<input type="file" accept="application/json,.json" id="import-file" hidden></label>
      </div>
      <div class="actions"><button type="button" class="btn ghost" data-action="install-help">How to install on a phone</button></div>
    </form>`,
    (fd, _sub, raw) => {
    const list = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
    // People added on another phone while this sheet was open: keep them.
    const addedMeanwhile = s.people.filter((p) => !openedPeople.includes(p));
    const olds = [...document.querySelectorAll('#people-list [name=person]')].map((i) => i.dataset.old || '');
    const names = raw.getAll('person').map((x) => x.trim());
    const people = [];
    names.forEach((n, i) => {
      if (!n || people.includes(n)) return;
      people.push(n);
      if (olds[i] && olds[i] !== n) { renamePerson(olds[i], n); Sync.renamed(olds[i], n); }
    });
    addedMeanwhile.forEach((p) => { if (!people.includes(p)) people.push(p); });
    s.people = people.length ? people : ['Me'];
    s.currency = fd.currency.trim() || '€';
    s.startingBalance = parseFloat(String(fd.startingBalance).replace(',', '.')) || 0;
    if (list(fd.exp).length) s.expenseCategories = list(fd.exp);
    if (list(fd.inc).length) s.incomeCategories = list(fd.inc);
    s.taskCategories = list(fd.taskcats);
    if (!s.people.includes(ui.taskFilter) && !['open', 'done'].includes(ui.taskFilter)) ui.taskFilter = 'open';
    toast('Settings saved');
    setTimeout(() => Sync.checkMembers().catch(() => {}), 300);
  });
  const openedPeople = [...s.people];
  Sync.fillMembers();
  // Keep "People at home" fresh while this sheet is open (sync normally waits until it closes).
  const keepFresh = setInterval(() => { if (!document.getElementById('people-list')) clearInterval(keepFresh); else Sync.pull({ force: true }); }, 4000);
  $('#add-person').onclick = () => {
    $('#people-list').insertAdjacentHTML('beforeend', personInput(''));
    $('#people-list').lastElementChild.querySelector('input').focus();
  };
  $('#people-list').onclick = (e) => { if (e.target.closest('[data-remove-person]')) e.target.closest('.person-row').remove(); };
  $('#import-file').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || !Array.isArray(parsed.tasks)) throw new Error();
      if (!confirm('Replace all current data with this backup?')) return;
      localStorage.setItem(STORE_KEY, JSON.stringify(parsed));
      data = load(); closeSheet(); render(); toast('Backup restored');
    } catch { toast('That file is not an ViperSo backup'); }
  };
}
function personInput(name) {
  return `<div class="person-row"><input name="person" value="${esc(name)}" data-old="${esc(name)}" placeholder="Name" autocomplete="off">
    <button type="button" class="icon-btn" data-remove-person aria-label="Remove">✕</button></div>`;
}
// Renaming someone in Settings updates everything that mentions them.
function renamePerson(from, to) {
  const fix = (o, k) => { if (o[k] === from) o[k] = to; };
  data.tasks.forEach((t) => fix(t, 'who'));
  data.transactions.forEach((t) => fix(t, 'who'));
  data.events.forEach((e) => { fix(e, 'who'); if (e.people) e.people = e.people.map((x) => (x === from ? to : x)); });
  data.plans.forEach((p) => {
    p.people = p.people.map((x) => (x === from ? to : x));
    p.expenses.forEach((x) => { fix(x, 'paidBy'); x.split = x.split.map((y) => (y === from ? to : y)); });
  });
  if (ui.taskFilter === from) ui.taskFilter = to;
}
function exportData() {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `viperso-backup-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/* ---------- imported calendars (.ics) ---------- */
const CAL_COLORS = ['#c0703f', '#7d9a6f', '#6f8fa3', '#b8913e', '#9a6a8a', '#8b5e3c']; // terracotta, sage, dusty blue, ochre, plum, coffee
function calendarsSheet() {
  const cals = data.calendars;
  openSheet(`
    <h3>Calendars</h3>
    ${cals.length ? `<div class="list" style="box-shadow:none;border:1px solid var(--line)">${cals.map((c) => `
      <div class="item">
        <span class="dot" style="background:${c.color}"></span>
        <div class="grow"><div class="title ellipsis">${esc(c.name)}</div>
          <div class="sub">${c.count} events · imported ${esc(fmtDay(c.importedAt.slice(0, 10), { day: 'numeric', month: 'short' }).toLowerCase())}</div></div>
        <button class="btn danger" data-action="remove-cal" data-id="${c.id}">Remove</button>
      </div>`).join('')}</div>` : ''}
    <label class="btn primary" style="display:block;text-align:center;cursor:pointer;margin-bottom:6px">
      ${cals.length ? 'Import or update a calendar' : 'Choose .ics file(s)'}
      <input type="file" accept=".ics,text/calendar" multiple id="ics-file" hidden></label>
    <p class="small muted" style="margin:6px 4px 14px">Importing a calendar again with the same name replaces its events, so you can update it any time. Events from the last month up to one year ahead are imported.</p>

    <details class="small" style="margin:0 4px 10px"><summary style="cursor:pointer;font-weight:600">Get the file from Google Calendar</summary>
      <p class="muted">On a computer, open calendar.google.com → ⚙ Settings → <b>Import &amp; export</b> → <b>Export</b>. You get a .zip: open it and pick the .ics file(s) of the calendars you want.<br>
      Just one calendar: Settings → click the calendar on the left → <b>Export calendar</b>.</p></details>
    <details class="small" style="margin:0 4px 16px"><summary style="cursor:pointer;font-weight:600">Get the file from Infomaniak Calendar</summary>
      <p class="muted">In Infomaniak Calendar, open the menu (⋮) next to the calendar in the left column and choose <b>Export</b>. Save the .ics file, then pick it here.</p></details>
    <div class="section-title" style="margin-top:22px">Send to Google Calendar / Infomaniak</div>
    <p class="small muted" style="margin:0 4px 10px">Download your ViperSo entries as a .ics file, then import it:<br>
      <b>Google:</b> calendar.google.com → ⚙ Settings → Import &amp; export → Import.<br>
      <b>Infomaniak:</b> Calendar → menu (⋮) of a calendar → Import.<br>
      Each entry also has a “+ Google Calendar” button.</p>
    <div class="actions"><button type="button" class="btn" data-action="ics-export">Export ViperSo entries (.ics)</button></div>
    <div class="actions"><button type="button" class="btn" data-action="close-sheet">Close</button></div>`);
  $('#ics-file').onchange = (e) => importICSFiles([...e.target.files]);
}

async function importICSFiles(files) {
  if (!files.length) return;
  const t0 = today();
  const range = { from: addDays(t0, -31), to: addDays(t0, 366) };
  const done = [];
  for (const file of files) {
    let parsed;
    try { parsed = ICS.parseICS(await file.text(), range); } catch { parsed = null; }
    if (!parsed || (!parsed.events.length && !parsed.name)) { toast(`${file.name}: not a calendar file`); continue; }
    const name = parsed.name || file.name.replace(/\.ics$/i, '').replace(/[_-]+/g, ' ');
    let cal = data.calendars.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (!cal) {
      cal = { id: uid(), name, color: CAL_COLORS[data.calendars.length % CAL_COLORS.length] };
      data.calendars.push(cal);
    }
    data.events = data.events.filter((e) => e.cal !== cal.id);
    const seen = new Set();
    for (const ev of parsed.events) {
      const key = ev.uid + ev.date + ev.time;
      if (seen.has(key)) continue;
      seen.add(key);
      data.events.push({ id: uid(), title: ev.title, date: ev.date, time: ev.time, endDate: ev.endDate, endTime: ev.endTime, notes: ev.notes, people: [], cal: cal.id });
    }
    cal.count = seen.size;
    cal.importedAt = new Date().toISOString();
    done.push(`${name} (${seen.size})`);
  }
  save();
  if (done.length) { calendarsSheet(); render(); toast(`Imported ${done.join(', ')}`); }
}

function removeCalendar(id) {
  const cal = data.calendars.find((c) => c.id === id);
  if (!cal || !confirm(`Remove "${cal.name}" and its ${cal.count} events from ViperSo?`)) return;
  data.calendars = data.calendars.filter((c) => c.id !== id);
  data.events = data.events.filter((e) => e.cal !== id);
  save(); render(); calendarsSheet();
}

function installHelp() {
  openSheet(`
    <h3>Install ViperSo on your phone</h3>
    <p><strong>iPhone (Safari)</strong><br><span class="muted">Tap the Share button → “Add to Home Screen”.</span></p>
    <p><strong>Android (Chrome)</strong><br><span class="muted">Tap the ⋮ menu → “Install app” or “Add to Home screen”.</span></p>
    <p class="small muted">It then opens full-screen like a normal app and works offline.</p>
    <div class="actions"><button type="button" class="btn primary" data-action="close-sheet">Got it</button></div>`);
}

/* ================= events (delegated) ================= */
const find = (list, id) => data[list].find((x) => x.id === id);

document.addEventListener('click', (e) => {
  const goto = e.target.closest('[data-goto]');
  if (goto) return setTab(goto.dataset.goto);
  const tabBtn = e.target.closest('.tabbar button');
  if (tabBtn) return setTab(tabBtn.dataset.tab);

  const el = e.target.closest('[data-action]');
  if (!el) return;
  const id = el.dataset.id;
  let changed = true;
  switch (el.dataset.action) {
    case 'close-sheet': closeSheet(); return;
    case 'export': exportData(); return;
    case 'install-help': installHelp(); return;
    case 'calendars': calendarsSheet(); return;
    case 'ics-export': exportCalendar(false); return;
    case 'ics-one': { const ev = find('events', id); downloadFile(fileSafe(ev.title) + '.ics', ICS.toICS([{ ...ev, people: evPeople(ev) }], ev.title), 'text/calendar'); return; }
    case 'remove-cal': removeCalendar(id); return;
    case 'edit-tx': txForm(find('transactions', id)); return;
    case 'edit-event': eventForm(find('events', id)); return;
    case 'edit-task': taskForm(find('tasks', id)); return;
    case 'edit-grocery': groceryForm(find('groceries', id)); return;
    case 'toggle-task': {
      const t = find('tasks', id); t.done = !t.done; t.doneAt = t.done ? Date.now() : null;
      if (t.done) toast('Task done', () => { t.done = false; t.doneAt = null; });
      break;
    }
    case 'toggle-grocery': { const g = find('groceries', id); g.done = !g.done; break; }
    case 're-add': addGrocery(el.dataset.name); break;
    case 'clear-groceries': {
      const removed = data.groceries.filter((g) => g.done);
      data.groceries = data.groceries.filter((g) => !g.done);
      toast(`${removed.length} removed`, () => data.groceries.push(...removed));
      break;
    }
    case 'clear-done-tasks': {
      const removed = data.tasks.filter((t) => t.done);
      data.tasks = data.tasks.filter((t) => !t.done);
      toast(`${removed.length} deleted`, () => data.tasks.push(...removed));
      break;
    }
    case 'task-filter': ui.taskFilter = el.dataset.f; changed = false; break;
    case 'task-cat': ui.taskCat = el.dataset.c; changed = false; break;
    case 'task-cat-new': newTaskCategoryForm(); return;
    case 'select-day': ui.calSelected = el.dataset.date; if (monthKey(el.dataset.date) !== ui.calMonth) ui.calMonth = monthKey(el.dataset.date); changed = false; break;
    case 'cal-month': ui.calMonth = shiftMonth(ui.calMonth, +el.dataset.step); changed = false; break;
    case 'cal-today': ui.calMonth = today().slice(0, 7); ui.calSelected = today(); changed = false; break;
    case 'money-month': ui.moneyMonth = shiftMonth(ui.moneyMonth, +el.dataset.step); changed = false; break;
    case 'money-mode': ui.moneyMode = el.dataset.m; ui.recapFocus = null; changed = false; break;
    case 'recap-period': ui.recapPeriod = el.dataset.p; changed = false; break;
    case 'recap-by': ui.recapBy = el.dataset.by; ui.recapFocus = null; changed = false; break;
    case 'recap-focus': ui.recapFocus = el.dataset.v; changed = false; window.scrollTo(0, 0); break;
    case 'recap-back': ui.recapFocus = null; changed = false; break;
    case 'recap-open': // from "Spending by category" on the month view
      Object.assign(ui, { moneyMode: 'recap', recapBy: el.dataset.by, recapFocus: el.dataset.v, recapPeriod: 'month' });
      changed = false; window.scrollTo(0, 0); break;
    case 'set-theme': setTheme(el.dataset.t); return;
    case 'ring-mute': setRingMuted(!ringMuted()); changed = false; break;
    case 'goto-plan': ui.planId = id; ui.planTab = 'expenses'; return setTab('events');
    default:
      if (el.dataset.action.startsWith('sync-')) Sync.action(el.dataset.action, el);
      else eventsAction(el.dataset.action, el);
      return;
  }
  if (changed) save();
  render();
});
function shiftMonth(key, n) { const [y, m] = key.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }

document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('input');
  const v = input.value.trim();
  if (!v) return;
  if (form.dataset.form === 'grocery-quick') addGrocery(v);
  if (form.dataset.form === 'task-quick') data.tasks.push({ id: uid(), title: v, due: '', who: '', category: ui.taskCat || '', done: false });
  save(); render();
  $(`[data-form="${form.dataset.form}"] input`)?.focus();
});

$('#fab').onclick = () => {
  if (ui.tab === 'money' || ui.tab === 'home') return ui.tab === 'money' ? txForm() : quickPicker();
  if (ui.tab === 'calendar') return eventForm(null, ui.calSelected);
  if (ui.tab === 'tasks') return taskForm();
  if (ui.tab === 'events') return eventsFab();
};
function quickPicker() {
  openSheet(`
    <h3>Add…</h3>
    <div class="list" style="box-shadow:none;border:1px solid var(--line)">
      <button class="item" data-pick="tx"><span class="pick-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M7 15h3"/></svg></span><span class="title">Expense or income</span></button>
      <button class="item" data-pick="event"><span class="pick-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/></svg></span><span class="title">Calendar entry</span></button>
      <button class="item" data-pick="plan"><span class="pick-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><circle cx="17" cy="9.5" r="2.5"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5M14.5 14.6c.8-.4 1.6-.6 2.5-.6 2.3 0 4 1.4 4.5 4"/></svg></span><span class="title">Event with shared expenses</span></button>
      <button class="item" data-pick="task"><span class="pick-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="m8 12 3 3 5-6"/></svg></span><span class="title">Task</span></button>
      <button class="item" data-pick="grocery"><span class="pick-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2.5l2.2 11.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 8H6.3"/><circle cx="9.5" cy="20" r="1.3"/><circle cx="17.5" cy="20" r="1.3"/></svg></span><span class="title">Grocery item</span></button>
    </div>`);
  $('#sheet').onclick = (e) => {
    const p = e.target.closest('[data-pick]')?.dataset.pick; if (!p) return;
    $('#sheet').onclick = null;
    if (p === 'tx') txForm();
    if (p === 'event') eventForm(null, today());
    if (p === 'task') taskForm();
    if (p === 'plan') { ui.planId = null; setTab('events'); planForm(); }
    if (p === 'grocery') { closeSheet(); setTab('groceries'); setTimeout(() => $('[data-form="grocery-quick"] input')?.focus(), 50); }
  };
}
$('#settings-btn').onclick = settingsForm;

// Another tab/window changed the data → refresh.
window.addEventListener('storage', (e) => { if (e.key === STORE_KEY) { data = load(); render(); } });
// Re-render when coming back to the app (date may have changed overnight).
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#sheet').hidden) render(); });

/* ---------- appearance ---------- */
// Per phone, not shared. 'auto' follows the phone's setting.
const THEME_KEY = 'viperso.theme';
const themeChoice = () => ['light', 'dark'].includes(localStorage.getItem(THEME_KEY)) ? localStorage.getItem(THEME_KEY) : 'auto';
function applyTheme() {
  const t = themeChoice();
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  // colour of the phone's status bar
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    const dark = m.media.includes('dark');
    m.content = t === 'auto' ? (dark ? '#1c1510' : '#f4ece0') : t === 'dark' ? '#1c1510' : '#f4ece0';
  });
}
function setTheme(t) {
  localStorage.setItem(THEME_KEY, t);
  applyTheme();
  document.querySelectorAll('#theme-pick [data-t]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.t === t));
}
applyTheme();

/* ---------- rattle ---------- */
// Silence rings on this phone only (not shared). The service worker reads it too, from the cache storage.
const MUTE_KEY = 'viperso.ringMuted';
const ringMuted = () => localStorage.getItem(MUTE_KEY) === '1';
function setRingMuted(on) {
  localStorage.setItem(MUTE_KEY, on ? '1' : '0');
  if ('caches' in window) caches.open('viperso-prefs').then((c) => c.put('ring-muted', new Response(on ? '1' : '0'))).catch(() => {});
  toast(on ? 'Rings off: they arrive silently on this phone' : 'Rings on: this phone will rattle');
}
const RATTLE_VIBRATION = Array.from({ length: 36 }, (_, i) => (i % 2 ? 22 : 38)); // buzz-pause… like a rattle
// iPhone only lets a web page make sound after a tap in it. So on every tap we "unlock" a Web Audio
// player (silently); after that, a ring that arrives while ViperSo is open can rattle by itself.
let rattleAudio, audioCtx, rattleBuffer;
function unlockAudio() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') audioCtx.resume();
    if (!rattleBuffer) {
      rattleBuffer = 'loading';
      fetch('sounds/rattle.wav').then((r) => r.arrayBuffer())
        .then((b) => new Promise((ok, ko) => audioCtx.decodeAudioData(b, ok, ko)))
        .then((buf) => { rattleBuffer = buf; }).catch(() => { rattleBuffer = null; });
    }
    // a silent sound started inside the tap is what unlocks iOS
    const src = audioCtx.createBufferSource();
    src.buffer = audioCtx.createBuffer(1, 1, 22050);
    src.connect(audioCtx.destination); src.start(0);
  } catch {}
}
['pointerdown', 'touchend', 'keydown'].forEach((ev) => document.addEventListener(ev, unlockAudio, { capture: true, passive: true }));
async function playRattle() {
  try { navigator.vibrate?.(RATTLE_VIBRATION); } catch {}
  try {
    if (audioCtx && audioCtx.state !== 'running') await Promise.race([audioCtx.resume(), new Promise((r) => setTimeout(r, 300))]);
    if (audioCtx?.state === 'running' && rattleBuffer && rattleBuffer !== 'loading') {
      const src = audioCtx.createBufferSource();
      src.buffer = rattleBuffer; src.connect(audioCtx.destination); src.start(0);
      return true;
    }
  } catch {}
  rattleAudio ||= new Audio('sounds/rattle.wav');
  rattleAudio.currentTime = 0;
  return rattleAudio.play().then(() => true).catch(() => false); // refused if the phone wants a tap first
}
let lastRingAt = 0;
function ringReceived(from, at = Date.now()) {
  if (Math.abs(at - lastRingAt) < 1500) return; // same ring heard twice (two channels)
  lastRingAt = at;
  if (ringMuted()) return toast(`${from} rang you (rings are off)`);
  // always show who is ringing (as a message only, if a form is open, so nothing typed is lost)
  if ($('#sheet').hidden || $('#ring-play')) showRingToast(from); else toast(`${from} is ringing you!`);
  // iPhone plays its own beep at the same moment, which can cut the app's sound: try again just after.
  const tryPlay = (left) => playRattle().then((ok) => {
    if (ok) { const b = document.querySelector('#ring-play'); if (b) b.textContent = 'Play it again'; }
    else if (left > 0) setTimeout(() => tryPlay(left - 1), 1200);
  });
  tryPlay(2);
}
// The phone refused to play sound without a tap: offer a button.
function showRingToast(from) {
  openSheet(`<div style="text-align:center"><div class="ring-big"><img src="icons/ring.png" alt=""></div><h3>${esc(from)} is ringing you!</h3>
    <div class="actions"><button type="button" class="btn primary" id="ring-play" data-action="sync-rattle-test">Play the rattle</button><button type="button" class="btn" data-action="close-sheet">OK</button></div></div>`);
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'ring') ringReceived(e.data.from || 'Someone', e.data.at); });
  navigator.serviceWorker.startMessages?.(); // Safari keeps these messages queued until asked
}
try { new BroadcastChannel('viperso').onmessage = (e) => { if (e.data?.type === 'ring') ringReceived(e.data.from || 'Someone', e.data.at); }; } catch {}

/* ================= start ================= */
Sync.start(); // first: it reads invite links (#join=…)
setTab(location.hash.slice(1) || 'home');
{ // opened from a ring notification: ?ring=Name
  const q = new URLSearchParams(location.search);
  if (q.has('ring')) { history.replaceState(null, '', location.pathname + location.hash); ringReceived(q.get('ring') || 'Someone'); }
}
$('#sync-status').onclick = settingsForm;

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
