import express from 'express';
import { get, run, tx } from '../db.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  requireUser,
  loadUser,
  publicUser,
} from '../auth.js';
import { HttpError, requireString, optionalString, isEmail, isUpiId, nowIso } from '../util.js';

const router = express.Router();

function nextUserId() {
  const row = get('SELECT MAX(id) AS m FROM users');
  const next = (row && row.m ? Number(row.m) : 0) + 1;
  return `RA${String(next).padStart(6, '0')}`;
}

router.post('/auth/register', (req, res) => {
  const body = req.body || {};
  const name = requireString(body.name, 'Full name', { min: 2, max: 80 });
  const email = requireString(body.email, 'Email', { min: 5, max: 120 }).toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address');
  const phone = optionalString(body.phone, 'Phone', { max: 20 });
  if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) throw new HttpError(400, 'Please enter a valid phone number');
  const password = requireString(body.password, 'Password', { min: 8, max: 100 });
  const playerName = requireString(body.player_name, 'Free Fire player name', { min: 2, max: 40 });
  const ffUid = requireString(body.ff_uid, 'Free Fire UID', { min: 4, max: 30 });
  if (!/^[0-9A-Za-z_-]+$/.test(ffUid)) throw new HttpError(400, 'Free Fire UID should contain only letters and numbers');

  const existing = get('SELECT id FROM users WHERE email = ?', email);
  if (existing) throw new HttpError(409, 'An account with this email already exists');
  const ffTaken = get('SELECT id FROM users WHERE lower(ff_uid) = lower(?)', ffUid);
  if (ffTaken) throw new HttpError(409, 'This Free Fire UID is already linked to another account');

  let userId;
  const created = tx(() => {
    const hash = hashPassword(password);
    userId = nextUserId();
    const r = run(
      `INSERT INTO users (user_id, name, email, phone, password_hash, player_name, ff_uid, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, name, email, phone, hash, playerName, ffUid, nowIso(), nowIso()
    );
    return r.lastId;
  });

  run(
    'INSERT INTO notifications (user_id, title, body, kind, created_at) VALUES (?, ?, ?, ?, ?)',
    created,
    'Welcome to rixuu army 🎮',
    `Your account is ready. Your User ID is ${userId}. Complete your team of 4 players to join tournaments.`,
    'success',
    nowIso()
  );

  createSession(req, res, 'user', created);
  const user = get('SELECT * FROM users WHERE id = ?', created);
  res.status(201).json({ user: publicUser(user) });
});

router.post('/auth/login', (req, res) => {
  const body = req.body || {};
  const email = requireString(body.email, 'Email', { min: 3, max: 120 }).toLowerCase();
  const password = requireString(body.password, 'Password', { min: 1, max: 100 });
  const user = get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new HttpError(401, 'Invalid email or password');
  }
  if (user.status !== 'active') throw new HttpError(403, 'Your account has been blocked. Please contact support.');
  run('UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), user.id);
  createSession(req, res, 'user', user.id);
  const fresh = get('SELECT * FROM users WHERE id = ?', user.id);
  res.json({ user: publicUser(fresh) });
});

router.post('/auth/logout', (req, res) => {
  destroySession(req, res, 'user');
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  const user = loadUser(req);
  if (!user) return res.json({ user: null });
  const unread = get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0', user.id).c;
  res.json({ user: publicUser(user), unread_notifications: unread });
});

router.patch('/me/profile', requireUser, (req, res) => {
  const body = req.body || {};
  const name = requireString(body.name ?? req.user.name, 'Full name', { min: 2, max: 80 });
  const phone = optionalString(body.phone ?? req.user.phone, 'Phone', { max: 20 });
  if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) throw new HttpError(400, 'Please enter a valid phone number');
  const playerName = requireString(body.player_name ?? req.user.player_name, 'Free Fire player name', { min: 2, max: 40 });
  const ffUid = requireString(body.ff_uid ?? req.user.ff_uid, 'Free Fire UID', { min: 4, max: 30 });
  if (!/^[0-9A-Za-z_-]+$/.test(ffUid)) throw new HttpError(400, 'Free Fire UID should contain only letters and numbers');
  const upiId = optionalString(body.upi_id ?? req.user.upi_id, 'UPI ID', { max: 80 });
  if (upiId && !isUpiId(upiId)) throw new HttpError(400, 'UPI ID looks invalid (example: name@bank)');
  const ffTaken = get('SELECT id FROM users WHERE lower(ff_uid) = lower(?) AND id != ?', ffUid, req.user.id);
  if (ffTaken) throw new HttpError(409, 'This Free Fire UID is already linked to another account');

  run(
    'UPDATE users SET name = ?, phone = ?, player_name = ?, ff_uid = ?, upi_id = ? WHERE id = ?',
    name, phone, playerName, ffUid, upiId, req.user.id
  );
  const fresh = get('SELECT * FROM users WHERE id = ?', req.user.id);
  res.json({ user: publicUser(fresh) });
});

router.post('/me/password', requireUser, (req, res) => {
  const body = req.body || {};
  const current = requireString(body.current_password, 'Current password', { min: 1, max: 100 });
  const next = requireString(body.new_password, 'New password', { min: 8, max: 100 });
  if (!verifyPassword(current, req.user.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), req.user.id);
  res.json({ ok: true });
});

export default router;
