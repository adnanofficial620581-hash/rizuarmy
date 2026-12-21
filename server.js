import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { get } from './src/db.js';
import { loadUser, loadAdmin } from './src/auth.js';
import { HttpError } from './src/util.js';
import { safeUploadPath, imageMime } from './src/uploads.js';
import authRouter from './src/routes/auth.js';
import userRouter from './src/routes/user.js';
import adminRouter from './src/routes/admin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const app = express();

app.disable('x-powered-by');

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});

app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: false, limit: '200kb' }));

// Simple in-memory throttle for credential endpoints
const hits = new Map();
function throttle(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}
function guard(req, res, next, bucket, max = 15, windowMs = 5 * 60 * 1000) {
  const key = `${bucket}:${req.ip}`;
  if (throttle(key, max, windowMs)) return next(new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.'));
  next();
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, app: 'rixuu army', time: new Date().toISOString() });
});

// Auth throttling
app.use('/api/auth/login', (req, res, next) => guard(req, res, next, 'ulogin', 20));
app.use('/api/auth/register', (req, res, next) => guard(req, res, next, 'ureg', 20));
app.use('/api/admin/login', (req, res, next) => guard(req, res, next, 'alogin', 10));
app.use('/api/admin/setup', (req, res, next) => guard(req, res, next, 'asetup', 10));

// Access-controlled image serving
app.get('/api/uploads/:file', (req, res) => {
  const full = safeUploadPath(req.params.file);
  if (!fs.existsSync(full)) throw new HttpError(404, 'File not found');
  const file = path.basename(full);
  const admin = loadAdmin(req);
  const user = admin ? null : loadUser(req);
  let allowed = !!admin;

  if (!allowed && user) {
    const pay = get('SELECT user_id, registration_id FROM payments WHERE screenshot = ?', file);
    if (pay) {
      if (pay.user_id === user.id) allowed = true;
      else {
        const m = get(
          'SELECT 1 AS ok FROM registrations r JOIN team_members tm ON tm.team_id = r.team_id WHERE r.id = ? AND tm.user_id = ?',
          pay.registration_id,
          user.id
        );
        allowed = !!m;
      }
    }
    if (!allowed) {
      const shot = get('SELECT s.match_id, s.team_id, m.team_a_id, m.team_b_id FROM match_screenshots s JOIN matches m ON m.id = s.match_id WHERE s.file = ?', file);
      if (shot) {
        const mem = get('SELECT 1 AS ok FROM team_members WHERE user_id = ? AND team_id IN (?, ?, ?)', user.id, shot.team_id, shot.team_a_id, shot.team_b_id);
        allowed = !!mem;
      }
    }
  }
  if (!allowed) throw new HttpError(404, 'File not found');
  res.setHeader('Content-Type', imageMime(file));
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Content-Disposition', 'inline');
  res.sendFile(full);
});

app.use('/api/admin', adminRouter);
app.use('/api', authRouter);
app.use('/api', userRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Static assets
app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));

// SPA fallbacks
app.get(/^\/admin(\/.*)?$/, (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});
app.get(/^\/.*/, (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof HttpError ? err.status : err.status || 500;
  if (status >= 500) console.error('[server error]', err);
  const message = status >= 500 && !(err instanceof HttpError) ? 'Something went wrong on our side. Please try again.' : err.message;
  if (req.path.startsWith('/api')) return res.status(status).json({ error: message });
  res.status(status).type('text/plain').send(message);
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`rixuu army server listening on http://0.0.0.0:${PORT}`);
});
