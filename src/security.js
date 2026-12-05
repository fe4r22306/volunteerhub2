import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { queryAll as queryAllSafe, queryOne, execute } from './db.js';

export const VAULT_DIR = path.resolve('vault');
export const AVATAR_DIR = path.resolve('uploads', 'avatars');
export const EVENT_IMAGE_DIR = path.resolve('uploads', 'events');
export const USER_COOKIE_NAME = 'vh_user_session';
export const STAFF_COOKIE_NAME = 'vh_staff_session';
export const STAFF_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const USER_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

function loadOrCreateDevSecret(fileName) {
  const secretPath = path.resolve('data', fileName);
  try {
    if (fs.existsSync(secretPath)) {
      const hex = fs.readFileSync(secretPath, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const dir = path.dirname(secretPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const fresh = crypto.randomBytes(32);
    fs.writeFileSync(secretPath, fresh.toString('hex'), { mode: 0o600 });
    return fresh;
  } catch {
    return crypto.randomBytes(32);
  }
}

// Persistent dev fallbacks when environment secrets are unset in preview
const RUNTIME_SESSION_SECRET = loadOrCreateDevSecret('.session_secret');
const RUNTIME_VAULT_KEY = loadOrCreateDevSecret('.vault_key');

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest();
  }
  return RUNTIME_SESSION_SECRET;
}

function getVaultKey() {
  const raw = (process.env.VAULT_ENCRYPTION_KEY || '').trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return crypto.createHash('sha256').update(raw).digest();
  }
  return RUNTIME_VAULT_KEY;
}

export function ensureVaultDir() {
  if (!fs.existsSync(VAULT_DIR)) {
    fs.mkdirSync(VAULT_DIR, { recursive: true, mode: 0o700 });
  }
}

export function ensureAvatarDir() {
  if (!fs.existsSync(AVATAR_DIR)) {
    fs.mkdirSync(AVATAR_DIR, { recursive: true, mode: 0o700 });
  }
}

export function ensureEventImageDir() {
  if (!fs.existsSync(EVENT_IMAGE_DIR)) {
    fs.mkdirSync(EVENT_IMAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
}

export function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function isHttpsRequest(req) {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (xfProto === 'https') return true;
  const origin = String(req.headers.origin || '').toLowerCase();
  if (origin.startsWith('https://')) return true;
  const referer = String(req.headers.referer || '').toLowerCase();
  if (referer.startsWith('https://')) return true;
  const candidateHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (candidateHost && !candidateHost.startsWith('localhost') && !candidateHost.startsWith('127.0.0.1')) {
    return true;
  }
  return false;
}

export function cookieOptions(req, maxAgeMs) {
  if (isHttpsRequest(req)) {
    return {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      path: '/',
      maxAge: maxAgeMs
    };
  }
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs
  };
}

export function clearCookieOptions(req) {
  const opts = cookieOptions(req, 0);
  delete opts.maxAge;
  return opts;
}

export function verifyRequestOrigin(req) {
  const origin = req.headers.origin;
  const allowedHosts = [req.headers['x-forwarded-host'], req.headers.host]
    .filter(Boolean)
    .flatMap(v => String(v).split(','))
    .map(h => h.trim().toLowerCase())
    .filter(Boolean);
  if (!origin) {
    // Allow same-origin non-browser or header-checked calls only when custom header present
    return req.headers['x-requested-with'] === 'VolunteerHub';
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    return allowedHosts.includes(originHost);
  } catch {
    return false;
  }
}

export function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function checkRateLimit(rateKey, maxAttempts = 5, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const row = queryOne('SELECT attempts, window_start, locked_until FROM rate_limits WHERE rate_key = ?', [rateKey]);
  if (!row) {
    return { allowed: true, remaining: maxAttempts };
  }
  if (row.locked_until && row.locked_until > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((row.locked_until - now) / 1000)
    };
  }
  if (now - row.window_start > windowMs) {
    execute('DELETE FROM rate_limits WHERE rate_key = ?', [rateKey]);
    return { allowed: true, remaining: maxAttempts };
  }
  if (row.attempts >= maxAttempts) {
    const lockedUntil = row.window_start + windowMs;
    execute('UPDATE rate_limits SET locked_until = ? WHERE rate_key = ?', [lockedUntil, rateKey]);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - now) / 1000))
    };
  }
  return { allowed: true, remaining: maxAttempts - row.attempts };
}

export function recordRateFailure(rateKey, maxAttempts = 5, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const row = queryOne('SELECT attempts, window_start FROM rate_limits WHERE rate_key = ?', [rateKey]);
  if (!row || now - row.window_start > windowMs) {
    execute(
      `INSERT INTO rate_limits (rate_key, attempts, window_start, locked_until)
       VALUES (?, 1, ?, 0)
       ON CONFLICT(rate_key) DO UPDATE SET attempts = 1, window_start = excluded.window_start, locked_until = 0`,
      [rateKey, now]
    );
    return;
  }
  const nextAttempts = row.attempts + 1;
  const lockedUntil = nextAttempts >= maxAttempts ? now + windowMs : 0;
  execute(
    'UPDATE rate_limits SET attempts = ?, locked_until = ? WHERE rate_key = ?',
    [nextAttempts, lockedUntil, rateKey]
  );
}

export function clearRateLimit(rateKey) {
  execute('DELETE FROM rate_limits WHERE rate_key = ?', [rateKey]);
}

export function detectMagicMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // PDF: %PDF-
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

export async function sanitizeEvidenceBuffer(rawBuffer) {
  if (!rawBuffer || rawBuffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (rawBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds the 5 MB upload limit.');
  }
  const detectedMime = detectMagicMime(rawBuffer);
  if (!detectedMime) {
    throw new Error('Unsupported file format. Upload a valid JPG, PNG, WEBP, or PDF.');
  }

  if (detectedMime === 'application/pdf') {
    const ascii = rawBuffer.toString('latin1');
    const dangerousPdfTokens = /\/(JavaScript|JS|OpenAction|Launch|AA|RichMedia)\b/i;
    if (dangerousPdfTokens.test(ascii)) {
      throw new Error('PDF contains active scripts or actions and was rejected for safety.');
    }
    return { buffer: rawBuffer, mimeType: 'application/pdf' };
  }

  // Re-encode image with sharp to strip EXIF/GPS metadata and neutralize malformed payloads
  const pipeline = sharp(rawBuffer)
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true });

  if (detectedMime === 'image/png') {
    const cleanBuf = await pipeline.png({ compressionLevel: 8 }).toBuffer();
    return { buffer: cleanBuf, mimeType: 'image/png' };
  }
  const cleanBuf = await pipeline.jpeg({ quality: 86 }).toBuffer();
  return { buffer: cleanBuf, mimeType: 'image/jpeg' };
}

export function encryptAndStoreVaultFile(cleanBuffer) {
  ensureVaultDir();
  const filename = `${crypto.randomUUID()}.enc`;
  const resolved = path.resolve(VAULT_DIR, filename);
  if (!resolved.startsWith(VAULT_DIR + path.sep)) {
    throw new Error('Invalid vault path');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getVaultKey(), iv);
  const encrypted = Buffer.concat([cipher.update(cleanBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, encrypted]);
  fs.writeFileSync(resolved, payload, { mode: 0o600 });
  return filename;
}

export function readAndDecryptVaultFile(vaultFilename) {
  if (!vaultFilename) return null;
  const safeName = path.basename(vaultFilename);
  const resolved = path.resolve(VAULT_DIR, safeName);
  if (!resolved.startsWith(VAULT_DIR + path.sep)) {
    throw new Error('Invalid vault path');
  }
  if (!fs.existsSync(resolved)) return null;
  const payload = fs.readFileSync(resolved);
  if (payload.length < 29) return null;
  const iv = payload.subarray(0, 12);
  const authTag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', getVaultKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

export function deleteVaultFile(vaultFilename) {
  if (!vaultFilename) return;
  const safeName = path.basename(vaultFilename);
  const resolved = path.resolve(VAULT_DIR, safeName);
  if (!resolved.startsWith(VAULT_DIR + path.sep)) return;
  if (fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
}

export async function sanitizeAvatarBuffer(rawBuffer) {
  if (!rawBuffer || rawBuffer.length === 0) {
    throw new Error('Avatar image is empty.');
  }
  if (rawBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('Avatar exceeds the 5 MB limit.');
  }
  const detectedMime = detectMagicMime(rawBuffer);
  if (!detectedMime || detectedMime === 'application/pdf') {
    throw new Error('Upload a valid JPG, PNG, or WEBP image for your profile photo.');
  }
  const cleanBuf = await sharp(rawBuffer)
    .rotate()
    .resize(256, 256, { fit: 'cover' })
    .jpeg({ quality: 86 })
    .toBuffer();
  return cleanBuf;
}

export function storeAvatarFile(cleanBuffer) {
  ensureAvatarDir();
  const filename = `${crypto.randomUUID()}.jpg`;
  const resolved = path.resolve(AVATAR_DIR, filename);
  if (!resolved.startsWith(AVATAR_DIR + path.sep)) {
    throw new Error('Invalid avatar path');
  }
  fs.writeFileSync(resolved, cleanBuffer, { mode: 0o600 });
  return filename;
}

export function readAvatarFile(avatarFilename) {
  if (!avatarFilename) return null;
  const safeName = path.basename(avatarFilename);
  const resolved = path.resolve(AVATAR_DIR, safeName);
  if (!resolved.startsWith(AVATAR_DIR + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  return fs.readFileSync(resolved);
}

export function deleteAvatarFile(avatarFilename) {
  if (!avatarFilename) return;
  const safeName = path.basename(avatarFilename);
  const resolved = path.resolve(AVATAR_DIR, safeName);
  if (!resolved.startsWith(AVATAR_DIR + path.sep)) return;
  if (fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
}

export async function sanitizeEventImageBuffer(rawBuffer) {
  if (!rawBuffer || rawBuffer.length === 0) {
    throw new Error('Event image is empty.');
  }
  if (rawBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('Event image exceeds the 5 MB limit.');
  }
  const detectedMime = detectMagicMime(rawBuffer);
  if (!detectedMime || detectedMime === 'application/pdf') {
    throw new Error('Upload a valid JPG, PNG, or WEBP image for the event picture.');
  }
  const cleanBuf = await sharp(rawBuffer)
    .rotate()
    .resize(960, 540, { fit: 'cover' })
    .jpeg({ quality: 84 })
    .toBuffer();
  return cleanBuf;
}

export function storeEventImageFile(cleanBuffer) {
  ensureEventImageDir();
  const filename = `${crypto.randomUUID()}.jpg`;
  const resolved = path.resolve(EVENT_IMAGE_DIR, filename);
  if (!resolved.startsWith(EVENT_IMAGE_DIR + path.sep)) {
    throw new Error('Invalid event image path');
  }
  fs.writeFileSync(resolved, cleanBuffer, { mode: 0o600 });
  return filename;
}

export function readEventImageFile(eventImageFilename) {
  if (!eventImageFilename) return null;
  const safeName = path.basename(eventImageFilename);
  const resolved = path.resolve(EVENT_IMAGE_DIR, safeName);
  if (!resolved.startsWith(EVENT_IMAGE_DIR + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  return fs.readFileSync(resolved);
}

export function deleteEventImageFile(eventImageFilename) {
  if (!eventImageFilename) return;
  const safeName = path.basename(eventImageFilename);
  const resolved = path.resolve(EVENT_IMAGE_DIR, safeName);
  if (!resolved.startsWith(EVENT_IMAGE_DIR + path.sep)) return;
  if (fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
}

export function sanitizeHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().slice(0, 255);
    }
    return '';
  } catch {
    return '';
  }
}

export function signAttendanceToken(kind, id, version = 1) {
  const ver = Math.max(1, Number(version) || 1);
  const data = ver > 1 ? `${kind}:${Number(id)}:v${ver}` : `${kind}:${Number(id)}`;
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('hex').slice(0, 16);
  return `${data}:${sig}`;
}

export function verifyAttendanceToken(rawInput, expectedKind) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  // Support signed QR payload format: "VOL:12:abcdef...", "EVT:5:v2:abcdef...", JSON { token }, or URL ?checkin=EVT:...
  let candidate = text;
  if (/^https?:\/\//i.test(text)) {
    try {
      const parsedUrl = new URL(text);
      const param = parsedUrl.searchParams.get('checkin') || parsedUrl.searchParams.get('pass');
      if (param) {
        candidate = String(param).trim();
      }
    } catch {
      return null;
    }
  } else if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed.token) candidate = String(parsed.token);
      else if (parsed.volunteerId && expectedKind === 'VOL') return { id: Number(parsed.volunteerId), signed: false, version: 1 };
    } catch {
      return null;
    }
  }

  const parts = candidate.split(':');
  if (parts.length === 3 && parts[0] === expectedKind) {
    const id = Number(parts[1]);
    const sig = parts[2];
    if (!id) return null;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(`${expectedKind}:${id}`)
      .digest('hex')
      .slice(0, 16);
    if (sig.length === expectedSig.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
      return { id, signed: true, version: 1 };
    }
    return null;
  }

  if (parts.length === 4 && parts[0] === expectedKind && /^v\d+$/i.test(parts[2])) {
    const id = Number(parts[1]);
    const ver = Number(parts[2].slice(1));
    const sig = parts[3];
    if (!id || !ver) return null;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(`${expectedKind}:${id}:v${ver}`)
      .digest('hex')
      .slice(0, 16);
    if (sig.length === expectedSig.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
      return { id, signed: true, version: ver };
    }
    return null;
  }

  // Fallback: human-readable pass code e.g. VOL-2026-0004
  if (expectedKind === 'VOL') {
    const m = candidate.toUpperCase().match(/^VOL-\d{4}-(\d+)$/);
    if (m) return { id: Number(m[1]), signed: false, version: 1 };
  }
  return null;
}

export function maskIdReference(rawRef) {
  const cleaned = String(rawRef || '').replace(/[^a-zA-Z0-9-]/g, '').trim();
  if (!cleaned) return '';
  if (cleaned.length <= 4) return `****${cleaned}`;
  return `${'*'.repeat(Math.min(8, cleaned.length - 4))}${cleaned.slice(-4)}`;
}

// RFC 6238 TOTP (Base32 + HMAC-SHA1)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(bytes = 20) {
  const buf = crypto.randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32ToBuffer(base32) {
  const clean = String(base32 || '').toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function computeTotpAtStep(secretBase32, counter) {
  const key = base32ToBuffer(secretBase32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32, code) {
  const cleaned = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) return false;
  const currentStep = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -1; delta <= 1; delta++) {
    const expected = computeTotpAtStep(secretBase32, currentStep + delta);
    if (crypto.timingSafeEqual(Buffer.from(cleaned), Buffer.from(expected))) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(email, secretBase32) {
  const label = encodeURIComponent(`Volunteer Hub Staff:${email}`);
  const issuer = encodeURIComponent('Volunteer Hub Staff');
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export function logAudit({ actorType, actorId = null, actorLabel, action, target, reason = '', ipAddress = '' }) {
  const now = new Date().toISOString();
  execute(
    `INSERT INTO audit_log (actor_type, actor_id, actor_label, action, target, reason, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [actorType, actorId, actorLabel, action, target, reason, ipAddress, now]
  );
}

export function createNotification(userId, type, message) {
  const now = new Date().toISOString();
  execute(
    'INSERT INTO notifications (user_id, type, message, is_read, created_at) VALUES (?, ?, ?, 0, ?)',
    [userId, type, message, now]
  );
}

export function runRetentionCleanup() {
  const now = new Date().toISOString();
  const expiredDocs = queryAllSafe(
    `SELECT id, vault_filename FROM evidence_documents
     WHERE review_status = 'verified'
       AND doc_type IN ('government_id', 'school_id')
       AND delete_after IS NOT NULL
       AND delete_after <= ?
       AND file_purged_at IS NULL`,
    [now]
  );
  for (const doc of expiredDocs) {
    try {
      deleteVaultFile(doc.vault_filename);
    } catch {
      // continue cleanup
    }
    execute(
      'UPDATE evidence_documents SET vault_filename = NULL, file_purged_at = ? WHERE id = ?',
      [now, doc.id]
    );
  }
  return expiredDocs.length;
}
