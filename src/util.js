export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const nowIso = () => new Date().toISOString();

export function asyncRoute(fn) {
  return (req, res, next) => {
    try {
      const out = fn(req, res, next);
      if (out && typeof out.catch === 'function') out.catch(next);
    } catch (e) {
      next(e);
    }
  };
}

export function requireString(value, name, { min = 1, max = 200 } = {}) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length < min) throw new HttpError(400, `${name} is required`);
  if (s.length > max) throw new HttpError(400, `${name} must be at most ${max} characters`);
  return s;
}

export function optionalString(value, name, { max = 500 } = {}) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, `${name} is invalid`);
  const s = value.trim();
  if (s.length > max) throw new HttpError(400, `${name} must be at most ${max} characters`);
  return s;
}

export function toInt(value, name, { min = 0, max = 1000000000, fallback } = {}) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, `${name} is required`);
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new HttpError(400, `${name} must be a whole number`);
  if (n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}`);
  return n;
}

export function isEmail(v) {
  return typeof v === 'string' && v.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}

export function isUpiId(v) {
  return typeof v === 'string' && /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$/.test(v);
}

export function parseDate(value, name) {
  const s = requireString(value, name, { max: 40 });
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${name} is not a valid date/time`);
  return d.toISOString();
}

export function parseOptionalDate(value, name) {
  if (value === undefined || value === null || value === '') return null;
  return parseDate(value, name);
}

export function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows) {
  return rows.map((r) => r.map(csvEscape).join(',')).join('\n') + '\n';
}

export function logAdmin(getAdminId, ip, action, details = '') {
  return { adminId: getAdminId, ip, action, details };
}
