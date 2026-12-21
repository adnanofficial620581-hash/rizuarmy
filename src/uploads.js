import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { UPLOAD_DIR } from './db.js';
import { HttpError } from './util.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 12 },
});

export function uploadSingle(field) {
  const mw = upload.single(field);
  return (req, res, next) => {
    mw(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(400, 'File is too large (max 5 MB)'));
        return next(new HttpError(400, 'Invalid file upload'));
      }
      next();
    });
  };
}

function detectImage(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) return 'png';
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP'
  ) return 'webp';
  return null;
}

export function saveImageUpload(file, prefix = 'img') {
  if (!file || !file.buffer || !file.buffer.length) throw new HttpError(400, 'Please attach an image file');
  const ext = detectImage(file.buffer);
  if (!ext) throw new HttpError(400, 'Only JPG, PNG or WEBP images are accepted');
  const name = `${prefix}_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), file.buffer);
  return name;
}

const MIME_BY_EXT = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export function imageMime(filename) {
  const ext = String(filename).split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function safeUploadPath(filename) {
  const base = path.basename(String(filename));
  if (!/^[a-zA-Z0-9_.-]+$/.test(base) || !MIME_BY_EXT[base.split('.').pop().toLowerCase()]) {
    throw new HttpError(404, 'File not found');
  }
  const full = path.join(UPLOAD_DIR, base);
  if (!full.startsWith(UPLOAD_DIR)) throw new HttpError(404, 'File not found');
  return full;
}
