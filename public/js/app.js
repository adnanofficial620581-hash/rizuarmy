'use strict';
/* ==========================================================================
   rixuu army — User Panel (mobile-first SPA)
   All rendering through text-escaped templates; every action is validated by
   the server API (no client-trusted status changes).
   ========================================================================== */
(() => {
  /* ------------------------------- helpers ------------------------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtMoney = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

  function fmtDT(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true });
  }
  function fmtFull(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
  }
  const uploadUrl = (file) => '/api/uploads/' + encodeURIComponent(file);

  const LABELS = {
    open: 'Open', closed: 'Closed', live: 'Live', completed: 'Completed', cancelled: 'Cancelled', upcoming: 'Upcoming',
    pending_payment: 'Payment pending', under_review: 'Under review', pending_approval: 'Pending approval',
    approved: 'Approved', rejected: 'Rejected', pending: 'Pending', verified: 'Verified', processing: 'Processing',
    paid: 'Paid', failed: 'Failed', processed: 'Processed', refunded: 'Refunded', active: 'Active', suspended: 'Suspended',
  };
  const COLORS = {
    approved: 'b-green', verified: 'b-green', completed: 'b-green', paid: 'b-green', processed: 'b-green', active: 'b-green', refunded: 'b-green',
    rejected: 'b-red', cancelled: 'b-red', failed: 'b-red', suspended: 'b-red',
    pending: 'b-amber', pending_payment: 'b-amber', under_review: 'b-amber', pending_approval: 'b-amber',
    processing: 'b-blue', upcoming: 'b-blue', open: 'b-blue', live: 'b-purple', closed: 'b-gray',
  };
  const KIND_NAMES = {
    general: 'Announcement', winner: 'Winner', tournament: 'Tournament', match: 'Match', payment: 'Payment', alert: 'Important', prize: 'Prize',
  };
  const kindLabel = (k) => KIND_NAMES[k] || (k ? String(k).charAt(0).toUpperCase() + String(k).slice(1) : 'Announcement');
  const badge = (s) => `<span class="badge ${COLORS[s] || 'b-gray'}">${esc(LABELS[s] || s || '—')}</span>`;
  const skeleton = () => '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  const empty = (icon, msg) => `<div class="empty"><span class="big">${icon}</span>${esc(msg)}</div>`;

  async function api(path, { method = 'GET', body, form } = {}) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (form) init.body = form;
    else if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch('/api' + path, init); }
    catch (e) { throw new Error('Network error — please check your connection and try again.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { /* non-JSON */ }
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || ('Request failed (' + res.status + ')');
      const err = new Error(msg);
      err.status = res.status;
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
    toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to clipboard');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('Copied to clipboard'); } catch (e2) { toast('Copy failed — select and copy manually', true); }
      ta.remove();
    }
  }

  function openImage(src, caption) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal">
      <img src="${esc(src)}" alt="Uploaded screenshot">
      <div class="cap"><span class="grow break">${esc(caption || '')}</span><button class="btn sm ghost" type="button" data-action="close-modal">Close</button></div>
    </div></div>`;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    const root = $('#modal-root');
    if (root) root.innerHTML = '';
    document.body.style.overflow = '';
  }

  function values(form) {
    const out = {};
    new FormData(form).forEach((v, k) => { out[k] = typeof v === 'string' ? v.trim() : v; });
    return out;
  }

  /* ------------------------------- state ------------------------------- */
  const TABS = [
    { id: 'home', label: 'Home', icon: '🏠' },
    { id: 'tournaments', label: 'Tournaments', icon: '🏆' },
    { id: 'team', label: 'My Team', icon: '👥' },
    { id: 'matches', label: 'Matches', icon: '🎯' },
    { id: 'wallet', label: 'Wallet', icon: '💰' },
    { id: 'payments', label: 'Payments', icon: '🧾' },
    { id: 'news', label: 'News & Winners', icon: '📣' },
    { id: 'support', label: 'Support', icon: '🎧' },
    { id: 'profile', label: 'Profile', icon: '⚙️' },
    { id: 'notifications', label: 'Alerts', icon: '🔔' },
  ];

  const state = {
    user: null,
    settings: {},
    unread: 0,
    tab: 'home',
    detail: null,
    authMode: 'login',
  };

  function brand() { return state.settings.brand_name || 'rixuu army'; }
  function tagline() { return state.settings.brand_tagline || 'Free Fire 4v4 Esports Arena'; }

  /* ---------------------------- landing / auth ---------------------------- */
  function renderAuth(root) {
    const s = state.settings || {};
    root.innerHTML = `
    <header class="topbar">
      <span class="brand">
        <img src="/logo.svg" alt="${esc(brand())} logo">
        <span class="brand-text"><span class="brand-name">${esc(brand())}</span><span class="brand-sub">${esc(tagline())}</span></span>
      </span>
      <a class="btn sm ghost" href="/admin">Owner Panel</a>
    </header>
    <div class="landing">
      <div class="wrap">
        <div class="hero-grid">
          <section class="hero">
            <div class="row between wrap-row"><span class="kicker">🔥 Free Fire 4v4 Esports</span><img class="hero-logo" src="/logo.svg" alt=""></div>
            <h1 class="display mt">${esc(brand())}</h1>
            <p class="lead mt muted">${esc(tagline())} — build a 4-player squad, enter 4v4 tournaments, receive verified Match IDs and room credentials, and withdraw your approved prizes.</p>
            <div class="hero-cta">
              <button class="btn" type="button" data-action="auth-focus" data-mode="register">Create free account</button>
              <button class="btn ghost" type="button" data-action="auth-focus" data-mode="login">Login</button>
            </div>
            <div class="chip-row mt2">
              <span class="kicker">4-player squads</span>
              <span class="kicker">Manual payment verification</span>
              <span class="kicker">Verified winners only</span>
            </div>
          </section>
          <section class="card gold-edge auth-card" id="auth-card">${authCardHtml()}</section>
        </div>

        <h2 class="section-title">How the arena works</h2>
        <div class="feature-grid">
          <div class="feature"><div class="ico">👥</div><div class="h3">Build your squad</div><div class="small muted">Create a team or join with an invite code. Every team locks at 4 players with verified Free Fire UIDs.</div></div>
          <div class="feature"><div class="ico">🏆</div><div class="h3">Enter tournaments</div><div class="small muted">The captain registers the squad. Entry fee, prize pool and schedule are shown before you register.</div></div>
          <div class="feature"><div class="ico">🧾</div><div class="h3">Pay &amp; get verified</div><div class="small muted">Pay the entry fee via UPI, upload the screenshot and UTR. The owner verifies every payment by hand — nothing is auto-approved.</div></div>
          <div class="feature"><div class="ico">🎯</div><div class="h3">Match ID &amp; room</div><div class="small muted">Your unique Match ID, schedule, Room ID and password unlock in your panel for eligible players.</div></div>
          <div class="feature"><div class="ico">📸</div><div class="h3">Proof of results</div><div class="small muted">Upload your result screenshot. The owner verifies it before any winner is declared.</div></div>
          <div class="feature"><div class="ico">💰</div><div class="h3">Withdraw prizes</div><div class="small muted">Approved prizes become your withdrawable balance. Request a UPI payout and track every status.</div></div>
        </div>

        <div class="landing-foot">
          <div>Entry fees, sponsor funds and prize payouts are recorded separately. No wagering or pooled losing-team stakes.</div>
          <div class="mt">Are you the owner? <a href="/admin">Open the Owner Admin Panel</a></div>
        </div>
      </div>
    </div>`;
  }

  function authCardHtml() {
    if (state.authMode === 'register') {
      return `
      <div class="auth-tabs">
        <button class="tab" type="button" data-action="auth-mode" data-mode="login">Login</button>
        <button class="tab active" type="button" data-action="auth-mode" data-mode="register">Create account</button>
      </div>
      <h2 class="h2">Create your player account</h2>
      <form data-form="register" novalidate>
        <div class="form-grid">
          <div class="field"><label>Full name</label><input name="name" required minlength="2" maxlength="80" autocomplete="name" placeholder="Your full name"></div>
          <div class="field"><label>Phone (optional)</label><input name="phone" inputmode="tel" maxlength="20" placeholder="+91 ..."></div>
          <div class="field"><label>Free Fire player name</label><input name="player_name" required minlength="2" maxlength="40" placeholder="In-game name"></div>
          <div class="field"><label>Free Fire UID</label><input name="ff_uid" required minlength="4" maxlength="30" placeholder="Numeric UID"></div>
          <div class="field span-2"><label>Email</label><input name="email" type="email" required maxlength="120" autocomplete="email" placeholder="you@example.com"></div>
          <div class="field"><label>Password</label><input name="password" type="password" required minlength="8" maxlength="100" autocomplete="new-password" placeholder="Minimum 8 characters"></div>
          <div class="field"><label>Confirm password</label><input name="confirm_password" type="password" required minlength="8" maxlength="100" autocomplete="new-password" placeholder="Repeat password"></div>
        </div>
        <button class="btn block" type="submit">Create account</button>
      </form>
      <p class="hint mt">Every player receives a unique User ID (like RA000001). Your name, Free Fire UID and User ID identify you in every tournament.</p>`;
    }
    return `
    <div class="auth-tabs">
      <button class="tab active" type="button" data-action="auth-mode" data-mode="login">Login</button>
      <button class="tab" type="button" data-action="auth-mode" data-mode="register">Create account</button>
    </div>
    <h2 class="h2">Welcome back, soldier</h2>
    <form data-form="login" novalidate>
      <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email" placeholder="you@example.com"></div>
      <div class="field"><label>Password</label><input name="password" type="password" required autocomplete="current-password" placeholder="Your password"></div>
      <button class="btn block" type="submit">Login to my panel</button>
    </form>
    <p class="hint mt">New to ${esc(brand())}? <button class="link-btn" type="button" data-action="auth-mode" data-mode="register">Create your account</button></p>`;
  }

  /* ------------------------------- app shell ------------------------------- */
  function shellHtml() {
    const u = state.user;
    const initial = String(u.player_name || u.name || 'U').trim().charAt(0).toUpperCase() || 'U';
    return `
    <header class="topbar">
      <span class="brand">
        <img src="/logo.svg" alt="">
        <span class="brand-text"><span class="brand-name">${esc(brand())}</span><span class="brand-sub">${esc(tagline())}</span></span>
      </span>
      <div class="row">
        <button class="icon-btn" type="button" data-action="goto" data-tab="notifications" aria-label="Notifications">🔔${state.unread > 0 ? `<span class="dot">${state.unread > 99 ? '99+' : state.unread}</span>` : ''}</button>
        <button class="user-chip" type="button" data-action="goto" data-tab="profile" title="My profile">
          <span class="avatar">${esc(initial)}</span><span class="nm">${esc(u.player_name || u.name)}</span>
        </button>
      </div>
    </header>
    <nav class="tabs" aria-label="Main navigation">
      ${TABS.map((t) => `<button class="tab ${state.tab === t.id ? 'active' : ''}" type="button" data-action="goto" data-tab="${t.id}">${t.icon} ${esc(t.label)}${t.id === 'notifications' && state.unread > 0 ? `<span class="cnt">${state.unread}</span>` : ''}</button>`).join('')}
    </nav>
    <main id="view"><div class="view-inner" id="view-inner">${skeleton()}</div></main>`;
  }

  function render() {
    const root = $('#app');
    if (!root) return;
    if (!state.user) { renderAuth(root); return; }
    root.innerHTML = shellHtml();
    renderTab();
  }

  function goTab(tab, keepDetail) {
    if (!TABS.some((t) => t.id === tab)) tab = 'home';
    state.tab = tab;
    if (!keepDetail && tab !== 'tournaments') state.detail = null;
    try { history.replaceState(null, '', '#/' + tab); } catch (e) { /* ignore */ }
    window.scrollTo(0, 0);
    render();
  }

  async function renderTab() {
    const view = $('#view-inner');
    if (!view) return;
    try {
      const fn = RENDER[state.tab] || RENDER.home;
      await fn(view);
    } catch (err) {
      if (err.status === 401) { state.user = null; render(); toast('Session expired — please login again', true); return; }
      view.innerHTML = `<div class="alertbox err">${esc(err.message || 'Something went wrong while loading this section.')}</div>
        <div class="mt"><button class="btn sm ghost" type="button" data-action="reload-tab">Try again</button></div>`;
    }
  }

  const RENDER = {};

  /* --------------------------------- HOME --------------------------------- */
  function winnerIs(m, team) {
    if (!team || !m.winner) return false;
    const w = m.winner;
    if (typeof w === 'number' || typeof w === 'string') return String(w) === String(team.id);
    if (w.id !== undefined) return String(w.id) === String(team.id);
    return w.name === team.name;
  }
  const teamName = (t) => (t && (t.name || t.team_name)) ? (t.name || t.team_name) : 'TBD';

  function miniMatchHtml(m) {
    const wa = winnerIs(m, m.team_a);
    const wb = winnerIs(m, m.team_b);
    return `<div class="card flat mt">
      <div class="row between"><span class="badge b-blue mono">${esc(m.match_code || '—')}</span>${badge(m.status)}</div>
      <div class="match-vs">
        <div class="tm ${wa ? 'win' : ''}">${esc(teamName(m.team_a))}</div>
        <div class="mid">VS</div>
        <div class="tm ${wb ? 'win' : ''}">${esc(teamName(m.team_b))}</div>
      </div>
      <div class="small muted center">${esc(m.tournament_title || '')}${m.round ? ' · ' + esc(m.round) : ''} · ${fmtDT(m.scheduled_at)}</div>
    </div>`;
  }

  RENDER.home = async (view) => {
    const u = state.user;
    const [mr, ar, tr, wr] = await Promise.all([
      api('/matches').catch(() => ({ matches: [] })),
      api('/announcements').catch(() => ({ announcements: [] })),
      api('/teams/my').catch(() => ({ team: null })),
      api('/withdrawals').catch(() => ({ balance: {} })),
    ]);
    const matches = mr.matches || [];
    const next = matches.filter((m) => m.status === 'upcoming' || m.status === 'live').slice(0, 3);
    const anns = (ar.announcements || []).slice(0, 3);
    const team = tr.team;
    const bal = wr.balance || {};
    const available = Number(bal.available || 0);

    view.innerHTML = `
    <div class="stack">
      <section class="hero">
        <div class="row between wrap-row">
          <span class="kicker">Player Dashboard</span>
          <span class="badge solid mono">ID · ${esc(u.user_id || '—')}</span>
        </div>
        <h1 class="display mt">Hey, ${esc(u.player_name || u.name)}</h1>
        <p class="muted mt0">Free Fire UID <b class="mono">${esc(u.ff_uid || '—')}</b> · Squad: ${team ? `<b>${esc(team.name)}</b> (${esc(team.member_count)}/${esc(team.team_size)})` : '<b>no team yet</b>'}</p>
        <div class="hero-cta">
          <button class="btn" type="button" data-action="goto" data-tab="tournaments">🏆 Browse tournaments</button>
          ${team
            ? `<button class="btn ghost" type="button" data-action="goto" data-tab="matches">🎯 My matches</button>`
            : `<button class="btn ghost" type="button" data-action="goto" data-tab="team">👥 Create / join a team</button>`}
        </div>
      </section>

      <div class="stat-grid four">
        <div class="stat"><div class="v">${fmtMoney(available)}</div><div class="k">Withdrawable prize balance</div></div>
        <div class="stat"><div class="v">${team ? esc(team.member_count) + '/' + esc(team.team_size) : '—'}</div><div class="k">Squad members</div></div>
        <div class="stat${next.length ? ' alert' : ''}"><div class="v">${next.length}</div><div class="k">Upcoming matches</div></div>
        <div class="stat"><div class="v mono">${esc(u.user_id || '—')}</div><div class="k">Your User ID</div></div>
      </div>

      ${team ? '' : `<div class="alertbox warn">You don't have a team yet. Create a 4-player squad or join one to register for tournaments. <button class="link-btn" type="button" data-action="goto" data-tab="team">Go to My Team</button></div>`}

      <div class="grid-2">
        <section class="card">
          <div class="card-head"><h2 class="card-title">🎯 Next matches</h2><button class="link-btn" type="button" data-action="goto" data-tab="matches">View all</button></div>
          ${next.length ? next.map(miniMatchHtml).join('') : empty('🎯', team ? 'No upcoming matches yet. Register your squad for a tournament.' : 'Build your team to get a match schedule.')}
        </section>
        <section class="card">
          <div class="card-head"><h2 class="card-title">📣 Latest announcements</h2><button class="link-btn" type="button" data-action="goto" data-tab="news">News &amp; winners</button></div>
          ${anns.length
            ? anns.map((x, i) => `${i ? '<hr class="divider">' : ''}<div><div class="row between wrap-row"><span class="badge">${esc(kindLabel(x.kind))}</span><span class="tiny dim">${fmtDT(x.created_at)}</span></div><div class="h3 mt">${esc(x.title)}</div><div class="small muted pre">${esc(x.body)}</div></div>`).join('')
            : empty('📣', 'No announcements yet.')}
        </section>
      </div>
    </div>`;
  };

  /* ------------------------------ TOURNAMENTS ------------------------------ */
  function tournCard(t) {
    const pct = t.max_teams ? Math.min(100, Math.round(((t.approved_teams || 0) / t.max_teams) * 100)) : 0;
    return `<article class="card tourn-card" data-action="open-tournament" data-id="${esc(t.id)}">
      <div class="row between">
        <span class="badge ${COLORS[t.status] || 'b-gray'}">${esc(LABELS[t.status] || t.status)}</span>
        ${t.my_registration ? badge(t.my_registration.status) : ''}
      </div>
      <h3 class="h2 mt">${esc(t.title)}</h3>
      <div class="tourn-meta">
        <span>🗓 ${fmtDT(t.scheduled_at)}</span>
        <span>👥 ${esc(t.team_size)}v${esc(t.team_size)}</span>
        <span>🎟 ${Number(t.entry_fee) > 0 ? fmtMoney(t.entry_fee) + ' entry fee' : 'Free entry'}</span>
      </div>
      <div class="row between top">
        <div class="price-tag">${Number(t.prize_pool) > 0 ? fmtMoney(t.prize_pool) : (Number(t.first_prize) > 0 ? fmtMoney(t.first_prize) : '—')}
          <small>${Number(t.prize_pool) > 0 ? 'Announced prize pool' : 'Announced prize'}</small>
        </div>
        <div>
          <div class="small muted center">${esc(t.approved_teams || 0)}/${esc(t.max_teams)} teams</div>
          <div class="slotbar mt"><i style="width:${pct}%"></i></div>
        </div>
      </div>
      <div class="mt small ${t.registration_open ? 'gold bold' : 'dim'}">
        ${t.registration_open ? 'Registration open — tap for details' : (t.status === 'open' ? (Number(t.approved_teams) >= Number(t.max_teams) ? 'All slots filled' : 'Registration closed') : (LABELS[t.status] || t.status))}
      </div>
    </article>`;
  }

  function roomBox(label, value) {
    const val = value ? esc(value) : '<span class="dim">Not assigned yet</span>';
    return `<div class="copybox">
      <span class="grow"><span class="lbl">${esc(label)}</span><span class="mono">${val}</span></span>
      ${value ? `<button class="btn xs ghost" type="button" data-action="copy" data-text="${esc(value)}">Copy</button>` : ''}
    </div>`;
  }

  function paymentFormHtml(reg, t, ps, payments) {
    const methods = String(ps.payment_methods || 'UPI').split(',').map((s) => s.trim()).filter(Boolean);
    const opts = (methods.length ? methods : ['UPI']).map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    const lastNote = payments.length && payments[0].status === 'rejected' && payments[0].admin_note ? payments[0].admin_note : (reg.note || '');
    return `
    <div class="alertbox warn"><b>Action needed:</b> complete the entry fee payment to activate your registration.</div>
    <div class="card flat mt">
      <div class="h3">Payment details</div>
      <dl class="kv">
        <dt>Amount to pay</dt><dd class="gold">${fmtMoney(t.entry_fee)}</dd>
        <dt>Team</dt><dd>${esc(reg.team_name || '')}</dd>
        <dt>Registration ID</dt><dd class="mono">#${esc(reg.id)}</dd>
      </dl>
      ${ps.upi_id
        ? `<div class="mt"><div class="copybox"><span class="grow"><span class="lbl">Owner UPI ID</span><span class="mono">${esc(ps.upi_id)}</span></span><button class="btn xs ghost" type="button" data-action="copy" data-text="${esc(ps.upi_id)}">Copy</button></div></div>`
        : `<div class="alertbox err mt">UPI ID is not configured yet. Please contact support before paying.</div>`}
      ${ps.upi_name ? `<div class="small muted mt">Account name: <b>${esc(ps.upi_name)}</b></div>` : ''}
      ${ps.payment_instructions ? `<div class="hint mt pre">${esc(ps.payment_instructions)}</div>` : ''}
    </div>
    <form class="mt" data-form="payment" data-reg="${esc(reg.id)}">
      <div class="form-grid">
        <div class="field"><label>Payment method</label><select name="method">${opts}</select></div>
        <div class="field"><label>Transaction ID / UTR *</label><input name="txn_id" required minlength="4" maxlength="60" placeholder="12-digit UTR or payment reference"></div>
        <div class="field span-2"><label>Payment screenshot * (PNG / JPG, max 5 MB)</label><input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp" required></div>
        <div class="field span-2"><label>Note to owner (optional)</label><input name="note" maxlength="300" placeholder="Anything the owner should know"></div>
      </div>
      <button class="btn" type="submit">Submit payment for verification</button>
    </form>
    <div class="hint mt">Never share OTPs or bank passwords. Payments are verified manually by the owner — your entry is confirmed only after verification.</div>`;
  }

  function paymentsHistoryHtml(payments) {
    if (!payments || !payments.length) return '';
    return `<div class="divider"></div>
    <div class="h3">Payment submissions for this registration</div>
    <div class="stack">
      ${payments.map((p) => `<div class="card flat">
        <div class="row between wrap-row"><span class="bold">${fmtMoney(p.amount)} · ${esc(p.method || '')}</span>${badge(p.status)}</div>
        <div class="small muted mt">UTR / Txn: <span class="mono">${esc(p.txn_id || '—')}</span> · ${fmtDT(p.created_at)}</div>
        ${p.admin_note ? `<div class="small ${p.status === 'rejected' ? 'red' : 'green'} mt">Owner note: ${esc(p.admin_note)}</div>` : ''}
        ${p.screenshot ? `<div class="mt"><img class="thumb" src="${esc(uploadUrl(p.screenshot))}" alt="Payment screenshot" data-action="show-img" data-src="${esc(uploadUrl(p.screenshot))}" data-cap="Payment ${fmtMoney(p.amount)} · ${LABELS[p.status] || p.status}"></div>` : ''}
      </div>`).join('')}
    </div>`;
  }

  RENDER.tournaments = async (view) => {
    if (state.detail) return renderTournamentDetail(view, state.detail);
    const r = await api('/tournaments');
    const list = r.tournaments || [];
    view.innerHTML = `
    <div class="stack">
      <div>
        <h1 class="h2 mb0">🏆 Tournaments</h1>
        <div class="small muted">Register your squad, pay the entry fee and wait for owner verification.</div>
      </div>
      <div class="chip-row">
        <span class="kicker">4v4 squads</span><span class="kicker">Verified entries only</span><span class="kicker">Admin-verified results</span>
      </div>
      ${list.length
        ? `<div class="grid">${list.map(tournCard).join('')}</div>`
        : empty('🏆', 'No tournaments have been announced yet. Check back soon!')}
    </div>`;
  };

  async function renderTournamentDetail(view, id) {
    const r = await api('/tournaments/' + encodeURIComponent(id));
    const t = r.tournament;
    const payments = r.payments || [];
    const winners = r.winners || [];
    const ps = r.payment_settings || {};
    const reg = t.my_registration;
    const mine = await api('/teams/my').catch(() => ({ team: null }));
    const team = mine.team;

    let actionHtml = '';
    if (reg) {
      actionHtml += `<div class="row between wrap-row">
          <div><div class="small dim">Your registration</div><div class="bold">${esc(reg.team_name || 'My team')} <span class="mono small muted">#${esc(reg.id)}</span></div></div>
          ${badge(reg.status)}
        </div>`;
      if (reg.status === 'pending_payment') {
        actionHtml += paymentFormHtml(reg, t, ps, payments);
        actionHtml += `<div class="btn-row mt"><button class="btn sm outline-danger" type="button" data-action="cancel-registration" data-id="${esc(reg.id)}">Withdraw registration</button></div>`;
      } else if (reg.status === 'under_review' || reg.status === 'pending_approval') {
        actionHtml += `<div class="alertbox warn mt">Payment submitted — the owner is verifying it. Your entry is confirmed only after manual verification.</div>
          <div class="btn-row mt"><button class="btn sm ghost" type="button" data-action="goto" data-tab="matches">Go to Matches</button><button class="btn sm outline-danger" type="button" data-action="cancel-registration" data-id="${esc(reg.id)}">Withdraw registration</button></div>`;
        actionHtml += paymentsHistoryHtml(payments);
      } else if (reg.status === 'approved') {
        actionHtml += `<div class="alertbox ok mt">✅ Your team is confirmed for this tournament. Your Match ID, schedule and room credentials appear in the Matches tab.</div>
          <div class="btn-row mt"><button class="btn sm" type="button" data-action="goto" data-tab="matches">🎯 View matches</button></div>`;
        actionHtml += paymentsHistoryHtml(payments);
      } else if (reg.status === 'rejected') {
        const note = (payments.find((p) => p.admin_note) || {}).admin_note || reg.note || '';
        actionHtml += `<div class="alertbox err mt">This registration was rejected.${note ? ' Reason: ' + esc(note) : ''} Contact support if you believe this is a mistake.</div>`;
        actionHtml += paymentsHistoryHtml(payments);
      } else if (reg.status === 'cancelled') {
        actionHtml += `<div class="alertbox mt">You withdrew this registration.${payments.length ? ' Any verified payment for a cancelled tournament is refunded by the owner.' : ''}</div>`;
        actionHtml += paymentsHistoryHtml(payments);
      }
    } else if (!team) {
      actionHtml += `<div class="alertbox warn">You need a 4-player team before registering. Create or join a team first.</div>
        <div class="btn-row mt"><button class="btn sm" type="button" data-action="goto" data-tab="team">👥 Go to My Team</button></div>`;
    } else if (!t.registration_open) {
      actionHtml += `<div class="alertbox mt">Registration is not open right now${t.status === 'open' ? ' (closed or all slots filled)' : ''}. Status: ${esc(LABELS[t.status] || t.status)}.</div>`;
    } else {
      actionHtml += `<div class="sm mb">Registering team: <b>${esc(team.name)}</b> (${esc(team.member_count)}/${esc(team.team_size)} players)${team.is_captain ? '' : ' — only the team captain can register.'}</div>
        <button class="btn" type="button" data-action="register-tournament" data-id="${esc(t.id)}">Register my team for this tournament</button>
        <div class="hint mt">${Number(t.entry_fee) > 0 ? 'After registering you will see the UPI payment details and upload your payment screenshot + UTR. Entry is confirmed only after owner verification.' : 'This tournament has free entry. Your registration will be reviewed by the owner.'}</div>`;
      if (team.member_count < team.team_size) {
        actionHtml += `<div class="alertbox warn mt">Your squad has ${esc(team.member_count)}/${esc(team.team_size)} players. A full squad is required before the owner can approve your entry — invite your teammates with your invite code.</div>`;
      }
    }

    view.innerHTML = `
    <div class="stack">
      <button class="btn sm ghost" type="button" data-action="close-detail">← All tournaments</button>

      <section class="hero">
        <div class="row between wrap-row"><span class="badge ${COLORS[t.status] || 'b-gray'}">${esc(LABELS[t.status] || t.status)}</span><span class="kicker">${esc(t.team_size)}v${esc(t.team_size)} · 4-player squads</span></div>
        <h1 class="display mt">${esc(t.title)}</h1>
        ${t.description ? `<p class="muted pre mt">${esc(t.description)}</p>` : ''}
        <div class="stat-grid four mt">
          <div class="stat"><div class="v">${Number(t.entry_fee) > 0 ? fmtMoney(t.entry_fee) : 'FREE'}</div><div class="k">Entry fee</div></div>
          <div class="stat"><div class="v">${Number(t.prize_pool) > 0 ? fmtMoney(t.prize_pool) : fmtMoney(t.first_prize)}</div><div class="k">${Number(t.prize_pool) > 0 ? 'Prize pool' : 'First prize'}</div></div>
          <div class="stat"><div class="v">${esc(t.approved_teams || 0)}/${esc(t.max_teams)}</div><div class="k">Teams confirmed</div></div>
          <div class="stat"><div class="v">${fmtDT(t.scheduled_at)}</div><div class="k">Tournament date &amp; time</div></div>
        </div>
      </section>

      <div class="grid-2">
        <section class="card">
          <div class="card-head"><h2 class="card-title">📄 Registration</h2></div>
          ${actionHtml}
        </section>

        <section class="card">
          <div class="card-head"><h2 class="card-title">ℹ️ Details</h2></div>
          <dl class="kv">
            <dt>Date &amp; time</dt><dd>${fmtFull(t.scheduled_at)}</dd>
            <dt>Reg. deadline</dt><dd>${t.registration_deadline ? fmtFull(t.registration_deadline) : 'Until full / closed'}</dd>
            <dt>Team size</dt><dd>${esc(t.team_size)} players per team</dd>
            <dt>Entry fee</dt><dd>${Number(t.entry_fee) > 0 ? fmtMoney(t.entry_fee) + ' per team' : 'Free'}</dd>
            <dt>Max teams</dt><dd>${esc(t.max_teams)}</dd>
            <dt>Prize pool</dt><dd>${Number(t.prize_pool) > 0 ? fmtMoney(t.prize_pool) : '—'}</dd>
            <dt>First prize</dt><dd>${Number(t.first_prize) > 0 ? fmtMoney(t.first_prize) : '—'}</dd>
            ${t.prize_details ? `<dt>Prize details</dt><dd class="pre">${esc(t.prize_details)}</dd>` : ''}
            ${t.sponsor_name ? `<dt>Sponsor</dt><dd>${esc(t.sponsor_name)}${Number(t.sponsor_amount) > 0 ? ' (' + fmtMoney(t.sponsor_amount) + ')' : ''}</dd>` : ''}
          </dl>
          ${t.rules ? `<div class="divider"></div><div class="h3">📜 Rules</div><div class="small muted pre">${esc(t.rules)}</div>` : ''}
        </section>
      </div>

      ${winners.length ? `<section class="card">
        <div class="card-head"><h2 class="card-title">🏅 Verified winners</h2></div>
        <div class="stack">
          ${winners.map((w) => `<div class="prize-pill"><span>#${esc(w.position)} <b>${esc(w.team_name)}</b></span><span class="row"><span class="bold gold">${fmtMoney(w.amount)}</span>${badge(w.status)}</span></div>`).join('')}
        </div>
      </section>` : ''}
    </div>`;
  }

  /* --------------------------------- TEAM --------------------------------- */
  RENDER.team = async (view) => {
    const [mine, all] = await Promise.all([api('/teams/my'), api('/teams')]);
    const team = mine.team;
    const reqs = mine.join_requests || [];
    const active = mine.active_registration;

    if (!team) {
      const teams = (all.teams || []).filter((t) => t.member_count < (all.team_size || 4));
      const teamSize = all.team_size || 4;
      view.innerHTML = `
      <div class="stack">
        <div><h1 class="h2 mb0">👥 My Team</h1><div class="small muted">Every team has ${esc(teamSize)} players. Create a squad, share your invite code, or request to join an open team.</div></div>
        <div class="grid-2">
          <section class="card gold-edge">
            <div class="card-head"><h2 class="card-title">🛡 Create a team</h2></div>
            <form data-form="create-team">
              <div class="field"><label>Team name *</label><input name="name" required minlength="2" maxlength="40" placeholder="e.g. Rixuu Warriors"></div>
              <button class="btn block" type="submit">Create team</button>
            </form>
            <div class="hint mt">You become the captain. Share your invite code so players can join instantly.</div>
          </section>
          <section class="card">
            <div class="card-head"><h2 class="card-title">🔗 Join with invite code</h2></div>
            <form data-form="join-code">
              <div class="field"><label>Invite code *</label><input name="invite_code" required minlength="4" maxlength="24" placeholder="Enter the team invite code" class="mono"></div>
              <button class="btn block ghost" type="submit">Join team</button>
            </form>
            <div class="hint mt">Using a team's invite code joins the team instantly.</div>
          </section>
        </div>

        <section class="card">
          <div class="card-head"><h2 class="card-title">🔎 Open teams</h2><span class="small muted">${teams.length} looking for players</span></div>
          ${teams.length
            ? `<div class="grid">${teams.map((t) => `<div class="card flat">
                <div class="row between"><span class="bold">${esc(t.name)}</span><span class="badge b-blue">${esc(t.member_count)}/${esc(t.team_size)}</span></div>
                <div class="small muted mt">Captain: ${esc((t.captain && (t.captain.player_name || t.captain.name)) || '—')}</div>
                <button class="btn sm mt" type="button" data-action="join-team" data-id="${esc(t.id)}">Request to join</button>
              </div>`).join('')}</div>`
            : empty('👥', 'No open teams right now — create your own and invite players.')}
          <div class="hint mt">Requests to join are sent to the team captain for approval.</div>
        </section>
      </div>`;
      return;
    }

    const pct = Math.min(100, Math.round((team.member_count / (team.team_size || 4)) * 100));
    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">👥 My Team</h1><div class="small muted">Your 4-player squad and roster status.</div></div>

      ${active ? `<div class="alertbox warn">🔒 Your team is registered in <b>${esc(active.title || 'a tournament')}</b> (${esc(LABELS[active.status] || active.status)}). The roster is locked while the registration is active.</div>` : ''}

      <section class="hero">
        <div class="row between wrap-row">
          <span class="kicker">${team.is_captain ? '👑 You are the captain' : '🛡 Team member'}</span>
          <span class="badge b-blue">${esc(team.member_count)}/${esc(team.team_size)} players</span>
        </div>
        <h1 class="display mt">${esc(team.name)}</h1>
        <div class="slotbar mt" style="max-width:340px"><i style="width:${pct}%"></i></div>
        <div class="small muted mt">Captain: <b>${esc((team.captain && (team.captain.player_name || team.captain.name)) || '—')}</b> · Formed ${fmtDT(team.created_at)}</div>
        ${team.invite_code ? `<div class="mt2"><div class="copybox"><span class="grow"><span class="lbl">Team invite code — share with your 4th player</span><span class="mono">${esc(team.invite_code)}</span></span><button class="btn xs ghost" type="button" data-action="copy" data-text="${esc(team.invite_code)}">Copy</button></div></div>` : ''}
      </section>

      <section class="card">
        <div class="card-head"><h2 class="card-title">👥 Roster</h2><span class="small muted">${esc(team.member_count)} of ${esc(team.team_size)} slots</span></div>
        <div class="stack">
          ${(team.members || []).map((m) => {
            const initial = String(m.player_name || m.name || 'P').trim().charAt(0).toUpperCase();
            const isCap = String(m.id) === String(team.captain_id);
            return `<div class="row top">
              <span class="avatar">${esc(initial)}</span>
              <div class="grow">
                <div class="row wrap-row"><b>${esc(m.player_name || m.name || 'Player')}</b>${isCap ? '<span class="badge solid">Captain</span>' : ''}</div>
                <div class="small muted">${esc(m.name || '')} · ID <span class="mono">${esc(m.user_code || '—')}</span> · FF UID <span class="mono">${esc(m.ff_uid || '—')}</span></div>
              </div>
              ${team.is_captain && !isCap && !active ? `<button class="btn xs outline-danger" type="button" data-action="remove-member" data-team="${esc(team.id)}" data-user="${esc(m.id)}">Remove</button>` : ''}
            </div>`;
          }).join('<hr class="divider">')}
        </div>
        ${team.member_count < team.team_size ? `<div class="alertbox warn mt">${esc(team.team_size - team.member_count)} more player(s) needed. ${team.is_captain ? 'Share the invite code above so they can join instantly.' : 'Ask your captain for the invite code.'}</div>` : ''}
      </section>

      ${team.is_captain ? `<section class="card">
        <div class="card-head"><h2 class="card-title">📨 Join requests</h2><span class="small muted">${reqs.length} pending</span></div>
        ${reqs.length
          ? `<div class="stack">${reqs.map((q) => `<div class="row top wrap-row">
              <span class="avatar">${esc(String(q.player_name || q.name || 'P').charAt(0).toUpperCase())}</span>
              <div class="grow"><b>${esc(q.player_name || q.name || 'Player')}</b><div class="small muted">ID <span class="mono">${esc(q.user_code || '—')}</span> · FF UID <span class="mono">${esc(q.ff_uid || '—')}</span> · ${fmtDT(q.created_at)}</div></div>
              <div class="btn-row">
                <button class="btn xs ok" type="button" data-action="approve-request" data-id="${esc(q.id)}">Approve</button>
                <button class="btn xs outline-danger" type="button" data-action="reject-request" data-id="${esc(q.id)}">Reject</button>
              </div>
            </div>`).join('<hr class="divider">')}</div>`
          : empty('📨', 'No pending join requests. Players who use your invite code join instantly.')}
      </section>` : ''}

      <section class="card">
        <div class="card-head"><h2 class="card-title">⚙️ Team settings</h2></div>
        ${team.is_captain ? `<form data-form="rename-team" data-id="${esc(team.id)}">
          <div class="form-grid">
            <div class="field"><label>Team name</label><input name="name" required minlength="2" maxlength="40" value="${esc(team.name)}"></div>
            <div class="field"><label>&nbsp;</label><div class="btn-row"><button class="btn sm" type="submit">Save name</button><button class="btn sm ghost" type="button" data-action="rotate-invite" data-id="${esc(team.id)}">New invite code</button></div></div>
          </div>
        </form>` : ''}
        <div class="btn-row mt">
          <button class="btn sm outline-danger" type="button" data-action="leave-team">${team.is_captain ? 'Disband / leave team' : 'Leave team'}</button>
        </div>
        <div class="hint mt">${team.is_captain ? 'As captain, leaving disbands the team if no other members remain.' : 'You can rejoin later with an invite code or a new request.'}</div>
      </section>
    </div>`;
  };

  /* -------------------------------- MATCHES -------------------------------- */
  function matchCard(m) {
    const wa = winnerIs(m, m.team_a);
    const wb = winnerIs(m, m.team_b);
    const shots = Array.isArray(m.screenshots) ? m.screenshots : [];
    const canUpload = m.status !== 'cancelled' && (m.my_eligible || m.status === 'upcoming' || m.status === 'live');

    let roomHtml = '';
    if (m.room_visible) {
      roomHtml = `<div class="divider"></div>
        <div class="h3">🔑 Room credentials</div>
        <div class="grid-2">${roomBox('Room ID', m.room_id)}${roomBox('Room password', m.room_password)}</div>
        <div class="hint mt">Join the custom room in Free Fire with these credentials. Never share them outside your squad.</div>`;
    } else if (m.my_eligible) {
      roomHtml = `<div class="alertbox mt">🔒 Room ID &amp; password unlock here shortly before the match. Keep this page handy.</div>`;
    } else {
      roomHtml = `<div class="alertbox mt">🔒 Room ID &amp; password are shown only to eligible teams of this match.</div>`;
    }

    return `<article class="card">
      <div class="row between wrap-row">
        <span class="badge b-blue mono">Match ID · ${esc(m.match_code || '—')}</span>
        <div class="row">${badge(m.status)}</div>
      </div>
      <div class="small muted mt">${esc(m.tournament_title || '')}${m.round ? ' · ' + esc(m.round) : ''}</div>
      <div class="match-vs">
        <div class="tm ${wa ? 'win' : ''}">${esc(teamName(m.team_a))}</div>
        <div class="mid">VS</div>
        <div class="tm ${wb ? 'win' : ''}">${esc(teamName(m.team_b))}</div>
      </div>
      <div class="small muted center">🗓 ${fmtFull(m.scheduled_at)}</div>
      ${m.status === 'completed' && m.winner ? `<div class="alertbox ok mt">🏆 Winner: <b>${esc(teamName(m.winner))}</b>${m.result_note ? ' — ' + esc(m.result_note) : ''}</div>` : ''}
      ${m.result_note && m.status !== 'completed' ? `<div class="small muted mt">Note: ${esc(m.result_note)}</div>` : ''}
      ${m.status === 'cancelled' ? '<div class="alertbox mt">This match was cancelled by the owner.</div>' : roomHtml}
      ${shots.length ? `<div class="divider"></div>
        <div class="h3">📸 Submitted result screenshots</div>
        <div class="stack">
          ${shots.map((s) => `<div class="row top">
            <img class="thumb" src="${esc(uploadUrl(s.file))}" alt="Result screenshot" data-action="show-img" data-src="${esc(uploadUrl(s.file))}" data-cap="${esc((s.team_name || 'Team') + ' · ' + 'Match ' + (m.match_code || '') + ' · ' + (LABELS[s.status] || s.status || ''))}">
            <div class="grow">
              <div class="row between wrap-row"><span class="bold small">${esc(s.team_name || 'Team')}</span>${badge(s.status)}</div>
              ${s.note ? `<div class="small muted">${esc(s.note)}</div>` : ''}
              ${s.admin_note ? `<div class="small ${s.status === 'rejected' ? 'red' : 'green'}">Owner: ${esc(s.admin_note)}</div>` : ''}
              <div class="tiny dim">${fmtDT(s.created_at)}</div>
            </div>
          </div>`).join('')}
        </div>` : ''}
      ${canUpload ? `<div class="divider"></div>
        <form data-form="match-shot" data-id="${esc(m.id)}">
          <div class="h3">📤 Submit result screenshot</div>
          <div class="form-grid">
            <div class="field"><label>Result screenshot * (PNG / JPG)</label><input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp" required></div>
            <div class="field"><label>Note (optional)</label><input name="note" maxlength="300" placeholder="e.g. 14 kills, won the room"></div>
          </div>
          <button class="btn sm" type="submit">Upload result</button>
        </form>` : ''}
    </article>`;
  }

  RENDER.matches = async (view) => {
    const [cur, hist] = await Promise.all([api('/matches'), api('/matches/history')]);
    const list = cur.matches || [];
    const history = hist.matches || [];
    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">🎯 Matches</h1><div class="small muted">Your unique Match IDs, schedule, room credentials and result uploads.</div></div>
      ${list.length
        ? `<div class="stack">${list.map(matchCard).join('')}</div>`
        : empty('🎯', 'No scheduled matches yet. Once your team is confirmed in a tournament, the owner assigns your Match ID here.')}
      <div class="section-title">📜 Match history</div>
      ${history.length
        ? `<div class="stack">${history.map(matchCard).join('')}</div>`
        : empty('📜', 'Completed and cancelled matches will appear here.')}
    </div>`;
  };

  /* -------------------------------- WALLET --------------------------------- */
  RENDER.wallet = async (view) => {
    const u = state.user;
    const r = await api('/withdrawals');
    const bal = r.balance || {};
    const prizes = r.prizes || [];
    const withdrawals = r.withdrawals || [];
    const minW = Number(r.min_withdrawal ?? 100);
    const available = Number(bal.available || 0);
    const canWithdraw = available > 0 && available >= minW;

    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">💰 Prize Wallet</h1><div class="small muted">Only owner-approved prizes become your withdrawable balance. No fake balances — every rupee here is backed by a verified prize record.</div></div>

      <section class="hero">
        <div class="row between wrap-row"><span class="kicker">Withdrawable balance</span><span class="badge b-green">100% verified prizes</span></div>
        <div class="display mt">${fmtMoney(available)}</div>
        <div class="stat-grid mt">
          <div class="stat"><div class="v">${fmtMoney(bal.approved_total || 0)}</div><div class="k">Approved prizes</div></div>
          <div class="stat"><div class="v">${fmtMoney(bal.committed_total || 0)}</div><div class="k">Requested / paid out</div></div>
          <div class="stat"><div class="v">${fmtMoney(minW)}</div><div class="k">Minimum withdrawal</div></div>
        </div>
      </section>

      <div class="grid-2">
        <section class="card">
          <div class="card-head"><h2 class="card-title">🏧 Request a withdrawal</h2></div>
          ${canWithdraw
            ? `<form data-form="withdraw">
                <div class="form-grid">
                  <div class="field"><label>Amount (₹) *</label><input name="amount" type="number" required min="${esc(minW)}" max="${esc(available)}" step="1" placeholder="Up to ${esc(available)}"></div>
                  <div class="field"><label>Payment method *</label><select name="method"><option value="UPI">UPI</option><option value="Bank Transfer">Bank transfer</option></select></div>
                  <div class="field span-2"><label>UPI ID / payment details *</label><input name="upi_id" required minlength="3" maxlength="80" value="${esc(u.upi_id || '')}" placeholder="yourname@bank"></div>
                </div>
                <button class="btn block" type="submit">Submit withdrawal request</button>
              </form>
              <div class="hint mt">Requests are reviewed by the owner: Pending → Approved → Processing → Paid. The owner records a payment reference for every payout.</div>`
            : `<div class="alertbox mt">${Number(bal.approved_total || 0) <= 0
                ? 'You have no approved prize balance yet. When the owner declares you a verified winner and approves your prize, it appears here automatically.'
                : `Your withdrawable balance ${fmtMoney(available)} is below the minimum withdrawal of ${fmtMoney(minW)}.`}</div>`}
          ${prizes.length ? '' : '<div class="hint mt">No prize records yet.</div>'}
        </section>

        <section class="card">
          <div class="card-head"><h2 class="card-title">🧾 Withdrawal history</h2></div>
          ${withdrawals.length
            ? `<div class="stack">
                ${withdrawals.map((w) => `<div class="card flat">
                  <div class="row between wrap-row"><span class="bold">${fmtMoney(w.amount)}</span>${badge(w.status)}</div>
                  <div class="small muted mt">${esc(w.method || 'UPI')} · <span class="mono">${esc(w.upi_id || '')}</span> · ${fmtDT(w.created_at)}</div>
                  ${w.payment_ref ? `<div class="small green mt">Payment ref: <span class="mono">${esc(w.payment_ref)}</span></div>` : ''}
                  ${w.note ? `<div class="small muted mt">Owner note: ${esc(w.note)}</div>` : ''}
                  ${w.paid_at ? `<div class="tiny dim mt">Paid ${fmtFull(w.paid_at)}</div>` : ''}
                </div>`).join('')}
              </div>`
            : empty('🏧', 'No withdrawal requests yet.')}
        </section>
      </div>

      <section class="card">
        <div class="card-head"><h2 class="card-title">🏅 My prize records</h2></div>
        ${prizes.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Tournament</th><th>Position</th><th>Amount</th><th>Status</th><th>Payment ref</th><th>Updated</th></tr></thead>
              <tbody>${prizes.map((p) => `<tr>
                <td>${esc(p.tournament_title || '')}</td>
                <td>#${esc(p.position)}</td>
                <td class="gold bold">${fmtMoney(p.amount)}</td>
                <td>${badge(p.status)}</td>
                <td class="mono small">${esc(p.payment_ref || '—')}</td>
                <td class="small muted">${fmtDT(p.paid_at || p.approved_at || p.created_at)}</td>
              </tr>`).join('')}</tbody>
            </table></div>`
          : empty('🏅', 'Prize records appear here when the owner creates a prize for your team.')}
        <div class="hint mt">Prize status: <b>Pending</b> (announced, awaiting verification) → <b>Approved</b> (withdrawable) → <b>Paid</b> (transfer completed with reference).</div>
      </section>
    </div>`;
  };

  /* ------------------------------- PAYMENTS -------------------------------- */
  RENDER.payments = async (view) => {
    const r = await api('/payments');
    const payments = r.payments || [];
    const refunds = r.refunds || [];
    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">🧾 Payments</h1><div class="small muted">Every entry-fee payment you submitted, its verification status and any refunds.</div></div>

      <section class="card">
        <div class="card-head"><h2 class="card-title">💳 Entry-fee payments</h2><span class="small muted">${payments.length} record(s)</span></div>
        ${payments.length
          ? `<div class="stack">
              ${payments.map((p) => `<div class="card flat">
                <div class="row between wrap-row"><span class="bold">${fmtMoney(p.amount)} · ${esc(p.tournament_title || '')}</span>${badge(p.status)}</div>
                <div class="small muted mt">Team <b>${esc(p.team_name || '')}</b> · ${esc(p.method || 'UPI')} · UTR <span class="mono">${esc(p.txn_id || '—')}</span></div>
                <div class="tiny dim mt">Submitted ${fmtDT(p.created_at)}${p.verified_at ? ' · Verified ' + fmtDT(p.verified_at) : ''}</div>
                ${p.admin_note ? `<div class="small ${p.status === 'rejected' ? 'red' : 'green'} mt">Owner note: ${esc(p.admin_note)}</div>` : ''}
                ${p.screenshot ? `<div class="mt"><img class="thumb" src="${esc(uploadUrl(p.screenshot))}" alt="Payment screenshot" data-action="show-img" data-src="${esc(uploadUrl(p.screenshot))}" data-cap="${esc(p.tournament_title + ' · ' + fmtMoney(p.amount) + ' · ' + (LABELS[p.status] || p.status))}"></div>` : ''}
              </div>`).join('')}
            </div>`
          : empty('🧾', 'No payments yet. Register for a tournament to see payment details here.')}
        <div class="hint mt">Payments are <b>never</b> auto-approved. A payment shows Verified only after the owner checks your screenshot and UTR.</div>
      </section>

      <section class="card">
        <div class="card-head"><h2 class="card-title">↩️ Refunds (cancelled tournaments)</h2><span class="small muted">${refunds.length} record(s)</span></div>
        ${refunds.length
          ? `<div class="stack">
              ${refunds.map((rf) => `<div class="card flat">
                <div class="row between wrap-row"><span class="bold">${fmtMoney(rf.amount)} · ${esc(rf.tournament_title || '')}</span>${badge(rf.status)}</div>
                ${rf.refund_ref ? `<div class="small green mt">Refund ref: <span class="mono">${esc(rf.refund_ref)}</span></div>` : ''}
                ${rf.note ? `<div class="small muted mt">Note: ${esc(rf.note)}</div>` : ''}
                <div class="tiny dim mt">Requested ${fmtDT(rf.created_at)}${rf.processed_at ? ' · Processed ' + fmtDT(rf.processed_at) : ''}</div>
              </div>`).join('')}
            </div>`
          : empty('↩️', 'No refund records. Refunds appear here if a tournament you paid for is cancelled.')}
      </section>
    </div>`;
  };

  /* ------------------------------- NEWS / WINNERS ------------------------------- */
  RENDER.news = async (view) => {
    const [ar, wr] = await Promise.all([api('/announcements'), api('/winners')]);
    const anns = ar.announcements || [];
    const prizes = wr.prizes || [];
    const mw = wr.match_winners || [];
    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">📣 News &amp; Winners</h1><div class="small muted">Official announcements, verified winners and declared results.</div></div>

      <section class="card">
        <div class="card-head"><h2 class="card-title">📢 Announcements</h2></div>
        ${anns.length
          ? anns.map((a, i) => `${i ? '<hr class="divider">' : ''}<div>
              <div class="row between wrap-row"><span class="badge">${esc(kindLabel(a.kind))}</span><span class="tiny dim">${fmtFull(a.created_at)}</span></div>
              <div class="h3 mt">${esc(a.title)}</div>
              ${a.tournament_title ? `<div class="small gold">🏆 ${esc(a.tournament_title)}</div>` : ''}
              <div class="small muted pre mt">${esc(a.body)}</div>
            </div>`).join('')
          : empty('📣', 'No announcements yet.')}
      </section>

      <section class="card">
        <div class="card-head"><h2 class="card-title">🏅 Verified winners &amp; prizes</h2></div>
        ${prizes.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Tournament</th><th>Position</th><th>Team</th><th>Player</th><th>Prize</th><th>Status</th></tr></thead>
              <tbody>${prizes.map((p) => `<tr>
                <td>${esc(p.tournament_title || '')}</td>
                <td>#${esc(p.position)}</td>
                <td class="bold">${esc(p.team_name || '')}</td>
                <td>${esc(p.player_name || '')} <span class="tiny dim mono">${esc(p.user_code || '')}</span></td>
                <td class="gold bold">${fmtMoney(p.amount)}</td>
                <td>${badge(p.status)}</td>
              </tr>`).join('')}</tbody>
            </table></div>`
          : empty('🏅', 'No verified winners yet. Winners appear here after the owner verifies results.')}
        <div class="hint mt">Only owner-approved prizes are listed. Prizes marked "Paid" include a recorded payment reference.</div>
      </section>

      <section class="card">
        <div class="card-head"><h2 class="card-title">🎯 Declared match results</h2></div>
        ${mw.length
          ? `<div class="stack">
              ${mw.map((m) => `<div class="card flat">
                <div class="row between wrap-row"><span class="badge b-blue mono">${esc(m.match_code || '')}</span><span class="tiny dim">${fmtDT(m.completed_at)}</span></div>
                <div class="mt">🏆 Winner: <b class="green">${esc(m.winner_team || '')}</b></div>
                <div class="small muted">${esc(m.tournament_title || '')}${m.round ? ' · ' + esc(m.round) : ''}${m.result_note ? ' — ' + esc(m.result_note) : ''}</div>
              </div>`).join('')}
            </div>`
          : empty('🎯', 'No completed matches yet.')}
      </section>
    </div>`;
  };

  /* -------------------------------- SUPPORT -------------------------------- */
  RENDER.support = async (view) => {
    const r = await api('/support/tickets');
    const tickets = r.tickets || [];
    const s = state.settings || {};
    const cats = [['general', 'General'], ['payment', 'Payment'], ['match', 'Match / Room'], ['withdrawal', 'Prize withdrawal'], ['team', 'Team'], ['other', 'Other']];
    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">🎧 Customer Support</h1><div class="small muted">Open a ticket and talk directly to the owner. Replies appear in this thread.</div></div>

      ${(s.support_email || s.support_phone || s.support_hours) ? `<section class="card">
        <div class="card-head"><h2 class="card-title">📞 Contact</h2></div>
        <dl class="kv">
          ${s.support_email ? `<dt>Email</dt><dd>${esc(s.support_email)}</dd>` : ''}
          ${s.support_phone ? `<dt>Phone</dt><dd>${esc(s.support_phone)}</dd>` : ''}
          ${s.support_hours ? `<dt>Hours</dt><dd>${esc(s.support_hours)}</dd>` : ''}
        </dl>
      </section>` : ''}

      <section class="card gold-edge">
        <div class="card-head"><h2 class="card-title">➕ Open a new ticket</h2></div>
        <form data-form="ticket-new">
          <div class="form-grid">
            <div class="field"><label>Subject *</label><input name="subject" required minlength="3" maxlength="100" placeholder="Short summary"></div>
            <div class="field"><label>Category</label><select name="category">${cats.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
            <div class="field span-2"><label>Message *</label><textarea name="message" required minlength="5" maxlength="2000" placeholder="Describe the issue. Include Match ID / UTR / registration ID if relevant."></textarea></div>
          </div>
          <button class="btn" type="submit">Submit ticket</button>
        </form>
      </section>

      <section class="card">
        <div class="card-head"><h2 class="card-title">🎫 My tickets</h2><span class="small muted">${tickets.length} ticket(s)</span></div>
        ${tickets.length
          ? `<div class="stack">
              ${tickets.map((t) => `<article class="card flat">
                <div class="row between wrap-row">
                  <div><b class="break">${esc(t.subject)}</b><div class="tiny dim">${esc(kindLabel(t.category))} · Opened ${fmtDT(t.created_at)}</div></div>
                  ${badge(t.status)}
                </div>
                <div class="msg mt"><div class="who"><span>You</span><span>${fmtDT(t.created_at)}</span></div><div class="pre break">${esc(t.message)}</div></div>
                ${(t.replies || []).map((rp) => `<div class="msg mt ${rp.sender === 'admin' ? 'admin' : ''}"><div class="who"><span>${rp.sender === 'admin' ? 'Owner Support' : 'You'}</span><span>${fmtDT(rp.created_at)}</span></div><div class="pre break">${esc(rp.body)}</div></div>`).join('')}
                ${t.status !== 'closed'
                  ? `<form class="mt" data-form="ticket-reply" data-id="${esc(t.id)}">
                      <div class="field mb0"><label>Reply</label><textarea name="message" required minlength="2" maxlength="2000" placeholder="Type your reply..."></textarea></div>
                      <div class="mt"><button class="btn sm" type="submit">Send reply</button></div>
                    </form>`
                  : '<div class="hint mt">This ticket is closed. Open a new ticket if you still need help.</div>'}
              </article>`).join('')}
            </div>`
          : empty('🎧', 'No support tickets yet.')}
      </section>
    </div>`;
  };

  /* -------------------------------- PROFILE -------------------------------- */
  RENDER.profile = async (view) => {
    const u = state.user;
    const initial = String(u.player_name || u.name || 'U').trim().charAt(0).toUpperCase();
    view.innerHTML = `
    <div class="stack">
      <div><h1 class="h2 mb0">⚙️ Profile</h1><div class="small muted">Your player identity, Free Fire UID and payout details.</div></div>

      <section class="hero">
        <div class="row top">
          <span class="avatar">${esc(initial)}</span>
          <div class="grow">
            <div class="h2 mb0">${esc(u.player_name || u.name)}</div>
            <div class="small muted">${esc(u.name)} · ${esc(u.email)}</div>
            <div class="chip-row mt">
              <span class="badge solid mono">User ID ${esc(u.user_id)}</span>
              <span class="badge b-blue mono">FF UID ${esc(u.ff_uid)}</span>
            </div>
          </div>
        </div>
      </section>

      <div class="grid-2">
        <section class="card">
          <div class="card-head"><h2 class="card-title">✏️ Edit profile</h2></div>
          <form data-form="profile">
            <div class="form-grid">
              <div class="field span-2"><label>Full name</label><input name="name" required minlength="2" maxlength="80" value="${esc(u.name || '')}"></div>
              <div class="field"><label>Free Fire player name</label><input name="player_name" required minlength="2" maxlength="40" value="${esc(u.player_name || '')}"></div>
              <div class="field"><label>Free Fire UID</label><input name="ff_uid" required minlength="4" maxlength="30" value="${esc(u.ff_uid || '')}"></div>
              <div class="field"><label>Phone (optional)</label><input name="phone" maxlength="20" value="${esc(u.phone || '')}" placeholder="+91 ..."></div>
              <div class="field"><label>Payout UPI ID (optional)</label><input name="upi_id" maxlength="80" value="${esc(u.upi_id || '')}" placeholder="yourname@bank"></div>
            </div>
            <button class="btn" type="submit">Save profile</button>
          </form>
          <div class="hint mt">Your User ID (${esc(u.user_id)}) and email are permanent. UPI ID is used as the default payout address for prize withdrawals.</div>
        </section>

        <section class="card">
          <div class="card-head"><h2 class="card-title">🔐 Change password</h2></div>
          <form data-form="password">
            <div class="field"><label>Current password</label><input name="current_password" type="password" required autocomplete="current-password"></div>
            <div class="field"><label>New password (min 8 characters)</label><input name="new_password" type="password" required minlength="8" autocomplete="new-password"></div>
            <div class="field"><label>Confirm new password</label><input name="confirm_password" type="password" required minlength="8" autocomplete="new-password"></div>
            <button class="btn ghost" type="submit">Update password</button>
          </form>
          <div class="divider"></div>
          <div class="h3">Session</div>
          <div class="btn-row">
            <button class="btn danger sm" type="button" data-action="logout">Logout</button>
            <a class="btn ghost sm" href="/admin">Owner Admin Panel</a>
          </div>
          <div class="hint mt">Member since ${fmtFull(u.created_at)}</div>
        </section>
      </div>
    </div>`;
  };

  /* ------------------------------ NOTIFICATIONS ------------------------------ */
  RENDER.notifications = async (view) => {
    const r = await api('/notifications');
    const list = r.notifications || [];
    const unread = list.filter((n) => !n.read).length;
    state.unread = unread;
    view.innerHTML = `
    <div class="stack">
      <div class="row between wrap-row">
        <div><h1 class="h2 mb0">🔔 Notifications</h1><div class="small muted">${unread > 0 ? esc(unread) + ' unread update(s)' : 'You are all caught up'}</div></div>
        ${unread > 0 ? '<button class="btn sm ghost" type="button" data-action="read-all">Mark all as read</button>' : ''}
      </div>
      ${list.length
        ? `<div class="stack">
            ${list.map((n) => `<div class="card ${n.read ? '' : 'unread'}">
              <div class="row between wrap-row"><span class="badge">${esc(kindLabel(n.kind))}</span><span class="tiny dim">${fmtDT(n.created_at)}</span></div>
              <div class="h3 mt">${esc(n.title)}</div>
              <div class="small muted pre">${esc(n.body)}</div>
              ${n.read ? '' : `<div class="mt"><button class="btn xs ghost" type="button" data-action="mark-read" data-id="${esc(n.id)}">Mark as read</button></div>`}
            </div>`).join('')}
          </div>`
        : empty('🔔', 'No notifications yet. Updates about teams, payments, matches and prizes appear here.')}
    </div>`;
  };

  /* ------------------------------- event wiring ------------------------------- */
  async function handleAction(el) {
    const action = el.dataset.action;

    if (action === 'goto') { goTab(el.dataset.tab); return; }
    if (action === 'open-tournament') { state.tab = 'tournaments'; state.detail = el.dataset.id; window.scrollTo(0, 0); render(); return; }
    if (action === 'close-detail') { state.detail = null; renderTab(); return; }

    if (action === 'auth-mode' || action === 'auth-focus') {
      state.authMode = el.dataset.mode === 'register' ? 'register' : 'login';
      const card = $('#auth-card');
      if (card) {
        card.innerHTML = authCardHtml();
        if (action === 'auth-focus') card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const first = card.querySelector('input');
        if (first) setTimeout(() => first.focus(), 60);
      }
      return;
    }

    if (action === 'logout') {
      try { await api('/auth/logout', { method: 'POST', body: {} }); } catch (e) { /* ignore */ }
      state.user = null; state.unread = 0; state.detail = null; state.tab = 'home';
      try { history.replaceState(null, '', '/'); } catch (e) { /* ignore */ }
      render();
      toast('Logged out');
      return;
    }

    if (action === 'reload-tab') { renderTab(); return; }
    if (action === 'close-modal') { closeModal(); return; }
    if (action === 'show-img') { openImage(el.dataset.src, el.dataset.cap); return; }
    if (action === 'copy') { if (el.dataset.text) copyText(el.dataset.text); return; }

    /* ----- tournaments ----- */
    if (action === 'register-tournament') {
      el.disabled = true;
      try {
        const r = await api('/tournaments/' + encodeURIComponent(el.dataset.id) + '/register', { method: 'POST', body: {} });
        toast('Team registered — complete the payment to confirm');
        await renderTab();
        const reg = r.registration || {};
        if (reg.status === 'approved') toast('Team registered and confirmed');
      } catch (e) { handleErr(e); el.disabled = false; }
      return;
    }
    if (action === 'cancel-registration') {
      if (!window.confirm('Withdraw this tournament registration?')) return;
      try {
        await api('/registrations/' + encodeURIComponent(el.dataset.id) + '/cancel', { method: 'POST', body: {} });
        toast('Registration withdrawn');
        await renderTab();
      } catch (e) { handleErr(e); }
      return;
    }

    /* ----- team ----- */
    if (action === 'join-team') {
      el.disabled = true;
      try {
        const r = await api('/teams/join', { method: 'POST', body: { team_id: Number(el.dataset.id) } });
        toast(r.joined ? 'Joined the team!' : (r.message || 'Join request sent to the captain'));
        await renderTab();
      } catch (e) { handleErr(e); el.disabled = false; }
      return;
    }
    if (action === 'approve-request' || action === 'reject-request') {
      el.disabled = true;
      try {
        await api('/teams/requests/' + encodeURIComponent(el.dataset.id) + '/review', { method: 'POST', body: { approve: action === 'approve-request' } });
        toast(action === 'approve-request' ? 'Player added to the team' : 'Request rejected');
        await renderTab();
      } catch (e) { handleErr(e); el.disabled = false; }
      return;
    }
    if (action === 'remove-member') {
      if (!window.confirm('Remove this player from your team?')) return;
      try {
        await api('/teams/' + encodeURIComponent(el.dataset.team) + '/members/' + encodeURIComponent(el.dataset.user), { method: 'DELETE' });
        toast('Player removed');
        await renderTab();
      } catch (e) { handleErr(e); }
      return;
    }
    if (action === 'leave-team') {
      if (!window.confirm('Leave your team? If you are the captain, the team may be disbanded.')) return;
      try {
        const r = await api('/teams/leave', { method: 'POST', body: {} });
        toast(r.disbanded ? 'Team disbanded' : 'You left the team');
        await renderTab();
      } catch (e) { handleErr(e); }
      return;
    }
    if (action === 'rotate-invite') {
      if (!window.confirm('Generate a new invite code? The old code stops working.')) return;
      try {
        await api('/teams/' + encodeURIComponent(el.dataset.id) + '/invite/rotate', { method: 'POST', body: {} });
        toast('New invite code generated');
        await renderTab();
      } catch (e) { handleErr(e); }
      return;
    }

    /* ----- notifications ----- */
    if (action === 'mark-read') {
      try {
        await api('/notifications/' + encodeURIComponent(el.dataset.id) + '/read', { method: 'POST', body: {} });
        await renderTab();
        refreshHeader();
      } catch (e) { handleErr(e); }
      return;
    }
    if (action === 'read-all') {
      try {
        await api('/notifications/read-all', { method: 'POST', body: {} });
        toast('All notifications marked as read');
        state.unread = 0;
        render();
      } catch (e) { handleErr(e); }
      return;
    }
  }

  // Refresh the bell counter without a full re-render.
  async function refreshHeader() {
    try {
      const me = await api('/auth/me');
      state.unread = me.unread_notifications || 0;
      const bell = $('.icon-btn[data-tab="notifications"]');
      if (bell) bell.innerHTML = '🔔' + (state.unread > 0 ? `<span class="dot">${state.unread > 99 ? '99+' : state.unread}</span>` : '');
    } catch (e) { /* ignore */ }
  }

  function handleErr(e) {
    if (e && e.status === 401) {
      state.user = null;
      closeModal();
      render();
      toast('Session expired — please login again', true);
      return;
    }
    toast((e && e.message) || 'Something went wrong', true);
  }

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (el) {
      // modal backdrop click closes only when clicking the backdrop itself
      if (el.classList.contains('modal-backdrop') && ev.target !== el) return;
      if (!el.closest('.modal')) {
        // click outside handled below for backdrop
      }
      ev.preventDefault();
      Promise.resolve(handleAction(el)).catch(handleErr);
      return;
    }
    // click on the modal backdrop itself (it has no data-action) closes
    const bd = ev.target.closest('.modal-backdrop');
    if (bd && ev.target === bd) closeModal();
  });

  document.addEventListener('submit', async (ev) => {
    const form = ev.target.closest('form[data-form]');
    if (!form) return;
    ev.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await handleSubmit(form.dataset.form, form);
    } catch (e) {
      handleErr(e);
    } finally {
      delete form.dataset.busy;
      if (btn && document.body.contains(btn)) btn.disabled = false;
    }
  });

  async function handleSubmit(kind, form) {
    const v = values(form);

    if (kind === 'login') {
      if (!v.email || !v.password) throw new Error('Enter your email and password');
      const r = await api('/auth/login', { method: 'POST', body: { email: v.email, password: v.password } });
      state.user = r.user;
      state.unread = 0; state.tab = 'home'; state.detail = null;
      try { history.replaceState(null, '', '#/home'); } catch (e) { /* ignore */ }
      render();
      toast('Welcome back, ' + (state.user.player_name || state.user.name));
      return;
    }

    if (kind === 'register') {
      if (!v.name || !v.email || !v.player_name || !v.ff_uid || !v.password) throw new Error('Please fill in all required fields');
      if (v.password.length < 8) throw new Error('Password must be at least 8 characters');
      if (v.password !== v.confirm_password) throw new Error('Passwords do not match');
      const r = await api('/auth/register', {
        method: 'POST',
        body: { name: v.name, email: v.email, phone: v.phone || '', password: v.password, player_name: v.player_name, ff_uid: v.ff_uid },
      });
      state.user = r.user;
      state.unread = 0; state.tab = 'home'; state.detail = null;
      try { history.replaceState(null, '', '#/home'); } catch (e) { /* ignore */ }
      render();
      toast('Account created — welcome to ' + brand() + '!');
      return;
    }

    if (kind === 'create-team') {
      if (!v.name) throw new Error('Enter a team name');
      await api('/teams', { method: 'POST', body: { name: v.name } });
      toast('Team created — share your invite code with your squad');
      await renderTab();
      return;
    }

    if (kind === 'join-code') {
      if (!v.invite_code) throw new Error('Enter the invite code');
      const r = await api('/teams/join', { method: 'POST', body: { invite_code: v.invite_code } });
      toast(r.joined ? 'Joined the team!' : (r.message || 'Join request sent to the captain'));
      await renderTab();
      return;
    }

    if (kind === 'rename-team') {
      if (!v.name) throw new Error('Team name is required');
      await api('/teams/' + encodeURIComponent(form.dataset.id), { method: 'PATCH', body: { name: v.name } });
      toast('Team name updated');
      await renderTab();
      return;
    }

    if (kind === 'payment') {
      const regId = form.dataset.reg;
      const fileInput = form.querySelector('input[name="screenshot"]');
      if (!fileInput || !fileInput.files || !fileInput.files[0]) throw new Error('Attach a clear screenshot of your payment');
      const fd = new FormData();
      fd.append('screenshot', fileInput.files[0]);
      fd.append('method', v.method || 'UPI');
      fd.append('txn_id', v.txn_id || '');
      fd.append('note', v.note || '');
      const r = await api('/registrations/' + encodeURIComponent(regId) + '/payment', { method: 'POST', form: fd });
      toast(r.message || 'Payment submitted — awaiting owner verification');
      await renderTab();
      return;
    }

    if (kind === 'match-shot') {
      const matchId = form.dataset.id;
      const fileInput = form.querySelector('input[name="screenshot"]');
      if (!fileInput || !fileInput.files || !fileInput.files[0]) throw new Error('Attach the result screenshot');
      const fd = new FormData();
      fd.append('screenshot', fileInput.files[0]);
      fd.append('note', v.note || '');
      const r = await api('/matches/' + encodeURIComponent(matchId) + '/screenshots', { method: 'POST', form: fd });
      toast(r.message || 'Result screenshot uploaded — awaiting owner verification');
      await renderTab();
      return;
    }

    if (kind === 'withdraw') {
      const amount = Number(v.amount);
      if (!amount || amount < 1) throw new Error('Enter a valid withdrawal amount');
      await api('/withdrawals', { method: 'POST', body: { amount, method: v.method || 'UPI', upi_id: v.upi_id || '' } });
      toast('Withdrawal request submitted — awaiting owner review');
      await renderTab();
      return;
    }

    if (kind === 'ticket-new') {
      if (!v.subject || !v.message) throw new Error('Subject and message are required');
      await api('/support/tickets', { method: 'POST', body: { subject: v.subject, category: v.category || 'general', message: v.message } });
      toast('Support ticket created');
      await renderTab();
      return;
    }

    if (kind === 'ticket-reply') {
      if (!v.message) throw new Error('Type your reply');
      await api('/support/tickets/' + encodeURIComponent(form.dataset.id) + '/messages', { method: 'POST', body: { message: v.message } });
      toast('Reply sent');
      await renderTab();
      return;
    }

    if (kind === 'profile') {
      const r = await api('/me/profile', {
        method: 'PATCH',
        body: { name: v.name, phone: v.phone || '', player_name: v.player_name, ff_uid: v.ff_uid, upi_id: v.upi_id || '' },
      });
      state.user = r.user;
      render();
      toast('Profile updated');
      return;
    }

    if (kind === 'password') {
      if (!v.current_password || !v.new_password) throw new Error('Fill in your current and new password');
      if (v.new_password.length < 8) throw new Error('New password must be at least 8 characters');
      if (v.new_password !== v.confirm_password) throw new Error('New passwords do not match');
      await api('/me/password', { method: 'POST', body: { current_password: v.current_password, new_password: v.new_password } });
      form.reset();
      toast('Password updated');
      return;
    }

    throw new Error('Unknown form action');
  }

  /* --------------------------------- boot --------------------------------- */
  async function boot() {
    try {
      const s = await api('/settings/public');
      state.settings = s.settings || s || {};
    } catch (e) { /* defaults */ }
    try {
      const me = await api('/auth/me');
      if (me.user) { state.user = me.user; state.unread = me.unread_notifications || 0; }
    } catch (e) { /* not logged in */ }

    const hash = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
    if (state.user && TABS.some((t) => t.id === hash)) state.tab = hash;
    render();
  }

  window.addEventListener('hashchange', () => {
    if (!state.user) return;
    const hash = (location.hash || '').replace(/^#\/?/, '');
    if (TABS.some((t) => t.id === hash) && hash !== state.tab) {
      state.tab = hash; state.detail = null; render();
    }
  });

  boot();
})();
