/* ViperSo — sharing between phones through Supabase (free plan).
   - Each phone signs in silently (anonymous account). Nobody types an email or password.
   - A "space" is a home or an event. You join one with its invite link.
   - Every item (expense, task, grocery, event expense…) is one row. Phones send what changed
     and fetch what others changed when the app opens, then every 30 seconds while it is open.
   - Works offline: changes wait in a queue and are sent when the connection is back.
   Uses only fetch() against Supabase's REST API, so there is no library to download. */
'use strict';

const Sync = (() => {
  const CFG = window.VIPERSO_CONFIG || {};
  const URL_ = (CFG.supabaseUrl || '').replace(/\/+$/, '');
  const KEY = CFG.supabaseAnonKey || '';
  const enabled = !!(URL_ && KEY);
  const STATE_KEY = 'orga.sync.v1'; // kept from the first name, so phones stay linked
  const HOME_KINDS = { tx: 'transactions', event: 'events', grocery: 'groceries', task: 'tasks', calendar: 'calendars' };
  const PLAN_KINDS = ['plan', 'plan_expense', 'plan_link'];
  const POLL_MS = 30000; // check for others' changes every 30 s while open, and whenever the app is reopened

  const fresh = () => ({ session: null, homeId: null, myName: '', spaces: {}, known: {}, pending: {}, lastPull: null, planMe: {} });
  let st = (() => { try { return { ...fresh(), ...JSON.parse(localStorage.getItem(STATE_KEY) || '{}') }; } catch { return fresh(); } })();
  const persist = () => localStorage.setItem(STATE_KEY, JSON.stringify(st));

  // JSON with sorted keys, so the same data always gives the same text (the server reorders keys).
  const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',')}}`
    : JSON.stringify(v ?? null);

  /* ---------- status dot in the top bar ---------- */
  let status = 'off';
  function setStatus(s, err) {
    status = s;
    const el = document.getElementById('sync-status');
    if (!el) return;
    el.hidden = !connected();
    el.dataset.s = s;
    el.title = { ok: 'Synced', syncing: 'Syncing…', offline: 'Offline: changes will sync later', error: 'Sync problem: ' + (err?.message || 'will retry') }[s] || '';
    if (err) console.warn('[sync]', err);
  }
  const connected = () => enabled && !!st.session && (!!st.homeId || Object.keys(st.spaces).length > 0);

  /* ---------- HTTP ---------- */
  async function http(path, { method = 'GET', body, headers = {}, auth = true, retried = false } = {}) {
    const h = { apikey: KEY, 'Content-Type': 'application/json', ...headers };
    if (auth) { await freshToken(); h.Authorization = 'Bearer ' + st.session.access_token; }
    const res = await fetch(URL_ + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 401 && auth && !retried) { st.session.expires_at = 0; return http(path, { method, body, headers, auth, retried: true }); }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(json?.message || json?.msg || json?.error_description || json?.error || `HTTP ${res.status}`);
    return json;
  }
  const rpc = (fn, args) => http('/rest/v1/rpc/' + fn, { method: 'POST', body: args });

  function setSession(r) {
    st.session = { access_token: r.access_token, refresh_token: r.refresh_token, expires_at: Date.now() + (r.expires_in || 3600) * 1000, user_id: r.user?.id || st.session?.user_id };
    persist();
  }
  let refreshing = null;
  async function freshToken() {
    if (!st.session) throw new Error('Not connected');
    if (Date.now() < st.session.expires_at - 60000) return;
    refreshing ||= http('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: st.session.refresh_token }, auth: false })
      .then(setSession).finally(() => { refreshing = null; });
    return refreshing;
  }
  async function ensureSession() {
    if (!enabled) throw new Error('Sharing is not set up in config.js yet');
    if (st.session) return;
    setSession(await http('/auth/v1/signup', { method: 'POST', body: { data: {} }, auth: false })); // anonymous sign-in
  }

  /* ---------- local data <-> rows ---------- */
  // Everything that should be shared, as rows: id → {space, kind, data}
  function flatten() {
    const out = new Map();
    const put = (id, space, kind, obj) => out.set(id, { space, kind, data: obj });
    if (st.homeId) {
      for (const [kind, coll] of Object.entries(HOME_KINDS)) for (const x of data[coll]) put(x.id, st.homeId, kind, x);
      put('settings:' + st.homeId, st.homeId, 'settings', data.settings);
      put('groceryhistory:' + st.homeId, st.homeId, 'grocery_history', { list: data.groceryHistory });
    }
    for (const p of data.plans) {
      if (!p.space) continue;
      const { expenses, links, space, ...rest } = p;
      put(p.id, space, 'plan', rest);
      expenses.forEach((x) => put(x.id, space, 'plan_expense', { ...x, planId: p.id }));
      links.forEach((l) => put(l.id, space, 'plan_link', { ...l, planId: p.id }));
    }
    return out;
  }

  // Replace the shared parts of `data` with what we know, keeping object identity where ids match.
  function reconcile(oldArr, newArr) {
    const byId = new Map(oldArr.map((o) => [o.id, o]));
    return newArr.map((n) => {
      const o = byId.get(n.id);
      if (!o) return n;
      Object.keys(o).forEach((k) => delete o[k]);
      return Object.assign(o, n);
    });
  }
  function rebuild() {
    const live = Object.values(st.known).filter((k) => !k.deleted && st.spaces[k.space]);
    const parse = (k) => JSON.parse(k.json);
    if (st.homeId) {
      const mine = live.filter((k) => k.space === st.homeId);
      for (const [kind, coll] of Object.entries(HOME_KINDS)) {
        let arr = mine.filter((k) => k.kind === kind).map(parse);
        if (kind === 'grocery') arr.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
        data[coll] = reconcile(data[coll], arr);
      }
      const s = mine.find((k) => k.kind === 'settings');
      if (s) Object.assign(data.settings, parse(s));
      const gh = mine.find((k) => k.kind === 'grocery_history');
      if (gh) data.groceryHistory = parse(gh).list || [];
    }
    const plans = live.filter((k) => k.kind === 'plan').map((k) => ({ ...parse(k), space: k.space, expenses: [], links: [] }));
    const byId = new Map(plans.map((p) => [p.id, p]));
    for (const k of live) {
      if (k.kind !== 'plan_expense' && k.kind !== 'plan_link') continue;
      const { planId, ...rest } = parse(k);
      const p = byId.get(planId);
      if (p) (k.kind === 'plan_expense' ? p.expenses : p.links).push(rest);
    }
    plans.forEach((p) => p.links.sort((a, b) => a.id.localeCompare(b.id)));
    data.plans = reconcile(data.plans, [...data.plans.filter((p) => !p.space), ...plans]);
  }

  /* ---------- after every local change ---------- */
  function onSave() {
    if (!enabled || !st.session) return;
    const flat = flatten();
    let changed = false;
    for (const [id, it] of flat) {
      const json = stable(it.data);
      const k = st.known[id];
      if (!k || k.deleted || k.json !== json || k.space !== it.space) {
        st.known[id] = { space: it.space, kind: it.kind, json, updated_at: k?.updated_at || null, deleted: false };
        st.pending[id] = true;
        changed = true;
      }
    }
    for (const [id, k] of Object.entries(st.known)) {
      if (k.deleted || flat.has(id) || !st.spaces[k.space]) continue;
      if (k.space !== st.homeId && !PLAN_KINDS.includes(k.kind)) continue;
      k.deleted = true;
      st.pending[id] = true;
      changed = true;
    }
    if (changed) { persist(); schedulePush(); }
  }

  /* ---------- sending ---------- */
  let pushing = false, pushTimer;
  function schedulePush(ms = 400) { clearTimeout(pushTimer); pushTimer = setTimeout(push, ms); }
  // Give an event its own shared space. Events of a shared home are always shared with the home.
  async function shareEvent(p) {
    const s = await rpc('create_space', { p_kind: 'event', p_name: p.name, p_parent: st.homeId, p_member_name: meFor(p) || st.myName || '' });
    addSpace(s);
    p.space = s.id;
    save(); // app.js save() → onSave() queues the event's rows
  }
  async function ensurePlanSpaces() {
    if (!st.homeId) return;
    for (const p of data.plans) if (!p.space) await shareEvent(p);
  }
  async function push() {
    if (!enabled || !st.session) return;
    if (pushing) return schedulePush(500);
    if (!navigator.onLine) return setStatus('offline');
    pushing = true;
    setStatus('syncing');
    try {
      await ensurePlanSpaces();
      const ids = Object.keys(st.pending).filter((id) => st.known[id]);
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const sent = {};
        const rows = chunk.map((id) => {
          const k = st.known[id];
          sent[id] = k.json + k.deleted;
          return { id, space_id: k.space, kind: k.kind, data: k.deleted ? {} : JSON.parse(k.json), deleted: !!k.deleted };
        });
        const res = await http('/rest/v1/items?on_conflict=id', { method: 'POST', body: rows, headers: { Prefer: 'resolution=merge-duplicates,return=representation' } });
        for (const r of res || []) {
          const k = st.known[r.id];
          if (!k) continue;
          k.updated_at = r.updated_at;
          if (sent[r.id] === k.json + k.deleted) delete st.pending[r.id];
        }
        persist();
      }
      Object.keys(st.pending).forEach((id) => { if (!st.known[id]) delete st.pending[id]; });
      setStatus('ok');
    } catch (e) {
      setStatus(navigator.onLine ? 'error' : 'offline', e);
    } finally {
      pushing = false;
      persist();
      if (Object.keys(st.pending).length) schedulePush(status === 'ok' ? 300 : 15000);
    }
  }

  /* ---------- receiving ---------- */
  const uiBusy = () => !document.getElementById('sheet').hidden || document.activeElement?.matches?.('textarea, input, select');
  function addSpace(s) {
    st.spaces[s.id] = { kind: s.kind, name: s.name, parent: s.parent, invite_code: s.invite_code };
    persist();
  }
  async function refreshSpaces() {
    const list = await http('/rest/v1/spaces?select=id,kind,name,parent,invite_code');
    st.spaces = {};
    list.forEach(addSpace);
    if (st.homeId && !st.spaces[st.homeId]) st.homeId = null; // we were removed
  }
  function applyRows(rows) {
    let changed = false, newSpace = false;
    for (const r of rows) {
      if (!st.lastPull || r.updated_at > st.lastPull) st.lastPull = r.updated_at;
      if (st.pending[r.id]) continue; // our newer local change wins; it is on its way
      const k = st.known[r.id];
      if (k && k.updated_at === r.updated_at) continue;
      st.known[r.id] = { space: r.space_id, kind: r.kind, json: r.deleted ? '' : stable(r.data), updated_at: r.updated_at, deleted: r.deleted };
      if (!st.spaces[r.space_id]) newSpace = true;
      changed = true;
    }
    return { changed, newSpace };
  }
  let pulling = false;
  async function pull({ force = false } = {}) {
    if (!connected() || pulling || !navigator.onLine) return;
    if (!force && uiBusy()) return;
    pulling = true;
    try {
      const since = st.lastPull ? new Date(new Date(st.lastPull).getTime() - 10000).toISOString() : null;
      const rows = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await http(`/rest/v1/items?select=id,space_id,kind,data,deleted,updated_at&order=updated_at.asc,id.asc&limit=1000&offset=${offset}`
          + (since ? `&updated_at=gt.${encodeURIComponent(since)}` : ''));
        rows.push(...page);
        if (page.length < 1000) break;
      }
      if (!force && uiBusy()) return; // user started typing meanwhile: try again next round
      const { changed, newSpace } = applyRows(rows);
      if (newSpace) await refreshSpaces();
      if (changed) {
        rebuild();
        save();
        if (!uiBusy()) render();
      }
      persist();
      if (status !== 'syncing') setStatus('ok');
    } catch (e) {
      setStatus(navigator.onLine ? 'error' : 'offline', e);
    } finally {
      pulling = false;
    }
  }

  /* ---------- home ---------- */
  async function createHome(name) {
    await ensureSession();
    const s = await rpc('create_space', { p_kind: 'home', p_name: 'Home', p_parent: null, p_member_name: name });
    addSpace(s);
    st.homeId = s.id;
    st.myName = name;
    persist();
    adoptName(name);
    save(); // queues everything already on this phone
    await push();
    return s;
  }
  function adoptName(name) {
    const ppl = data.settings.people;
    if (ppl.includes(name)) return;
    if (ppl.length === 1 && ppl[0] === 'Me') { renamePerson('Me', name); ppl[0] = name; }
    else ppl.push(name);
  }
  async function leave(spaceId) {
    await rpc('leave_space', { p_space: spaceId });
    if (spaceId === st.homeId) st.homeId = null;
    await refreshSpaces();
    for (const [id, k] of Object.entries(st.known)) if (!st.spaces[k.space]) { delete st.known[id]; delete st.pending[id]; }
    data.plans.forEach((p) => { if (p.space && !st.spaces[p.space]) delete p.space; }); // keep a local copy
    persist();
    save();
    render();
  }
  // The 8-character version of an invite, easy to type: "3308 CABB"
  const shortCode = (code) => code ? code.slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1 ') : '';
  const inviteUrl = (code) => `${location.origin}${location.pathname}#join=${code}`;
  async function shareInvite(spaceId, what) {
    const s = st.spaces[spaceId];
    if (!s) return toast('Not shared yet');
    const url = inviteUrl(s.invite_code);
    const text = (what === 'home' ? 'Join our home on ViperSo:' : `Join "${s.name}" on ViperSo to add expenses:`)
      + ` (already have ViperSo on your home screen? Open it, Settings → Sharing, and type the code ${shortCode(s.invite_code)})`;
    try {
      if (navigator.share) return await navigator.share({ title: 'ViperSo', text, url });
    } catch (e) { if (e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Invite link copied'); }
    catch {
      openSheet(`
        <h3>Invite link</h3>
        <p class="muted" style="margin-top:-6px">${esc(text)} Send this link:</p>
        <label class="field"><input id="invite-url" readonly value="${esc(url)}" onclick="this.select()"></label>
        <div class="actions"><button type="button" class="btn primary" data-action="close-sheet">Done</button></div>`);
      document.getElementById('invite-url').select();
    }
  }

  /* ---------- joining from a link (#join=CODE) ---------- */
  async function handleJoinLink(code) {
    history.replaceState(null, '', location.pathname + '#home');
    if (!enabled) return toast('Sharing is not set up on this copy of ViperSo');
    let info;
    try {
      await ensureSession();
      info = (await rpc('space_preview', { p_code: code }))?.[0];
    } catch (e) { return toast('Could not open the invite: ' + e.message); }
    if (!info) return toast('This invite link is not valid any more');
    const isHome = info.kind === 'home';
    if (isHome && st.homeId) {
      const already = Object.entries(st.spaces).find(([, s]) => s.invite_code === code || s.invite_code?.startsWith(code));
      if (already) return toast('You are already in this home');
      if (!confirm('This phone is in another home. Leave it and join this one?\nWhat is on this phone stays here and can be shared with the new home.')) return;
      try { await leave(st.homeId); } catch (e) { return toast('Could not leave the other home: ' + e.message); }
    }
    const hasLocal = ['transactions', 'tasks', 'groceries', 'events'].some((c) => data[c].length);
    // iPhone: the browser and the home-screen app keep separate data. Joining here would not reach the app.
    const iosBrowser = /iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches;
    const url = inviteUrl(code);
    openSheet(`
      <form>
        <h3>${isHome ? 'Join this home' : `Join “${esc(info.name)}”`}</h3>
        ${iosBrowser ? `<div class="card" style="background:var(--accent-soft);box-shadow:none;margin:0 0 14px;padding:12px 14px">
          <b>Using ViperSo from your home screen?</b>
          <p class="small" style="margin:4px 0 10px">On iPhone it doesn't see what you do here. Open ViperSo from the home screen, go to <b>Settings → Sharing</b> and type this code:</p>
          <div class="invite-code" style="font-size:24px;text-align:center;margin-bottom:4px">${esc(shortCode(code))}</div></div>` : ''}
        <p class="muted" style="margin-top:-6px">${isHome ? 'You will share money, calendar, groceries, tasks and events with the people in it.' : 'You will see this event and can add expenses, notes and links.'}</p>
        <label class="field"><span>Your name</span><input name="name" required value="${esc(st.myName)}" placeholder="e.g. Sam" autocomplete="given-name"></label>
        ${isHome && hasLocal ? `<label class="row small" style="margin:-4px 2px 14px;gap:10px"><input type="checkbox" name="keep" checked style="width:20px;height:20px"> Also share what is already on this phone</label>` : ''}
        <div class="actions"><button type="button" class="btn" data-action="close-sheet">Not now</button><button type="submit" class="btn primary">Join</button></div>
      </form>`, (fd) => {
      const name = fd.name.trim();
      if (!name) return false;
      const btn = document.querySelector('#sheet [type=submit]');
      btn.disabled = true; btn.textContent = 'Joining…';
      join(code, name, !!fd.keep).then(() => closeSheet()).catch((e) => { toast('Could not join: ' + e.message); btn.disabled = false; btn.textContent = 'Join'; });
      return false;
    });
  }
  async function join(code, name, keepLocal) {
    const s = await rpc('join_space', { p_code: code, p_name: name });
    addSpace(s);
    st.myName ||= name;
    const local = keepLocal ? Object.fromEntries(Object.values(HOME_KINDS).map((c) => [c, data[c]])) : null;
    if (s.kind === 'home') st.homeId = s.id;
    st.lastPull = null; // fetch everything we can now see
    persist();
    await refreshSpaces();
    await pull({ force: true });
    rebuild();
    if (s.kind === 'home') {
      if (local) for (const [c, arr] of Object.entries(local)) {
        const have = new Set(data[c].map((x) => x.id));
        data[c].push(...arr.filter((x) => !have.has(x.id)));
      }
      adoptName(name);
      save();
      setTab('home');
      toast('Welcome home');
    } else {
      save();
      const p = data.plans.find((x) => x.space === s.id);
      ui.planId = p?.id || null; ui.planTab = 'expenses';
      setTab('events');
      if (p) askWhoAmI(p, name);
    }
    setStatus('ok');
  }
  function askWhoAmI(p, name) {
    if (p.people.includes(name)) { st.planMe[p.id] = name; persist(); return toast(`Joined ${p.name}`); }
    openSheet(`
      <h3>Which one are you?</h3>
      <div class="chips" id="me-pick">${p.people.map((x) => `<button type="button" class="chip" data-p="${esc(x)}">${esc(x)}</button>`).join('')}
        <button type="button" class="chip" data-p="" style="border-style:dashed">I'm not listed: add “${esc(name)}”</button></div>`);
    document.getElementById('me-pick').onclick = (e) => {
      const b = e.target.closest('[data-p]'); if (!b) return;
      const me = b.dataset.p || name;
      if (!p.people.includes(me)) p.people.push(me);
      st.planMe[p.id] = me;
      persist(); save(); closeSheet(); render();
    };
  }

  /* ---------- settings section ---------- */

  const joinBox = (label) => `
      <div class="field" style="margin-top:14px"><span>${label}</span>
        <div class="row" style="gap:8px"><input id="join-paste" placeholder="e.g. 3308 CABB" autocomplete="off" autocapitalize="characters" spellcheck="false" style="flex:1;min-width:0">
          ${navigator.clipboard?.readText ? '<button type="button" class="btn" style="flex:none;width:auto" data-action="sync-paste-clip">Paste</button>' : ''}
          <button type="button" class="btn primary" style="flex:none;width:auto" data-action="sync-join-paste">Join</button></div></div>`;
  function settingsHTML() {
    if (!enabled) return `<p class="small muted" style="margin:0 4px">Sharing between phones is not set up yet. See <b>SETUP.md</b> (one-time, free).</p>`;
    if (!st.homeId) return `
      <p class="small muted" style="margin:0 4px 10px">Share money, calendar, groceries and tasks with the people you live with. Each person opens an invite link: no account, no password.</p>
      <div class="actions"><button type="button" class="btn primary" data-action="sync-create-home">Share this home</button></div>
      ${joinBox('Someone already shared it? Type their invite code')}`;
    return `
      <div class="list" style="box-shadow:none;border:1px solid var(--line)">
        <div class="item"><span class="dot" style="background:var(--pos)"></span><div class="grow"><div class="title">Shared home</div><div class="sub" id="home-members">Loading members…</div></div>
          <div style="text-align:right"><div class="small muted">Invite code</div><div class="invite-code">${esc(shortCode(st.spaces[st.homeId]?.invite_code))}</div></div></div>
        <div id="member-list"></div>
      </div>
      <div class="actions">
        <button type="button" class="btn primary" data-action="sync-invite-home">Invite someone</button>
        <button type="button" class="btn danger" data-action="sync-leave-home">Leave</button>
      </div>
      ${joinBox('Join a different home with its invite code')}
      <div class="setting-switch" style="margin-top:18px"><span id="rings-recv-label"><b>Receive rings on this phone</b></span>
        ${ringsSupported() ? `<button type="button" class="switch" role="switch" aria-labelledby="rings-recv-label" aria-checked="${!!(st.ringsOn && Notification.permission === 'granted')}" data-action="${st.ringsOn && Notification.permission === 'granted' ? 'sync-rings-off' : 'sync-rings-on'}"></button>` : ''}</div>
      <p class="small muted" style="margin:0 4px 10px">${!ringsSupported() ? 'This browser cannot receive rings. On iPhone, add ViperSo to the home screen first (Share → Add to Home Screen) and open it from there.'
        : st.ringsOn && Notification.permission === 'granted' ? 'On: this phone rattles when someone at home rings.'
        : Notification.permission === 'denied' ? 'Blocked: allow notifications for ViperSo in the phone settings, then switch rings on.'
        : 'Off: switch on to hear the others ring you.'}</p>
      <div class="actions">
        <button type="button" class="btn" data-action="sync-rattle-test">Hear the rattle</button>
      </div>`;
  }
  async function fillMembers() {
    const el = document.getElementById('home-members');
    if (!el || !st.homeId) return;
    try {
      pull({ force: true }).catch(() => {}); // fresh "People at home" from the others, even with Settings open
      const ms = await checkMembers();
      const me = st.session?.user_id;
      el.textContent = ms.length === 1 ? 'Only you so far' : `${ms.length} phones linked`;
      const count = {};
      const key = (n) => (n || '').trim().toLowerCase();
      ms.forEach((m) => { count[key(m.name)] = (count[key(m.name)] || 0) + 1; });
      const day = (t) => t ? new Date(t).toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : '';
      const list = document.getElementById('member-list');
      if (list) list.innerHTML = ms.map((m) => `
        <div class="item member">
          <div class="grow"><div class="title">${esc(m.name || '?')}${m.user_id === me ? ' <span class="muted">(you, this phone)</span>' : ''}</div>
            <div class="sub">${count[key(m.name)] > 1 ? '<span class="neg">Same name twice: probably an old phone or browser · </span>' : ''}joined ${esc(day(m.joined_at))}</div></div>
          ${m.user_id === me ? '' : `<button type="button" class="chip" data-action="sync-remove-member" data-user="${esc(m.user_id)}" data-name="${esc(m.name || '?')}" data-when="${esc(day(m.joined_at))}">Remove</button>`}
        </div>`).join('');
    } catch { el.textContent = navigator.onLine ? 'Could not load members' : 'Offline'; }
  }
  // Everyone who joined the home belongs in "People at home".
  async function checkMembers() {
    if (!connected() || !st.homeId) return [];
    const ms = await http(`/rest/v1/members?space_id=eq.${st.homeId}&select=name,user_id,joined_at&order=joined_at.asc`);
    const have = new Set(data.settings.people.map((p) => p.trim().toLowerCase()));
    const missing = [];
    for (const m of ms) {
      const n = (m.name || '').trim();
      if (n && !have.has(n.toLowerCase())) { have.add(n.toLowerCase()); missing.push(n); }
    }
    if (missing.length) {
      missing.forEach(adoptName);
      save();
      const list = document.getElementById('people-list');
      if (list) missing.forEach((n) => list.insertAdjacentHTML('beforeend', personInput(n)));
      else if (!uiBusy()) render();
    }
    return ms;
  }
  // Renamed in "People at home": if it's me, update my name in the shared home too.
  function renamed(from, to) {
    if (!st.homeId || from !== st.myName) return;
    st.myName = to; persist();
    http(`/rest/v1/members?space_id=eq.${st.homeId}&user_id=eq.${st.session.user_id}`, { method: 'PATCH', body: { name: to } })
      .then(fillMembers).catch(() => {});
  }
  // Invite links open in the browser, not in an installed app (which keeps its own data on iPhone): join by pasting.
  const codeFrom = (text) => {
    const link = String(text).match(/join=([\w-]+)/);
    if (link) return link[1];
    const t = String(text).replace(/[\s-]+/g, '').toLowerCase();
    return /^[0-9a-f]{8}([0-9a-f]{24})?$/.test(t) ? t : null;
  };
  function action(name, el) {
    if (name === 'sync-paste-clip') {
      navigator.clipboard.readText().then((t) => {
        document.getElementById('join-paste').value = t.trim();
        if (codeFrom(t)) action('sync-join-paste');
        else toast('The copied text has no invite link in it');
      }).catch(() => toast('Paste not allowed: long-press in the box and choose Paste'));
      return;
    }
    if (name === 'sync-join-paste') {
      const code = codeFrom(document.getElementById('join-paste')?.value || '');
      if (!code) return toast('Type the 8-character invite code (letters A–F and numbers), or paste the link');
      closeSheet();
      handleJoinLink(code);
      return;
    }
    if (name === 'sync-copy-invite') {
      navigator.clipboard?.writeText(el.dataset.url).then(() => toast('Link copied. Now open ViperSo from your home screen')).catch(() => toast('Select the link and copy it'));
      return;
    }
    if (name === 'sync-remove-member') {
      const { user, name: who, when } = el.dataset;
      if (!confirm(`Remove ${who} (joined ${when}) from the shared home?\nThat phone stops syncing. They can rejoin with an invite link.`)) return;
      rpc('remove_member', { p_space: st.homeId, p_user: user }).then(() => { toast(`${who} removed`); fillMembers(); })
        .catch((e) => toast('Could not remove: ' + e.message));
      return;
    }
    if (name === 'sync-create-home') {
      openSheet(`
        <form>
          <h3>Share this home</h3>
          <p class="muted" style="margin-top:-6px">Everything on this phone will be shared. Then send the invite link to the people you live with.</p>
          <label class="field"><span>Your name</span><input name="name" required value="${esc(st.myName || (data.settings.people[0] !== 'Me' ? data.settings.people[0] : ''))}" autofocus></label>
          <div class="actions"><button type="button" class="btn" data-action="close-sheet">Cancel</button><button type="submit" class="btn primary">Share</button></div>
        </form>`, (fd) => {
        const name = fd.name.trim();
        if (!name) return false;
        const btn = document.querySelector('#sheet [type=submit]');
        btn.disabled = true; btn.textContent = 'Sharing…';
        createHome(name).then(() => { closeSheet(); render(); toast('Home shared. Now invite the others'); shareInvite(st.homeId, 'home'); })
          .catch((e) => { toast('Could not share: ' + e.message); btn.disabled = false; btn.textContent = 'Share'; });
        return false;
      });
    }
    if (name === 'sync-invite-home') shareInvite(st.homeId, 'home');
    if (name === 'sync-ring') ring();
    if (name === 'sync-rattle-test') playRattle();
    if (name === 'sync-rings-on') enableRings().then(() => { toast('Rings on'); refreshSettings(); }).catch((e) => toast(e.message));
    if (name === 'sync-rings-off') disableRings().then(() => { toast('Rings off'); refreshSettings(); }).catch((e) => toast(e.message));
    if (name === 'sync-leave-home' && confirm('Leave the shared home? This phone keeps a copy, but stops syncing.')) {
      leave(st.homeId).then(() => { closeSheet(); toast('You left the home'); }).catch((e) => toast(e.message));
    }
  }

  /* ---------- events ---------- */
  async function invitePlan(p) {
    if (!enabled) return toast('Sharing is not set up yet (see SETUP.md)');
    try {
      await ensureSession();
      if (!p.space) { await shareEvent(p); await push(); }
      await shareInvite(p.space, 'event');
    } catch (e) { toast('Could not create the invite: ' + e.message); }
  }
  const meFor = (p) => st.planMe[p.id] || (p.people.includes(st.myName) ? st.myName : null);

  /* ---------- ring ---------- */
  const VAPID = CFG.vapidPublicKey || '';
  const ringsSupported = () => !!(VAPID && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
  const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
  const refreshSettings = () => { if (!document.getElementById('sheet').hidden && document.getElementById('home-members')) { closeSheet(); settingsForm(); } };
  async function saveSubscription(sub) {
    const j = sub.toJSON();
    await rpc('save_push_sub', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
  }
  async function enableRings() {
    if (!ringsSupported()) throw new Error('This browser cannot receive rings');
    await ensureSession();
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Notifications are blocked: allow them for ViperSo in the phone settings');
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(VAPID) }));
    await saveSubscription(sub);
    st.ringsOn = true; persist();
  }
  async function disableRings() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await rpc('remove_push_sub', { p_endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    st.ringsOn = false; persist();
  }
  // Keep the server's copy of this phone's address up to date (it can change).
  async function refreshSubscription() {
    if (!st.ringsOn || !ringsSupported() || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await saveSubscription(sub); else { st.ringsOn = false; persist(); }
  }
  let ringing = false;
  async function ring() {
    if (!enabled) return toast('Sharing is not set up yet (see SETUP.md)');
    if (!st.homeId) return toast('Share your home first: Settings → Sharing');
    if (ringing) return;
    ringing = true;
    const btn = document.querySelector('.ring-btn');
    btn?.classList.add('shaking');
    try {
      const r = await http('/functions/v1/ring', { method: 'POST', body: { space: st.homeId } });
      if (r.reached.length) toast(`Rang ${r.reached.join(', ')}` + (r.notReached.length ? ` · ${r.notReached.join(', ')} can't hear rings yet` : ''));
      else if (r.notReached.length) toast(`Nobody can hear it yet: ${r.notReached.join(', ')} must switch rings on (Settings → Sharing)`);
      else toast('Nobody else in this home yet: invite them first');
    } catch (e) {
      toast(e.message === 'too fast' ? 'Easy, snake: wait a few seconds'
        : !navigator.onLine ? 'Offline: no ring sent'
        : /function was not found|not set in the Edge Function|failed to fetch|load failed/i.test(e.message) ? 'Could not reach the ring service: is the "ring" function deployed in Supabase? (SETUP.md, section 7)'
        : 'Ring failed: ' + e.message);
    } finally { ringing = false; setTimeout(() => btn?.classList.remove('shaking'), 600); }
  }

  /* ---------- start ---------- */
  function start() {
    const m = location.hash.match(/^#join=([\w-]+)/);
    if (m) handleJoinLink(m[1]);
    if (!enabled) return;
    setStatus(navigator.onLine ? 'ok' : 'offline');
    if (!st.session) return;
    if (connected()) { refreshSpaces().then(() => pull({ force: true })).then(checkMembers).catch(() => {}); refreshSubscription().catch(() => {}); }
    if (Object.keys(st.pending).length) schedulePush(1000);
  }
  setInterval(() => { if (!document.hidden) pull(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { pull(); schedulePush(200); } });
  window.addEventListener('online', () => { setStatus('syncing'); schedulePush(100); pull(); });
  window.addEventListener('offline', () => setStatus('offline'));
  window.addEventListener('hashchange', () => { const m = location.hash.match(/^#join=([\w-]+)/); if (m) handleJoinLink(m[1]); });

  return { enabled, start, onSave, settingsHTML, fillMembers, action, invitePlan, meFor, isShared: (p) => !!p.space, pull, push, ring,
    renamed, checkMembers,
    get homeShared() { return enabled && !!st.homeId; },
    get state() { return st; } };
})();
