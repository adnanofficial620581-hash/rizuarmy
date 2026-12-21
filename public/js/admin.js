'use strict';
/* ==========================================================================
   rixuu army — OWNER ADMIN PANEL (separate secure panel served at /admin)
   Every action is authorised and validated on the server (role admin).
   ========================================================================== */
(() => {
  /* ------------------------------ helpers ------------------------------ */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const fmtDT = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const pad2 = (n) => String(n).padStart(2, '0');
  const toLocalInput = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  const toIso = (v) => {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d.getTime()) ? '' : d.toISOString();
  };
  const uploadUrl = (f) => '/api/uploads/' + encodeURIComponent(String(f || ''));
  const humanize = (k) => String(k).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const isMoneyKey = (k) => /(_amount|_inr|_paid|_processed|_collections?|_fee|_pool|_funds|_value|_payable|_refunded|_revenue|collection)/.test(String(k));
  const skeleton = () => '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';

  const SL = {
    pending_payment: 'Awaiting payment', under_review: 'Under review', pending_approval: 'Awaiting approval',
    approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', pending: 'Pending', verified: 'Verified',
    paid: 'Paid', processing: 'Processing', upcoming: 'Upcoming', live: 'Live', completed: 'Completed',
    open: 'Open', closed: 'Closed', processed: 'Refunded', active: 'Active', suspended: 'Suspended', answered: 'Answered',
  };
  const SC = {
    approved: 'b-green', verified: 'b-green', paid: 'b-green', processed: 'b-green', active: 'b-green', open: 'b-green',
    completed: 'b-blue', live: 'b-red', suspended: 'b-red', rejected: 'b-red', cancelled: 'b-red',
    pending: 'b-amber', pending_payment: 'b-amber', under_review: 'b-amber', pending_approval: 'b-amber',
    processing: 'b-amber', upcoming: 'b-amber', answered: 'b-amber',
  };
  const badge = (s) => `<span class="badge ${SC[s] || 'b-gray'}">${esc(SL[s] || s || '—')}</span>`;

  /* --------------------------- state + API --------------------------- */
  const state = { admin: null, needsSetup: false, view: 'dashboard', params: {}, tournaments: [], matches: [], approvedTeams: {}, announcements: [] };

  async function api(path, { method = 'GET', body } = {}) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch('/api/admin' + path, init); }
    catch (e) { throw new Error('Network error — check your connection and try again.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { /* non-JSON */ }
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || ('Request failed (' + res.status + ')');
      const err = new Error(msg);
      err.status = res.status;
      if (res.status === 401 && state.admin) expireSession();
      throw err;
    }
    return data || {};
  }

  let toastTimer = null;
  function toast(msg, isErr = false) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast' + (isErr ? ' err' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
  }

  function handleErr(e) {
    if (!e || e.status === 401) return;
    toast(e.message || 'Something went wrong', true);
  }

  function openModal(html) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal">${html}</div></div>`;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    const root = $('#modal-root');
    if (root) root.innerHTML = '';
    document.body.style.overflow = '';
  }
  function openImage(src, caption) {
    openModal(`<img src="${esc(src)}" alt="Uploaded screenshot"><div class="cap"><span class="grow break">${esc(caption || '')}</span><button class="btn sm ghost" type="button" data-act="close-modal">Close</button></div>`);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); }
    catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('Copied to clipboard'); } catch (e2) { toast('Copy failed — select and copy manually', true); }
      ta.remove();
    }
  }

  function formValues(form) {
    const out = {};
    Array.from(form.elements).forEach((el) => {
      if (!el.name || el.tagName === 'BUTTON') return;
      if (el.type === 'checkbox') out[el.name] = !!el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else out[el.name] = (el.value || '').trim();
    });
    return out;
  }

  function modalForm({ title, note = '', fields = '', submit = 'Confirm', danger = false, form, id = '', extra = '' }) {
    openModal(`
      <form data-form="${esc(form)}" data-id="${esc(id)}" ${extra}>
        <div class="card-head"><h3 class="card-title">${esc(title)}</h3><button type="button" class="btn xs dark" data-act="close-modal" aria-label="Close">✕</button></div>
        ${note ? `<p class="muted small mb">${esc(note)}</p>` : ''}
        ${fields}
        <div class="btn-row">
          <button class="btn sm${danger ? ' danger' : ''}" type="submit">${esc(submit)}</button>
          <button class="btn sm ghost" type="button" data-act="close-modal">Cancel</button>
        </div>
      </form>`);
  }
  const noteField = (label = 'Note', placeholder = 'Optional note (shown in records)') =>
    `<div class="field"><label>${esc(label)}</label><textarea name="note" rows="2" maxlength="300" placeholder="${esc(placeholder)}"></textarea></div>`;
  const reasonField = (label = 'Reason') =>
    `<div class="field"><label>${esc(label)}</label><textarea name="note" rows="2" maxlength="300" required placeholder="Reason shown to the player"></textarea></div>`;

  const refresh = () => renderRoute();

  /* ------------------------------ auth ------------------------------ */
  function expireSession() {
    if (state.admin === null) return;
    state.admin = null;
    closeModal();
    renderAuth();
    toast('Session expired — please login again', true);
  }

  function authHeader() {
    return `<header class="topbar"><div class="wrap-wide wrap-row between">
      <a class="brand" href="/"><img src="/logo.svg" width="36" height="36" alt=""><span class="brand-text"><span class="brand-name">rixuu army</span><span class="brand-sub">Owner Admin</span></span></a>
      <a class="btn sm ghost" href="/">User site</a>
    </div></header>`;
  }

  function renderAuth() {
    const setup = state.needsSetup;
    $('#app').innerHTML = `
      <div class="landing">
        ${authHeader()}
        <main class="wrap">
          <div class="kicker">Owner access only</div>
          <h1 class="h2">${setup ? 'Create owner account' : 'Owner admin login'}</h1>
          <p class="muted small mb">${setup
            ? 'No owner account exists yet. Create the single owner login for this platform. This can only be done once — keep the password safe.'
            : 'This is the private owner panel. Registered players use the main site.'}</p>
          <div class="card auth-card gold-edge">
            ${setup ? `
              <form data-form="setup">
                <div class="field"><label>Admin username</label><input name="username" autocomplete="username" required minlength="3" maxlength="30" placeholder="e.g. owner"></div>
                <div class="field"><label>Password</label><input name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="100" placeholder="At least 8 characters"></div>
                <div class="field"><label>Confirm password</label><input name="confirm" type="password" autocomplete="new-password" required minlength="8" maxlength="100"></div>
                <button class="btn" type="submit">Create owner account</button>
              </form>` : `
              <form data-form="login">
                <div class="field"><label>Admin username</label><input name="username" autocomplete="username" required maxlength="40"></div>
                <div class="field"><label>Password</label><input name="password" type="password" autocomplete="current-password" required maxlength="100"></div>
                <button class="btn" type="submit">Login to owner panel</button>
              </form>`}
          </div>
        </main>
      </div>`;
  }

  /* ------------------------------ shell ------------------------------ */
  const NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: '📊' },
    { id: 'tournaments', label: 'Tournaments', icon: '🏆' },
    { id: 'registrations', label: 'Registrations', icon: '📝' },
    { id: 'payments', label: 'Payments', icon: '💳' },
    { id: 'matches', label: 'Matches', icon: '🎯' },
    { id: 'screenshots', label: 'Results', icon: '🖼️' },
    { id: 'prizes', label: 'Prizes', icon: '🎁' },
    { id: 'withdrawals', label: 'Withdrawals', icon: '🏦' },
    { id: 'refunds', label: 'Refunds', icon: '↩️' },
    { id: 'users', label: 'Users', icon: '👤' },
    { id: 'announcements', label: 'Announcements', icon: '📣' },
    { id: 'support', label: 'Support', icon: '🎧' },
    { id: 'reports', label: 'Reports', icon: '📄' },
    { id: 'logs', label: 'Activity', icon: '🧾' },
    { id: 'settings', label: 'Settings', icon: '⚙️' },
  ];

  function renderShell() {
    const a = state.admin || {};
    $('#app').innerHTML = `
      <div class="admin-shell">
        <header class="topbar">
          <div class="wrap-wide wrap-row between">
            <a class="brand" href="/">
              <img src="/logo.svg" width="36" height="36" alt="">
              <span class="brand-text"><span class="brand-name">rixuu army</span><span class="brand-sub">Owner Admin Panel</span></span>
            </a>
            <div class="row">
              <span class="badge b-amber">OWNER</span>
              <span class="small muted">${esc(a.username || 'admin')}</span>
              <button type="button" class="btn sm dark" data-act="logout">Logout</button>
            </div>
          </div>
        </header>
        <div class="tabs admin-top-tabs" id="admin-tabs">
          ${NAV.map((n) => `<button type="button" class="tab${n.id === state.view ? ' active' : ''}" data-nav="${n.id}">${n.icon} ${esc(n.label)}</button>`).join('')}
        </div>
        <main class="wrap-wide view-inner" id="view"></main>
      </div>`;
  }

  function setView(html) {
    const v = $('#view');
    if (v) v.innerHTML = html;
  }

  function activeTab(view) {
    $$('#admin-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.nav === view));
  }

  function go(route) {
    const next = '#' + route;
    if (location.hash === next) renderRoute();
    else location.hash = next;
  }

  async function renderRoute() {
    if (!state.admin) return;
    const raw = (location.hash || '#dashboard').slice(1);
    const [name, qs] = raw.split('?');
    const view = NAV.some((n) => n.id === name) ? name : 'dashboard';
    const params = {};
    (qs || '').split('&').filter(Boolean).forEach((pair) => {
      const i = pair.indexOf('=');
      const k = i < 0 ? pair : pair.slice(0, i);
      const val = i < 0 ? '' : pair.slice(i + 1);
      try { params[decodeURIComponent(k)] = decodeURIComponent(val); } catch (e) { /* ignore */ }
    });
    state.view = view;
    state.params = params;
    activeTab(view);
    const fn = VIEWS[view] || VIEWS.dashboard;
    try { await fn(); } catch (e) { handleErr(e); }
  }

  /* ------------------------ shared fragments ------------------------ */
  function table(headers, rowsHtml, emptyMsg) {
    if (!rowsHtml) return `<div class="empty"><span class="big">🗂️</span>${esc(emptyMsg)}</div>`;
    return `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
  }
  const tournOptions = (selected) => '<option value="">Select tournament…</option>' + state.tournaments.map((t) =>
    `<option value="${t.id}"${String(t.id) === String(selected || '') ? ' selected' : ''}>${esc(t.title)} (${esc(SL[t.status] || t.status)})</option>`).join('');

  function teamOptions(tid, selected) {
    const list = (state.approvedTeams && state.approvedTeams[tid]) || [];
    if (!list.length) return '<option value="">— No approved teams —</option>';
    return '<option value="">Select team…</option>' + list.map((t) =>
      `<option value="${t.team_id}"${String(t.team_id) === String(selected || '') ? ' selected' : ''}>${esc(t.team_name)}</option>`).join('');
  }
  function groupTeams(regs) {
    const map = {};
    for (const r of regs || []) {
      (map[r.tournament_id] = map[r.tournament_id] || []).push({ team_id: r.team_id, team_name: r.team_name });
    }
    return map;
  }
  function defaultMatchDT(tid) {
    const t = state.tournaments.find((x) => String(x.id) === String(tid));
    const loc = t ? toLocalInput(t.scheduled_at) : '';
    if (loc) return loc;
    const d = new Date(Date.now() + 3600000);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  /* ------------------------------ DASHBOARD ------------------------------ */
  async function viewDashboard() {
    setView(skeleton());
    const d = await api('/dashboard');
    const m = d.metrics || {};
    const order = [
      ['total_users', 'Total registered users', 'count'],
      ['active_users', 'Active users (30 days)', 'count'],
      ['suspended_users', 'Suspended users', 'count'],
      ['total_teams', 'Total teams', 'count'],
      ['total_tournaments', 'Total tournaments', 'count'],
      ['live_tournaments', 'Open / live tournaments', 'count'],
      ['upcoming_matches', 'Upcoming matches', 'count'],
      ['completed_matches', 'Completed matches', 'count'],
      ['pending_payments', 'Pending payment verifications', 'count'],
      ['pending_payments_amount', 'Pending payment amount', 'money'],
      ['pending_screenshots', 'Pending result screenshots', 'count'],
      ['pending_registrations', 'Registrations awaiting approval', 'count'],
      ['verified_winners', 'Verified winners', 'count'],
      ['verified_prizes_amount', 'Verified prize value', 'money'],
      ['pending_prizes', 'Prizes awaiting approval', 'count'],
      ['pending_prizes_amount', 'Pending prize value', 'money'],
      ['pending_withdrawals', 'Withdrawals in progress', 'count'],
      ['pending_withdrawals_amount', 'Withdrawals in progress (value)', 'money'],
      ['open_tickets', 'Open support tickets', 'count'],
      ['pending_refunds', 'Pending refunds', 'count'],
      ['pending_refunds_amount', 'Pending refund amount', 'money'],
      ['registration_collections', 'Registration fees collected', 'money'],
      ['collections_this_month', 'Registration collections this month', 'money'],
      ['sponsor_funds_announced', 'Sponsor funds announced', 'money'],
      ['prizes_paid', 'Prizes paid', 'money'],
      ['withdrawals_paid', 'Withdrawals paid', 'money'],
      ['refunds_processed', 'Refunds processed', 'money'],
    ];
    const seen = new Set();
    const stats = [];
    for (const [k, label, type] of order) {
      if (Object.prototype.hasOwnProperty.call(m, k)) {
        seen.add(k);
        stats.push({ k, label, v: type === 'money' ? money(m[k]) : String(m[k]) });
      }
    }
    for (const [k, val] of Object.entries(m)) {
      if (!seen.has(k) && typeof val === 'number') stats.push({ k, label: humanize(k), v: isMoneyKey(k) ? money(val) : String(val) });
    }
    const alertKeys = new Set(['pending_payments', 'pending_screenshots', 'pending_registrations', 'pending_prizes', 'pending_withdrawals', 'pending_refunds', 'open_tickets']);

    const payRows = (d.recent_payments || []).map((p) => `<tr>
      <td><div>${esc(p.player_name || '—')}</div><div class="tiny muted mono">${esc(p.user_code || '')}</div></td>
      <td>${esc(p.tournament_title || '—')}<div class="tiny muted">${esc(p.team_name || '')}</div></td>
      <td class="nowrap">${money(p.amount)}</td>
      <td class="mono tiny">${esc(p.txn_id || '')}</td>
      <td>${badge(p.status)}</td>
      <td class="nowrap small muted">${fmtDT(p.created_at)}</td>
    </tr>`).join('');

    const scrRows = (d.recent_screenshots || []).map((s) => {
      const u = uploadUrl(s.file);
      return `<tr>
        <td><img class="thumb" src="${esc(u)}" alt="Result screenshot" data-act="view-image" data-src="${esc(u)}" data-cap="${esc((s.match_code || '') + ' · ' + (s.team_name || ''))}"></td>
        <td class="mono small">${esc(s.match_code || '')}</td>
        <td>${esc(s.tournament_title || '')}<div class="tiny muted">${esc(s.team_name || '')}</div></td>
        <td>${badge(s.status)}</td>
        <td class="nowrap small muted">${fmtDT(s.created_at)}</td>
      </tr>`;
    }).join('');

    const upRows = (d.upcoming || []).map((u) => `<tr>
      <td class="mono small">${esc(u.match_code || '')}</td>
      <td>${esc(u.tournament_title || '')}</td>
      <td>${esc(u.round || '')}</td>
      <td>${esc(u.team_a || '')} <span class="muted">vs</span> ${esc(u.team_b || '')}</td>
      <td class="nowrap small muted">${fmtDT(u.scheduled_at)}</td>
      <td>${badge(u.status)}</td>
    </tr>`).join('');

    setView(`
      <h2 class="h2">Dashboard</h2>
      <p class="loading-note small muted">Live figures from the database · owner: ${esc((state.admin || {}).username || 'admin')}</p>
      <div class="stat-grid mt">
        ${stats.map((s) => `<div class="stat${alertKeys.has(s.k) && Number(m[s.k]) > 0 ? ' alert' : ''}"><div class="v">${esc(s.v)}</div><div class="k">${esc(s.label)}</div></div>`).join('')}
      </div>
      <div class="btn-row mt">
        <button class="btn sm" type="button" data-go="payments?status=pending">Review pending payments</button>
        <button class="btn sm dark" type="button" data-go="screenshots?status=pending">Review result screenshots</button>
        <button class="btn sm dark" type="button" data-go="registrations">Review registrations</button>
        <button class="btn sm ghost" type="button" data-go="reports">Tournament financial reports</button>
      </div>
      <div class="section-title mt">Recent payments</div>
      ${table(['Player', 'Tournament / Team', 'Amount', 'UTR / Txn', 'Status', 'Submitted'], payRows, 'No payments submitted yet')}
      <div class="section-title mt">Recent result screenshots</div>
      ${table(['Preview', 'Match ID', 'Tournament / Team', 'Status', 'Uploaded'], scrRows, 'No result screenshots uploaded yet')}
      <div class="section-title mt">Upcoming matches</div>
      ${table(['Match ID', 'Tournament', 'Round', 'Teams', 'Scheduled', 'Status'], upRows, 'No upcoming matches scheduled')}
    `);
  }

  /* ------------------------------ TOURNAMENTS ------------------------------ */
  function openTournamentModal(t) {
    const isEdit = !!t;
    const fields = `
      <div class="form-grid">
        <div class="field"><label>Title</label><input name="title" required minlength="3" maxlength="120" value="${esc(isEdit ? t.title : '')}" placeholder="e.g. rixuu army 4v4 Clash #1"></div>
        <div class="field"><label>Team size</label><input name="team_size" type="number" min="2" max="10" value="${esc(isEdit ? t.team_size : 4)}"></div>
        <div class="field"><label>Entry fee (₹)</label><input name="entry_fee" type="number" min="0" max="100000" value="${esc(isEdit ? t.entry_fee : 0)}"></div>
        <div class="field"><label>Prize pool (₹)</label><input name="prize_pool" type="number" min="0" max="10000000" value="${esc(isEdit ? t.prize_pool : 0)}"></div>
        <div class="field"><label>First prize (₹)</label><input name="first_prize" type="number" min="0" max="10000000" value="${esc(isEdit ? t.first_prize : 0)}"></div>
        <div class="field"><label>Maximum teams</label><input name="max_teams" type="number" min="2" max="64" value="${esc(isEdit ? t.max_teams : 16)}"></div>
        <div class="field"><label>Tournament date &amp; time</label><input name="scheduled_at" type="datetime-local" required value="${esc(isEdit ? toLocalInput(t.scheduled_at) : '')}"></div>
        <div class="field"><label>Registration deadline</label><input name="registration_deadline" type="datetime-local" value="${esc(isEdit ? toLocalInput(t.registration_deadline) : '')}"></div>
        <div class="field"><label>Sponsor name</label><input name="sponsor_name" maxlength="80" value="${esc(isEdit ? t.sponsor_name : '')}" placeholder="Optional sponsor"></div>
        <div class="field"><label>Sponsor amount (₹)</label><input name="sponsor_amount" type="number" min="0" max="10000000" value="${esc(isEdit ? t.sponsor_amount : 0)}"></div>
      </div>
      ${isEdit ? `<div class="field"><label>Status</label><select name="status">${['open', 'closed', 'live', 'completed', 'cancelled'].map((s) => `<option value="${s}"${t.status === s ? ' selected' : ''}>${esc(SL[s] || s)}</option>`).join('')}</select></div>` : ''}
      <div class="field"><label>Prize details (announced to players)</label><textarea name="prize_details" rows="2" maxlength="1000" placeholder="e.g. Winner ₹1,000 · Runner-up ₹300">${esc(isEdit ? t.prize_details : '')}</textarea></div>
      <div class="field"><label>Description</label><textarea name="description" rows="2" maxlength="2000">${esc(isEdit ? t.description : '')}</textarea></div>
      <div class="field"><label>Rules</label><textarea name="rules" rows="3" maxlength="4000">${esc(isEdit ? t.rules : '')}</textarea></div>`;
    modalForm({
      title: isEdit ? 'Edit tournament' : 'Create tournament',
      note: '4V4 means team size 4. Entry fees and sponsor-funded prizes are recorded separately.',
      fields,
      submit: isEdit ? 'Save changes' : 'Create tournament',
      form: isEdit ? 'tournament-edit' : 'tournament-create',
      id: isEdit ? t.id : '',
    });
  }

  async function viewTournaments() {
    setView(skeleton());
    const { tournaments } = await api('/tournaments');
    state.tournaments = tournaments || [];
    const cards = state.tournaments.map((t) => `
      <div class="card tourn-card${t.status === 'cancelled' ? ' dim-card' : ''}">
        <div class="card-head">
          <div>
            <h3 class="card-title">${esc(t.title)}</h3>
            <div class="small muted">📅 ${fmtDT(t.scheduled_at)}</div>
          </div>
          ${badge(t.status)}
        </div>
        <div class="tourn-meta">
          <span>Entry <b>${money(t.entry_fee)}</b></span>
          <span>Team <b>${esc(t.team_size)}v${esc(t.team_size)}</b></span>
          <span>Slots <b>${esc(t.registered_teams)}/${esc(t.max_teams)}</b>${Number(t.pending_teams) > 0 ? ` <span class="amber tiny">(+${esc(t.pending_teams)} pending)</span>` : ''}</span>
          <span>Prize pool <b>${money(t.prize_pool)}</b></span>
        </div>
        <div class="kv mt">
          <div><span class="muted small">Registration fees verified</span><div class="gold">${money(t.verified_collection)}</div></div>
          <div><span class="muted small">Payments pending</span><div>${money(t.pending_collection)}</div></div>
          <div><span class="muted small">Prizes announced</span><div>${money(t.prizes_total)}</div></div>
          <div><span class="muted small">Matches created</span><div>${esc(t.matches)}</div></div>
        </div>
        ${t.description ? `<p class="small muted break">${esc(t.description)}</p>` : ''}
        <div class="btn-row mt">
          <button type="button" class="btn xs dark" data-act="tournament-edit" data-id="${t.id}">Edit</button>
          <button type="button" class="btn xs ghost" data-go="matches?tournament_id=${t.id}">Matches</button>
          <button type="button" class="btn xs ghost" data-go="registrations?tournament_id=${t.id}">Registrations</button>
          <button type="button" class="btn xs ghost" data-go="prizes" data-tournament="${t.id}">Prizes</button>
          ${t.status !== 'cancelled' && t.status !== 'completed' ? `<button type="button" class="btn xs blue" data-act="tournament-auto" data-id="${t.id}">Auto-schedule</button>` : ''}
          ${t.status !== 'cancelled' && t.status !== 'completed' ? `<button type="button" class="btn xs outline-danger" data-act="tournament-cancel" data-id="${t.id}">Cancel</button>` : ''}
          <button type="button" class="btn xs outline-danger" data-act="tournament-delete" data-id="${t.id}">Delete</button>
        </div>
      </div>`).join('');
    setView(`
      <div class="row between">
        <div><h2 class="h2">Tournaments</h2><p class="loading-note small muted">Create, schedule, edit, cancel or remove tournaments.</p></div>
        <button type="button" class="btn" data-act="tournament-new">＋ New tournament</button>
      </div>
      ${cards ? `<div class="grid mt">${cards}</div>` : `<div class="empty"><span class="big">🏆</span>No tournaments yet — create the first one.</div>`}
    `);
  }

  /* ------------------------------ REGISTRATIONS ------------------------------ */
  async function viewRegistrations() {
    setView(skeleton());
    const p = state.params || {};
    const qs = new URLSearchParams();
    if (p.tournament_id) qs.set('tournament_id', p.tournament_id);
    if (p.status) qs.set('status', p.status);
    const [rres, tres] = await Promise.all([
      api('/registrations' + (qs.toString() ? '?' + qs.toString() : '')),
      api('/tournaments'),
    ]);
    state.tournaments = tres.tournaments || [];
    const regs = rres.registrations || [];
    const statuses = ['', 'pending_payment', 'under_review', 'pending_approval', 'approved', 'rejected', 'cancelled'];
    const rows = regs.map((r) => {
      const reviewable = ['pending_payment', 'under_review', 'pending_approval'].includes(r.status);
      const countable = ['pending_payment', 'under_review', 'pending_approval'].includes(r.status);
      return `<tr>
        <td class="mono">#${esc(r.id)}</td>
        <td><div>${esc(r.tournament_title || '')}</div><div class="tiny muted">Fee ${money(r.entry_fee)} · ${esc(fmtDT(r.scheduled_at))}</div></td>
        <td><div>${esc(r.team_name || '')}</div><div class="tiny muted">${esc(r.member_count || 0)} member(s)</div></td>
        <td><div>${esc(r.captain_player || r.captain_name || '—')}</div><div class="tiny muted mono">${esc(r.captain_code || '')}</div><div class="tiny muted">${esc(r.captain_phone || '')}</div></td>
        <td>${badge(r.status)}${r.note ? `<div class="tiny muted break">${esc(r.note)}</div>` : ''}</td>
        <td>${r.latest_payment_status ? badge(r.latest_payment_status) : '<span class="muted small">No payment yet</span>'}</td>
        <td class="nowrap small muted">${fmtDT(r.created_at)}</td>
        <td><div class="btn-row">
          ${reviewable ? `<button type="button" class="btn xs ok" data-act="reg-approve" data-id="${r.id}"${countable ? '' : ''}>Approve</button>
          <button type="button" class="btn xs outline-danger" data-act="reg-reject" data-id="${r.id}">Reject</button>` : ''}
          <button type="button" class="btn xs dark" data-go="payments?tournament_id=${r.tournament_id}">Payments</button>
        </div></td>
      </tr>`;
    }).join('');
    setView(`
      <h2 class="h2">Registrations</h2>
      <p class="loading-note small muted">Approve only after payment verification. Rejecting an approved-fee registration creates a refund record automatically.</p>
      <form class="filter-bar mt" data-form="filter" data-view="registrations">
        <select name="tournament_id"><option value="">All tournaments</option>${state.tournaments.map((t) => `<option value="${t.id}"${String(t.id) === String(p.tournament_id || '') ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}</select>
        <select name="status">${statuses.map((s) => `<option value="${s}"${s === (p.status || '') ? ' selected' : ''}>${s ? esc(SL[s] || s) : 'All statuses'}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Filter</button>
      </form>
      <div class="mt">${table(['ID', 'Tournament', 'Team', 'Captain', 'Status', 'Payment', 'Submitted', 'Actions'], rows, 'No registrations found for this filter')}</div>
    `);
  }

  /* ------------------------------ PAYMENTS ------------------------------ */
  async function viewPayments() {
    setView(skeleton());
    const p = state.params || {};
    const qs = new URLSearchParams();
    if (p.tournament_id) qs.set('tournament_id', p.tournament_id);
    if (p.status) qs.set('status', p.status);
    const [pres, tres] = await Promise.all([
      api('/payments' + (qs.toString() ? '?' + qs.toString() : '')),
      api('/tournaments'),
    ]);
    state.tournaments = tres.tournaments || [];
    const pays = pres.payments || [];
    const cards = pays.map((x) => {
      const shot = x.screenshot ? uploadUrl(x.screenshot) : '';
      return `<div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">${money(x.amount)} · ${esc(x.tournament_title || '')}</h3>
            <div class="small muted">${esc(x.team_name || '')} · ${esc(x.player_name || '')} <span class="mono tiny">${esc(x.user_code || '')}</span></div>
          </div>
          ${badge(x.status)}
        </div>
        <div class="kv">
          <div><span class="muted small">UTR / Transaction ID</span><div class="mono break">${esc(x.txn_id || '—')}</div></div>
          <div><span class="muted small">Method</span><div>${esc(x.method || 'UPI')}</div></div>
          <div><span class="muted small">Submitted</span><div class="small">${fmtDT(x.created_at)}</div></div>
          <div><span class="muted small">Registration</span><div>${badge(x.registration_status)}</div></div>
          ${x.verified_at ? `<div><span class="muted small">Verified</span><div class="small">${fmtDT(x.verified_at)}</div></div>` : ''}
          ${x.admin_note ? `<div><span class="muted small">Admin note</span><div class="small break">${esc(x.admin_note)}</div></div>` : ''}
        </div>
        <p class="small muted">Contact: ${esc(x.email || '')} ${x.phone ? '· ' + esc(x.phone) : ''}</p>
        ${shot ? `<img class="thumb" src="${esc(shot)}" alt="Payment screenshot" data-act="view-image" data-src="${esc(shot)}" data-cap="${esc(x.team_name + ' · ' + money(x.amount) + ' · UTR ' + x.txn_id)}"> <button type="button" class="btn xs dark" data-act="view-image" data-src="${esc(shot)}" data-cap="${esc('Payment screenshot · ' + x.team_name + ' · ' + money(x.amount))}">View screenshot</button>` : '<p class="small red">No screenshot uploaded.</p>'}
        <div class="btn-row mt">
          ${x.status === 'pending' ? `<button type="button" class="btn sm ok" data-act="pay-verify" data-id="${x.id}">Verify payment</button>
          <button type="button" class="btn sm outline-danger" data-act="pay-reject" data-id="${x.id}">Reject</button>` : ''}
        </div>
      </div>`;
    }).join('');
    setView(`
      <h2 class="h2">Payments</h2>
      <p class="loading-note small muted">Verifying a payment confirms the team's registration. Never verify without checking the screenshot and UTR.</p>
      <form class="filter-bar mt" data-form="filter" data-view="payments">
        <select name="tournament_id"><option value="">All tournaments</option>${state.tournaments.map((t) => `<option value="${t.id}"${String(t.id) === String(p.tournament_id || '') ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}</select>
        <select name="status">${['', 'pending', 'verified', 'rejected'].map((s) => `<option value="${s}"${s === (p.status || '') ? ' selected' : ''}>${s ? esc(SL[s] || s) : 'All statuses'}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Filter</button>
      </form>
      ${pays.length ? `<div class="stack mt">${cards}</div>` : `<div class="empty"><span class="big">💳</span>No payments for this filter</div>`}
    `);
  }

  /* ------------------------------ MATCHES ------------------------------ */
  function openMatchModal(m) {
    const isEdit = !!m;
    const preselect = isEdit ? m.tournament_id : (state.params.tournament_id || '');
    const at = isEdit ? toLocalInput(m.scheduled_at) : defaultMatchDT(preselect);
    const fields = `
      ${isEdit
        ? `<div class="field"><label>Tournament</label><div class="small">${esc(m.tournament_title || '')}</div></div>`
        : `<div class="field"><label>Tournament</label><select name="tournament_id" data-role="match-tournament" required>${tournOptions(preselect)}</select></div>`}
      <div class="form-grid">
        <div class="field"><label>Team A</label><select name="team_a_id" data-role="team-a" required>${teamOptions(preselect, isEdit ? m.team_a_id : '')}</select></div>
        <div class="field"><label>Team B</label><select name="team_b_id" data-role="team-b" required>${teamOptions(preselect, isEdit ? m.team_b_id : '')}</select></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Round</label><input name="round" required minlength="2" maxlength="40" value="${esc(isEdit ? m.round : 'Round 1')}"></div>
        <div class="field"><label>Match date &amp; time</label><input name="scheduled_at" type="datetime-local" required value="${esc(at)}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Room ID</label><input name="room_id" maxlength="40" value="${esc(isEdit ? (m.room_id || '') : '')}" placeholder="Shown to eligible players only"></div>
        <div class="field"><label>Room password</label><input name="room_password" maxlength="40" value="${esc(isEdit ? (m.room_pass || '') : '')}"></div>
      </div>
      ${isEdit ? `<div class="field"><label>Status</label><select name="status">${['upcoming', 'live', 'completed', 'cancelled'].map((s) => `<option value="${s}"${m.status === s ? ' selected' : ''}>${esc(SL[s] || s)}</option>`).join('')}</select></div>` : ''}`;
    modalForm({
      title: isEdit ? 'Edit match · ' + m.match_code : 'Create match',
      note: 'Only approved teams of the selected tournament can be paired. Room credentials are shown only to eligible players.',
      fields,
      submit: isEdit ? 'Save match' : 'Create match',
      form: isEdit ? 'match-edit' : 'match-create',
      id: isEdit ? m.id : '',
    });
  }

  function openWinnerModal(m) {
    const a = m.team_a || {}; const b = m.team_b || {};
    const fields = `
      <div class="field"><label>Winning team</label>
        <select name="winner_team_id" required>
          <option value="">Select winner…</option>
          <option value="${esc(a.id || '')}">${esc(a.name || 'Team A')} (Team A)</option>
          <option value="${esc(b.id || '')}">${esc(b.name || 'Team B')} (Team B)</option>
        </select>
      </div>
      <div class="field"><label>Result note</label><textarea name="result_note" rows="2" maxlength="300" placeholder="Optional note about the result"></textarea></div>`;
    modalForm({ title: 'Declare winner · ' + m.match_code, note: 'The winner is recorded on the match. Announce and approve prize money separately in the Prizes section.', fields, submit: 'Declare winner', form: 'match-winner', id: m.id });
  }

  async function viewMatches() {
    setView(skeleton());
    const p = state.params || {};
    const qs = p.tournament_id ? ('?tournament_id=' + encodeURIComponent(p.tournament_id)) : '';
    const [mres, tres, ares] = await Promise.all([api('/matches' + qs), api('/tournaments'), api('/registrations?status=approved')]);
    state.tournaments = tres.tournaments || [];
    state.approvedTeams = groupTeams(ares.registrations);
    const matches = mres.matches || [];
    state.matches = matches;
    const cards = matches.map((m) => {
      const a = m.team_a || {}; const b = m.team_b || {};
      const actions = [];
      if (m.status === 'upcoming') actions.push(`<button type="button" class="btn xs blue" data-act="match-status" data-id="${m.id}" data-next="live">Set live</button>`);
      if (m.status !== 'completed' && m.status !== 'cancelled') actions.push(`<button type="button" class="btn xs ok" data-act="match-winner" data-id="${m.id}">Declare winner</button>`);
      actions.push(`<button type="button" class="btn xs dark" data-act="match-edit" data-id="${m.id}">Edit</button>`);
      actions.push(`<button type="button" class="btn xs dark" data-act="copy" data-text="${esc(m.room_id || '')}">Copy room ID</button>`);
      if (m.status !== 'cancelled' && m.status !== 'completed') actions.push(`<button type="button" class="btn xs outline-danger" data-act="match-status" data-id="${m.id}" data-next="cancelled">Cancel</button>`);
      return `
      <div class="card${m.status === 'cancelled' ? ' dim-card' : ''}">
        <div class="card-head">
          <div>
            <h3 class="card-title mono">${esc(m.match_code)}</h3>
            <div class="small muted">${esc(m.tournament_title || '')} · ${esc(m.round || '')}</div>
          </div>
          <div class="right">${badge(m.status)}${Number(m.pending_screenshots) > 0 ? ` <span class="badge b-amber">${esc(m.pending_screenshots)} result${Number(m.pending_screenshots) === 1 ? '' : 's'} pending</span>` : ''}</div>
        </div>
        <div class="match-vs"><span>${esc(a.name || 'TBD')}</span> <span class="gold">VS</span> <span>${esc(b.name || 'TBD')}</span></div>
        <div class="kv mt">
          <div><span class="muted small">Scheduled</span><div class="small">${fmtDT(m.scheduled_at)}</div></div>
          <div><span class="muted small">Room ID</span><div class="mono">${esc(m.room_id || '—')}</div></div>
          <div><span class="muted small">Room password</span><div class="mono">${esc(m.room_pass || '—')}</div></div>
          <div><span class="muted small">Winner</span><div>${m.winner_team ? `<b class="gold">${esc(m.winner_team.name)}</b>` : '—'}</div></div>
        </div>
        ${m.result_note ? `<p class="small muted break">Result note: ${esc(m.result_note)}</p>` : ''}
        <div class="btn-row mt">${actions.join('')}</div>
      </div>`;
    }).join('');
    setView(`
      <h2 class="h2">Matches</h2>
      <p class="loading-note small muted">Two teams per match · unique Match ID generated automatically · room credentials are released to eligible players.</p>
      <form class="filter-bar mt" data-form="filter" data-view="matches">
        <select name="tournament_id"><option value="">All tournaments</option>${state.tournaments.map((t) => `<option value="${t.id}"${String(t.id) === String(p.tournament_id || '') ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Filter</button>
        <button class="btn sm ghost" type="button" data-act="match-new">＋ New match</button>
        <button class="btn sm ghost" type="button" data-act="match-auto">Auto-schedule</button>
      </form>
      ${matches.length ? `<div class="grid mt">${cards}</div>` : `<div class="empty"><span class="big">🎯</span>No matches found — create one or use auto-schedule</div>`}
    `);
  }

  /* ------------------------------ SCREENSHOTS ------------------------------ */
  async function viewScreenshots() {
    setView(skeleton());
    const p = state.params || {};
    const qs = p.status ? ('?status=' + encodeURIComponent(p.status)) : '';
    const { screenshots } = await api('/screenshots' + qs);
    const list = screenshots || [];
    const cards = list.map((s) => {
      const u = uploadUrl(s.file);
      return `<div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">${esc(s.match_code || '')} · ${esc(s.team_name || '')}</h3>
            <div class="small muted">${esc(s.tournament_title || '')} · ${esc(s.team_a || '')} vs ${esc(s.team_b || '')}</div>
          </div>
          ${badge(s.status)}
        </div>
        <img class="thumb" src="${esc(u)}" alt="Result screenshot" data-act="view-image" data-src="${esc(u)}" data-cap="${esc((s.match_code || '') + ' · ' + (s.team_name || ''))}">
        <button type="button" class="btn xs dark" data-act="view-image" data-src="${esc(u)}" data-cap="${esc((s.match_code || '') + ' · ' + (s.team_name || ''))}">Open full size</button>
        <div class="kv mt">
          <div><span class="muted small">Uploaded by</span><div>${esc(s.uploaded_by_name || '—')}</div></div>
          <div><span class="muted small">Uploaded</span><div class="small">${fmtDT(s.created_at)}</div></div>
          <div><span class="muted small">Match status</span><div>${badge(s.match_status)}</div></div>
        </div>
        ${s.note ? `<p class="small muted break">Team note: ${esc(s.note)}</p>` : ''}
        ${s.admin_note ? `<p class="small muted break">Admin note: ${esc(s.admin_note)}</p>` : ''}
        <div class="btn-row mt">
          ${s.status === 'pending' ? `<button type="button" class="btn sm ok" data-act="scr-verify" data-id="${s.id}">Verify result</button>
          <button type="button" class="btn sm outline-danger" data-act="scr-reject" data-id="${s.id}">Reject</button>` : ''}
        </div>
      </div>`;
    }).join('');
    setView(`
      <h2 class="h2">Result screenshots</h2>
      <p class="loading-note small muted">Verify uploaded match results before declaring winners or approving prizes.</p>
      <form class="filter-bar mt" data-form="filter" data-view="screenshots">
        <select name="status">${['', 'pending', 'verified', 'rejected'].map((s) => `<option value="${s}"${s === (p.status || '') ? ' selected' : ''}>${s ? esc(SL[s] || s) : 'All statuses'}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Filter</button>
      </form>
      ${list.length ? `<div class="grid mt">${cards}</div>` : `<div class="empty"><span class="big">🖼️</span>No result screenshots for this filter</div>`}
    `);
  }

  /* ------------------------------ PRIZES ------------------------------ */
  function openPrizeModal(preselectTid) {
    const tid = preselectTid || '';
    const fields = `
      <div class="field"><label>Tournament</label><select name="tournament_id" data-role="prize-tournament" required>${tournOptions(tid)}</select></div>
      <div class="field"><label>Winning team (approved teams only)</label><select name="team_id" data-role="prize-team" required>${teamOptions(tid, '')}</select></div>
      <div class="form-grid">
        <div class="field"><label>Position</label><input name="position" type="number" min="1" max="64" value="1" required></div>
        <div class="field"><label>Prize amount (₹)</label><input name="amount" type="number" min="1" max="10000000" required></div>
      </div>
      <div class="field"><label>Note</label><input name="note" maxlength="300" placeholder="Optional note shown to the team"></div>`;
    modalForm({
      title: 'Announce prize',
      note: 'Prizes are sponsor-funded awards tracked separately from registration fees. A prize stays pending until you approve it.',
      fields,
      submit: 'Announce prize',
      form: 'prize-create',
    });
  }

  async function viewPrizes() {
    setView(skeleton());
    const [pres, tres, ares] = await Promise.all([api('/prizes'), api('/tournaments'), api('/registrations?status=approved')]);
    state.tournaments = tres.tournaments || [];
    state.approvedTeams = groupTeams(ares.registrations);
    const prizes = pres.prizes || [];
    const cards = prizes.map((p) => `
      <div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">${money(p.amount)} · Position #${esc(p.position)}</h3>
            <div class="small muted">${esc(p.tournament_title || '')} · ${esc(p.team_name || '')}</div>
          </div>
          ${badge(p.status)}
        </div>
        <div class="kv">
          <div><span class="muted small">Player</span><div>${esc(p.player_name || '—')} <span class="tiny mono muted">${esc(p.user_code || '')}</span></div></div>
          <div><span class="muted small">UPI on file</span><div class="mono small">${esc(p.user_upi || '—')}</div></div>
          <div><span class="muted small">Announced</span><div class="small">${fmtDT(p.created_at)}</div></div>
          <div><span class="muted small">Payment reference</span><div class="mono small">${esc(p.payment_ref || '—')}</div></div>
        </div>
        ${p.note ? `<p class="small muted break">Note: ${esc(p.note)}</p>` : ''}
        <div class="btn-row mt">
          ${p.status === 'pending' ? `<button type="button" class="btn sm ok" data-act="prize-approve" data-id="${p.id}">Approve prize</button>
          <button type="button" class="btn sm outline-danger" data-act="prize-reject" data-id="${p.id}">Reject</button>` : ''}
          ${p.status === 'approved' ? `<button type="button" class="btn sm blue" data-act="prize-pay" data-id="${p.id}">Mark paid directly</button>` : ''}
        </div>
      </div>`).join('');
    setView(`
      <div class="row between">
        <div><h2 class="h2">Winner prizes</h2><p class="loading-note small muted">Announce prizes for approved teams, then approve them. Approved prizes become the player's withdrawal balance.</p></div>
        <button type="button" class="btn" data-act="prize-new">＋ Announce prize</button>
      </div>
      ${prizes.length ? `<div class="stack mt">${cards}</div>` : `<div class="empty"><span class="big">🎁</span>No prizes announced yet</div>`}
    `);
    if (state.params && state.params.tournament) {/* preselect handled by openPrizeModal */}
  }

  /* ------------------------------ WITHDRAWALS ------------------------------ */
  async function viewWithdrawals() {
    setView(skeleton());
    const p = state.params || {};
    const qs = p.status ? ('?status=' + encodeURIComponent(p.status)) : '';
    const { withdrawals } = await api('/withdrawals' + qs);
    const list = withdrawals || [];
    const cards = list.map((w) => {
      const acts = [];
      if (w.status === 'pending') {
        acts.push(`<button type="button" class="btn sm ok" data-act="wd-approve" data-id="${w.id}">Approve</button>`);
        acts.push(`<button type="button" class="btn sm outline-danger" data-act="wd-reject" data-id="${w.id}">Reject</button>`);
      }
      if (w.status === 'approved') {
        acts.push(`<button type="button" class="btn sm blue" data-act="wd-process" data-id="${w.id}">Mark processing</button>`);
        acts.push(`<button type="button" class="btn sm outline-danger" data-act="wd-reject" data-id="${w.id}">Reject</button>`);
      }
      if (w.status === 'processing') {
        acts.push(`<button type="button" class="btn sm ok" data-act="wd-paid" data-id="${w.id}">Mark paid</button>`);
        acts.push(`<button type="button" class="btn sm outline-danger" data-act="wd-reject" data-id="${w.id}">Reject</button>`);
      }
      return `<div class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">${money(w.amount)} · ${esc(w.player_name || w.user_name || '')} <span class="tiny mono muted">${esc(w.user_code || '')}</span></h3>
            <div class="small muted">${esc(w.method || 'UPI')} · ${esc(w.upi_id || '')}</div>
          </div>
          ${badge(w.status)}
        </div>
        <div class="kv">
          <div><span class="muted small">Approved prize balance</span><div>${money(w.approved_prizes)}</div></div>
          <div><span class="muted small">Requested</span><div class="small">${fmtDT(w.created_at)}</div></div>
          <div><span class="muted small">Payment reference</span><div class="mono small">${esc(w.payment_ref || '—')}</div></div>
          <div><span class="muted small">Paid at</span><div class="small">${w.paid_at ? fmtDT(w.paid_at) : '—'}</div></div>
        </div>
        <p class="small muted">Contact: ${esc(w.email || '')} ${w.phone ? '· ' + esc(w.phone) : ''}</p>
        ${w.note ? `<p class="small muted break">Note: ${esc(w.note)}</p>` : ''}
        <div class="btn-row mt">${acts.join('')}</div>
      </div>`;
    }).join('');
    setView(`
      <h2 class="h2">Withdrawals</h2>
      <p class="loading-note small muted">Withdrawals are paid only from verified, approved prize money. Status flow: Pending → Approved → Processing → Paid.</p>
      <form class="filter-bar mt" data-form="filter" data-view="withdrawals">
        <select name="status">${['', 'pending', 'approved', 'processing', 'paid', 'rejected'].map((s) => `<option value="${s}"${s === (p.status || '') ? ' selected' : ''}>${s ? esc(SL[s] || s) : 'All statuses'}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Filter</button>
      </form>
      ${list.length ? `<div class="stack mt">${cards}</div>` : `<div class="empty"><span class="big">🏦</span>No withdrawal requests for this filter</div>`}
    `);
  }

  /* ------------------------------ REFUNDS ------------------------------ */
  async function viewRefunds() {
    setView(skeleton());
    const { refunds } = await api('/refunds');
    const list = refunds || [];
    const rows = list.map((rf) => `<tr>
      <td class="mono">#${esc(rf.id)}</td>
      <td><div>${esc(rf.tournament_title || '')}</div><div class="tiny muted">${esc(rf.team_name || '')}</div></td>
      <td>${esc(rf.player_name || rf.user_name || '—')} <span class="tiny mono muted">${esc(rf.user_code || '')}</span></td>
      <td class="nowrap">${money(rf.amount)}</td>
      <td class="mono tiny">${esc(rf.txn_id || '—')}</td>
      <td>${badge(rf.status)}${rf.note ? `<div class="tiny muted break">${esc(rf.note)}</div>` : ''}</td>
      <td class="mono tiny">${esc(rf.refund_ref || '—')}</td>
      <td class="nowrap small muted">${fmtDT(rf.created_at)}</td>
      <td>${rf.status === 'pending' ? `<button type="button" class="btn xs ok" data-act="refund-process" data-id="${rf.id}">Mark refunded</button>` : `<span class="tiny muted">${rf.processed_at ? fmtDT(rf.processed_at) : '—'}</span>`}</td>
    </tr>`).join('');
    setView(`
      <h2 class="h2">Refunds</h2>
      <p class="loading-note small muted">Refund records are created automatically when a paid team's registration is rejected, or when a tournament is cancelled. Mark them refunded only after sending the money back.</p>
      <div class="mt">${table(['ID', 'Tournament / Team', 'Player', 'Amount', 'Original UTR', 'Status', 'Refund ref', 'Created', 'Action'], rows, 'No refund records')}</div>
    `);
  }

  /* ------------------------------ USERS ------------------------------ */
  async function openUserModal(id) {
    openModal('<div class="card-head"><h3 class="card-title">Loading player…</h3><button type="button" class="btn xs dark" data-act="close-modal">✕</button></div><div class="skel"></div>');
    const d = await api('/users/' + id);
    const u = d.user || {};
    const next = u.status === 'active' ? 'suspended' : 'active';
    const teamHtml = d.team
      ? `<div class="small"><b>${esc(d.team.name)}</b> ${String(d.team.captain_id) === String(u.id) ? '<span class="badge b-amber">Captain</span>' : ''}
          <div class="chip-row mt">${(d.team.members || []).map((m) => `<span class="chip">${esc(m.player_name || m.name || '')} <span class="mono tiny muted">${esc(m.user_code || '')}</span></span>`).join('')}</div></div>`
      : '<p class="small muted">Not in a team.</p>';
    const regRows = (d.registrations || []).map((r) => `<tr><td>${esc(r.tournament_title || '')}</td><td>${esc(r.team_name || '')}</td><td>${badge(r.status)}</td><td class="small muted">${fmtDT(r.created_at)}</td></tr>`).join('');
    const payRows = (d.payments || []).map((p) => `<tr><td>${esc(p.tournament_title || '')}</td><td>${money(p.amount)}</td><td class="mono tiny">${esc(p.txn_id || '')}</td><td>${badge(p.status)}</td><td class="small muted">${fmtDT(p.created_at)}</td></tr>`).join('');
    const prizeRows = (d.prizes || []).map((p) => `<tr><td>${esc(p.tournament_title || '')}</td><td>${esc(p.team_name || '')}</td><td>#${esc(p.position)}</td><td>${money(p.amount)}</td><td>${badge(p.status)}</td><td class="mono tiny">${esc(p.payment_ref || '—')}</td></tr>`).join('');
    const wdRows = (d.withdrawals || []).map((w) => `<tr><td>${money(w.amount)}</td><td>${esc(w.method || 'UPI')}</td><td class="mono tiny">${esc(w.upi_id || '')}</td><td>${badge(w.status)}</td><td class="mono tiny">${esc(w.payment_ref || '—')}</td><td class="small muted">${fmtDT(w.created_at)}</td></tr>`).join('');
    openModal(`
      <div class="card-head"><h3 class="card-title">${esc(u.player_name || u.name || 'Player')} <span class="tiny mono muted">${esc(u.user_id || '')}</span></h3><button type="button" class="btn xs dark" data-act="close-modal">✕</button></div>
      <div class="chip-row mb">${badge(u.status)}${u.player_name ? `<span class="chip">${esc(u.player_name)}</span>` : ''}</div>
      <div class="kv">
        <div><span class="muted small">Full name</span><div>${esc(u.name || '—')}</div></div>
        <div><span class="muted small">Player name</span><div>${esc(u.player_name || '—')}</div></div>
        <div><span class="muted small">Free Fire UID</span><div class="mono">${esc(u.ff_uid || '—')}</div></div>
        <div><span class="muted small">Email</span><div class="break">${esc(u.email || '—')}</div></div>
        <div><span class="muted small">Phone</span><div>${esc(u.phone || '—')}</div></div>
        <div><span class="muted small">UPI ID</span><div class="mono break">${esc(u.upi_id || '—')}</div></div>
        <div><span class="muted small">Joined</span><div class="small">${fmtDT(u.created_at)}</div></div>
        <div><span class="muted small">Last login</span><div class="small">${fmtDT(u.last_login_at)}</div></div>
      </div>
      <div class="section-title mt">Team</div>
      ${teamHtml}
      <div class="section-title mt">Registrations</div>
      ${table(['Tournament', 'Team', 'Status', 'Date'], regRows, 'No registrations')}
      <div class="section-title mt">Payments</div>
      ${table(['Tournament', 'Amount', 'UTR', 'Status', 'Date'], payRows, 'No payments')}
      <div class="section-title mt">Prizes</div>
      ${table(['Tournament', 'Team', 'Pos', 'Amount', 'Status', 'Ref'], prizeRows, 'No prizes')}
      <div class="section-title mt">Withdrawals</div>
      ${table(['Amount', 'Method', 'UPI', 'Status', 'Ref', 'Requested'], wdRows, 'No withdrawals')}
      <div class="btn-row mt">
        <button type="button" class="btn sm ${next === 'suspended' ? 'outline-danger' : 'ok'}" data-act="user-toggle" data-id="${u.id}" data-next="${next}">${next === 'suspended' ? 'Suspend account' : 'Re-activate account'}</button>
        <button type="button" class="btn sm ghost" data-act="close-modal">Close</button>
      </div>`);
  }

  async function viewUsers() {
    setView(skeleton());
    const p = state.params || {};
    const qs = new URLSearchParams();
    if (p.q) qs.set('q', p.q);
    if (p.status) qs.set('status', p.status);
    const { users } = await api('/users' + (qs.toString() ? '?' + qs.toString() : ''));
    const list = users || [];
    const rows = list.map((u) => `<tr>
      <td class="mono tiny">${esc(u.user_id || '')}</td>
      <td><div>${esc(u.player_name || '—')}</div><div class="tiny muted">${esc(u.name || '')}</div></td>
      <td><div class="break">${esc(u.email || '')}</div><div class="tiny muted">${esc(u.phone || '')}</div></td>
      <td class="mono tiny">${esc(u.ff_uid || '—')}</td>
      <td>${badge(u.status)}</td>
      <td class="nowrap small muted">${fmtDT(u.created_at)}</td>
      <td><div class="btn-row">
        <button type="button" class="btn xs dark" data-act="user-view" data-id="${u.id}">View</button>
        <button type="button" class="btn xs ${u.status === 'active' ? 'outline-danger' : 'ok'}" data-act="user-toggle" data-id="${u.id}" data-next="${u.status === 'active' ? 'suspended' : 'active'}">${u.status === 'active' ? 'Suspend' : 'Activate'}</button>
      </div></td>
    </tr>`).join('');
    setView(`
      <h2 class="h2">Users</h2>
      <p class="loading-note small muted">Search players, review their records and suspend or re-activate accounts.</p>
      <form class="filter-bar mt" data-form="filter" data-view="users">
        <input name="q" placeholder="Search name, email, player, FF UID, ID" value="${esc(p.q || '')}" maxlength="80">
        <select name="status">${['', 'active', 'suspended'].map((s) => `<option value="${s}"${s === (p.status || '') ? ' selected' : ''}>${s ? esc(SL[s] || s) : 'All statuses'}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Search</button>
      </form>
      <div class="mt">${table(['User ID', 'Player', 'Contact', 'FF UID', 'Status', 'Joined', 'Actions'], rows, 'No users found')}</div>
    `);
  }

  /* ------------------------------ ANNOUNCEMENTS ------------------------------ */
  function openAnnModal(a) {
    const isEdit = !!a;
    const fields = `
      <div class="field"><label>Title</label><input name="title" required minlength="3" maxlength="100" value="${esc(isEdit ? a.title : '')}"></div>
      <div class="field"><label>Message</label><textarea name="body" rows="3" required minlength="3" maxlength="2000">${esc(isEdit ? a.body : '')}</textarea></div>
      <div class="form-grid">
        <div class="field"><label>Type</label><select name="kind">${[['general', 'General announcement'], ['winner', 'Winner announcement'], ['tournament', 'Tournament update'], ['important', 'Important']].map(([k, l]) => `<option value="${k}"${isEdit && a.kind === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div class="field"><label>Link to tournament (optional)</label><select name="tournament_id"><option value="">None</option>${state.tournaments.map((t) => `<option value="${t.id}"${isEdit && String(a.tournament_id) === String(t.id) ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}</select></div>
      </div>
      <label class="checkbox-row"><input type="checkbox" name="published" ${!isEdit || a.published ? 'checked' : ''}> Publish immediately (visible to all users)</label>`;
    modalForm({
      title: isEdit ? 'Edit announcement' : 'New announcement',
      fields,
      submit: isEdit ? 'Save changes' : 'Post announcement',
      form: isEdit ? 'ann-edit' : 'ann-create',
      id: isEdit ? a.id : '',
    });
  }

  async function viewAnnouncements() {
    setView(skeleton());
    const [ares, tres] = await Promise.all([api('/announcements'), api('/tournaments')]);
    state.tournaments = tres.tournaments || [];
    state.announcements = ares.announcements || [];
    const tname = (id) => { const t = state.tournaments.find((x) => String(x.id) === String(id)); return t ? t.title : ''; };
    const cards = state.announcements.map((a) => `<div class="card">
      <div class="card-head">
        <div><h3 class="card-title">${esc(a.title)}</h3>
          <div class="small muted">${esc(humanize(a.kind))}${a.tournament_id ? ' · ' + esc(tname(a.tournament_id)) : ''} · ${fmtDT(a.created_at)}</div></div>
        ${a.published ? '<span class="badge b-green">Published</span>' : '<span class="badge b-gray">Draft</span>'}
      </div>
      <p class="small break">${esc(a.body)}</p>
      <div class="btn-row mt">
        <button type="button" class="btn xs dark" data-act="ann-edit" data-id="${a.id}">Edit</button>
        <button type="button" class="btn xs ${a.published ? 'ghost' : 'ok'}" data-act="ann-toggle" data-id="${a.id}" data-pub="${a.published ? '1' : '0'}">${a.published ? 'Unpublish' : 'Publish'}</button>
        <button type="button" class="btn xs outline-danger" data-act="ann-delete" data-id="${a.id}">Delete</button>
      </div>
    </div>`).join('');
    setView(`
      <div class="row between">
        <div><h2 class="h2">Announcements</h2><p class="loading-note small muted">Winner announcements and news shown to players.</p></div>
        <button type="button" class="btn" data-act="ann-new">＋ New announcement</button>
      </div>
      ${state.announcements.length ? `<div class="stack mt">${cards}</div>` : `<div class="empty"><span class="big">📣</span>No announcements yet</div>`}
    `);
  }

  /* ------------------------------ SUPPORT ------------------------------ */
  async function viewSupport() {
    setView(skeleton());
    const p = state.params || {};
    const qs = p.status ? ('?status=' + encodeURIComponent(p.status)) : '';
    const { tickets } = await api('/support/tickets' + qs);
    const list = tickets || [];
    const cards = list.map((t) => {
      const replies = (t.replies || []).map((r) => `<div class="msg">
        <div class="tiny muted">${r.sender === 'admin' ? 'Owner' : 'Player'} · ${fmtDT(r.created_at)}</div>
        <div class="break small">${esc(r.body)}</div>
      </div>`).join('');
      const open = t.status !== 'closed';
      return `<div class="card">
        <div class="card-head">
          <div><h3 class="card-title">#${esc(t.id)} · ${esc(t.subject)}</h3>
            <div class="small muted">${esc(t.player_name || t.user_name || '')} <span class="mono tiny">${esc(t.user_code || '')}</span>${t.category ? ' · ' + esc(t.category) : ''} · ${fmtDT(t.created_at)}</div></div>
          ${badge(t.status)}
        </div>
        <p class="small break"><b class="muted">Player:</b> ${esc(t.message || '')}</p>
        ${replies ? `<div class="stack mt">${replies}</div>` : ''}
        ${open ? `<form class="mt" data-form="ticket-reply" data-id="${t.id}">
          <div class="field"><label>Reply to player</label><textarea name="message" rows="2" required minlength="2" maxlength="2000"></textarea></div>
          <label class="checkbox-row"><input type="checkbox" name="close"> Close ticket after replying</label>
          <div class="btn-row mt"><button class="btn sm" type="submit">Send reply</button>
          <button type="button" class="btn sm dark" data-act="ticket-close" data-id="${t.id}">Close without reply</button></div>
        </form>` : '<p class="small muted mt">This ticket is closed.</p>'}
      </div>`;
    }).join('');
    setView(`
      <h2 class="h2">Customer support</h2>
      <p class="loading-note small muted">Reply to player tickets. Replies are delivered to the player's notifications.</p>
      <form class="filter-bar mt" data-form="filter" data-view="support">
        <select name="status">${['', 'open', 'answered', 'closed'].map((s) => `<option value="${s}"${s === (p.status || '') ? ' selected' : ''}>${s ? esc(SL[s] || s) : 'All statuses'}</option>`).join('')}</select>
        <button class="btn sm" type="submit">Filter</button>
      </form>
      ${list.length ? `<div class="stack mt">${cards}</div>` : `<div class="empty"><span class="big">🎧</span>No support tickets for this filter</div>`}
    `);
  }

  /* ------------------------------ REPORTS ------------------------------ */
  function formatReportCell(key, val) {
    if (val === null || val === undefined || val === '') return '—';
    if (typeof val === 'number' || /^\d+(\.\d+)?$/.test(String(val))) {
      return isMoneyKey(key) ? money(val) : esc(String(val));
    }
    return esc(String(val));
  }

  async function viewReports() {
    setView(skeleton());
    const data = await api('/reports/financial');
    const totals = data.totals || {};
    const tours = data.tournaments || [];
    const totalKeys = Object.keys(totals).filter((k) => typeof totals[k] === 'number' || /^\d+(\.\d+)?$/.test(String(totals[k])));
    const statHtml = totalKeys.map((k) => `<div class="stat"><div class="v">${esc(isMoneyKey(k) ? money(totals[k]) : String(totals[k]))}</div><div class="k">${esc(humanize(k))}</div></div>`).join('');
    const preferred = ['title', 'status', 'entry_fee', 'sponsor_name', 'sponsor_amount', 'prize_pool', 'verified_collection', 'pending_collection', 'rejected_collection', 'verified_payments', 'pending_payments', 'approved_teams', 'pending_teams', 'cancelled_registrations', 'prizes_approved', 'prizes_paid', 'prizes_pending', 'refunds_pending', 'refunds_processed'];
    const first = tours[0] || {};
    const cols = preferred.filter((k) => Object.prototype.hasOwnProperty.call(first, k));
    for (const k of Object.keys(first)) if (k !== 'id' && !cols.includes(k)) cols.push(k);
    const tRows = tours.map((t) => `<tr>${cols.map((k) => `<td class="${k === 'title' ? '' : 'nowrap'}${k === 'status' ? '' : ''}">${k === 'status' ? badge(t.status) : formatReportCell(k, t[k])}</td>`).join('')}</tr>`).join('');
    const headHtml = cols.map((k) => `<th>${esc(humanize(k))}</th>`).join('');
    setView(`
      <h2 class="h2">Financial reports</h2>
      <p class="loading-note small muted">Registration fees, sponsor funds, prize payouts and refunds are tracked separately. No wagering or pooled losing-team stakes are implemented.</p>
      <div class="section-title mt">Totals</div>
      ${totalKeys.length ? `<div class="stat-grid mt">${statHtml}</div>` : '<p class="muted small">No financial data yet.</p>'}
      <div class="section-title mt">Download CSV</div>
      <div class="btn-row">
        <a class="btn sm" href="/api/admin/reports/export?type=summary">Summary</a>
        <a class="btn sm dark" href="/api/admin/reports/export?type=tournaments">Tournaments</a>
        <a class="btn sm dark" href="/api/admin/reports/export?type=payments">Payments</a>
        <a class="btn sm dark" href="/api/admin/reports/export?type=prizes">Prizes</a>
        <a class="btn sm dark" href="/api/admin/reports/export?type=withdrawals">Withdrawals</a>
        <a class="btn sm dark" href="/api/admin/reports/export?type=refunds">Refunds</a>
      </div>
      <div class="section-title mt">Tournament-wise report</div>
      ${tRows ? `<div class="table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${tRows}</tbody></table></div>` : '<div class="empty"><span class="big">📄</span>No tournaments yet</div>'}
    `);
  }

  /* ------------------------------ LOGS ------------------------------ */
  async function viewLogs() {
    setView(skeleton());
    const { logs } = await api('/logs?limit=200');
    const list = logs || [];
    const rows = list.map((l) => `<tr>
      <td class="nowrap small muted">${fmtDT(l.created_at)}</td>
      <td>${esc(l.admin || '—')}</td>
      <td class="mono tiny">${esc(l.action || '')}</td>
      <td class="small break">${esc(l.details || '')}</td>
      <td class="mono tiny muted">${esc(l.ip || '')}</td>
    </tr>`).join('');
    setView(`
      <h2 class="h2">Admin activity logs</h2>
      <p class="loading-note small muted">Every sensitive admin action is recorded automatically.</p>
      <div class="mt">${table(['Time', 'Admin', 'Action', 'Details', 'IP'], rows, 'No admin activity yet')}</div>
    `);
  }

  /* ------------------------------ SETTINGS ------------------------------ */
  async function viewSettings() {
    setView(skeleton());
    const res = await api('/settings');
    const s = res.settings || {};
    setView(`
      <h2 class="h2">Settings</h2>
      <p class="loading-note small muted">Payment instructions, UPI details, support contacts and payout minimum.</p>
      <div class="grid-2 mt">
        <div class="card">
          <div class="card-head"><h3 class="card-title">Brand &amp; payment settings</h3></div>
          <form data-form="settings">
            <div class="form-grid">
              <div class="field"><label>Brand name</label><input name="brand_name" required minlength="2" maxlength="40" value="${esc(s.brand_name || 'rixuu army')}"></div>
              <div class="field"><label>Tagline</label><input name="brand_tagline" maxlength="80" value="${esc(s.brand_tagline || '')}"></div>
              <div class="field"><label>UPI ID</label><input name="upi_id" maxlength="80" value="${esc(s.upi_id || '')}" placeholder="e.g. rixuu@upi"></div>
              <div class="field"><label>UPI account name</label><input name="upi_name" maxlength="80" value="${esc(s.upi_name || '')}"></div>
              <div class="field"><label>Supported payment methods</label><input name="payment_methods" required minlength="2" maxlength="120" value="${esc(s.payment_methods || 'UPI')}"></div>
              <div class="field"><label>Minimum withdrawal (₹)</label><input name="min_withdrawal" type="number" min="0" max="100000" value="${esc(s.min_withdrawal || 100)}"></div>
              <div class="field"><label>Support email</label><input name="support_email" type="email" maxlength="120" value="${esc(s.support_email || '')}"></div>
              <div class="field"><label>Support phone</label><input name="support_phone" maxlength="30" value="${esc(s.support_phone || '')}"></div>
              <div class="field"><label>Support hours</label><input name="support_hours" maxlength="80" value="${esc(s.support_hours || '')}"></div>
            </div>
            <div class="field"><label>Payment instructions (shown to players before paying)</label><textarea name="payment_instructions" rows="4" maxlength="2000">${esc(s.payment_instructions || '')}</textarea></div>
            <button class="btn" type="submit">Save settings</button>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><h3 class="card-title">Change owner password</h3></div>
          <form data-form="password">
            <div class="field"><label>Current password</label><input name="current_password" type="password" autocomplete="current-password" required maxlength="100"></div>
            <div class="field"><label>New password</label><input name="new_password" type="password" autocomplete="new-password" required minlength="8" maxlength="100"></div>
            <div class="field"><label>Confirm new password</label><input name="confirm" type="password" autocomplete="new-password" required minlength="8" maxlength="100"></div>
            <button class="btn" type="submit">Update password</button>
          </form>
          <p class="small muted mt">Admin username: <span class="mono">${esc((state.admin || {}).username || '')}</span></p>
        </div>
      </div>
    `);
  }

  const VIEWS = {
    dashboard: viewDashboard, tournaments: viewTournaments, registrations: viewRegistrations, payments: viewPayments,
    matches: viewMatches, screenshots: viewScreenshots, prizes: viewPrizes, withdrawals: viewWithdrawals,
    refunds: viewRefunds, users: viewUsers, announcements: viewAnnouncements, support: viewSupport,
    reports: viewReports, logs: viewLogs, settings: viewSettings,
  };

  /* ------------------------------ click actions ------------------------------ */
  function findTournament(id) { return state.tournaments.find((t) => String(t.id) === String(id)); }
  function findMatch(id) { return state.matches.find((m) => String(m.id) === String(id)); }
  function findAnnouncement(id) { return state.announcements.find((a) => String(a.id) === String(id)); }

  async function handleAction(act, el) {
    const id = el.dataset.id || '';
    switch (act) {
      case 'close-modal': closeModal(); break;
      case 'logout': {
        try { await api('/logout', { method: 'POST' }); } catch (e) { /* session may already be gone */ }
        state.admin = null;
        renderAuth();
        toast('Logged out');
        break;
      }
      case 'copy': {
        const text = el.dataset.text || '';
        if (text) await copyText(text);
        break;
      }
      case 'view-image': openImage(el.dataset.src || '', el.dataset.cap || ''); break;

      /* tournaments */
      case 'tournament-new': openTournamentModal(null); break;
      case 'tournament-edit': { const t = findTournament(id); if (t) openTournamentModal(t); break; }
      case 'tournament-cancel':
        modalForm({ title: 'Cancel tournament', note: 'Cancelling stops the tournament and creates pending refund records for every verified payment. This cannot be undone.', submit: 'Cancel tournament', danger: true, form: 'tournament-cancel', id });
        break;
      case 'tournament-delete':
        modalForm({ title: 'Delete tournament', note: 'This permanently removes the tournament with its registrations and matches. Use Cancel instead if payments need refunds.', submit: 'Delete permanently', danger: true, form: 'tournament-delete', id });
        break;
      case 'tournament-auto': {
        const fields = `<div class="field"><label>Round name</label><input name="round" required minlength="2" maxlength="40" value="Round 1"></div>`;
        modalForm({ title: 'Auto-schedule matches', note: 'Pairs approved teams automatically into two-team matches with fresh Match IDs and the tournament start time.', fields, submit: 'Generate schedule', form: 'tournament-auto', id });
        break;
      }

      /* registrations */
      case 'reg-approve': modalForm({ title: 'Approve registration', note: 'Payment must already be verified for paid tournaments.', fields: noteField(), submit: 'Approve', form: 'reg-approve', id }); break;
      case 'reg-reject': modalForm({ title: 'Reject registration', fields: reasonField('Reason'), submit: 'Reject registration', danger: true, form: 'reg-reject', id }); break;

      /* payments */
      case 'pay-verify': modalForm({ title: 'Verify payment', note: 'This marks the payment verified and confirms the team\'s registration.', fields: noteField(), submit: 'Verify payment', form: 'pay-verify', id }); break;
      case 'pay-reject': modalForm({ title: 'Reject payment', fields: reasonField('Reason'), submit: 'Reject payment', danger: true, form: 'pay-reject', id }); break;

      /* matches */
      case 'match-new': openMatchModal(null); break;
      case 'match-edit': { const m = findMatch(id); if (m) openMatchModal(m); break; }
      case 'match-winner': { const m = findMatch(id); if (m) openWinnerModal(m); break; }
      case 'match-status': {
        const next = el.dataset.next || '';
        modalForm({
          title: next === 'live' ? 'Set match live' : 'Cancel match',
          note: next === 'live' ? 'The match becomes live and players can see it in their schedule.' : 'The cancelled match stops accepting results.',
          submit: next === 'live' ? 'Set live' : 'Cancel match',
          danger: next !== 'live',
          form: 'match-status',
          id,
          extra: `data-next="${esc(next)}"`,
        });
        break;
      }
      case 'match-auto': {
        const fields = `
          <div class="field"><label>Tournament</label><select name="tournament_id" required>${tournOptions(state.params.tournament_id || '')}</select></div>
          <div class="field"><label>Round name</label><input name="round" required minlength="2" maxlength="40" value="Round 1"></div>`;
        modalForm({ title: 'Auto-schedule matches', note: 'Pairs approved teams automatically into two-team matches.', fields, submit: 'Generate schedule', form: 'match-auto' });
        break;
      }

      /* screenshots */
      case 'scr-verify': modalForm({ title: 'Verify result screenshot', note: 'The team is notified that their result proof was accepted.', fields: noteField(), submit: 'Verify result', form: 'scr-verify', id }); break;
      case 'scr-reject': modalForm({ title: 'Reject result screenshot', fields: reasonField('Reason'), submit: 'Reject result', danger: true, form: 'scr-reject', id }); break;

      /* prizes */
      case 'prize-new': openPrizeModal(el.dataset.tournament || ''); break;
      case 'prize-approve': modalForm({ title: 'Approve prize', note: 'Approving adds this amount to the player\'s withdrawal balance.', fields: noteField(), submit: 'Approve prize', form: 'prize-approve', id }); break;
      case 'prize-reject': modalForm({ title: 'Reject prize', fields: reasonField('Reason'), submit: 'Reject prize', danger: true, form: 'prize-reject', id }); break;
      case 'prize-pay':
        modalForm({ title: 'Mark prize paid directly', note: 'Only use after you have actually transferred the money to the player.', fields: `<div class="field"><label>Payment reference</label><input name="payment_ref" required minlength="3" maxlength="80" placeholder="UPI transaction / reference number"></div>`, submit: 'Mark paid', form: 'prize-pay', id });
        break;

      /* withdrawals */
      case 'wd-approve': modalForm({ title: 'Approve withdrawal', note: 'The player\'s approved prize balance is verified again at approval time.', fields: noteField(), submit: 'Approve withdrawal', form: 'wd-status', id, extra: 'data-next="approved"' }); break;
      case 'wd-process': modalForm({ title: 'Mark withdrawal processing', fields: noteField(), submit: 'Mark processing', form: 'wd-status', id, extra: 'data-next="processing"' }); break;
      case 'wd-paid':
        modalForm({ title: 'Mark withdrawal as paid', note: 'Send the money to the player\'s UPI ID and enter the payment reference number.', fields: `<div class="field"><label>Payment reference (required)</label><input name="payment_ref" required minlength="3" maxlength="80" placeholder="UPI transaction reference"></div>${noteField()}`, submit: 'Mark paid', form: 'wd-status', id, extra: 'data-next="paid"' });
        break;
      case 'wd-reject': modalForm({ title: 'Reject withdrawal', fields: reasonField('Reason'), submit: 'Reject withdrawal', danger: true, form: 'wd-status', id, extra: 'data-next="rejected"' }); break;

      /* refunds */
      case 'refund-process':
        modalForm({ title: 'Mark refund completed', note: 'Only mark this after the money was actually returned to the player.', fields: `<div class="field"><label>Refund reference (required)</label><input name="refund_ref" required minlength="3" maxlength="80" placeholder="UPI / bank refund reference"></div>${noteField()}`, submit: 'Mark refunded', form: 'refund-process', id });
        break;

      /* users */
      case 'user-view': await openUserModal(id); break;
      case 'user-toggle': {
        const next = el.dataset.next || '';
        modalForm({
          title: next === 'suspended' ? 'Suspend user account' : 'Re-activate user account',
          note: next === 'suspended' ? 'The player will be logged out and cannot log in until re-activated.' : 'The player will be able to log in again.',
          submit: next === 'suspended' ? 'Suspend account' : 'Activate account',
          danger: next === 'suspended',
          form: 'user-status',
          id,
          extra: `data-next="${esc(next)}"`,
        });
        break;
      }

      /* announcements */
      case 'ann-new': openAnnModal(null); break;
      case 'ann-edit': { const a = findAnnouncement(id); if (a) openAnnModal(a); break; }
      case 'ann-toggle': {
        const cur = el.dataset.pub === '1';
        await api('/announcements/' + id, { method: 'PATCH', body: { published: !cur } });
        toast(!cur ? 'Announcement published' : 'Announcement unpublished');
        await refresh();
        break;
      }
      case 'ann-delete':
        modalForm({ title: 'Delete announcement', note: 'The announcement will be removed for all players.', submit: 'Delete announcement', danger: true, form: 'ann-delete', id });
        break;

      /* support */
      case 'ticket-close':
        modalForm({ title: 'Close support ticket', note: 'The player will see the ticket as closed.', submit: 'Close ticket', form: 'ticket-close', id });
        break;

      default: break;
    }
  }

  /* ------------------------------ form submits ------------------------------ */
  function buildTournamentBody(v) {
    const body = {
      title: v.title,
      description: v.description || '',
      team_size: num(v.team_size),
      entry_fee: num(v.entry_fee),
      prize_pool: num(v.prize_pool),
      first_prize: num(v.first_prize),
      prize_details: v.prize_details || '',
      sponsor_name: v.sponsor_name || '',
      sponsor_amount: num(v.sponsor_amount),
      scheduled_at: toIso(v.scheduled_at),
      registration_deadline: v.registration_deadline ? toIso(v.registration_deadline) : '',
      max_teams: num(v.max_teams),
      rules: v.rules || '',
    };
    if (!body.scheduled_at) throw new Error('Choose the tournament date and time');
    return body;
  }

  async function onSubmit(ev) {
    const form = ev.target.closest('form[data-form]');
    if (!form) return;
    ev.preventDefault();
    const f = form.dataset.form;
    const id = form.dataset.id || '';
    const v = formValues(form);
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    let done = false;
    try {
      switch (f) {
        case 'login': {
          const r = await api('/login', { method: 'POST', body: { username: v.username, password: v.password } });
          state.admin = r.admin || { username: v.username };
          state.needsSetup = false;
          renderShell();
          await renderRoute();
          toast('Welcome back, ' + (state.admin.username || 'owner'));
          break;
        }
        case 'setup': {
          if (v.password !== v.confirm) throw new Error('Passwords do not match');
          const r = await api('/setup', { method: 'POST', body: { username: v.username, password: v.password } });
          state.admin = r.admin || { username: v.username };
          state.needsSetup = false;
          renderShell();
          await renderRoute();
          toast('Owner account created');
          break;
        }

        case 'filter': {
          const view = form.dataset.view;
          const qs = Object.entries(v).filter(([, val]) => val !== '' && val !== false && val !== undefined).map(([k, val]) => encodeURIComponent(k) + '=' + encodeURIComponent(val)).join('&');
          go(view + (qs ? '?' + qs : ''));
          break;
        }

        case 'tournament-create': {
          await api('/tournaments', { method: 'POST', body: buildTournamentBody(v) });
          toast('Tournament created'); closeModal(); await refresh(); break;
        }
        case 'tournament-edit': {
          const body = buildTournamentBody(v); body.status = v.status;
          await api('/tournaments/' + id, { method: 'PATCH', body });
          toast('Tournament updated'); closeModal(); await refresh(); break;
        }
        case 'tournament-cancel': {
          await api('/tournaments/' + id, { method: 'PATCH', body: { status: 'cancelled' } });
          toast('Tournament cancelled — refunds recorded'); closeModal(); await refresh(); break;
        }
        case 'tournament-delete': {
          await api('/tournaments/' + id, { method: 'DELETE' });
          toast('Tournament deleted'); closeModal(); await refresh(); break;
        }
        case 'tournament-auto': {
          const r = await api('/tournaments/' + id + '/auto-schedule', { method: 'POST', body: { round: v.round } });
          const n = r.created != null ? r.created : null;
          toast(n != null ? `Scheduled ${n} match${n === 1 ? '' : 'es'}` : 'Schedule generated');
          closeModal(); await refresh(); break;
        }

        case 'reg-approve': {
          await api('/registrations/' + id + '/approve', { method: 'POST', body: { note: v.note || '' } });
          toast('Registration approved'); closeModal(); await refresh(); break;
        }
        case 'reg-reject': {
          await api('/registrations/' + id + '/reject', { method: 'POST', body: { note: v.note } });
          toast('Registration rejected'); closeModal(); await refresh(); break;
        }

        case 'pay-verify': {
          await api('/payments/' + id + '/verify', { method: 'POST', body: { note: v.note || '' } });
          toast('Payment verified — registration confirmed'); closeModal(); await refresh(); break;
        }
        case 'pay-reject': {
          await api('/payments/' + id + '/reject', { method: 'POST', body: { note: v.note } });
          toast('Payment rejected'); closeModal(); await refresh(); break;
        }

        case 'match-create': {
          const body = {
            tournament_id: num(v.tournament_id), team_a_id: num(v.team_a_id), team_b_id: num(v.team_b_id),
            round: v.round, scheduled_at: toIso(v.scheduled_at), room_id: v.room_id || '', room_password: v.room_password || '',
          };
          if (!body.tournament_id) throw new Error('Select a tournament');
          if (!body.team_a_id || !body.team_b_id) throw new Error('Select both teams');
          if (body.team_a_id === body.team_b_id) throw new Error('Team A and Team B must be different');
          if (!body.scheduled_at) throw new Error('Choose the match date and time');
          await api('/matches', { method: 'POST', body });
          toast('Match created with a unique Match ID'); closeModal(); await refresh(); break;
        }
        case 'match-edit': {
          const body = {
            team_a_id: num(v.team_a_id), team_b_id: num(v.team_b_id), round: v.round,
            scheduled_at: toIso(v.scheduled_at), room_id: v.room_id || '', room_password: v.room_password || '', status: v.status,
          };
          if (body.team_a_id === body.team_b_id) throw new Error('Team A and Team B must be different');
          if (!body.scheduled_at) throw new Error('Choose the match date and time');
          await api('/matches/' + id, { method: 'PATCH', body });
          toast('Match updated'); closeModal(); await refresh(); break;
        }
        case 'match-status': {
          const next = form.dataset.next || '';
          await api('/matches/' + id, { method: 'PATCH', body: { status: next } });
          toast(next === 'live' ? 'Match is now live' : 'Match cancelled'); closeModal(); await refresh(); break;
        }
        case 'match-winner': {
          const wid = num(v.winner_team_id);
          if (!wid) throw new Error('Select the winning team');
          await api('/matches/' + id + '/declare-winner', { method: 'POST', body: { winner_team_id: wid, result_note: v.result_note || '' } });
          toast('Winner declared'); closeModal(); await refresh(); break;
        }
        case 'match-auto': {
          const tid = num(v.tournament_id);
          if (!tid) throw new Error('Select a tournament');
          const r = await api('/tournaments/' + tid + '/auto-schedule', { method: 'POST', body: { round: v.round } });
          const n = r.created != null ? r.created : null;
          toast(n != null ? `Scheduled ${n} match${n === 1 ? '' : 'es'}` : 'Schedule generated'); closeModal(); await refresh(); break;
        }

        case 'scr-verify': {
          await api('/screenshots/' + id + '/review', { method: 'POST', body: { approve: true, note: v.note || '' } });
          toast('Result screenshot verified'); closeModal(); await refresh(); break;
        }
        case 'scr-reject': {
          await api('/screenshots/' + id + '/review', { method: 'POST', body: { approve: false, note: v.note } });
          toast('Result screenshot rejected'); closeModal(); await refresh(); break;
        }

        case 'prize-create': {
          const tid = num(v.tournament_id);
          if (!tid) throw new Error('Select a tournament');
          if (!v.team_id) throw new Error('Select the winning team');
          await api('/tournaments/' + tid + '/prizes', { method: 'POST', body: { team_id: num(v.team_id), position: num(v.position || 1), amount: num(v.amount), note: v.note || '' } });
          toast('Prize announced (pending approval)'); closeModal(); await refresh(); break;
        }
        case 'prize-approve': {
          await api('/prizes/' + id + '/approve', { method: 'POST', body: { note: v.note || '' } });
          toast('Prize approved'); closeModal(); await refresh(); break;
        }
        case 'prize-reject': {
          await api('/prizes/' + id + '/reject', { method: 'POST', body: { note: v.note } });
          toast('Prize rejected'); closeModal(); await refresh(); break;
        }
        case 'prize-pay': {
          await api('/prizes/' + id + '/pay', { method: 'POST', body: { payment_ref: v.payment_ref } });
          toast('Prize marked paid'); closeModal(); await refresh(); break;
        }

        case 'wd-status': {
          const next = form.dataset.next || '';
          const body = { status: next };
          if (v.payment_ref) body.payment_ref = v.payment_ref;
          if (v.note) body.note = v.note;
          await api('/withdrawals/' + id + '/status', { method: 'POST', body });
          toast('Withdrawal ' + next); closeModal(); await refresh(); break;
        }

        case 'refund-process': {
          await api('/refunds/' + id + '/process', { method: 'POST', body: { refund_ref: v.refund_ref, note: v.note || '' } });
          toast('Refund marked completed'); closeModal(); await refresh(); break;
        }

        case 'user-status': {
          const next = form.dataset.next || '';
          await api('/users/' + id + '/status', { method: 'PATCH', body: { status: next } });
          toast(next === 'suspended' ? 'User suspended' : 'User re-activated');
          closeModal(); await refresh(); break;
        }

        case 'ann-create': {
          const body = { title: v.title, body: v.body, kind: v.kind || 'general', published: !!v.published };
          if (v.tournament_id) body.tournament_id = num(v.tournament_id);
          await api('/announcements', { method: 'POST', body });
          toast('Announcement posted'); closeModal(); await refresh(); break;
        }
        case 'ann-edit': {
          const body = { title: v.title, body: v.body, kind: v.kind || 'general', published: !!v.published };
          await api('/announcements/' + id, { method: 'PATCH', body });
          toast('Announcement updated'); closeModal(); await refresh(); break;
        }
        case 'ann-delete': {
          await api('/announcements/' + id, { method: 'DELETE' });
          toast('Announcement deleted'); closeModal(); await refresh(); break;
        }

        case 'ticket-reply': {
          await api('/support/tickets/' + id + '/reply', { method: 'POST', body: { message: v.message, close: !!v.close } });
          toast('Reply sent'); closeModal(); await refresh(); break;
        }
        case 'ticket-close': {
          await api('/support/tickets/' + id + '/close', { method: 'POST' });
          toast('Ticket closed'); closeModal(); await refresh(); break;
        }

        case 'settings': {
          await api('/settings', {
            method: 'PUT',
            body: {
              brand_name: v.brand_name, brand_tagline: v.brand_tagline || '', upi_id: v.upi_id || '', upi_name: v.upi_name || '',
              payment_methods: v.payment_methods || 'UPI', payment_instructions: v.payment_instructions || '',
              support_email: v.support_email || '', support_phone: v.support_phone || '', support_hours: v.support_hours || '',
              min_withdrawal: num(v.min_withdrawal),
            },
          });
          toast('Settings saved'); await refresh(); break;
        }
        case 'password': {
          if (v.new_password !== v.confirm) throw new Error('New passwords do not match');
          await api('/password', { method: 'POST', body: { current_password: v.current_password, new_password: v.new_password } });
          toast('Password updated'); await refresh(); break;
        }

        default: break;
      }
      done = true;
    } catch (e) {
      handleErr(e);
      if (btn) btn.disabled = false;
    }
    if (!done && btn) btn.disabled = false;
  }

  /* ------------------------------ global listeners ------------------------------ */
  document.addEventListener('click', (ev) => {
    const navEl = ev.target.closest('[data-nav]');
    if (navEl) { go(navEl.dataset.nav); return; }
    const goEl = ev.target.closest('[data-go]');
    if (goEl) { go(goEl.dataset.go); return; }
    const actEl = ev.target.closest('[data-act]');
    if (!actEl) {
      if (ev.target.classList && ev.target.classList.contains('modal-backdrop')) closeModal();
      return;
    }
    handleAction(actEl.dataset.act, actEl).catch(handleErr);
  });

  document.addEventListener('submit', (ev) => { onSubmit(ev); });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!el || !el.matches) return;
    if (el.matches('[data-role="match-tournament"]')) {
      const modal = el.closest('.modal');
      if (!modal) return;
      const tid = el.value;
      const a = modal.querySelector('[data-role="team-a"]');
      const b = modal.querySelector('[data-role="team-b"]');
      if (a) a.innerHTML = teamOptions(tid, '');
      if (b) b.innerHTML = teamOptions(tid, '');
      const dt = modal.querySelector('input[name="scheduled_at"]');
      if (dt && !dt.value) dt.value = defaultMatchDT(tid);
    }
    if (el.matches('[data-role="prize-tournament"]')) {
      const modal = el.closest('.modal');
      if (!modal) return;
      const team = modal.querySelector('[data-role="prize-team"]');
      if (team) team.innerHTML = teamOptions(el.value, '');
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeModal();
  });

  window.addEventListener('hashchange', () => { renderRoute(); });

  /* ------------------------------ boot ------------------------------ */
  async function boot() {
    try {
      const s = await api('/setup-status');
      state.needsSetup = !!s.needs_setup;
    } catch (e) { state.needsSetup = false; }
    if (!state.needsSetup) {
      try {
        const me = await api('/me');
        state.admin = me.admin || null;
      } catch (e) { state.admin = null; }
    }
    if (state.admin) {
      renderShell();
      await renderRoute();
    } else {
      renderAuth();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
