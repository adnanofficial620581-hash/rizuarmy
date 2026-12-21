import crypto from 'node:crypto';
import { get, run } from './db.js';
import { HttpError, nowIso } from './util.js';

const USER_COOKIE = 'rix_sid';
const ADMIN_COOKIE = 'rix_asid';
const SESSION_DAYS = 30;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${key}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, salt, keyHex] = String(stored).split('$');
    if (scheme !== 'scrypt' || !salt || !keyHex) return false;
    const expected = Buffer.from(keyHex, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isSecure(req) {
  return req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function setCookie(res, req, name, token, maxAgeSeconds) {
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearCookie(res, req, name) {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function createSession(req, res, role, subjectId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 3600 * 1000);
  run(
    'INSERT INTO sessions (token, role, subject_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    token,
    role,
    subjectId,
    created.toISOString(),
    expires.toISOString()
  );
  setCookie(res, req, role === 'admin' ? ADMIN_COOKIE : USER_COOKIE, token, SESSION_DAYS * 24 * 3600);
  return token;
}

export function destroySession(req, res, role) {
  const cookies = parseCookies(req);
  const name = role === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
  const token = cookies[name];
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
  clearCookie(res, req, name);
}

function sessionLookup(req, role) {
  const cookies = parseCookies(req);
  const token = cookies[role === 'admin' ? ADMIN_COOKIE : USER_COOKIE];
  if (!token) return null;
  const s = get('SELECT * FROM sessions WHERE token = ? AND role = ?', token, role);
  if (!s) return null;
  if (new Date(s.expires_at).getTime() < Date.now()) {
    run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  return s;
}

export function loadUser(req) {
  if (req._user !== undefined) return req._user;
  const s = sessionLookup(req, 'user');
  if (!s) {
    req._user = null;
    return null;
  }
  const u = get('SELECT * FROM users WHERE id = ?', s.subject_id);
  if (!u || u.status !== 'active') {
    req._user = null;
    return null;
  }
  req._user = u;
  return u;
}

export function loadAdmin(req) {
  if (req._admin !== undefined) return req._admin;
  const s = sessionLookup(req, 'admin');
  if (!s) {
    req._admin = null;
    return null;
  }
  req._admin = get('SELECT * FROM admins WHERE id = ?', s.subject_id) || null;
  return req._admin;
}

export function requireUser(req, res, next) {
  const u = loadUser(req);
  if (!u) return next(new HttpError(401, 'Please log in to continue'));
  req.user = u;
  next();
}

export function requireAdmin(req, res, next) {
  const a = loadAdmin(req);
  if (!a) return next(new HttpError(401, 'Admin authentication required'));
  req.admin = a;
  next();
}

export function publicUser(u) {
  return {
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
  };
}

export function logAdminAction(req, action, details = '') {
  const adminId = req.admin ? req.admin.id : 0;
  run(
    'INSERT INTO admin_logs (admin_id, action, details, ip, created_at) VALUES (?, ?, ?, ?, ?)',
    adminId,
    action,
    typeof details === 'string' ? details : JSON.stringify(details),
    req.ip || '',
    nowIso()
  );
}
