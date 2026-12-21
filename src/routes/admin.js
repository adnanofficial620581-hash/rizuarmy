import express from 'express';
import crypto from 'node:crypto';
import { all, get, run, tx, getSetting, setSetting } from '../db.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  requireAdmin,
  loadAdmin,
  logAdminAction,
} from '../auth.js';
import {
  HttpError,
  requireString,
  optionalString,
  toInt,
  isUpiId,
  isEmail,
  parseDate,
  parseOptionalDate,
  nowIso,
  toCsv,
} from '../util.js';

const router = express.Router();

function notify(userId, title, body, kind = 'info') {
  run('INSERT INTO notifications (user_id, title, body, kind, created_at) VALUES (?, ?, ?, ?, ?)', userId, title, body, kind, nowIso());
}

function notifyTeam(teamId, title, body, kind = 'info') {
  for (const m of all('SELECT user_id FROM team_members WHERE team_id = ?', teamId)) {
    notify(m.user_id, title, body, kind);
  }
}

function notifyTournamentTeams(tournamentId, title, body, kind = 'info', statuses = ['approved', 'under_review', 'pending_payment']) {
  const ph = statuses.map(() => '?').join(',');
  const rows = all(`SELECT user_id FROM registrations WHERE tournament_id = ? AND status IN (${ph})`, tournamentId, ...statuses);
  for (const r of new Set(rows.map((x) => x.user_id))) notify(r, title, body, kind);
}

function logAct(req, action, details) {
  logAdminAction(req, action, details);
}

/* ---------------- ADMIN AUTH & FIRST-TIME SETUP ---------------- */
router.get('/setup-status', (req, res) => {
  const count = get('SELECT COUNT(*) AS c FROM admins').c;
  res.json({ needs_setup: count === 0 });
});

router.post('/setup', (req, res) => {
  if (get('SELECT COUNT(*) AS c FROM admins').c > 0) throw new HttpError(403, 'Admin account is already configured');
  const body = req.body || {};
  const username = requireString(body.username, 'Admin username', { min: 3, max: 30 });
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) throw new HttpError(400, 'Username may contain letters, numbers and . _ - only');
  const password = requireString(body.password, 'Password', { min: 8, max: 100 });
  const r = run('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)', username, hashPassword(password), nowIso());
  createSession(req, res, 'admin', r.lastId);
  run('INSERT INTO admin_logs (admin_id, action, details, ip, created_at) VALUES (?, ?, ?, ?, ?)', r.lastId, 'admin.setup', `Owner account "${username}" created`, req.ip || '', nowIso());
  res.status(201).json({ ok: true, admin: { id: r.lastId, username } });
});

router.post('/login', (req, res) => {
  const body = req.body || {};
  const username = requireString(body.username, 'Username', { min: 1, max: 40 });
  const password = requireString(body.password, 'Password', { min: 1, max: 100 });
  const admin = get('SELECT * FROM admins WHERE username = ? COLLATE NOCASE', username);
  if (!admin || !verifyPassword(password, admin.password_hash)) {
    throw new HttpError(401, 'Invalid admin username or password');
  }
  createSession(req, res, 'admin', admin.id);
  run('INSERT INTO admin_logs (admin_id, action, details, ip, created_at) VALUES (?, ?, ?, ?, ?)', admin.id, 'admin.login', 'Signed in', req.ip || '', nowIso());
  res.json({ admin: { id: admin.id, username: admin.username } });
});

router.post('/logout', (req, res) => {
  destroySession(req, res, 'admin');
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  const admin = loadAdmin(req);
  if (!admin) return res.json({ admin: null });
  res.json({ admin: { id: admin.id, username: admin.username, created_at: admin.created_at } });
});

router.post('/password', requireAdmin, (req, res) => {
  const body = req.body || {};
  const current = requireString(body.current_password, 'Current password', { min: 1, max: 100 });
  const next = requireString(body.new_password, 'New password', { min: 8, max: 100 });
  if (!verifyPassword(current, req.admin.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  run('UPDATE admins SET password_hash = ? WHERE id = ?', hashPassword(next), req.admin.id);
  logAct(req, 'admin.password_change', 'Admin password changed');
  res.json({ ok: true });
});

/* From here on: admin auth required */
router.use(requireAdmin);

/* ---------------- DASHBOARD ---------------- */
router.get('/dashboard', (req, res) => {
  const c = (sql, ...p) => get(sql, ...p).c;
  const s = (sql, ...p) => Number(get(sql, ...p).s || 0);
  const since30 = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();

  const metrics = {
    total_users: c('SELECT COUNT(*) AS c FROM users'),
    active_users: c("SELECT COUNT(*) AS c FROM users WHERE status = 'active' AND last_login_at >= ?", since30),
    suspended_users: c("SELECT COUNT(*) AS c FROM users WHERE status <> 'active'"),
    total_teams: c('SELECT COUNT(*) AS c FROM teams'),
    total_tournaments: c('SELECT COUNT(*) AS c FROM tournaments'),
    live_tournaments: c("SELECT COUNT(*) AS c FROM tournaments WHERE status IN ('open','closed','live')"),
    upcoming_matches: c("SELECT COUNT(*) AS c FROM matches WHERE status IN ('upcoming','live')"),
    completed_matches: c("SELECT COUNT(*) AS c FROM matches WHERE status = 'completed'"),
    pending_payments: c("SELECT COUNT(*) AS c FROM payments WHERE status = 'pending'"),
    pending_payments_amount: s("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE status = 'pending'"),
    pending_screenshots: c("SELECT COUNT(*) AS c FROM match_screenshots WHERE status = 'pending'"),
    pending_registrations: c("SELECT COUNT(*) AS c FROM registrations WHERE status IN ('pending_approval','under_review')"),
    verified_winners: c("SELECT COUNT(*) AS c FROM prizes WHERE status IN ('approved','paid')"),
    verified_prizes_amount: s("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE status IN ('approved','paid')"),
    pending_prizes: c("SELECT COUNT(*) AS c FROM prizes WHERE status = 'pending'"),
    pending_prizes_amount: s("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE status = 'pending'"),
    pending_withdrawals: c("SELECT COUNT(*) AS c FROM withdrawals WHERE status IN ('pending','approved','processing')"),
    pending_withdrawals_amount: s("SELECT COALESCE(SUM(amount),0) AS s FROM withdrawals WHERE status IN ('pending','approved','processing')"),
    open_tickets: c("SELECT COUNT(*) AS c FROM support_tickets WHERE status <> 'closed'"),
    pending_refunds: c("SELECT COUNT(*) AS c FROM refunds WHERE status = 'pending'"),
    pending_refunds_amount: s("SELECT COALESCE(SUM(amount),0) AS s FROM refunds WHERE status = 'pending'"),
    registration_collections: s("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE status = 'verified'"),
    collections_this_month: s("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE status = 'verified' AND verified_at >= ?", monthStart),
    sponsor_funds_announced: s("SELECT COALESCE(SUM(sponsor_amount),0) AS s FROM tournaments"),
    prizes_paid: s("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE status = 'paid'"),
    withdrawals_paid: s("SELECT COALESCE(SUM(amount),0) AS s FROM withdrawals WHERE status = 'paid'"),
    refunds_processed: s("SELECT COALESCE(SUM(amount),0) AS s FROM refunds WHERE status = 'processed'"),
  };

  const recent_payments = all(
    `SELECT p.id, p.amount, p.txn_id, p.method, p.status, p.created_at, u.player_name, u.user_id AS user_code, t.title AS tournament_title, tms.name AS team_name
     FROM payments p JOIN users u ON u.id = p.user_id JOIN tournaments t ON t.id = p.tournament_id
     JOIN registrations r ON r.id = p.registration_id JOIN teams tms ON tms.id = r.team_id
     ORDER BY p.id DESC LIMIT 6`
  );
  const recent_screenshots = all(
    `SELECT ms.id, ms.file, ms.status, ms.created_at, m.match_code, tms.name AS team_name, t.title AS tournament_title
     FROM match_screenshots ms JOIN matches m ON m.id = ms.match_id JOIN teams tms ON tms.id = ms.team_id
     JOIN tournaments t ON t.id = m.tournament_id ORDER BY ms.id DESC LIMIT 6`
  );
  const upcoming = all(
    `SELECT m.id, m.match_code, m.round, m.scheduled_at, m.status, ta.name AS team_a, tb.name AS team_b, t.title AS tournament_title
     FROM matches m JOIN teams ta ON ta.id = m.team_a_id JOIN teams tb ON tb.id = m.team_b_id JOIN tournaments t ON t.id = m.tournament_id
     WHERE m.status IN ('upcoming','live') ORDER BY m.scheduled_at ASC LIMIT 5`
  );
  res.json({ metrics, recent_payments, recent_screenshots, upcoming });
});

/* ---------------- SETTINGS ---------------- */
router.get('/settings', (req, res) => {
  const keys = ['brand_name', 'brand_tagline', 'upi_id', 'upi_name', 'payment_methods', 'payment_instructions', 'support_email', 'support_phone', 'support_hours', 'min_withdrawal'];
  const out = {};
  for (const k of keys) out[k] = getSetting(k, '');
  res.json({ settings: out });
});

router.put('/settings', (req, res) => {
  const body = req.body || {};
  const brand_name = requireString(body.brand_name ?? getSetting('brand_name', ''), 'Brand name', { min: 2, max: 40 });
  const brand_tagline = optionalString(body.brand_tagline, 'Brand tagline', { max: 80 });
  const upi_id = optionalString(body.upi_id, 'UPI ID', { max: 80 });
  if (upi_id && !isUpiId(upi_id)) throw new HttpError(400, 'UPI ID looks invalid (example: rixuu@upi)');
  const upi_name = optionalString(body.upi_name, 'UPI account name', { max: 80 });
  const payment_methods = requireString(body.payment_methods ?? getSetting('payment_methods', 'UPI'), 'Payment methods', { min: 2, max: 120 });
  const payment_instructions = optionalString(body.payment_instructions, 'Payment instructions', { max: 2000 });
  const support_email = optionalString(body.support_email, 'Support email', { max: 120 });
  if (support_email && !isEmail(support_email)) throw new HttpError(400, 'Support email is invalid');
  const support_phone = optionalString(body.support_phone, 'Support phone', { max: 30 });
  const support_hours = optionalString(body.support_hours, 'Support hours', { max: 80 });
  const min_withdrawal = toInt(body.min_withdrawal ?? getSetting('min_withdrawal', '100'), 'Minimum withdrawal', { min: 0, max: 100000 });

  const values = { brand_name, brand_tagline, upi_id, upi_name, payment_methods, payment_instructions, support_email, support_phone, support_hours, min_withdrawal: String(min_withdrawal) };
  tx(() => {
    for (const [k, v] of Object.entries(values)) setSetting(k, v);
  });
  logAct(req, 'settings.update', 'Payment and brand settings updated');
  res.json({ ok: true, settings: values });
});

/* ---------------- USERS ---------------- */
router.get('/users', (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  let sql = 'SELECT * FROM users';
  const where = [];
  const params = [];
  if (q) {
    where.push('(name LIKE ? OR email LIKE ? OR player_name LIKE ? OR ff_uid LIKE ? OR user_id LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY id DESC LIMIT 300';
  const users = all(sql, ...params).map((u) => ({
    id: u.id,
    user_id: u.user_id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    player_name: u.player_name,
    ff_uid: u.ff_uid,
    upi_id: u.upi_id,
    status: u.status,
    created_at: u.created_at,
    last_login_at: u.last_login_at,
    team: get('SELECT t.id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ?', u.id) || null,
  }));
  res.json({ users });
});

router.get('/users/:id', (req, res) => {
  const id = toInt(req.params.id, 'User ID', { min: 1 });
  const u = get('SELECT * FROM users WHERE id = ?', id);
  if (!u) throw new HttpError(404, 'User not found');
  const team = get('SELECT t.* FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ?', id) || null;
  const teamMembers = team
    ? all('SELECT u.id, u.user_code_dummy_dummy AS x FROM users u WHERE 1 = 0', [])
    : [];
  const members = team
    ? all('SELECT u.id, u.user_id AS user_code, u.player_name, u.ff_uid, u.name FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.team_id = ?', team.id)
    : [];
  const registrations = all(
    `SELECT r.id, r.status, r.created_at, r.note, t.title AS tournament_title, t.entry_fee, tms.name AS team_name
     FROM registrations r JOIN tournaments t ON t.id = r.tournament_id JOIN teams tms ON tms.id = r.team_id
     WHERE r.user_id = ? OR r.team_id IN (SELECT team_id FROM team_members WHERE user_id = ?) ORDER BY r.id DESC LIMIT 50`,
    id, id
  );
  const payments = all(
    `SELECT p.id, p.amount, p.status, p.txn_id, p.method, p.screenshot, p.created_at, p.verified_at, t.title AS tournament_title
     FROM payments p JOIN tournaments t ON t.id = p.tournament_id WHERE p.user_id = ? ORDER BY p.id DESC LIMIT 50`,
    id
  );
  const prizes = all(
    `SELECT p.id, p.amount, p.position, p.status, p.payment_ref, p.created_at, t.title AS tournament_title, tms.name AS team_name
     FROM prizes p JOIN tournaments t ON t.id = p.tournament_id JOIN teams tms ON tms.id = p.team_id WHERE p.user_id = ? ORDER BY p.id DESC`,
    id
  );
  const withdrawals = all(
    'SELECT id, amount, method, upi_id, status, payment_ref, note, created_at, paid_at FROM withdrawals WHERE user_id = ? ORDER BY id DESC',
    id
  );
  res.json({
    user: { id: u.id, user_id: u.user_id, name: u.name, email: u.email, phone: u.phone, player_name: u.player_name, ff_uid: u.ff_uid, upi_id: u.upi_id, status: u.status, created_at: u.created_at, last_login_at: u.last_login_at },
    team: team ? { ...team, members } : null,
    registrations,
    payments,
    prizes,
    withdrawals,
  });
});

router.patch('/users/:id/status', (req, res) => {
  const id = toInt(req.params.id, 'User ID', { min: 1 });
  const u = get('SELECT * FROM users WHERE id = ?', id);
  if (!u) throw new HttpError(404, 'User not found');
  const status = requireString((req.body || {}).status, 'Status', { min: 6, max: 12 });
  if (!['active', 'suspended'].includes(status)) throw new HttpError(400, 'Status must be active or suspended');
  run('UPDATE users SET status = ? WHERE id = ?', status, id);
  if (status === 'suspended') run("DELETE FROM sessions WHERE role = 'user' AND subject_id = ?", id);
  notify(id, status === 'suspended' ? 'Account suspended' : 'Account re-activated', status === 'suspended'
    ? 'Your account has been suspended by the admin. Contact support for details.'
    : 'Your account has been re-activated. You can now log in again.', 'account');
  logAct(req, 'user.status', `User ${u.user_id} (${u.email}) set to ${status}`);
  res.json({ ok: true });
});

/* ---------------- TOURNAMENTS ---------------- */
function adminTournament(t) {
  return {
    ...t,
    registered_teams: get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status = 'approved'", t.id).c,
    pending_teams: get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status IN ('pending_payment','under_review','pending_approval')", t.id).c,
    total_registrations: get('SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ?', t.id).c,
    verified_collection: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE tournament_id = ? AND status = 'verified'", t.id).s),
    pending_collection: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE tournament_id = ? AND status = 'pending'", t.id).s),
    matches: get('SELECT COUNT(*) AS c FROM matches WHERE tournament_id = ?', t.id).c,
    prizes_total: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE tournament_id = ? AND status IN ('pending','approved','paid')", t.id).s),
  };
}

router.get('/tournaments', (req, res) => {
  const rows = all('SELECT * FROM tournaments ORDER BY scheduled_at DESC');
  res.json({ tournaments: rows.map(adminTournament) });
});

function parseTournamentBody(body, existing) {
  const title = requireString(body.title ?? existing?.title, 'Tournament title', { min: 3, max: 80 });
  const description = optionalString(body.description ?? existing?.description ?? '', 'Description', { max: 2000 });
  const team_size = toInt(body.team_size ?? existing?.team_size ?? 4, 'Team size', { min: 2, max: 10 });
  const entry_fee = toInt(body.entry_fee ?? existing?.entry_fee ?? 0, 'Entry fee', { min: 0, max: 100000 });
  const prize_pool = toInt(body.prize_pool ?? existing?.prize_pool ?? 0, 'Prize pool', { min: 0, max: 10000000 });
  const first_prize = toInt(body.first_prize ?? existing?.first_prize ?? 0, 'First prize', { min: 0, max: 10000000 });
  const prize_details = optionalString(body.prize_details ?? existing?.prize_details ?? '', 'Prize details', { max: 1000 });
  const sponsor_name = optionalString(body.sponsor_name ?? existing?.sponsor_name ?? '', 'Sponsor name', { max: 80 });
  const sponsor_amount = toInt(body.sponsor_amount ?? existing?.sponsor_amount ?? 0, 'Sponsor amount', { min: 0, max: 10000000 });
  const scheduled_at = parseDate(body.scheduled_at ?? existing?.scheduled_at, 'Tournament date & time');
  const registration_deadline = body.registration_deadline !== undefined
    ? parseOptionalDate(body.registration_deadline, 'Registration deadline')
    : existing?.registration_deadline ?? null;
  if (registration_deadline && new Date(registration_deadline).getTime() >= new Date(scheduled_at).getTime()) {
    throw new HttpError(400, 'Registration deadline must be before the tournament start time');
  }
  const max_teams = toInt(body.max_teams ?? existing?.max_teams ?? 16, 'Maximum teams', { min: 2, max: 64 });
  const rules = optionalString(body.rules ?? existing?.rules ?? '', 'Rules', { max: 4000 });
  return { title, description, team_size, entry_fee, prize_pool, first_prize, prize_details, sponsor_name, sponsor_amount, scheduled_at, registration_deadline, max_teams, rules };
}

router.post('/tournaments', (req, res) => {
  const v = parseTournamentBody(req.body || {}, null);
  const now = nowIso();
  const r = run(
    `INSERT INTO tournaments (title, description, team_size, entry_fee, prize_pool, first_prize, prize_details, sponsor_name, sponsor_amount, scheduled_at, registration_deadline, max_teams, rules, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    v.title, v.description, v.team_size, v.entry_fee, v.prize_pool, v.first_prize, v.prize_details, v.sponsor_name, v.sponsor_amount, v.scheduled_at, v.registration_deadline, v.max_teams, v.rules, now, now
  );
  logAct(req, 'tournament.create', `Created tournament #${r.lastId} "${v.title}"`);
  res.status(201).json({ tournament: adminTournament(get('SELECT * FROM tournaments WHERE id = ?', r.lastId)) });
});

router.patch('/tournaments/:id', (req, res) => {
  const id = toInt(req.params.id, 'Tournament ID', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  const v = parseTournamentBody(req.body || {}, t);
  const status = (req.body || {}).status !== undefined ? requireString((req.body || {}).status, 'Status', { min: 3, max: 12 }) : t.status;
  if (!['draft', 'open', 'closed', 'live', 'completed', 'cancelled'].includes(status)) throw new HttpError(400, 'Invalid tournament status');
  if (t.status === 'cancelled' && status !== 'cancelled') throw new HttpError(400, 'A cancelled tournament cannot be re-opened. Create a new tournament instead.');
  if (v.team_size !== t.team_size) {
    const matchCount = get('SELECT COUNT(*) AS c FROM matches WHERE tournament_id = ?', id).c;
    if (matchCount > 0) throw new HttpError(400, 'Team size cannot change after matches are scheduled');
  }
  run(
    `UPDATE tournaments SET title=?, description=?, team_size=?, entry_fee=?, prize_pool=?, first_prize=?, prize_details=?, sponsor_name=?, sponsor_amount=?, scheduled_at=?, registration_deadline=?, max_teams=?, rules=?, status=?, updated_at=? WHERE id=?`,
    v.title, v.description, v.team_size, v.entry_fee, v.prize_pool, v.first_prize, v.prize_details, v.sponsor_name, v.sponsor_amount, v.scheduled_at, v.registration_deadline, v.max_teams, v.rules, status, nowIso(), id
  );
  if (status === 'cancelled' && t.status !== 'cancelled') {
    cancelTournamentEffects(req, t);
  }
  logAct(req, 'tournament.update', `Updated tournament #${id} "${v.title}" (status ${status})`);
  res.json({ tournament: adminTournament(get('SELECT * FROM tournaments WHERE id = ?', id)) });
});

function cancelTournamentEffects(req, t) {
  // Refund verified payments; cancel open matches; notify teams.
  const verified = all("SELECT * FROM payments WHERE tournament_id = ? AND status = 'verified'", t.id);
  for (const p of verified) {
    const existing = get('SELECT id FROM refunds WHERE payment_id = ?', p.id);
    if (!existing) {
      run(
        'INSERT INTO refunds (registration_id, tournament_id, user_id, payment_id, amount, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        p.registration_id, t.id, p.user_id, p.id, p.amount, 'pending', `Tournament "${t.title}" cancelled by admin`, nowIso()
      );
      notify(p.user_id, 'Refund initiated', `"${t.title}" was cancelled. Your ₹${p.amount} entry fee refund has been queued and will be processed by the owner.`, 'refund');
    }
  }
  run("UPDATE matches SET status = 'cancelled' WHERE tournament_id = ? AND status IN ('upcoming','live')", t.id);
  run("UPDATE registrations SET status = 'cancelled', note = 'Tournament cancelled', reviewed_at = ? WHERE tournament_id = ? AND status IN ('pending_payment','pending_approval','under_review')", nowIso(), t.id);
  notifyTournamentTeams(t.id, 'Tournament cancelled', `"${t.title}" has been cancelled. Verified entry fees will be refunded.`, 'tournament', ['approved']);
}

router.delete('/tournaments/:id', (req, res) => {
  const id = toInt(req.params.id, 'Tournament ID', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  const regs = get('SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ?', id).c;
  const pays = get('SELECT COUNT(*) AS c FROM payments WHERE tournament_id = ?', id).c;
  const prizes = get('SELECT COUNT(*) AS c FROM prizes WHERE tournament_id = ?', id).c;
  if (regs > 0 || pays > 0 || prizes > 0) {
    throw new HttpError(400, 'This tournament has registrations, payments or prize records. Cancel it instead to keep the financial history.');
  }
  run('DELETE FROM matches WHERE tournament_id = ?', id);
  run('DELETE FROM announcements WHERE tournament_id = ?', id);
  run('DELETE FROM tournaments WHERE id = ?', id);
  logAct(req, 'tournament.delete', `Deleted tournament #${id} "${t.title}"`);
  res.json({ ok: true });
});

/* ---------------- REGISTRATIONS ---------------- */
router.get('/registrations', (req, res) => {
  const tournamentId = req.query.tournament_id ? toInt(req.query.tournament_id, 'Tournament ID', { min: 1 }) : null;
  const status = String(req.query.status || '').trim();
  const where = [];
  const params = [];
  if (tournamentId) {
    where.push('r.tournament_id = ?');
    params.push(tournamentId);
  }
  if (status) {
    where.push('r.status = ?');
    params.push(status);
  }
  const sql = `SELECT r.*, t.title AS tournament_title, t.entry_fee, t.scheduled_at,
                 tms.name AS team_name, u.user_id AS captain_code, u.player_name AS captain_player, u.name AS captain_name, u.phone AS captain_phone,
                 (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = r.team_id) AS member_count,
                 (SELECT id FROM payments p WHERE p.registration_id = r.id ORDER BY p.id DESC LIMIT 1) AS latest_payment_id,
                 (SELECT status FROM payments p WHERE p.registration_id = r.id ORDER BY p.id DESC LIMIT 1) AS latest_payment_status
               FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
               JOIN teams tms ON tms.id = r.team_id JOIN users u ON u.id = r.user_id
               ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY r.id DESC LIMIT 300`;
  res.json({ registrations: all(sql, ...params) });
});

router.post('/registrations/:id/approve', (req, res) => {
  const id = toInt(req.params.id, 'Registration ID', { min: 1 });
  const reg = get('SELECT * FROM registrations WHERE id = ?', id);
  if (!reg) throw new HttpError(404, 'Registration not found');
  const t = get('SELECT * FROM tournaments WHERE id = ?', reg.tournament_id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  if (t.status === 'cancelled' || t.status === 'completed') throw new HttpError(400, 'This tournament is closed');
  if (reg.status === 'approved') throw new HttpError(400, 'Registration is already approved');
  if (reg.status === 'rejected' || reg.status === 'cancelled') throw new HttpError(400, 'A rejected or cancelled registration cannot be approved. Ask the team to register again.');
  if (Number(t.entry_fee) > 0) {
    const verified = get("SELECT id FROM payments WHERE registration_id = ? AND status = 'verified'", id);
    if (!verified) {
      throw new HttpError(400, 'Payment must be verified first. Verify the payment proof before approving this registration.');
    }
    // Registration is approved automatically when its payment is verified; nothing else to do.
    run("UPDATE registrations SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ?", nowIso(), req.admin.id, id);
  }
  const approvedCount = get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status = 'approved' AND id <> ?", t.id, id).c;
  if (approvedCount >= t.max_teams) throw new HttpError(400, 'Tournament is already full');
  run("UPDATE registrations SET status = 'approved', note = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?", optionalString((req.body || {}).note, 'Note', { max: 300 }), nowIso(), req.admin.id, id);
  for (const m of all('SELECT user_id FROM team_members WHERE team_id = ?', reg.team_id)) {
    notify(m.user_id, 'Registration approved 🎉', `Team "${get('SELECT name FROM teams WHERE id = ?', reg.team_id).name}" is confirmed for "${t.title}". Match schedule and Room ID will appear in your Matches tab.`, 'tournament');
  }
  logAct(req, 'registration.approve', `Approved registration #${id} for "${t.title}"`);
  res.json({ ok: true });
});

router.post('/registrations/:id/reject', (req, res) => {
  const id = toInt(req.params.id, 'Registration ID', { min: 1 });
  const reg = get('SELECT * FROM registrations WHERE id = ?', id);
  if (!reg) throw new HttpError(404, 'Registration not found');
  if (reg.status === 'approved') throw new HttpError(400, 'Approved registrations cannot be rejected. Cancel the tournament if needed.');
  if (['rejected', 'cancelled'].includes(reg.status)) throw new HttpError(400, 'Registration is already closed');
  const note = optionalString((req.body || {}).note, 'Reason', { max: 300 }) || 'Rejected by admin';
  const t = get('SELECT * FROM tournaments WHERE id = ?', reg.tournament_id);
  tx(() => {
    run("UPDATE registrations SET status = 'rejected', note = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?", note, nowIso(), req.admin.id, id);
    // Any pending payments become rejected, verified payment would need refund -> create pending refund
    const verified = all("SELECT * FROM payments WHERE registration_id = ? AND status = 'verified'", id);
    for (const p of verified) {
      if (!get('SELECT id FROM refunds WHERE payment_id = ?', p.id)) {
        run(
          'INSERT INTO refunds (registration_id, tournament_id, user_id, payment_id, amount, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          id, reg.tournament_id, reg.user_id, p.id, p.amount, 'pending', `Registration rejected: ${note}`, nowIso()
        );
      }
    }
    run("UPDATE payments SET status = 'rejected', admin_note = ? WHERE registration_id = ? AND status = 'pending'", `Registration rejected: ${note}`, id);
  });
  notify(reg.user_id, 'Registration rejected', `Registration for "${t.title}" was rejected. Reason: ${note}`, 'tournament');
  logAct(req, 'registration.reject', `Rejected registration #${id} for "${t.title}": ${note}`);
  res.json({ ok: true });
});

/* ---------------- PAYMENTS ---------------- */
router.get('/payments', (req, res) => {
  const status = String(req.query.status || '').trim();
  const tournamentId = req.query.tournament_id ? toInt(req.query.tournament_id, 'Tournament ID', { min: 1 }) : null;
  const where = [];
  const params = [];
  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (tournamentId) {
    where.push('p.tournament_id = ?');
    params.push(tournamentId);
  }
  const rows = all(
    `SELECT p.*, u.user_id AS user_code, u.name AS user_name, u.player_name, u.email, u.phone,
            t.title AS tournament_title, tms.name AS team_name, r.status AS registration_status
     FROM payments p JOIN users u ON u.id = p.user_id JOIN tournaments t ON t.id = p.tournament_id
     JOIN registrations r ON r.id = p.registration_id JOIN teams tms ON tms.id = r.team_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.id DESC LIMIT 300`,
    ...params
  );
  res.json({ payments: rows });
});

router.post('/payments/:id/verify', (req, res) => {
  const id = toInt(req.params.id, 'Payment ID', { min: 1 });
  const p = get('SELECT * FROM payments WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Payment not found');
  if (p.status !== 'pending') throw new HttpError(400, `This payment is already ${p.status}`);
  const reg = get('SELECT * FROM registrations WHERE id = ?', p.registration_id);
  if (!reg) throw new HttpError(404, 'Registration not found');
  const t = get('SELECT * FROM tournaments WHERE id = ?', p.tournament_id);
  if (!t || t.status === 'cancelled' || t.status === 'completed') throw new HttpError(400, 'This tournament no longer accepts payment verification');
  if (reg.status === 'rejected' || reg.status === 'cancelled') throw new HttpError(400, 'The registration was already rejected/cancelled');
  const dup = get("SELECT p2.id, tms.name AS team_name FROM payments p2 JOIN registrations r2 ON r2.id = p2.registration_id JOIN teams tms ON tms.id = r2.team_id WHERE p2.txn_id = ? AND p2.status = 'verified' AND p2.id <> ?", p.txn_id, id);
  if (dup) throw new HttpError(400, `This transaction ID is already verified on another payment (team "${dup.team_name}"). Check for a duplicate UTR.`);
  if (reg.status !== 'approved') {
    const approved = get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status = 'approved'", t.id).c;
    if (approved >= t.max_teams) throw new HttpError(400, 'Tournament is full. Reject this payment and refund the team instead.');
  }
  const note = optionalString((req.body || {}).note, 'Note', { max: 300 });
  const now = nowIso();
  tx(() => {
    run("UPDATE payments SET status = 'verified', admin_note = ?, verified_at = ?, verified_by = ? WHERE id = ?", note, now, req.admin.id, id);
    run("UPDATE registrations SET status = 'approved', note = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?", note, now, req.admin.id, p.registration_id);
  });
  for (const m of all('SELECT user_id FROM team_members WHERE team_id = ?', reg.team_id)) {
    notify(m.user_id, 'Payment verified ✅', `Your ₹${p.amount} entry fee for "${t.title}" is verified. Team "${get('SELECT name FROM teams WHERE id = ?', reg.team_id).name}" is confirmed. Match details will appear in your Matches tab.`, 'payment');
  }
  logAct(req, 'payment.verify', `Verified payment #${id} of ₹${p.amount} (UTR ${p.txn_id}) for "${t.title}"`);
  res.json({ ok: true });
});

router.post('/payments/:id/reject', (req, res) => {
  const id = toInt(req.params.id, 'Payment ID', { min: 1 });
  const p = get('SELECT * FROM payments WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Payment not found');
  if (p.status !== 'pending') throw new HttpError(400, `This payment is already ${p.status}`);
  const reg = get('SELECT * FROM registrations WHERE id = ?', p.registration_id);
  const t = get('SELECT * FROM tournaments WHERE id = ?', p.tournament_id);
  const note = optionalString((req.body || {}).note, 'Reason', { max: 300 }) || 'Payment could not be verified';
  tx(() => {
    run("UPDATE payments SET status = 'rejected', admin_note = ?, verified_at = ?, verified_by = ? WHERE id = ?", note, nowIso(), req.admin.id, id);
    if (reg && reg.status === 'under_review') run("UPDATE registrations SET status = 'pending_payment', note = ? WHERE id = ?", note, reg.id);
  });
  if (reg) {
    notify(reg.user_id, 'Payment rejected ❌', `Your payment for "${t ? t.title : 'the tournament'}" was rejected. Reason: ${note}. You can submit a new payment proof from the registration page.`, 'payment');
  }
  logAct(req, 'payment.reject', `Rejected payment #${id} (UTR ${p.txn_id}): ${note}`);
  res.json({ ok: true });
});

/* ---------------- MATCHES ---------------- */
function adminMatch(m) {
  return {
    ...m,
    tournament_title: (get('SELECT title FROM tournaments WHERE id = ?', m.tournament_id) || {}).title || '',
    team_a: get('SELECT id, name FROM teams WHERE id = ?', m.team_a_id),
    team_b: get('SELECT id, name FROM teams WHERE id = ?', m.team_b_id),
    winner_team: m.winner_team_id ? get('SELECT id, name FROM teams WHERE id = ?', m.winner_team_id) : null,
    pending_screenshots: get("SELECT COUNT(*) AS c FROM match_screenshots WHERE match_id = ? AND status = 'pending'", m.id).c,
    screenshot_count: get('SELECT COUNT(*) AS c FROM match_screenshots WHERE match_id = ?', m.id).c,
  };
}

function generateMatchCode() {
  for (let i = 0; i < 20; i++) {
    const code = `FF4V-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    if (!get('SELECT id FROM matches WHERE match_code = ?', code)) return code;
  }
  throw new HttpError(500, 'Could not generate a unique match ID, please retry');
}

router.get('/matches', (req, res) => {
  const tournamentId = req.query.tournament_id ? toInt(req.query.tournament_id, 'Tournament ID', { min: 1 }) : null;
  const rows = tournamentId
    ? all('SELECT * FROM matches WHERE tournament_id = ? ORDER BY scheduled_at ASC, id ASC', tournamentId)
    : all('SELECT * FROM matches ORDER BY CASE WHEN status IN (\'upcoming\',\'live\') THEN 0 ELSE 1 END, scheduled_at ASC LIMIT 300');
  res.json({ matches: rows.map(adminMatch) });
});

function validateMatchTeams(tournament, teamAId, teamBId, excludeMatchId = null) {
  if (teamAId === teamBId) throw new HttpError(400, 'A team cannot play against itself');
  for (const [label, tid] of [['Team A', teamAId], ['Team B', teamBId]]) {
    const team = get('SELECT * FROM teams WHERE id = ?', tid);
    if (!team) throw new HttpError(400, `${label} not found`);
    const reg = get("SELECT status FROM registrations WHERE tournament_id = ? AND team_id = ?", tournament.id, tid);
    if (!reg || reg.status !== 'approved') throw new HttpError(400, `${label} ("${team.name}") is not an approved team in this tournament`);
  }
  if (excludeMatchId) {
    const clash = get(
      `SELECT id FROM matches WHERE tournament_id = ? AND id <> ? AND status IN ('upcoming','live')
         AND (team_a_id IN (?, ?) OR team_b_id IN (?, ?))`,
      tournament.id, excludeMatchId, teamAId, teamBId, teamAId, teamBId
    );
    if (clash) throw new HttpError(400, 'One of these teams is already scheduled in another active match for this tournament');
  }
}

router.post('/matches', (req, res) => {
  const body = req.body || {};
  const tournament_id = toInt(body.tournament_id, 'Tournament', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', tournament_id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  if (t.status === 'cancelled') throw new HttpError(400, 'Cannot schedule matches in a cancelled tournament');
  const team_a_id = toInt(body.team_a_id, 'Team A', { min: 1 });
  const team_b_id = toInt(body.team_b_id, 'Team B', { min: 1 });
  validateMatchTeams(t, team_a_id, team_b_id);
  const round = requireString(body.round || 'Round 1', 'Round', { min: 2, max: 40 });
  const scheduled_at = parseDate(body.scheduled_at || t.scheduled_at, 'Match date & time');
  const room_id = optionalString(body.room_id, 'Room ID', { max: 40 });
  const room_pass = optionalString(body.room_password, 'Room password', { max: 40 });
  if (!!room_id !== !!room_pass) throw new HttpError(400, 'Enter both Room ID and Room password, or leave both empty');
  const match_code = generateMatchCode();
  const r = run(
    `INSERT INTO matches (match_code, tournament_id, round, team_a_id, team_b_id, scheduled_at, status, room_id, room_pass, room_shared_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'upcoming', ?, ?, ?, ?)`,
    match_code, tournament_id, round, team_a_id, team_b_id, scheduled_at, room_id, room_pass, room_id ? nowIso() : null, nowIso()
  );
  if (room_id) {
    notifyTeam(team_a_id, 'Room ID released', `Room details for ${match_code} (${t.title}) are now available in your Matches tab.`, 'match');
    notifyTeam(team_b_id, 'Room ID released', `Room details for ${match_code} (${t.title}) are now available in your Matches tab.`, 'match');
  }
  logAct(req, 'match.create', `Created match ${match_code} in "${t.title}"`);
  res.status(201).json({ match: adminMatch(get('SELECT * FROM matches WHERE id = ?', r.lastId)) });
});

router.post('/tournaments/:id/auto-schedule', (req, res) => {
  const id = toInt(req.params.id, 'Tournament ID', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  if (t.status === 'cancelled') throw new HttpError(400, 'Cannot schedule a cancelled tournament');
  const round = requireString((req.body || {}).round || 'Round 1', 'Round', { min: 2, max: 40 });
  const teams = all(
    `SELECT r.team_id, tms.name FROM registrations r JOIN teams tms ON tms.id = r.team_id
     WHERE r.tournament_id = ? AND r.status = 'approved'
       AND r.team_id NOT IN (SELECT team_a_id FROM matches WHERE tournament_id = ? AND status IN ('upcoming','live') UNION SELECT team_b_id FROM matches WHERE tournament_id = ? AND status IN ('upcoming','live'))`,
    id, id, id
  );
  if (teams.length < 2) throw new HttpError(400, 'At least 2 approved teams without an active match are needed to auto-schedule');
  // shuffle
  for (let i = teams.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [teams[i], teams[j]] = [teams[j], teams[i]];
  }
  const base = new Date(t.scheduled_at).getTime() > Date.now() ? new Date(t.scheduled_at).getTime() : Date.now() + 30 * 60 * 1000;
  const created = [];
  tx(() => {
    for (let i = 0; i + 1 < teams.length; i += 2) {
      const code = generateMatchCode();
      const at = new Date(base + (i / 2) * 45 * 60 * 1000).toISOString();
      const r = run(
        `INSERT INTO matches (match_code, tournament_id, round, team_a_id, team_b_id, scheduled_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'upcoming', ?)`,
        code, id, round, teams[i].team_id, teams[i + 1].team_id, at, nowIso()
      );
      created.push(r.lastId);
    }
  });
  for (const mid of created) {
    const m = get('SELECT * FROM matches WHERE id = ?', mid);
    notifyTeam(m.team_a_id, 'New match scheduled', `Your match ${m.match_code} in "${t.title}" is scheduled. Open Matches for details.`, 'match');
    notifyTeam(m.team_b_id, 'New match scheduled', `Your match ${m.match_code} in "${t.title}" is scheduled. Open Matches for details.`, 'match');
  }
  logAct(req, 'match.auto_schedule', `Auto-scheduled ${created.length} match(es) for "${t.title}"`);
  const unpaired = teams.length % 2;
  res.status(201).json({
    created: created.map((mid) => adminMatch(get('SELECT * FROM matches WHERE id = ?', mid))),
    unpaired_teams: unpaired,
  });
});

router.patch('/matches/:id', (req, res) => {
  const id = toInt(req.params.id, 'Match ID', { min: 1 });
  const m = get('SELECT * FROM matches WHERE id = ?', id);
  if (!m) throw new HttpError(404, 'Match not found');
  const t = get('SELECT * FROM tournaments WHERE id = ?', m.tournament_id);
  const body = req.body || {};
  const team_a_id = body.team_a_id !== undefined ? toInt(body.team_a_id, 'Team A', { min: 1 }) : m.team_a_id;
  const team_b_id = body.team_b_id !== undefined ? toInt(body.team_b_id, 'Team B', { min: 1 }) : m.team_b_id;
  if (team_a_id !== m.team_a_id || team_b_id !== m.team_b_id) validateMatchTeams(t, team_a_id, team_b_id, id);
  const round = body.round !== undefined ? requireString(body.round, 'Round', { min: 2, max: 40 }) : m.round;
  const scheduled_at = body.scheduled_at !== undefined ? parseDate(body.scheduled_at, 'Match date & time') : m.scheduled_at;
  const room_id = body.room_id !== undefined ? optionalString(body.room_id, 'Room ID', { max: 40 }) : m.room_id;
  const room_pass = body.room_password !== undefined ? optionalString(body.room_password, 'Room password', { max: 40 }) : m.room_pass;
  if (!!room_id !== !!room_pass) throw new HttpError(400, 'Enter both Room ID and Room password, or leave both empty');
  const status = body.status !== undefined ? requireString(body.status, 'Status', { min: 3, max: 12 }) : m.status;
  if (!['upcoming', 'live', 'completed', 'cancelled'].includes(status)) throw new HttpError(400, 'Invalid match status');
  const roomChanged = room_id !== m.room_id || room_pass !== m.room_pass;
  run(
    `UPDATE matches SET round = ?, team_a_id = ?, team_b_id = ?, scheduled_at = ?, room_id = ?, room_pass = ?, room_shared_at = ?, status = ? WHERE id = ?`,
    round, team_a_id, team_b_id, scheduled_at, room_id, room_pass, roomChanged && room_id ? nowIso() : m.room_shared_at, status, id
  );
  if (roomChanged && room_id) {
    notifyTeam(team_a_id, 'Room ID updated', `Room details for ${m.match_code} were updated. Check the Matches tab.`, 'match');
    notifyTeam(team_b_id, 'Room ID updated', `Room details for ${m.match_code} were updated. Check the Matches tab.`, 'match');
  }
  if (status !== m.status && ['live', 'cancelled', 'completed'].includes(status)) {
    const msg = status === 'live' ? `${m.match_code} is now LIVE. Join the room now!` : status === 'cancelled' ? `${m.match_code} has been cancelled.` : `${m.match_code} is marked completed.`;
    notifyTeam(team_a_id, 'Match update', msg, 'match');
    notifyTeam(team_b_id, 'Match update', msg, 'match');
  }
  logAct(req, 'match.update', `Updated match ${m.match_code} (status ${status})`);
  res.json({ match: adminMatch(get('SELECT * FROM matches WHERE id = ?', id)) });
});

router.post('/matches/:id/declare-winner', (req, res) => {
  const id = toInt(req.params.id, 'Match ID', { min: 1 });
  const m = get('SELECT * FROM matches WHERE id = ?', id);
  if (!m) throw new HttpError(404, 'Match not found');
  if (m.status === 'cancelled') throw new HttpError(400, 'A cancelled match cannot have a winner');
  const body = req.body || {};
  const winner_team_id = toInt(body.winner_team_id, 'Winner team', { min: 1 });
  if (winner_team_id !== m.team_a_id && winner_team_id !== m.team_b_id) throw new HttpError(400, 'Winner must be one of the two teams in this match');
  const note = optionalString(body.result_note, 'Result note', { max: 300 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', m.tournament_id);
  run("UPDATE matches SET status = 'completed', winner_team_id = ?, result_note = ?, completed_at = ?, declared_by = ? WHERE id = ?", winner_team_id, note, nowIso(), req.admin.id, id);
  const wn = get('SELECT name FROM teams WHERE id = ?', winner_team_id).name;
  const loser = winner_team_id === m.team_a_id ? m.team_b_id : m.team_a_id;
  notifyTeam(winner_team_id, `Winner declared 🏆`, `Your team won match ${m.match_code} in "${t.title}".`, 'match');
  notifyTeam(loser, 'Match result declared', `Match ${m.match_code} in "${t.title}" was won by "${wn}".`, 'match');
  logAct(req, 'match.declare_winner', `Declared "${wn}" winner of ${m.match_code}`);
  res.json({ match: adminMatch(get('SELECT * FROM matches WHERE id = ?', id)) });
});

/* ---------------- MATCH SCREENSHOTS ---------------- */
router.get('/screenshots', (req, res) => {
  const status = String(req.query.status || '').trim();
  const rows = all(
    `SELECT ms.*, m.match_code, m.status AS match_status, ta.name AS team_a, tb.name AS team_b,
            tms.name AS team_name, t.title AS tournament_title, u.player_name AS uploaded_by_name
     FROM match_screenshots ms JOIN matches m ON m.id = ms.match_id JOIN teams tms ON tms.id = ms.team_id
     JOIN teams ta ON ta.id = m.team_a_id JOIN teams tb ON tb.id = m.team_b_id
     JOIN tournaments t ON t.id = m.tournament_id JOIN users u ON u.id = ms.uploaded_by
     ${status ? 'WHERE ms.status = ?' : ''}
     ORDER BY CASE WHEN ms.status = 'pending' THEN 0 ELSE 1 END, ms.id DESC LIMIT 300`,
    ...(status ? [status] : [])
  );
  res.json({ screenshots: rows });
});

router.post('/screenshots/:id/review', (req, res) => {
  const id = toInt(req.params.id, 'Screenshot ID', { min: 1 });
  const s = get('SELECT * FROM match_screenshots WHERE id = ?', id);
  if (!s) throw new HttpError(404, 'Screenshot not found');
  if (s.status !== 'pending') throw new HttpError(400, `This screenshot is already ${s.status}`);
  const approve = (req.body || {}).approve === true || (req.body || {}).action === 'approve';
  const note = optionalString((req.body || {}).note, 'Note', { max: 300 });
  run('UPDATE match_screenshots SET status = ?, admin_note = ?, verified_by = ?, verified_at = ? WHERE id = ?', approve ? 'verified' : 'rejected', note, req.admin.id, nowIso(), id);
  const m = get('SELECT * FROM matches WHERE id = ?', s.match_id);
  const teamName = get('SELECT name FROM teams WHERE id = ?', s.team_id).name;
  notifyTeam(s.team_id, approve ? 'Result screenshot verified ✅' : 'Result screenshot rejected', approve
    ? `Your result screenshot for ${m.match_code} was verified.`
    : `Your result screenshot for ${m.match_code} was rejected. ${note ? 'Reason: ' + note : 'Please upload a clearer screenshot.'}`, 'match');
  logAct(req, approve ? 'screenshot.verify' : 'screenshot.reject', `Screenshot #${id} of ${teamName} for ${m.match_code}`);
  res.json({ ok: true });
});

/* ---------------- PRIZES ---------------- */
router.get('/prizes', (req, res) => {
  const rows = all(
    `SELECT p.*, t.title AS tournament_title, tms.name AS team_name, u.player_name, u.user_id AS user_code, u.upi_id AS user_upi
     FROM prizes p JOIN tournaments t ON t.id = p.tournament_id JOIN teams tms ON tms.id = p.team_id JOIN users u ON u.id = p.user_id
     ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.id DESC LIMIT 300`
  );
  res.json({ prizes: rows });
});

router.post('/tournaments/:id/prizes', (req, res) => {
  const id = toInt(req.params.id, 'Tournament ID', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  const body = req.body || {};
  const team_id = toInt(body.team_id, 'Winning team', { min: 1 });
  const reg = get("SELECT * FROM registrations WHERE tournament_id = ? AND team_id = ? AND status = 'approved'", id, team_id);
  if (!reg) throw new HttpError(400, 'Only an approved team of this tournament can receive a prize');
  const position = toInt(body.position ?? 1, 'Position', { min: 1, max: 64 });
  const amount = toInt(body.amount, 'Prize amount', { min: 1, max: 10000000 });
  const note = optionalString(body.note, 'Note', { max: 300 });
  const dup = get('SELECT id FROM prizes WHERE tournament_id = ? AND team_id = ? AND position = ?', id, team_id, position);
  if (dup) throw new HttpError(409, 'A prize for this team and position already exists');
  const r = run(
    "INSERT INTO prizes (tournament_id, team_id, user_id, position, amount, status, note, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
    id, team_id, reg.user_id, position, amount, note, nowIso()
  );
  notify(reg.user_id, 'Prize announced (pending approval)', `Team "${get('SELECT name FROM teams WHERE id = ?', team_id).name}" is listed for position #${position} in "${t.title}" with a ₹${amount} prize. It becomes withdrawable after owner approval.`, 'prize');
  logAct(req, 'prize.create', `Prize #${r.lastId} ₹${amount} for team #${team_id} in "${t.title}" (pending)`);
  res.status(201).json({ prize: get('SELECT * FROM prizes WHERE id = ?', r.lastId) });
});

router.post('/prizes/:id/approve', (req, res) => {
  const id = toInt(req.params.id, 'Prize ID', { min: 1 });
  const p = get('SELECT * FROM prizes WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Prize not found');
  if (p.status !== 'pending') throw new HttpError(400, `This prize is already ${p.status}`);
  const note = optionalString((req.body || {}).note, 'Note', { max: 300 });
  run("UPDATE prizes SET status = 'approved', note = CASE WHEN ? <> '' THEN ? ELSE note END, approved_at = ?, approved_by = ? WHERE id = ?", note, note, nowIso(), req.admin.id, id);
  const t = get('SELECT title FROM tournaments WHERE id = ?', p.tournament_id);
  notify(p.user_id, 'Prize approved 💰', `Your ₹${p.amount} prize for "${t.title}" is approved and now available in your Withdrawals balance.`, 'prize');
  logAct(req, 'prize.approve', `Approved prize #${id} of ₹${p.amount}`);
  res.json({ prize: get('SELECT * FROM prizes WHERE id = ?', id) });
});

router.post('/prizes/:id/reject', (req, res) => {
  const id = toInt(req.params.id, 'Prize ID', { min: 1 });
  const p = get('SELECT * FROM prizes WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Prize not found');
  if (p.status !== 'pending') throw new HttpError(400, `This prize is already ${p.status}`);
  const note = optionalString((req.body || {}).note, 'Reason', { max: 300 }) || 'Rejected by admin';
  run("UPDATE prizes SET status = 'rejected', note = ?, approved_at = ?, approved_by = ? WHERE id = ?", note, nowIso(), req.admin.id, id);
  notify(p.user_id, 'Prize rejected', `Your prize entry for "${(get('SELECT title FROM tournaments WHERE id = ?', p.tournament_id) || {}).title}" was rejected. Reason: ${note}`, 'prize');
  logAct(req, 'prize.reject', `Rejected prize #${id}: ${note}`);
  res.json({ ok: true });
});

router.post('/prizes/:id/pay', (req, res) => {
  const id = toInt(req.params.id, 'Prize ID', { min: 1 });
  const p = get('SELECT * FROM prizes WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Prize not found');
  if (p.status !== 'approved') throw new HttpError(400, 'Only approved prizes can be marked as paid directly');
  const body = req.body || {};
  const payment_ref = requireString(body.payment_ref, 'Payment reference', { min: 3, max: 80 });
  const committed = Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM withdrawals WHERE user_id = ? AND status IN ('pending','approved','processing','paid')", p.user_id).s);
  const otherApproved = Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE user_id = ? AND status = 'approved' AND id <> ?", p.user_id, id).s);
  if (committed > otherApproved) throw new HttpError(400, 'This user has pending withdrawal requests that already cover this prize amount. Process the withdrawal instead or reject it first.');
  run("UPDATE prizes SET status = 'paid', payment_ref = ?, paid_at = ? WHERE id = ?", payment_ref, nowIso(), id);
  notify(p.user_id, 'Prize paid 🎉', `Your ₹${p.amount} prize was paid directly. Payment reference: ${payment_ref}.`, 'prize');
  logAct(req, 'prize.pay', `Marked prize #${id} (₹${p.amount}) paid, ref ${payment_ref}`);
  res.json({ prize: get('SELECT * FROM prizes WHERE id = ?', id) });
});

/* ---------------- WITHDRAWALS ---------------- */
router.get('/withdrawals', (req, res) => {
  const status = String(req.query.status || '').trim();
  const rows = all(
    `SELECT w.*, u.user_id AS user_code, u.name AS user_name, u.player_name, u.email, u.phone,
            (SELECT COALESCE(SUM(amount),0) FROM prizes p WHERE p.user_id = w.user_id AND p.status = 'approved') AS approved_prizes
     FROM withdrawals w JOIN users u ON u.id = w.user_id
     ${status ? 'WHERE w.status = ?' : ''}
     ORDER BY CASE WHEN w.status IN ('pending','approved','processing') THEN 0 ELSE 1 END, w.id DESC LIMIT 300`,
    ...(status ? [status] : [])
  );
  res.json({ withdrawals: rows });
});

router.post('/withdrawals/:id/status', (req, res) => {
  const id = toInt(req.params.id, 'Withdrawal ID', { min: 1 });
  const w = get('SELECT * FROM withdrawals WHERE id = ?', id);
  if (!w) throw new HttpError(404, 'Withdrawal request not found');
  const body = req.body || {};
  const next = requireString(body.status, 'Status', { min: 2, max: 12 });
  const payment_ref = optionalString(body.payment_ref, 'Payment reference', { max: 80 });
  const note = optionalString(body.note, 'Note', { max: 300 });
  const flow = {
    pending: ['approved', 'rejected'],
    approved: ['processing', 'rejected'],
    processing: ['paid', 'rejected'],
    paid: [],
    rejected: [],
  };
  if (!flow[w.status] || !flow[w.status].includes(next)) {
    throw new HttpError(400, `A ${w.status} withdrawal cannot be changed to ${next}`);
  }
  if (next === 'paid' && !payment_ref) throw new HttpError(400, 'Enter the UPI payment reference number before marking as paid');
  if (next !== 'rejected' && w.status === 'pending' && next === 'approved') {
    // Re-verify balance at approval time
    const approved = Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE user_id = ? AND status = 'approved'", w.user_id).s);
    const committed = Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM withdrawals WHERE user_id = ? AND status IN ('pending','approved','processing','paid') AND id <> ?", w.user_id, id).s);
    if (w.amount > approved - committed) throw new HttpError(400, 'User does not have enough approved prize balance for this withdrawal');
  }
  const now = nowIso();
  run(
    'UPDATE withdrawals SET status = ?, payment_ref = CASE WHEN ? <> \'\' THEN ? ELSE payment_ref END, note = CASE WHEN ? <> \'\' THEN ? ELSE note END, reviewed_at = ?, reviewed_by = ?, paid_at = CASE WHEN ? = \'paid\' THEN ? ELSE paid_at END WHERE id = ?',
    next, payment_ref, payment_ref, note, note, now, req.admin.id, next, now, id
  );
  const messages = {
    approved: ['Withdrawal approved', `Your ₹${w.amount} withdrawal request is approved and will be processed soon.`],
    processing: ['Withdrawal processing', `Your ₹${w.amount} withdrawal is being processed to ${w.upi_id}.`],
    paid: ['Withdrawal paid ✅', `₹${w.amount} was sent to ${w.upi_id}. Payment reference: ${payment_ref}.`],
    rejected: ['Withdrawal rejected', `Your ₹${w.amount} withdrawal was rejected. ${note ? 'Reason: ' + note : 'Please contact support.'}`],
  };
  notify(w.user_id, messages[next][0], messages[next][1], 'withdrawal');
  logAct(req, `withdrawal.${next}`, `Withdrawal #${id} (₹${w.amount}) ${w.status} → ${next}${payment_ref ? ', ref ' + payment_ref : ''}`);
  res.json({ withdrawal: get('SELECT * FROM withdrawals WHERE id = ?', id) });
});

/* ---------------- REFUNDS ---------------- */
router.get('/refunds', (req, res) => {
  const rows = all(
    `SELECT rf.*, u.user_id AS user_code, u.name AS user_name, u.player_name, t.title AS tournament_title,
            tms.name AS team_name, p.txn_id
     FROM refunds rf JOIN users u ON u.id = rf.user_id JOIN tournaments t ON t.id = rf.tournament_id
     JOIN registrations r ON r.id = rf.registration_id JOIN teams tms ON tms.id = r.team_id
     JOIN payments p ON p.id = rf.payment_id
     ORDER BY CASE WHEN rf.status = 'pending' THEN 0 ELSE 1 END, rf.id DESC LIMIT 300`
  );
  res.json({ refunds: rows });
});

router.post('/refunds/:id/process', (req, res) => {
  const id = toInt(req.params.id, 'Refund ID', { min: 1 });
  const rf = get('SELECT * FROM refunds WHERE id = ?', id);
  if (!rf) throw new HttpError(404, 'Refund record not found');
  if (rf.status !== 'pending') throw new HttpError(400, 'This refund was already processed');
  const body = req.body || {};
  const refund_ref = requireString(body.refund_ref ?? body.payment_ref, 'Refund reference', { min: 3, max: 80 });
  const note = optionalString(body.note, 'Note', { max: 300 });
  run("UPDATE refunds SET status = 'processed', refund_ref = ?, note = CASE WHEN ? <> '' THEN ? ELSE note END, processed_at = ?, processed_by = ? WHERE id = ?", refund_ref, note, note, nowIso(), req.admin.id, id);
  const t = get('SELECT title FROM tournaments WHERE id = ?', rf.tournament_id);
  notify(rf.user_id, 'Refund processed 💸', `Your ₹${rf.amount} refund for "${t.title}" was sent. Refund reference: ${refund_ref}.`, 'refund');
  logAct(req, 'refund.process', `Processed refund #${id} ₹${rf.amount}, ref ${refund_ref}`);
  res.json({ refund: get('SELECT * FROM refunds WHERE id = ?', id) });
});

/* ---------------- ANNOUNCEMENTS ---------------- */
router.get('/announcements', (req, res) => {
  const rows = all('SELECT a.*, t.title AS tournament_title FROM announcements a LEFT JOIN tournaments t ON t.id = a.tournament_id ORDER BY a.id DESC LIMIT 200');
  res.json({ announcements: rows.map((a) => ({ ...a, published: !!a.published })) });
});

router.post('/announcements', (req, res) => {
  const body = req.body || {};
  const title = requireString(body.title, 'Title', { min: 3, max: 100 });
  const text = requireString(body.body, 'Message', { min: 3, max: 2000 });
  const kind = requireString(body.kind || 'general', 'Type', { min: 3, max: 20 });
  if (!['general', 'winner', 'tournament', 'important'].includes(kind)) throw new HttpError(400, 'Invalid announcement type');
  const tournament_id = body.tournament_id ? toInt(body.tournament_id, 'Tournament', { min: 1 }) : null;
  if (tournament_id && !get('SELECT id FROM tournaments WHERE id = ?', tournament_id)) throw new HttpError(404, 'Tournament not found');
  const publish = body.published !== false;
  const r = run('INSERT INTO announcements (title, body, kind, tournament_id, published, created_at) VALUES (?, ?, ?, ?, ?, ?)', title, text, kind, tournament_id, publish ? 1 : 0, nowIso());
  if (publish) {
    for (const u of all("SELECT id FROM users WHERE status = 'active'")) notify(u.id, title, text.slice(0, 280), kind === 'winner' ? 'winner' : 'announcement');
  }
  logAct(req, 'announcement.create', `Created announcement #${r.lastId} "${title}"`);
  res.status(201).json({ announcement: get('SELECT * FROM announcements WHERE id = ?', r.lastId) });
});

router.patch('/announcements/:id', (req, res) => {
  const id = toInt(req.params.id, 'Announcement ID', { min: 1 });
  const a = get('SELECT * FROM announcements WHERE id = ?', id);
  if (!a) throw new HttpError(404, 'Announcement not found');
  const body = req.body || {};
  const title = requireString(body.title ?? a.title, 'Title', { min: 3, max: 100 });
  const text = requireString(body.body ?? a.body, 'Message', { min: 3, max: 2000 });
  const kind = requireString(body.kind ?? a.kind, 'Type', { min: 3, max: 20 });
  if (!['general', 'winner', 'tournament', 'important'].includes(kind)) throw new HttpError(400, 'Invalid announcement type');
  const published = body.published === undefined ? a.published : body.published ? 1 : 0;
  run('UPDATE announcements SET title = ?, body = ?, kind = ?, published = ? WHERE id = ?', title, text, kind, published, id);
  logAct(req, 'announcement.update', `Updated announcement #${id}`);
  res.json({ announcement: get('SELECT * FROM announcements WHERE id = ?', id) });
});

router.delete('/announcements/:id', (req, res) => {
  const id = toInt(req.params.id, 'Announcement ID', { min: 1 });
  const a = get('SELECT * FROM announcements WHERE id = ?', id);
  if (!a) throw new HttpError(404, 'Announcement not found');
  run('DELETE FROM announcements WHERE id = ?', id);
  logAct(req, 'announcement.delete', `Deleted announcement #${id} "${a.title}"`);
  res.json({ ok: true });
});

/* ---------------- SUPPORT ---------------- */
router.get('/support/tickets', (req, res) => {
  const status = String(req.query.status || '').trim();
  const rows = all(
    `SELECT st.*, u.user_id AS user_code, u.name AS user_name, u.email, u.player_name
     FROM support_tickets st JOIN users u ON u.id = st.user_id
     ${status ? 'WHERE st.status = ?' : ''}
     ORDER BY CASE WHEN st.status <> 'closed' THEN 0 ELSE 1 END, st.updated_at DESC LIMIT 300`,
    ...(status ? [status] : [])
  );
  res.json({ tickets: rows.map((t) => ({ ...t, replies: all('SELECT id, sender, body, created_at FROM support_replies WHERE ticket_id = ? ORDER BY id ASC', t.id) })) });
});

router.post('/support/tickets/:id/reply', (req, res) => {
  const id = toInt(req.params.id, 'Ticket ID', { min: 1 });
  const t = get('SELECT * FROM support_tickets WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Ticket not found');
  const message = requireString((req.body || {}).message, 'Reply', { min: 2, max: 2000 });
  const close = (req.body || {}).close === true;
  tx(() => {
    run('INSERT INTO support_replies (ticket_id, sender, body, created_at) VALUES (?, ?, ?, ?)', id, 'admin', message, nowIso());
    run('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?', close ? 'closed' : 'answered', nowIso(), id);
  });
  notify(t.user_id, 'Support replied to your ticket', `Ticket #${id} "${t.subject}": ${message.slice(0, 280)}`, 'support');
  logAct(req, 'support.reply', `Replied to ticket #${id}`);
  res.json({ ok: true, ticket: get('SELECT * FROM support_tickets WHERE id = ?', id) });
});

router.post('/support/tickets/:id/close', (req, res) => {
  const id = toInt(req.params.id, 'Ticket ID', { min: 1 });
  const t = get('SELECT * FROM support_tickets WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Ticket not found');
  run("UPDATE support_tickets SET status = 'closed', updated_at = ? WHERE id = ?", nowIso(), id);
  logAct(req, 'support.close', `Closed ticket #${id}`);
  res.json({ ok: true });
});

/* ---------------- FINANCIAL REPORTS ---------------- */
function financialData() {
  const tournaments = all('SELECT * FROM tournaments ORDER BY scheduled_at DESC').map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    entry_fee: t.entry_fee,
    sponsor_amount: t.sponsor_amount,
    sponsor_name: t.sponsor_name,
    prize_pool: t.prize_pool,
    verified_collection: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE tournament_id = ? AND status = 'verified'", t.id).s),
    pending_collection: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE tournament_id = ? AND status = 'pending'", t.id).s),
    rejected_collection: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE tournament_id = ? AND status = 'rejected'", t.id).s),
    verified_payments: get("SELECT COUNT(*) AS c FROM payments WHERE tournament_id = ? AND status = 'verified'", t.id).c,
    pending_payments: get("SELECT COUNT(*) AS c FROM payments WHERE tournament_id = ? AND status = 'pending'", t.id).c,
    approved_teams: get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status = 'approved'", t.id).c,
    cancelled_registrations: get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status IN ('cancelled','rejected')", t.id).c,
    prizes_approved: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE tournament_id = ? AND status = 'approved'", t.id).s),
    prizes_paid: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE tournament_id = ? AND status = 'paid'", t.id).s),
    prizes_pending: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE tournament_id = ? AND status = 'pending'", t.id).s),
    refunds_pending: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM refunds WHERE tournament_id = ? AND status = 'pending'", t.id).s),
    refunds_processed: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM refunds WHERE tournament_id = ? AND status = 'processed'", t.id).s),
  }));
  const totals = {
    total_registration_collections: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE status = 'verified'").s),
    pending_payment_amount: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE status = 'pending'").s),
    verified_payments_count: get("SELECT COUNT(*) AS c FROM payments WHERE status = 'verified'").c,
    pending_payments_count: get("SELECT COUNT(*) AS c FROM payments WHERE status = 'pending'").c,
    cancelled_registrations: get("SELECT COUNT(*) AS c FROM registrations WHERE status IN ('cancelled','rejected')").c,
    approved_prizes_total: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE status IN ('approved','paid')").s),
    pending_prize_payments: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE status = 'pending'").s),
    prizes_paid_total: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM prizes WHERE status = 'paid'").s),
    completed_withdrawals: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM withdrawals WHERE status = 'paid'").s),
    pending_withdrawals: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM withdrawals WHERE status IN ('pending','approved','processing')").s),
    refunds_processed: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM refunds WHERE status = 'processed'").s),
    refunds_pending: Number(get("SELECT COALESCE(SUM(amount),0) AS s FROM refunds WHERE status = 'pending'").s),
    sponsor_funds_total: Number(get("SELECT COALESCE(SUM(sponsor_amount),0) AS s FROM tournaments").s),
    announced_prize_pools: Number(get("SELECT COALESCE(SUM(prize_pool),0) AS s FROM tournaments").s),
  };
  totals.net_after_prizes_and_refunds = totals.total_registration_collections - totals.prizes_paid_total - totals.completed_withdrawals - totals.refunds_processed;
  return { totals, tournaments };
}

router.get('/reports/financial', (req, res) => {
  res.json(financialData());
});

router.post('/reports/export-review', (req, res) => {
  logAct(req, 'report.export', 'Downloaded financial report');
  res.json({ ok: true });
});

router.get('/reports/export', (req, res) => {
  const type = String(req.query.type || 'summary');
  const { totals, tournaments } = financialData();
  let csv = '';
  if (type === 'summary') {
    csv = toCsv([['Metric', 'Amount (INR)'], ...Object.entries(totals)]);
  } else if (type === 'tournaments') {
    const header = ['Tournament ID', 'Title', 'Status', 'Entry Fee', 'Verified Collection', 'Pending Collection', 'Rejected Collection', 'Verified Payments', 'Pending Payments', 'Approved Teams', 'Cancelled/Rejected Regs', 'Sponsor Funds', 'Prizes Approved', 'Prizes Paid', 'Prizes Pending', 'Refunds Pending', 'Refunds Processed'];
    csv = toCsv([header, ...tournaments.map((t) => [t.id, t.title, t.status, t.entry_fee, t.verified_collection, t.pending_collection, t.rejected_collection, t.verified_payments, t.pending_payments, t.approved_teams, t.cancelled_registrations, t.sponsor_amount, t.prizes_approved, t.prizes_paid, t.prizes_pending, t.refunds_pending, t.refunds_processed])]);
  } else if (type === 'payments') {
    const rows = all(
      `SELECT p.id, p.created_at, p.verified_at, t.title, tms.name, u.user_id, u.player_name, p.amount, p.method, p.txn_id, p.status, p.admin_note
       FROM payments p JOIN tournaments t ON t.id = p.tournament_id JOIN registrations r ON r.id = p.registration_id
       JOIN teams tms ON tms.id = r.team_id JOIN users u ON u.id = p.user_id ORDER BY p.id DESC`
    );
    csv = toCsv([['Payment ID', 'Submitted', 'Verified', 'Tournament', 'Team', 'User ID', 'Player', 'Amount', 'Method', 'Txn/UTR', 'Status', 'Admin Note'], ...rows.map((r) => [r.id, r.created_at, r.verified_at, r.title, r.name, r.user_id, r.player_name, r.amount, r.method, r.txn_id, r.status, r.admin_note])]);
  } else if (type === 'refunds') {
    const rows = all(`SELECT rf.id, rf.created_at, rf.processed_at, t.title, tms.name, u.user_id, rf.amount, rf.status, rf.refund_ref, rf.note FROM refunds rf JOIN tournaments t ON t.id = rf.tournament_id JOIN registrations r ON r.id = rf.registration_id JOIN teams tms ON tms.id = r.team_id JOIN users u ON u.id = rf.user_id ORDER BY rf.id DESC`);
    csv = toCsv([['Refund ID', 'Created', 'Processed', 'Tournament', 'Team', 'User ID', 'Amount', 'Status', 'Refund Ref', 'Note'], ...rows.map((r) => [r.id, r.created_at, r.processed_at, r.title, r.name, r.user_id, r.amount, r.status, r.refund_ref, r.note])]);
  } else if (type === 'prizes') {
    const rows = all(`SELECT p.id, p.created_at, t.title, tms.name, u.user_id, p.position, p.amount, p.status, p.payment_ref, p.note FROM prizes p JOIN tournaments t ON t.id = p.tournament_id JOIN teams tms ON tms.id = p.team_id JOIN users u ON u.id = p.user_id ORDER BY p.id DESC`);
    csv = toCsv([['Prize ID', 'Created', 'Tournament', 'Team', 'User ID', 'Position', 'Amount', 'Status', 'Payment Ref', 'Note'], ...rows.map((r) => [r.id, r.created_at, r.title, r.name, r.user_id, r.position, r.amount, r.status, r.payment_ref, r.note])]);
  } else if (type === 'withdrawals') {
    const rows = all(`SELECT w.id, w.created_at, w.paid_at, u.user_id, w.amount, w.method, w.upi_id, w.status, w.payment_ref, w.note FROM withdrawals w JOIN users u ON u.id = w.user_id ORDER BY w.id DESC`);
    csv = toCsv([['Withdrawal ID', 'Requested', 'Paid', 'User ID', 'Amount', 'Method', 'UPI/Details', 'Status', 'Payment Ref', 'Note'], ...rows.map((r) => [r.id, r.created_at, r.paid_at, r.user_id, r.amount, r.method, r.upi_id, r.status, r.payment_ref, r.note])]);
  } else {
    throw new HttpError(400, 'Unknown report type');
  }
  logAct(req, 'report.export', `Exported CSV report: ${type}`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rixuu-${type}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

/* ---------------- ADMIN ACTIVITY LOGS ---------------- */
router.get('/logs', (req, res) => {
  const limit = toInt(req.query.limit, 'Limit', { min: 1, max: 500, fallback: 200 });
  const rows = all(
    `SELECT l.id, l.action, l.details, l.ip, l.created_at, a.username AS admin
     FROM admin_logs l LEFT JOIN admins a ON a.id = l.admin_id ORDER BY l.id DESC LIMIT ?`,
    limit
  );
  res.json({ logs: rows });
});

export default router;
