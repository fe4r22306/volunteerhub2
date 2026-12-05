import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import QRCode from 'qrcode';

import {
  initDb,
  queryAll,
  queryOne,
  execute,
  withTransaction,
  getSetting,
  setSetting
} from './src/db.js';
import {
  USER_COOKIE_NAME,
  STAFF_COOKIE_NAME,
  STAFF_IDLE_TIMEOUT_MS,
  USER_SESSION_MAX_AGE_MS,
  MAX_UPLOAD_BYTES,
  parseCookies,
  signSession,
  verifySession,
  cookieOptions,
  clearCookieOptions,
  isHttpsRequest,
  verifyRequestOrigin,
  getClientIp,
  checkRateLimit,
  recordRateFailure,
  clearRateLimit,
  sanitizeEvidenceBuffer,
  encryptAndStoreVaultFile,
  readAndDecryptVaultFile,
  deleteVaultFile,
  sanitizeAvatarBuffer,
  storeAvatarFile,
  readAvatarFile,
  deleteAvatarFile,
  sanitizeEventImageBuffer,
  storeEventImageFile,
  readEventImageFile,
  deleteEventImageFile,
  sanitizeHttpUrl,
  signAttendanceToken,
  verifyAttendanceToken,
  maskIdReference,
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  logAudit,
  createNotification,
  runRetentionCleanup
} from './src/security.js';
import { buildXamppZipBuffer } from './src/xamppPackager.js';
import { runPythonJson, runPythonRaw } from './src/pythonBridge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIR = path.resolve(__dirname, 'client');

await initDb();
runRetentionCleanup();
setInterval(() => {
  try {
    runRetentionCleanup();
  } catch (err) {
    console.error('Retention cleanup failed:', err);
  }
}, 60 * 60 * 1000);

// Optional environment setup token for locked production first-run claiming
const ENV_STAFF_SETUP_TOKEN = (process.env.STAFF_SETUP_TOKEN || '').trim();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES }
});

const CSRF_COOKIE_NAME = 'vh_csrf';

function ensurePreAuthCsrf(req, res) {
  const cookies = parseCookies(req);
  const existing = verifySession(cookies[CSRF_COOKIE_NAME]);
  if (existing && existing.t) {
    return existing.t;
  }
  const token = crypto.randomBytes(24).toString('hex');
  res.cookie(CSRF_COOKIE_NAME, signSession({ t: token }), cookieOptions(req, USER_SESSION_MAX_AGE_MS));
  return token;
}

function getUserSession(req) {
  const cookies = parseCookies(req);
  const payload = verifySession(cookies[USER_COOKIE_NAME]);
  if (!payload || !payload.uid) return null;
  const user = queryOne('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', [payload.uid]);
  if (!user) return null;
  if (payload.teamMemberId) {
    const member = queryOne(
      "SELECT id, name, email, role, status FROM org_team_members WHERE id = ? AND org_id = ? AND status = 'active'",
      [payload.teamMemberId, user.id]
    );
    if (!member) return null;
    return {
      user,
      csrf: payload.csrf,
      teamMemberId: member.id,
      teamRole: member.role,
      teamName: member.name,
      teamEmail: member.email
    };
  }
  return { user, csrf: payload.csrf, teamMemberId: null, teamRole: 'owner', teamName: null };
}

function getStaffSession(req, res) {
  const cookies = parseCookies(req);
  const payload = verifySession(cookies[STAFF_COOKIE_NAME]);
  if (!payload || !payload.sid) return null;
  if (!payload.lastActive || Date.now() - payload.lastActive > STAFF_IDLE_TIMEOUT_MS) {
    if (res) res.clearCookie(STAFF_COOKIE_NAME, clearCookieOptions(req));
    return { expired: true };
  }
  const staff = queryOne("SELECT * FROM staff WHERE id = ? AND status = 'active'", [payload.sid]);
  if (!staff) return null;
  // Refresh sliding 30-minute idle timer
  if (res) {
    const refreshed = { ...payload, lastActive: Date.now() };
    res.cookie(STAFF_COOKIE_NAME, signSession(refreshed), cookieOptions(req, STAFF_IDLE_TIMEOUT_MS));
  }
  return { staff, csrf: payload.csrf, mustSetupTotp: Boolean(payload.mustSetupTotp) };
}

function requireCsrf(req, res, expectedSessionCsrf = null) {
  if (!verifyRequestOrigin(req)) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return false;
  }
  const headerToken = req.headers['x-csrf-token'];
  if (!headerToken || typeof headerToken !== 'string') {
    res.status(403).json({ error: 'Missing CSRF token.' });
    return false;
  }
  if (expectedSessionCsrf) {
    if (headerToken !== expectedSessionCsrf) {
      res.status(403).json({ error: 'CSRF token mismatch.' });
      return false;
    }
    return true;
  }
  const cookies = parseCookies(req);
  const preAuth = verifySession(cookies[CSRF_COOKIE_NAME]);
  if (preAuth && preAuth.t === headerToken) {
    return true;
  }
  const activeUser = getUserSession(req);
  if (activeUser && activeUser.csrf === headerToken) {
    return true;
  }
  const activeStaff = verifySession(cookies[STAFF_COOKIE_NAME]);
  if (activeStaff && activeStaff.csrf === headerToken) {
    return true;
  }
  res.status(403).json({ error: 'CSRF token mismatch.' });
  return false;
}

function requireActiveUser(req, res, roles = null) {
  const sess = getUserSession(req);
  if (!sess) {
    res.status(401).json({ error: 'Sign in required.' });
    return null;
  }
  if (roles && !roles.includes(sess.user.role)) {
    res.status(403).json({ error: 'Insufficient permissions.' });
    return null;
  }
  return sess;
}

function requireStaff(req, res, requiredRole = null) {
  const sess = getStaffSession(req, res);
  if (!sess) {
    res.status(401).json({ error: 'Staff sign-in required.' });
    return null;
  }
  if (sess.expired) {
    res.status(401).json({ error: 'Staff session expired after 30 minutes of inactivity.', code: 'SESSION_EXPIRED' });
    return null;
  }
  if (requiredRole && sess.staff.role !== requiredRole) {
    res.status(403).json({ error: 'Super Admin role required.' });
    return null;
  }
  return sess;
}

function sanitizeUserPublic(u, sess = null) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    role: u.role,
    first_name: u.first_name,
    last_name: u.last_name,
    middle_initial: u.middle_initial,
    suffix: u.suffix,
    birthday: u.birthday || '',
    gender: u.gender || '',
    org_name: u.org_name,
    contact_person: u.contact_person,
    org_address: u.org_address,
    phone: u.phone,
    headline: u.headline || '',
    bio: u.bio || '',
    location_city: u.location_city || '',
    operating_areas: u.operating_areas || '',
    skills: u.skills || '',
    availability: u.availability || '',
    website_url: u.website_url || '',
    social_facebook: u.social_facebook || '',
    social_instagram: u.social_instagram || '',
    contact_email: u.contact_email || '',
    has_avatar: Boolean(u.avatar_filename),
    avatar_url: u.avatar_filename ? `/api/users/${u.id}/avatar` : null,
    verification_status: u.verification_status,
    verification_note: u.verification_note,
    account_status: u.account_status,
    suspension_reason: u.suspension_reason,
    created_at: u.created_at,
    team_role: sess?.teamRole || 'owner',
    team_member_name: sess?.teamName || ''
  };
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function isValidPhPhone(phone) {
  const compact = String(phone || '').replace(/[\s\-().]/g, '');
  return /^(?:\+?63|0)9\d{9}$/.test(compact);
}

function isStrongSignupPassword(password) {
  return typeof password === 'string' && password.length >= 8 && /\d/.test(password);
}

function isValidBirthday(value) {
  const str = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return false;
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  return str <= todayIso;
}

function normalizeGender(value) {
  const key = String(value || '').trim().toLowerCase();
  if (key === 'male') return 'Male';
  if (key === 'female') return 'Female';
  if (key === 'prefer not to say' || key === 'prefer_not_to_say') return 'Prefer not to say';
  return '';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isWithinEventCheckinWindow(ev) {
  const m = String(ev.event_date || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
  if (!m) return { allowed: true, windowLabel: '' };
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const startHr = m[4] !== undefined ? Number(m[4]) : 0;
  const startMin = m[5] !== undefined ? Number(m[5]) : 0;
  const startDt = new Date(year, month, day, startHr, startMin);

  let endHr = 23;
  let endMin = 59;
  const em = String(ev.end_time || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (em) {
    endHr = Number(em[1]);
    endMin = Number(em[2]);
  } else if (m[4] !== undefined) {
    const credit = Math.max(1, Number(ev.hours_credit) || 4);
    const estEnd = new Date(startDt.getTime() + credit * 60 * 60 * 1000);
    endHr = estEnd.getHours();
    endMin = estEnd.getMinutes();
  }
  const endDt = new Date(year, month, day, endHr, endMin);
  const openMs = startDt.getTime() - 2 * 60 * 60 * 1000;
  const closeMs = Math.max(endDt.getTime(), startDt.getTime()) + 2 * 60 * 60 * 1000;
  const nowMs = Date.now();
  const windowLabel = `${ev.event_date}${ev.end_time ? ` – ${ev.end_time}` : ''}`;
  return { allowed: nowMs >= openMs && nowMs <= closeMs, windowLabel };
}

// =========================================================================
// Whitelisted Static Pages & Public Assets (never expose data/, vault/, src/)
// =========================================================================
const PUBLIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/login.html', 'login.html'],
  ['/register.html', 'register.html'],
  ['/dashboard.html', 'dashboard.html'],
  ['/org_dashboard.html', 'org_dashboard.html'],
  ['/admin_dashboard.html', 'admin_dashboard.html'],
  ['/style.css', 'style.css'],
  ['/script.js', 'script.js'],
  ['/treeplanting.jpeg', 'treeplanting.jpeg'],
  ['/holdinghands.jpeg', 'holdinghands.jpeg'],
  ['/cleanup.jpeg', 'cleanup.jpeg'],
  ['/dontaion.jpg', 'dontaion.jpg'],
  ['/education.jpeg', 'education.jpeg'],
  ['/food.jpg', 'food.jpg'],
  ['/health.jpg', 'health.jpg']
]);

app.get('/guest_login.php', (_req, res) => {
  res.redirect('/dashboard.html');
});

for (const [routePath, fileName] of PUBLIC_FILES.entries()) {
  app.get(routePath, (_req, res) => {
    if (fileName.endsWith('.html') || fileName.endsWith('.css') || fileName.endsWith('.js')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
    res.sendFile(path.join(__dirname, fileName));
  });
}

app.get('/client/:file', (req, res) => {
  const safeName = path.basename(req.params.file || '');
  if (!safeName.endsWith('.js')) {
    return res.status(404).end();
  }
  const resolved = path.resolve(CLIENT_DIR, safeName);
  if (!resolved.startsWith(CLIENT_DIR + path.sep) || !fs.existsSync(resolved)) {
    return res.status(404).end();
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(resolved);
});

app.get('/vendor/jsQR.js', (_req, res) => {
  const jsQrPath = path.resolve(__dirname, 'node_modules/jsqr/dist/jsQR.js');
  if (!fs.existsSync(jsQrPath)) {
    return res.status(404).end();
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('application/javascript').sendFile(jsQrPath);
});

// =========================================================================
// Health & CSRF
// =========================================================================
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/csrf', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sess = getUserSession(req);
  const csrfToken = sess ? sess.csrf : ensurePreAuthCsrf(req, res);
  res.json({ csrfToken });
});

// =========================================================================
// User Auth (Volunteer & Organization)
// =========================================================================
app.get('/api/auth/me', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sess = getUserSession(req);
  if (!sess) {
    const csrfToken = ensurePreAuthCsrf(req, res);
    return res.json({ user: null, csrfToken });
  }
  res.json({ user: sanitizeUserPublic(sess.user, sess), csrfToken: sess.csrf });
});

function requirePreAuthCsrf(req, res, next) {
  if (!requireCsrf(req, res)) return;
  next();
}

app.post('/api/auth/register/volunteer', requirePreAuthCsrf, upload.single('document'), async (req, res) => {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`reg_ip:${ip}`);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Too many attempts. Try again in ${rl.retryAfterSeconds}s.` });
  }

  const firstName = String(req.body.first_name || '').trim();
  const lastName = String(req.body.last_name || '').trim();
  const mi = String(req.body.mi || '').trim();
  const suffix = String(req.body.suffix || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const birthday = String(req.body.birthday || '').trim();
  const gender = normalizeGender(req.body.gender);
  const password = String(req.body.password || '');

  if (!firstName || !lastName || !isValidBirthday(birthday) || !gender || !isValidEmail(email) || !isValidPhPhone(phone) || !isStrongSignupPassword(password)) {
    recordRateFailure(`reg_ip:${ip}`);
    return res.status(400).json({
      error: 'Provide your name, valid birthday, gender, email, Philippine mobile number (09XX XXX XXXX or +63), and a password with 8+ characters and a number.'
    });
  }

  const existing = queryOne('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) {
    recordRateFailure(`reg_ip:${ip}`);
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  let evidenceData = null;
  if (req.file) {
    const consent = req.body.consent === '1' || req.body.consent === 'true' || req.body.consent === 'on';
    if (!consent) {
      return res.status(400).json({ error: 'Privacy consent is required before uploading an ID document.' });
    }
    const docType = req.body.doc_type === 'school_id' ? 'school_id' : 'government_id';
    try {
      const cleaned = await sanitizeEvidenceBuffer(req.file.buffer);
      const vaultFilename = encryptAndStoreVaultFile(cleaned.buffer);
      evidenceData = {
        docType,
        idLabel: String(req.body.id_label || (docType === 'school_id' ? 'School ID' : 'Government ID')).trim().slice(0, 100),
        maskedRef: maskIdReference(req.body.id_reference || ''),
        vaultFilename,
        mimeType: cleaned.mimeType,
        fileSize: cleaned.buffer.length
      };
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Invalid ID upload.' });
    }
  }

  const hash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();
  const initialVerification = evidenceData ? 'pending' : 'unverified';

  const newUserId = withTransaction(() => {
    const ins = execute(
      `INSERT INTO users (
        email, password_hash, role, first_name, last_name, middle_initial, suffix, birthday, gender,
        phone, verification_status, account_status, consent_accepted_at, created_at, updated_at
      ) VALUES (?, ?, 'volunteer', ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [email, hash, firstName, lastName, mi, suffix, birthday, gender, phone, initialVerification, evidenceData ? now : null, now, now]
    );
    const uid = ins.lastInsertRowid;
    if (evidenceData) {
      execute(
        `INSERT INTO evidence_documents (
          user_id, doc_type, id_label, masked_reference, vault_filename, mime_type, file_size, review_status, uploaded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [uid, evidenceData.docType, evidenceData.idLabel, evidenceData.maskedRef, evidenceData.vaultFilename, evidenceData.mimeType, evidenceData.fileSize, now]
      );
    }
    return uid;
  });

  clearRateLimit(`reg_ip:${ip}`);
  const csrf = crypto.randomBytes(24).toString('hex');
  res.cookie(USER_COOKIE_NAME, signSession({ uid: newUserId, role: 'volunteer', csrf }), cookieOptions(req, USER_SESSION_MAX_AGE_MS));
  const user = queryOne('SELECT * FROM users WHERE id = ?', [newUserId]);
  res.status(201).json({ ok: true, user: sanitizeUserPublic(user), csrfToken: csrf });
});

app.post('/api/auth/register/organization', requirePreAuthCsrf, upload.single('document'), async (req, res) => {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`reg_ip:${ip}`);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Too many attempts. Try again in ${rl.retryAfterSeconds}s.` });
  }

  const orgName = String(req.body.org_name || '').trim();
  const contactPerson = String(req.body.contact_person || '').trim();
  const orgAddress = String(req.body.org_address || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');

  if (!orgName || !contactPerson || !orgAddress || !isValidEmail(email) || !isValidPhPhone(phone) || !isStrongSignupPassword(password)) {
    recordRateFailure(`reg_ip:${ip}`);
    return res.status(400).json({
      error: 'Provide all organization fields, a Philippine mobile number (09XX XXX XXXX or +63), and a password with 8+ characters and a number.'
    });
  }

  const existing = queryOne('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) {
    recordRateFailure(`reg_ip:${ip}`);
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  let permitData = null;
  if (req.file) {
    try {
      const cleaned = await sanitizeEvidenceBuffer(req.file.buffer);
      const vaultFilename = encryptAndStoreVaultFile(cleaned.buffer);
      permitData = {
        idLabel: String(req.body.id_label || 'Organization Permit / Accreditation').trim().slice(0, 100),
        maskedRef: maskIdReference(req.body.id_reference || ''),
        vaultFilename,
        mimeType: cleaned.mimeType,
        fileSize: cleaned.buffer.length
      };
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Invalid permit upload.' });
    }
  }

  const hash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();
  const initialVerification = permitData ? 'pending' : 'unverified';

  const newUserId = withTransaction(() => {
    const ins = execute(
      `INSERT INTO users (
        email, password_hash, role, org_name, contact_person, org_address,
        phone, verification_status, account_status, created_at, updated_at
      ) VALUES (?, ?, 'organization', ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [email, hash, orgName, contactPerson, orgAddress, phone, initialVerification, now, now]
    );
    const uid = ins.lastInsertRowid;
    if (permitData) {
      execute(
        `INSERT INTO evidence_documents (
          user_id, doc_type, id_label, masked_reference, vault_filename, mime_type, file_size, review_status, uploaded_at
        ) VALUES (?, 'org_permit', ?, ?, ?, ?, ?, 'pending', ?)`,
        [uid, permitData.idLabel, permitData.maskedRef, permitData.vaultFilename, permitData.mimeType, permitData.fileSize, now]
      );
    }
    return uid;
  });

  clearRateLimit(`reg_ip:${ip}`);
  const csrf = crypto.randomBytes(24).toString('hex');
  res.cookie(USER_COOKIE_NAME, signSession({ uid: newUserId, role: 'organization', csrf }), cookieOptions(req, USER_SESSION_MAX_AGE_MS));
  const user = queryOne('SELECT * FROM users WHERE id = ?', [newUserId]);
  res.status(201).json({ ok: true, user: sanitizeUserPublic(user), csrfToken: csrf });
});

app.post('/api/auth/login', async (req, res) => {
  if (!requireCsrf(req, res)) return;
  const ip = getClientIp(req);
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  const ipRate = checkRateLimit(`login_ip:${ip}`);
  if (!ipRate.allowed) {
    return res.status(429).json({ error: `Too many failed logins. Try again in ${ipRate.retryAfterSeconds}s.` });
  }
  const acctRate = checkRateLimit(`login_acct:${email}`);
  if (!acctRate.allowed) {
    return res.status(429).json({ error: `Account temporarily locked. Try again in ${acctRate.retryAfterSeconds}s.` });
  }

  const user = queryOne('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL', [email]);
  let validPass =
    user &&
    user.password_hash !== '!DEMO_CATALOG_NO_LOGIN!' &&
    (await bcrypt.compare(password, user.password_hash));

  let teamMember = null;
  let orgAccount = user;

  if (!validPass) {
    const candidateMember = queryOne(
      `SELECT tm.*, u.account_status AS org_account_status
       FROM org_team_members tm
       JOIN users u ON u.id = tm.org_id
       WHERE tm.email = ? AND tm.status = 'active' AND u.deleted_at IS NULL AND u.role = 'organization'`,
      [email]
    );
    if (candidateMember && (await bcrypt.compare(password, candidateMember.password_hash))) {
      validPass = true;
      teamMember = candidateMember;
      orgAccount = queryOne('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', [candidateMember.org_id]);
    }
  }

  if (!validPass || !orgAccount) {
    recordRateFailure(`login_ip:${ip}`);
    if (email) recordRateFailure(`login_acct:${email}`);
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  clearRateLimit(`login_ip:${ip}`);
  clearRateLimit(`login_acct:${email}`);

  const csrf = crypto.randomBytes(24).toString('hex');
  const sessionPayload = teamMember
    ? { uid: orgAccount.id, role: orgAccount.role, teamMemberId: teamMember.id, csrf }
    : { uid: orgAccount.id, role: orgAccount.role, csrf };
  res.cookie(USER_COOKIE_NAME, signSession(sessionPayload), cookieOptions(req, USER_SESSION_MAX_AGE_MS));

  const latestAppeal =
    orgAccount.account_status === 'suspended'
      ? queryOne('SELECT id, status, decision_note, created_at FROM appeals WHERE user_id = ? ORDER BY id DESC LIMIT 1', [orgAccount.id])
      : null;

  res.json({
    ok: true,
    user: sanitizeUserPublic(
      orgAccount,
      teamMember ? { teamRole: teamMember.role, teamName: teamMember.name } : { teamRole: 'owner', teamName: '' }
    ),
    csrfToken: csrf,
    suspended: orgAccount.account_status === 'suspended',
    appeal: latestAppeal
  });
});

app.post('/api/auth/logout', (req, res) => {
  const sess = getUserSession(req);
  if (sess && !requireCsrf(req, res, sess.csrf)) return;
  res.clearCookie(USER_COOKIE_NAME, clearCookieOptions(req));
  res.json({ ok: true });
});

// =========================================================================
// Evidence Upload & Protected Streaming
// =========================================================================
function requireEvidenceAuthCsrf(req, res, next) {
  const sess = requireActiveUser(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  req.activeSession = sess;
  next();
}

app.post('/api/evidence/upload', requireEvidenceAuthCsrf, upload.single('document'), async (req, res) => {
  const sess = req.activeSession;
  if (sess.user.account_status === 'suspended') {
    return res.status(403).json({ error: 'Suspended accounts cannot upload documents.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Please select an ID or document file to upload.' });
  }

  const isVolunteer = sess.user.role === 'volunteer';
  if (isVolunteer) {
    const consent = req.body.consent === '1' || req.body.consent === 'true' || req.body.consent === 'on';
    if (!consent) {
      return res.status(400).json({ error: 'Please accept the verification consent notice before uploading.' });
    }
  }

  const docType = isVolunteer
    ? req.body.doc_type === 'school_id'
      ? 'school_id'
      : 'government_id'
    : 'org_permit';

  try {
    const cleaned = await sanitizeEvidenceBuffer(req.file.buffer);
    const vaultFilename = encryptAndStoreVaultFile(cleaned.buffer);
    const now = new Date().toISOString();
    const idLabel = String(
      req.body.id_label || (docType === 'org_permit' ? 'Organization Permit' : docType === 'school_id' ? 'School ID' : 'Government ID')
    )
      .trim()
      .slice(0, 100);
    const maskedRef = maskIdReference(req.body.id_reference || '');
    const nextStatus = sess.user.verification_status === 'rejected' ? 'resubmitted' : 'pending';

    const docId = withTransaction(() => {
      const ins = execute(
        `INSERT INTO evidence_documents (
          user_id, doc_type, id_label, masked_reference, vault_filename, mime_type, file_size, review_status, uploaded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [sess.user.id, docType, idLabel, maskedRef, vaultFilename, cleaned.mimeType, cleaned.buffer.length, now]
      );
      execute(
        `UPDATE users SET verification_status = ?, verification_note = NULL, consent_accepted_at = COALESCE(consent_accepted_at, ?), updated_at = ? WHERE id = ?`,
        [nextStatus, now, now, sess.user.id]
      );
      return ins.lastInsertRowid;
    });

    createNotification(
      sess.user.id,
      'verification_submitted',
      isVolunteer
        ? 'Your ID evidence has been encrypted and queued for verification review.'
        : 'Your organization permit document has been submitted for moderator review.'
    );

    res.status(201).json({ ok: true, docId, verificationStatus: nextStatus });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Evidence upload failed.' });
  }
});

app.get('/api/evidence/:id/view', (req, res) => {
  const docId = Number(req.params.id);
  if (!docId) return res.status(400).json({ error: 'Invalid document ID.' });

  const doc = queryOne('SELECT * FROM evidence_documents WHERE id = ?', [docId]);
  if (!doc || !doc.vault_filename || doc.file_purged_at) {
    return res.status(404).json({ error: 'Evidence file is no longer available (purged or missing).' });
  }

  const ip = getClientIp(req);
  const staffSess = getStaffSession(req, res);
  if (staffSess && !staffSess.expired) {
    logAudit({
      actorType: 'staff',
      actorId: staffSess.staff.id,
      actorLabel: `${staffSess.staff.name} (${staffSess.staff.role})`,
      action: 'view_evidence',
      target: `evidence_doc:${docId} (user:${doc.user_id})`,
      reason: 'Staff evidence inspection',
      ipAddress: ip
    });
  } else {
    const userSess = getUserSession(req);
    if (!userSess) {
      return res.status(401).json({ error: 'Authentication required to view evidence.' });
    }
    const isOwner = userSess.user.id === doc.user_id;
    let isScopedOrgReviewer = false;
    if (!isOwner && userSess.user.role === 'organization' && userSess.teamRole !== 'scanner' && doc.doc_type !== 'org_permit') {
      const pendingApp = queryOne(
        `SELECT a.id FROM applications a
         JOIN events e ON e.id = a.event_id
         WHERE e.org_id = ? AND a.volunteer_id = ? AND a.status = 'pending'
         LIMIT 1`,
        [userSess.user.id, doc.user_id]
      );
      isScopedOrgReviewer = Boolean(pendingApp);
    }
    if (!isOwner && !isScopedOrgReviewer) {
      return res.status(403).json({ error: 'You are not authorized to inspect this document.' });
    }
    if (isScopedOrgReviewer) {
      const reviewerLabel = userSess.teamName
        ? `${userSess.user.org_name || userSess.user.email} (${userSess.teamName})`
        : userSess.user.org_name || userSess.user.email;
      logAudit({
        actorType: 'organization',
        actorId: userSess.user.id,
        actorLabel: reviewerLabel,
        action: 'view_evidence',
        target: `evidence_doc:${docId} (volunteer:${doc.user_id})`,
        reason: 'Scoped pending applicant review',
        ipAddress: ip
      });
    }
  }

  try {
    const plain = readAndDecryptVaultFile(doc.vault_filename);
    if (!plain) {
      return res.status(404).json({ error: 'Evidence file missing from vault.' });
    }
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(plain);
  } catch {
    res.status(500).json({ error: 'Unable to decrypt evidence document.' });
  }
});

// =========================================================================
// Profile Customization & Avatar Delivery
// =========================================================================
app.get('/api/users/:id/avatar', (req, res) => {
  const uid = Number(req.params.id);
  if (!uid) return res.status(404).end();
  const user = queryOne('SELECT avatar_filename FROM users WHERE id = ? AND deleted_at IS NULL', [uid]);
  if (!user || !user.avatar_filename) return res.status(404).end();
  const buf = readAvatarFile(user.avatar_filename);
  if (!buf) return res.status(404).end();
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.send(buf);
});

app.post('/api/profile/update', (req, res) => {
  const sess = requireActiveUser(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const u = sess.user;
  const now = new Date().toISOString();
  const phone = String(req.body.phone || u.phone || '').trim().slice(0, 40);
  const headline = String(req.body.headline || '').trim().slice(0, 160);
  const bio = String(req.body.bio || '').trim().slice(0, 1200);
  const locationCity = String(req.body.location_city || '').trim().slice(0, 120);
  const skills = String(req.body.skills || '').trim().slice(0, 400);
  const availability = String(req.body.availability || '').trim().slice(0, 120);
  const rawWebsite = String(req.body.website_url || '').trim();
  const websiteUrl = rawWebsite ? sanitizeHttpUrl(rawWebsite) : '';

  if (rawWebsite && !websiteUrl) {
    return res.status(400).json({ error: 'Website URL must start with http:// or https://.' });
  }
  if (!phone) {
    return res.status(400).json({ error: 'Contact phone number is required.' });
  }

  if (u.role === 'volunteer') {
    const firstName = String(req.body.first_name || '').trim().slice(0, 100);
    const lastName = String(req.body.last_name || '').trim().slice(0, 100);
    const mi = String(req.body.middle_initial || '').trim().slice(0, 20);
    const suffix = String(req.body.suffix || '').trim().slice(0, 20);
    const birthday = String(req.body.birthday || '').trim();
    const rawGender = String(req.body.gender || '').trim();
    const gender = rawGender ? normalizeGender(rawGender) : '';
    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'First name and last name are required.' });
    }
    if (birthday && !isValidBirthday(birthday)) {
      return res.status(400).json({ error: 'Enter a valid birthday (YYYY-MM-DD, not in the future).' });
    }
    if (rawGender && !gender) {
      return res.status(400).json({ error: 'Select a valid gender option.' });
    }
    execute(
      `UPDATE users
       SET first_name = ?, last_name = ?, middle_initial = ?, suffix = ?, birthday = ?, gender = ?, phone = ?,
           headline = ?, bio = ?, location_city = ?, skills = ?, availability = ?, website_url = ?, updated_at = ?
       WHERE id = ?`,
      [firstName, lastName, mi, suffix, birthday || u.birthday || null, gender || u.gender || null, phone, headline, bio, locationCity, skills, availability, websiteUrl, now, u.id]
    );
  } else {
    if (sess.teamRole === 'scanner') {
      return res.status(403).json({ error: 'Scanner-only accounts cannot edit organization profile settings.' });
    }
    const orgName = String(req.body.org_name || '').trim().slice(0, 191);
    const contactPerson = String(req.body.contact_person || '').trim().slice(0, 191);
    const orgAddress = String(req.body.org_address || '').trim().slice(0, 255);
    const operatingAreas = String(req.body.operating_areas || locationCity || '').trim().slice(0, 400);
    const rawFb = String(req.body.social_facebook || '').trim();
    const rawIg = String(req.body.social_instagram || '').trim();
    const socialFacebook = rawFb ? sanitizeHttpUrl(rawFb) : '';
    const socialInstagram = rawIg ? (rawIg.startsWith('http') ? sanitizeHttpUrl(rawIg) : rawIg.slice(0, 120)) : '';
    const contactEmail = String(req.body.contact_email || '').trim().toLowerCase().slice(0, 191);

    if (!orgName || !contactPerson || !orgAddress) {
      return res.status(400).json({ error: 'Organization name, contact person, and address are required.' });
    }
    if (!isValidPhPhone(phone)) {
      return res.status(400).json({ error: 'Enter a valid Philippine mobile number (09XX XXX XXXX or +63).' });
    }
    if (rawFb && !socialFacebook) {
      return res.status(400).json({ error: 'Facebook link must start with http:// or https://.' });
    }
    if (rawIg && rawIg.startsWith('http') && !socialInstagram) {
      return res.status(400).json({ error: 'Instagram URL must start with http:// or https://.' });
    }
    if (contactEmail && !isValidEmail(contactEmail)) {
      return res.status(400).json({ error: 'Enter a valid public contact email.' });
    }
    execute(
      `UPDATE users
       SET org_name = ?, contact_person = ?, org_address = ?, phone = ?,
           headline = ?, bio = ?, location_city = ?, operating_areas = ?, availability = ?, website_url = ?,
           social_facebook = ?, social_instagram = ?, contact_email = ?, updated_at = ?
       WHERE id = ?`,
      [
        orgName,
        contactPerson,
        orgAddress,
        phone,
        headline,
        bio,
        locationCity || operatingAreas.split(',')[0]?.trim() || '',
        operatingAreas,
        availability,
        websiteUrl,
        socialFacebook,
        socialInstagram,
        contactEmail,
        now,
        u.id
      ]
    );
  }

  const updated = queryOne('SELECT * FROM users WHERE id = ?', [u.id]);
  res.json({ ok: true, user: sanitizeUserPublic(updated, sess) });
});

app.post('/api/profile/avatar', requireEvidenceAuthCsrf, upload.single('avatar'), async (req, res) => {
  const sess = req.activeSession;
  if (sess.user.role === 'organization' && sess.teamRole === 'scanner') {
    return res.status(403).json({ error: 'Scanner-only accounts cannot change organization branding.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Please select an image file to upload.' });
  }
  try {
    const cleanBuf = await sanitizeAvatarBuffer(req.file.buffer);
    const newFilename = storeAvatarFile(cleanBuf);
    const oldFilename = sess.user.avatar_filename;
    execute('UPDATE users SET avatar_filename = ?, updated_at = ? WHERE id = ?', [
      newFilename,
      new Date().toISOString(),
      sess.user.id
    ]);
    if (oldFilename) deleteAvatarFile(oldFilename);
    const updated = queryOne('SELECT * FROM users WHERE id = ?', [sess.user.id]);
    res.json({ ok: true, user: sanitizeUserPublic(updated, sess) });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Invalid profile image.' });
  }
});

app.post('/api/profile/avatar/remove', (req, res) => {
  const sess = requireActiveUser(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.role === 'organization' && sess.teamRole === 'scanner') {
    return res.status(403).json({ error: 'Scanner-only accounts cannot change organization branding.' });
  }
  if (sess.user.avatar_filename) {
    deleteAvatarFile(sess.user.avatar_filename);
    execute('UPDATE users SET avatar_filename = NULL, updated_at = ? WHERE id = ?', [
      new Date().toISOString(),
      sess.user.id
    ]);
  }
  const updated = queryOne('SELECT * FROM users WHERE id = ?', [sess.user.id]);
  res.json({ ok: true, user: sanitizeUserPublic(updated, sess) });
});

// =========================================================================
// Public Events & Volunteer Discovery / Preferences
// =========================================================================
app.get('/api/events', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const loc = String(req.query.location || '').trim().toLowerCase();
  const category = String(req.query.category || '').trim().toLowerCase();
  const schedule = String(req.query.schedule || '').trim().toLowerCase();
  const userSess = getUserSession(req);

  let rows = queryAll(
    `SELECT e.id, e.org_id, e.title, e.category, e.location, e.event_date, e.end_time, e.schedule_type,
            e.skills_needed, e.hours_credit, e.capacity, e.waitlist_enabled, e.what_to_bring, e.meeting_point,
            e.description, e.image_filename, e.visibility, e.created_at,
            u.org_name, u.org_address, u.headline AS org_headline, u.bio AS org_bio,
            u.location_city AS org_location_city, u.website_url AS org_website_url,
            u.avatar_filename AS org_avatar_filename, u.verification_status AS org_verified,
            (SELECT COUNT(*) FROM applications a WHERE a.event_id = e.id AND a.status IN ('confirmed','completed')) AS registered_count,
            (SELECT COUNT(*) FROM applications a WHERE a.event_id = e.id) AS applicant_count
     FROM events e
     JOIN users u ON u.id = e.org_id
     WHERE e.deleted_at IS NULL AND e.visibility = 'active' AND u.deleted_at IS NULL AND u.account_status = 'active' AND u.role = 'organization'
     ORDER BY e.id DESC`
  );

  const prefMap = new Map();
  if (userSess) {
    const prefs = queryAll('SELECT event_id, pref_type FROM opportunity_preferences WHERE user_id = ?', [userSess.user.id]);
    for (const p of prefs) prefMap.set(p.event_id, p.pref_type);
  }

  let pyScores = {};
  if (userSess?.user?.role === 'volunteer' && rows.length > 0) {
    try {
      const pyRes = await runPythonJson('match_opportunities', {
        volunteer: {
          skills: userSess.user.skills || '',
          location_city: userSess.user.location_city || '',
          verification_status: userSess.user.verification_status || 'unverified'
        },
        events: rows.map(r => ({
          id: r.id,
          skills_needed: r.skills_needed || '',
          location: r.location || '',
          org_verified: r.org_verified || 'unverified'
        }))
      });
      pyScores = pyRes?.scores || {};
    } catch {
      pyScores = {};
    }
  }

  rows = rows.map(r => {
    const { org_avatar_filename, image_filename, ...rest } = r;
    const pref = prefMap.get(r.id) || null;
    const matchInfo = pyScores[String(r.id)] || null;
    return {
      ...rest,
      image_url: image_filename ? `/api/events/${r.id}/image?v=${encodeURIComponent(String(image_filename).slice(0, 8))}` : null,
      org_avatar_url: org_avatar_filename ? `/api/users/${r.org_id}/avatar` : null,
      is_saved: pref === 'saved',
      is_hidden: pref === 'hidden',
      match_score: matchInfo ? matchInfo.match_score : null,
      matched_skills: matchInfo ? matchInfo.matched_skills : []
    };
  });

  if (q) {
    rows = rows.filter(
      r =>
        r.title.toLowerCase().includes(q) ||
        r.location.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        (r.skills_needed || '').toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q) ||
        (r.org_name || '').toLowerCase().includes(q)
    );
  }
  if (loc) {
    rows = rows.filter(r => r.location.toLowerCase().includes(loc));
  }
  if (category && category !== 'all') {
    rows = rows.filter(r => r.category.toLowerCase() === category);
  }
  if (schedule && schedule !== 'all') {
    rows = rows.filter(r => (r.schedule_type || '').toLowerCase() === schedule);
  }

  res.json({ events: rows });
});

app.post('/api/events/:id/preference', (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const eventId = Number(req.params.id);
  const type = String(req.body.type || 'none');
  if (!eventId || !['saved', 'hidden', 'none'].includes(type)) {
    return res.status(400).json({ error: 'Invalid preference action.' });
  }
  const ev = queryOne("SELECT id FROM events WHERE id = ? AND deleted_at IS NULL AND visibility = 'active'", [eventId]);
  if (!ev) return res.status(404).json({ error: 'Event not found.' });

  if (type === 'none') {
    execute('DELETE FROM opportunity_preferences WHERE user_id = ? AND event_id = ?', [sess.user.id, eventId]);
  } else {
    execute(
      `INSERT INTO opportunity_preferences (user_id, event_id, pref_type, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, event_id) DO UPDATE SET pref_type = excluded.pref_type, created_at = excluded.created_at`,
      [sess.user.id, eventId, type, new Date().toISOString()]
    );
  }
  res.json({ ok: true, type });
});

function requireOrgAuthCsrf(req, res, next) {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.account_status === 'suspended') {
    return res.status(403).json({ error: 'Suspended organizations cannot modify events.' });
  }
  if (sess.teamRole === 'scanner') {
    return res.status(403).json({ error: 'Scanner-only accounts cannot manage events or organization settings.' });
  }
  req.activeSession = sess;
  next();
}

function requireOrgAttendanceCsrf(req, res, next) {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.account_status === 'suspended') {
    return res.status(403).json({ error: 'Suspended organizations cannot record attendance.' });
  }
  req.activeSession = sess;
  next();
}

app.get('/api/events/:id/image', (req, res) => {
  const eventId = Number(req.params.id);
  if (!eventId) return res.status(404).end();
  const ev = queryOne('SELECT id, org_id, visibility, image_filename FROM events WHERE id = ? AND deleted_at IS NULL', [eventId]);
  if (!ev || !ev.image_filename) return res.status(404).end();

  if (ev.visibility !== 'active') {
    const userSess = getUserSession(req);
    const staffSess = getStaffSession(req, res);
    const isOwner = userSess && userSess.user.id === ev.org_id;
    const isStaff = Boolean(staffSess && !staffSess.expired);
    if (!isOwner && !isStaff) {
      return res.status(403).end();
    }
  }

  const buf = readEventImageFile(ev.image_filename);
  if (!buf) return res.status(404).end();
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.send(buf);
});

app.post('/api/events', requireOrgAuthCsrf, upload.single('image'), async (req, res) => {
  const sess = req.activeSession;

  const title = String(req.body.title || '').trim().slice(0, 191);
  const category = String(req.body.category || '').trim().slice(0, 80);
  const location = String(req.body.location || '').trim().slice(0, 191);
  const eventDate = String(req.body.event_date || '').trim().slice(0, 80);
  const endTime = String(req.body.end_time || '').trim().slice(0, 20);
  const scheduleType = String(req.body.schedule_type || 'On-site Shift').trim().slice(0, 80) || 'On-site Shift';
  const skillsNeeded = String(req.body.skills_needed || '').trim().slice(0, 300);
  const hoursCredit = Math.max(1, Math.min(24, Number(req.body.hours_credit) || 4));
  const capacity = Math.max(1, Math.min(5000, Number(req.body.capacity) || 20));
  const waitlistEnabled = req.body.waitlist_enabled === '1' || req.body.waitlist_enabled === 'true' || req.body.waitlist_enabled === true ? 1 : 0;
  const whatToBring = String(req.body.what_to_bring || '').trim().slice(0, 400);
  const meetingPoint = String(req.body.meeting_point || '').trim().slice(0, 255);
  const description = String(req.body.description || '').trim().slice(0, 2000);
  const saveAsDraft = req.body.save_mode === 'draft' || req.body.visibility === 'draft';

  if (!title || !category || !location || !eventDate) {
    return res.status(400).json({ error: 'Title, category, location, and date/time are required.' });
  }

  let imageFilename = null;
  if (req.file) {
    try {
      const cleanBuf = await sanitizeEventImageBuffer(req.file.buffer);
      imageFilename = storeEventImageFile(cleanBuf);
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Invalid event image.' });
    }
  }

  const orgId = sess.user.id;
  let visibility = 'draft';
  if (!saveAsDraft) {
    const existingPublished = queryOne(
      "SELECT COUNT(*) AS cnt FROM events WHERE org_id = ? AND visibility != 'draft'",
      [orgId]
    );
    const isFirstPublished = !existingPublished || existingPublished.cnt === 0;
    const verifiedPermit = queryOne(
      "SELECT id FROM evidence_documents WHERE user_id = ? AND doc_type = 'org_permit' AND review_status = 'verified' LIMIT 1",
      [orgId]
    );
    visibility = isFirstPublished && !verifiedPermit ? 'pending_approval' : 'active';
  }
  const now = new Date().toISOString();

  const ins = execute(
    `INSERT INTO events (
      org_id, title, category, location, event_date, end_time, schedule_type,
      skills_needed, hours_credit, capacity, waitlist_enabled, what_to_bring, meeting_point,
      description, image_filename, visibility, qr_version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      orgId,
      title,
      category,
      location,
      eventDate,
      endTime,
      scheduleType,
      skillsNeeded,
      hoursCredit,
      capacity,
      waitlistEnabled,
      whatToBring,
      meetingPoint,
      description,
      imageFilename,
      visibility,
      now
    ]
  );

  if (visibility === 'pending_approval') {
    createNotification(
      orgId,
      'event_pending_approval',
      `Your first event "${title}" is queued for moderator approval because your organization does not have a verified permit yet.`
    );
  }

  res.status(201).json({
    ok: true,
    eventId: ins.lastInsertRowid,
    visibility,
    image_url: imageFilename ? `/api/events/${ins.lastInsertRowid}/image?v=${encodeURIComponent(imageFilename.slice(0, 8))}` : null
  });
});

app.post('/api/events/:id/publish', requireOrgAuthCsrf, (req, res) => {
  const sess = req.activeSession;
  const eventId = Number(req.params.id);
  const ev = queryOne('SELECT * FROM events WHERE id = ? AND org_id = ? AND deleted_at IS NULL', [eventId, sess.user.id]);
  if (!ev) return res.status(404).json({ error: 'Event not found.' });
  if (ev.visibility !== 'draft') {
    return res.json({ ok: true, visibility: ev.visibility });
  }
  const existingPublished = queryOne(
    "SELECT COUNT(*) AS cnt FROM events WHERE org_id = ? AND visibility != 'draft' AND id != ?",
    [sess.user.id, eventId]
  );
  const verifiedPermit = queryOne(
    "SELECT id FROM evidence_documents WHERE user_id = ? AND doc_type = 'org_permit' AND review_status = 'verified' LIMIT 1",
    [sess.user.id]
  );
  const isFirstPublished = !existingPublished || existingPublished.cnt === 0;
  const visibility = isFirstPublished && !verifiedPermit ? 'pending_approval' : 'active';
  execute('UPDATE events SET visibility = ? WHERE id = ?', [visibility, eventId]);
  if (visibility === 'pending_approval') {
    createNotification(
      sess.user.id,
      'event_pending_approval',
      `Your first event "${ev.title}" is queued for moderator approval because your organization does not have a verified permit yet.`
    );
  }
  res.json({ ok: true, visibility });
});

app.post('/api/org/events/:id/regenerate-qr', requireOrgAuthCsrf, (req, res) => {
  const sess = req.activeSession;
  const eventId = Number(req.params.id);
  const ev = queryOne('SELECT id, org_id, title, qr_version FROM events WHERE id = ? AND org_id = ? AND deleted_at IS NULL', [
    eventId,
    sess.user.id
  ]);
  if (!ev) return res.status(404).json({ error: 'Event not found.' });
  const nextVer = (Number(ev.qr_version) || 1) + 1;
  execute('UPDATE events SET qr_version = ? WHERE id = ?', [nextVer, eventId]);
  logAudit({
    actorType: 'organization',
    actorId: sess.user.id,
    actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
    action: 'qr_regenerated',
    target: `event:${eventId}`,
    reason: `Regenerated event check-in QR to version v${nextVer}`,
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true, qr_version: nextVer });
});

app.post('/api/events/:id/image', requireOrgAuthCsrf, upload.single('image'), async (req, res) => {
  const sess = req.activeSession;
  const eventId = Number(req.params.id);
  if (!eventId) return res.status(400).json({ error: 'Invalid event ID.' });
  if (!req.file) {
    return res.status(400).json({ error: 'Please select an image file to upload.' });
  }

  const ev = queryOne('SELECT id, org_id, image_filename FROM events WHERE id = ? AND deleted_at IS NULL', [eventId]);
  if (!ev) return res.status(404).json({ error: 'Event not found.' });
  if (ev.org_id !== sess.user.id) {
    return res.status(403).json({ error: 'You are not authorized to update this event picture.' });
  }

  try {
    const cleanBuf = await sanitizeEventImageBuffer(req.file.buffer);
    const newFilename = storeEventImageFile(cleanBuf);
    execute('UPDATE events SET image_filename = ? WHERE id = ?', [newFilename, eventId]);
    if (ev.image_filename) deleteEventImageFile(ev.image_filename);
    res.json({
      ok: true,
      image_url: `/api/events/${eventId}/image?v=${encodeURIComponent(newFilename.slice(0, 8))}`
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Invalid event image.' });
  }
});

app.post('/api/events/:id/apply', (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.account_status === 'suspended') {
    return res.status(403).json({ error: 'Suspended accounts cannot join events.' });
  }

  const eventId = Number(req.params.id);
  const ev = queryOne(
    "SELECT * FROM events WHERE id = ? AND deleted_at IS NULL AND visibility = 'active'",
    [eventId]
  );
  if (!ev) {
    return res.status(404).json({ error: 'Event not found or unavailable.' });
  }

  const existing = queryOne(
    'SELECT id FROM applications WHERE event_id = ? AND volunteer_id = ?',
    [eventId, sess.user.id]
  );
  if (existing) {
    return res.status(409).json({ error: 'You have already applied to this event.' });
  }

  const interestRole = String(req.body.interest_role || 'General Volunteer').trim().slice(0, 100);
  const now = new Date().toISOString();
  const ins = execute(
    `INSERT INTO applications (event_id, volunteer_id, interest_role, status, logged_hours, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
    [eventId, sess.user.id, interestRole, now, now]
  );

  createNotification(
    ev.org_id,
    'new_application',
    `${sess.user.first_name} ${sess.user.last_name} applied to "${ev.title}".`
  );

  res.status(201).json({ ok: true, applicationId: ins.lastInsertRowid });
});

app.get('/api/volunteer/dashboard', async (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  const uid = sess.user.id;

  const latestDoc = queryOne(
    `SELECT id, doc_type, id_label, masked_reference, review_status, rejection_preset, review_note, uploaded_at, delete_after, file_purged_at
     FROM evidence_documents
     WHERE user_id = ? AND doc_type IN ('government_id','school_id')
     ORDER BY id DESC LIMIT 1`,
    [uid]
  );

  const applications = queryAll(
    `SELECT a.id, a.event_id, a.interest_role, a.status, a.logged_hours, a.checked_in_at, a.checked_out_at, a.attendance_method, a.decision_note, a.created_at,
            e.title, e.category, e.location, e.event_date, e.schedule_type, e.hours_credit, e.org_id,
            u.org_name, u.verification_status AS org_verified
     FROM applications a
     JOIN events e ON e.id = a.event_id
     JOIN users u ON u.id = e.org_id
     WHERE a.volunteer_id = ? AND e.deleted_at IS NULL
     ORDER BY a.id DESC`,
    [uid]
  );

  const confirmedCount = applications.filter(a => a.status === 'confirmed' || a.status === 'completed').length;
  const pendingCount = applications.filter(a => a.status === 'pending').length;
  const totalHours = applications.reduce((sum, a) => sum + (Number(a.logged_hours) || 0), 0);

  const notifications = queryAll(
    'SELECT id, type, message, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30',
    [uid]
  );

  const appeal =
    sess.user.account_status === 'suspended'
      ? queryOne('SELECT id, status, message, decision_note, created_at FROM appeals WHERE user_id = ? ORDER BY id DESC LIMIT 1', [uid])
      : null;

  let qrCodeDataUrl = null;
  const passCode = `VOL-2026-${String(uid).padStart(4, '0')}`;
  const passToken = signAttendanceToken('VOL', uid);
  if (sess.user.verification_status === 'verified') {
    qrCodeDataUrl = await QRCode.toDataURL(passToken, {
      width: 220,
      margin: 2
    });
  }

  res.json({
    user: sanitizeUserPublic(sess.user),
    latestDocument: latestDoc,
    applications,
    stats: { confirmed: confirmedCount, pending: pendingCount, hours: totalHours },
    notifications,
    appeal,
    passCode,
    passToken: sess.user.verification_status === 'verified' ? passToken : null,
    qrCodeDataUrl
  });
});

function buildEventQrPayload(req, token) {
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : '';
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  return safeHost ? `${proto}://${safeHost}/dashboard.html?checkin=${encodeURIComponent(token)}` : token;
}

function sendQrSvg(res, rawSvg, filename, asAttachment) {
  const xmlSvg = rawSvg.trimStart().startsWith('<?xml')
    ? rawSvg
    : `<?xml version="1.0" encoding="UTF-8"?>\n${rawSvg}`;
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (asAttachment) {
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  }
  res.send(xmlSvg);
}

// Free built-in QR code SVG & PNG APIs for Attendance Passes & Event Check-In Posters
app.get('/api/qr/pass.svg', async (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  if (sess.user.verification_status !== 'verified') {
    return res.status(403).json({ error: 'Platform verification required to generate an Attendance QR Pass.' });
  }
  const passCode = `VOL-2026-${String(sess.user.id).padStart(4, '0')}`;
  const token = signAttendanceToken('VOL', sess.user.id);
  const svg = await QRCode.toString(token, { type: 'svg', width: 280, margin: 2 });
  sendQrSvg(res, svg, `${passCode}.svg`, req.query.download === '1');
});

app.get('/api/qr/pass.png', async (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  if (sess.user.verification_status !== 'verified') {
    return res.status(403).json({ error: 'Platform verification required to generate an Attendance QR Pass.' });
  }
  const passCode = `VOL-2026-${String(sess.user.id).padStart(4, '0')}`;
  const token = signAttendanceToken('VOL', sess.user.id);
  const pngBuffer = await QRCode.toBuffer(token, { type: 'png', width: 512, margin: 2 });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${passCode}.png"`);
  }
  res.send(pngBuffer);
});

app.get('/api/qr/event/:id.svg', async (req, res) => {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  const eventId = Number(req.params.id);
  const ev = queryOne('SELECT id, org_id, qr_version FROM events WHERE id = ? AND deleted_at IS NULL', [eventId]);
  if (!ev || ev.org_id !== sess.user.id) {
    return res.status(404).json({ error: 'Event not found.' });
  }
  const token = signAttendanceToken('EVT', ev.id, Number(ev.qr_version) || 1);
  const qrPayload = buildEventQrPayload(req, token);
  const svg = await QRCode.toString(qrPayload, { type: 'svg', width: 280, margin: 2 });
  sendQrSvg(res, svg, `event-${ev.id}-checkin-qr.svg`, req.query.download === '1');
});

app.get('/api/qr/event/:id.png', async (req, res) => {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  const eventId = Number(req.params.id);
  const ev = queryOne('SELECT id, org_id, qr_version FROM events WHERE id = ? AND deleted_at IS NULL', [eventId]);
  if (!ev || ev.org_id !== sess.user.id) {
    return res.status(404).json({ error: 'Event not found.' });
  }
  const token = signAttendanceToken('EVT', ev.id, Number(ev.qr_version) || 1);
  const qrPayload = buildEventQrPayload(req, token);
  const pngBuffer = await QRCode.toBuffer(qrPayload, { type: 'png', width: 512, margin: 2 });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="event-${ev.id}-checkin-qr.png"`);
  }
  res.send(pngBuffer);
});

app.post('/api/volunteer/attendance/checkin', (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.verification_status !== 'verified') {
    return res.status(403).json({ error: 'Complete ID verification before checking in with QR.' });
  }

  const parsed = verifyAttendanceToken(req.body.code, 'EVT');
  if (!parsed || !parsed.signed) {
    return res.status(400).json({ error: 'Invalid Event Check-In QR code.' });
  }

  const ev = queryOne(
    "SELECT id, title, org_id, hours_credit, event_date, end_time, qr_version FROM events WHERE id = ? AND deleted_at IS NULL AND visibility = 'active'",
    [parsed.id]
  );
  if (!ev) return res.status(404).json({ error: 'Event not found.' });

  if ((Number(parsed.version) || 1) !== (Number(ev.qr_version) || 1)) {
    return res.status(400).json({ error: 'This Event QR code was regenerated. Ask the organizer for the latest QR poster.' });
  }

  const win = isWithinEventCheckinWindow(ev);
  if (!win.allowed) {
    return res.status(400).json({
      error: `Check-in is only open within 2 hours of the scheduled event window (${win.windowLabel}).`
    });
  }

  const appRow = queryOne('SELECT * FROM applications WHERE event_id = ? AND volunteer_id = ?', [ev.id, sess.user.id]);
  if (!appRow || !['confirmed', 'completed'].includes(appRow.status)) {
    return res.status(400).json({ error: 'You must be confirmed for this event before checking in.' });
  }

  const now = new Date().toISOString();
  if (!appRow.checked_in_at) {
    execute("UPDATE applications SET checked_in_at = ?, attendance_method = ?, attendance_status = 'checked_in', updated_at = ? WHERE id = ?", [
      now,
      'event_qr',
      now,
      appRow.id
    ]);
    createNotification(ev.org_id, 'attendance_checkin', `${sess.user.first_name} ${sess.user.last_name} checked in to "${ev.title}" via QR.`);
    return res.json({ ok: true, action: 'check_in', checkedInAt: now, eventTitle: ev.title });
  }

  if (!appRow.checked_out_at) {
    const hours = Math.max(1, Math.min(24, Number(ev.hours_credit) || 4));
    execute(
      `UPDATE applications
       SET checked_out_at = ?, attendance_method = ?, attendance_status = 'checked_out', status = 'completed', logged_hours = ?, updated_at = ?
       WHERE id = ?`,
      [now, 'event_qr', hours, now, appRow.id]
    );
    createNotification(
      ev.org_id,
      'attendance_checkout',
      `${sess.user.first_name} ${sess.user.last_name} checked out of "${ev.title}" (${hours} hrs credited) via QR.`
    );
    createNotification(sess.user.id, 'hours_logged', `Checked out of "${ev.title}". ${hours} verified service hours logged!`);
    logAudit({
      actorType: 'volunteer',
      actorId: sess.user.id,
      actorLabel: `${sess.user.first_name} ${sess.user.last_name}`.trim() || sess.user.email,
      action: 'volunteer_qr_checkout',
      target: `application:${appRow.id} (event:${ev.id})`,
      reason: `Auto-checked out via Event QR (${hours} hrs credited)`,
      ipAddress: getClientIp(req)
    });
    return res.json({ ok: true, action: 'check_out', checkedOutAt: now, hours, eventTitle: ev.title });
  }

  return res.json({
    ok: true,
    action: 'already_completed',
    alreadyCheckedIn: true,
    checkedInAt: appRow.checked_in_at,
    checkedOutAt: appRow.checked_out_at,
    hours: appRow.logged_hours,
    eventTitle: ev.title
  });
});

app.get('/api/volunteer/export', (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  const uid = sess.user.id;
  const docs = queryAll(
    'SELECT id, doc_type, id_label, masked_reference, review_status, uploaded_at, reviewed_at, delete_after, file_purged_at FROM evidence_documents WHERE user_id = ?',
    [uid]
  );
  const apps = queryAll(
    `SELECT a.id, e.title AS event_title, e.location, e.event_date, a.interest_role, a.status, a.logged_hours, a.created_at
     FROM applications a JOIN events e ON e.id = a.event_id WHERE a.volunteer_id = ?`,
    [uid]
  );
  const reports = queryAll(
    'SELECT id, target_type, target_id, category, description, status, created_at FROM reports WHERE reporter_id = ?',
    [uid]
  );
  res.setHeader('Content-Disposition', 'attachment; filename="volunteer_hub_data_export.json"');
  res.json({
    exportedAt: new Date().toISOString(),
    profile: sanitizeUserPublic(sess.user),
    verificationDocuments: docs,
    applications: apps,
    reportsSubmitted: reports
  });
});

app.post('/api/volunteer/delete', async (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const password = String(req.body.password || '');
  const valid = await bcrypt.compare(password, sess.user.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Current password is required to delete your account.' });
  }

  const uid = sess.user.id;
  const docs = queryAll('SELECT id, vault_filename FROM evidence_documents WHERE user_id = ?', [uid]);
  for (const d of docs) {
    try {
      deleteVaultFile(d.vault_filename);
    } catch {
      // continue purge
    }
  }
  if (sess.user.avatar_filename) {
    try {
      deleteAvatarFile(sess.user.avatar_filename);
    } catch {
      // continue purge
    }
  }

  const now = new Date().toISOString();
  withTransaction(() => {
    execute('UPDATE evidence_documents SET vault_filename = NULL, file_purged_at = ? WHERE user_id = ?', [now, uid]);
    execute(
      `UPDATE users SET deleted_at = ?, avatar_filename = NULL, email = ?, phone = '[deleted]', updated_at = ? WHERE id = ?`,
      [now, `deleted_${uid}_${Date.now()}@deleted.local`, now, uid]
    );
  });

  logAudit({
    actorType: 'volunteer',
    actorId: uid,
    actorLabel: `volunteer:${uid}`,
    action: 'account_self_deleted',
    target: `user:${uid}`,
    reason: 'User deleted account; ID evidence purged',
    ipAddress: getClientIp(req)
  });

  res.clearCookie(USER_COOKIE_NAME, clearCookieOptions(req));
  res.json({ ok: true });
});

// =========================================================================
// Organization Workspace & Review
// =========================================================================
app.get('/api/org/dashboard', (req, res) => {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  const orgId = sess.user.id;
  const isScannerOnly = sess.teamRole === 'scanner';

  const permitDoc = queryOne(
    "SELECT id, id_label, masked_reference, review_status, rejection_preset, review_note, uploaded_at FROM evidence_documents WHERE user_id = ? AND doc_type = 'org_permit' ORDER BY id DESC LIMIT 1",
    [orgId]
  );

  const rawEvents = queryAll(
    `SELECT e.*,
            (SELECT COUNT(*) FROM applications a WHERE a.event_id = e.id AND a.status IN ('confirmed','completed')) AS confirmed_count,
            (SELECT COUNT(*) FROM applications a WHERE a.event_id = e.id AND a.status = 'pending') AS pending_count
     FROM events e
     WHERE e.org_id = ? AND e.deleted_at IS NULL
     ORDER BY e.id DESC`,
    [orgId]
  );

  const events = rawEvents.map(({ image_filename, ...ev }) => ({
    ...ev,
    image_url: image_filename ? `/api/events/${ev.id}/image?v=${encodeURIComponent(String(image_filename).slice(0, 8))}` : null
  }));

  const applicants = queryAll(
    `SELECT a.id AS application_id, a.event_id, a.volunteer_id, a.interest_role, a.status AS application_status,
            a.logged_hours, a.checked_in_at, a.checked_out_at, a.attendance_method,
            a.attendance_status, a.attendance_note, a.certificate_issued_at, a.certificate_code,
            a.decision_note, a.created_at, a.updated_at,
            e.title AS event_title, e.event_date, e.end_time, e.hours_credit, e.category AS event_category,
            u.first_name, u.last_name, u.phone, u.email, u.verification_status, u.verification_note, u.avatar_filename,
            u.headline AS volunteer_headline, u.skills AS volunteer_skills, u.bio AS volunteer_bio,
            u.location_city AS volunteer_city, u.availability AS volunteer_availability,
            (SELECT COALESCE(SUM(pa.logged_hours), 0) FROM applications pa WHERE pa.volunteer_id = u.id AND pa.status = 'completed') AS past_hours,
            (SELECT COUNT(*) FROM applications pa WHERE pa.volunteer_id = u.id AND pa.status = 'completed') AS past_events_count,
            (SELECT d.id FROM evidence_documents d
             WHERE d.user_id = u.id AND d.doc_type IN ('government_id','school_id') AND d.file_purged_at IS NULL
             ORDER BY d.id DESC LIMIT 1) AS evidence_doc_id,
            (SELECT d.doc_type FROM evidence_documents d
             WHERE d.user_id = u.id AND d.doc_type IN ('government_id','school_id')
             ORDER BY d.id DESC LIMIT 1) AS evidence_doc_type,
            (SELECT d.id_label FROM evidence_documents d
             WHERE d.user_id = u.id AND d.doc_type IN ('government_id','school_id')
             ORDER BY d.id DESC LIMIT 1) AS evidence_id_label,
            (SELECT d.masked_reference FROM evidence_documents d
             WHERE d.user_id = u.id AND d.doc_type IN ('government_id','school_id')
             ORDER BY d.id DESC LIMIT 1) AS evidence_masked_ref,
            (SELECT d.review_status FROM evidence_documents d
             WHERE d.user_id = u.id AND d.doc_type IN ('government_id','school_id')
             ORDER BY d.id DESC LIMIT 1) AS evidence_review_status
     FROM applications a
     JOIN events e ON e.id = a.event_id
     JOIN users u ON u.id = a.volunteer_id
     WHERE e.org_id = ? AND e.deleted_at IS NULL AND u.deleted_at IS NULL
     ORDER BY a.id DESC`,
    [orgId]
  );

  const formattedApplicants = applicants.map(({ avatar_filename, ...a }) => ({
    ...a,
    volunteer_avatar_url: avatar_filename ? `/api/users/${a.volunteer_id}/avatar` : null,
    // Scoped review: raw ID evidence can only be viewed while pending by owner/admin reviewers
    canViewEvidence: !isScannerOnly && a.application_status === 'pending' && Boolean(a.evidence_doc_id)
  }));

  const weekAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const activeEvents = events.filter(e => e.visibility === 'active');
  const pendingApplicants = formattedApplicants.filter(a => a.application_status === 'pending');
  const hoursVerified = formattedApplicants.reduce((sum, a) => sum + (Number(a.logged_hours) || 0), 0);

  const stats = {
    activeEvents: activeEvents.length,
    activeEventsDelta: activeEvents.filter(e => (e.created_at || '') >= weekAgoIso).length,
    pendingApplicants: pendingApplicants.length,
    pendingApplicantsDelta: pendingApplicants.filter(a => (a.created_at || '') >= weekAgoIso).length,
    hoursVerified,
    hoursVerifiedDelta: formattedApplicants
      .filter(a => (a.updated_at || a.created_at || '') >= weekAgoIso)
      .reduce((sum, a) => sum + (Number(a.logged_hours) || 0), 0)
  };

  const notifications = queryAll(
    'SELECT id, type, message, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30',
    [orgId]
  );

  const evidenceAuditLogs = isScannerOnly
    ? []
    : queryAll(
        `SELECT id, actor_label, action, target, reason, created_at
         FROM audit_log
         WHERE actor_type = 'organization' AND actor_id = ?
         ORDER BY id DESC LIMIT 40`,
        [orgId]
      );

  const teamMembers = isScannerOnly
    ? []
    : queryAll(
        'SELECT id, name, email, role, status, created_at FROM org_team_members WHERE org_id = ? ORDER BY id DESC',
        [orgId]
      );

  const appeal =
    sess.user.account_status === 'suspended'
      ? queryOne('SELECT id, status, message, decision_note, created_at FROM appeals WHERE user_id = ? ORDER BY id DESC LIMIT 1', [orgId])
      : null;

  res.json({
    user: sanitizeUserPublic(sess.user, sess),
    permitDoc,
    events,
    applicants: formattedApplicants,
    stats,
    notifications,
    evidenceAuditLogs,
    teamMembers,
    appeal
  });
});

app.get('/api/org/attendance/export.csv', async (req, res) => {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  const applicants = queryAll(
    `SELECT a.id AS application_id, a.interest_role, a.status AS application_status,
            a.logged_hours, a.checked_in_at, a.checked_out_at, a.attendance_method,
            e.title AS event_title,
            u.first_name, u.last_name, u.phone, u.email, u.verification_status
     FROM applications a
     JOIN events e ON e.id = a.event_id
     JOIN users u ON u.id = a.volunteer_id
     WHERE e.org_id = ? AND e.deleted_at IS NULL AND u.deleted_at IS NULL
     ORDER BY a.id DESC`,
    [sess.user.id]
  );

  try {
    const csvText = await runPythonRaw('export_org_attendance_csv', { applicants });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="organization-attendance.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(csvText);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Unable to generate CSV export.' });
  }
});

app.post('/api/org/applications/:id/review', (req, res) => {
  const sess = requireActiveUser(req, res, ['organization']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.account_status === 'suspended') {
    return res.status(403).json({ error: 'Suspended organizations cannot modify applications.' });
  }
  if (sess.teamRole === 'scanner') {
    return res.status(403).json({ error: 'Scanner-only accounts cannot approve or decline applications.' });
  }

  const appId = Number(req.params.id);
  const action = String(req.body.action || '');
  const note = String(req.body.note || '').trim().slice(0, 400);
  const rejectionPreset = String(req.body.rejection_preset || '').trim();

  const row = queryOne(
    `SELECT a.*, e.org_id, e.title AS event_title, u.verification_status, u.first_name, u.last_name
     FROM applications a
     JOIN events e ON e.id = a.event_id
     JOIN users u ON u.id = a.volunteer_id
     WHERE a.id = ? AND e.deleted_at IS NULL`,
    [appId]
  );

  if (!row || row.org_id !== sess.user.id) {
    return res.status(404).json({ error: 'Application not found.' });
  }

  const now = new Date().toISOString();
  const retentionDays = Math.max(1, Number(getSetting('id_retention_days', '30')) || 30);
  const deleteAfter = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString();

  if (action === 'verify_and_confirm') {
    const latestDoc = queryOne(
      "SELECT * FROM evidence_documents WHERE user_id = ? AND doc_type IN ('government_id','school_id') ORDER BY id DESC LIMIT 1",
      [row.volunteer_id]
    );
    if (!latestDoc || latestDoc.file_purged_at) {
      return res.status(400).json({ error: 'Volunteer has not uploaded ID evidence yet.' });
    }
    withTransaction(() => {
      execute(
        `UPDATE evidence_documents
         SET review_status = 'verified', review_note = ?, reviewed_by_type = 'organization', reviewed_by_id = ?, reviewed_at = ?, delete_after = ?
         WHERE id = ?`,
        [note || 'Verified by organization during event review', sess.user.id, now, deleteAfter, latestDoc.id]
      );
      execute(
        "UPDATE users SET verification_status = 'verified', verification_note = NULL, updated_at = ? WHERE id = ?",
        [now, row.volunteer_id]
      );
      execute(
        "UPDATE applications SET status = 'confirmed', decision_note = ?, updated_at = ? WHERE id = ?",
        [note || 'Verified and confirmed', now, appId]
      );
    });
    logAudit({
      actorType: 'organization',
      actorId: sess.user.id,
      actorLabel: sess.user.org_name || sess.user.email,
      action: 'verify_volunteer_id',
      target: `user:${row.volunteer_id}`,
      reason: 'Verified during event application review',
      ipAddress: getClientIp(req)
    });
    createNotification(
      row.volunteer_id,
      'verification_approved',
      `Your ID verification was approved and your application to "${row.event_title}" is confirmed.`
    );
    return res.json({ ok: true, status: 'confirmed' });
  }

  if (action === 'confirm') {
    if (row.verification_status !== 'verified') {
      return res.status(400).json({
        error: 'Volunteer must be platform-verified before confirming. Open View Evidence to inspect and verify their ID first.'
      });
    }
    execute("UPDATE applications SET status = 'confirmed', decision_note = ?, updated_at = ? WHERE id = ?", [note, now, appId]);
    createNotification(row.volunteer_id, 'application_confirmed', `Your application to "${row.event_title}" has been confirmed.`);
    return res.json({ ok: true, status: 'confirmed' });
  }

  if (action === 'decline_id') {
    const allowedPresets = ['blurry_image', 'name_mismatch', 'expired_id', 'other'];
    const preset = allowedPresets.includes(rejectionPreset) ? rejectionPreset : 'other';
    const latestDoc = queryOne(
      "SELECT * FROM evidence_documents WHERE user_id = ? AND doc_type IN ('government_id','school_id') ORDER BY id DESC LIMIT 1",
      [row.volunteer_id]
    );
    withTransaction(() => {
      if (latestDoc) {
        execute(
          `UPDATE evidence_documents
           SET review_status = 'rejected', rejection_preset = ?, review_note = ?, reviewed_by_type = 'organization', reviewed_by_id = ?, reviewed_at = ?
           WHERE id = ?`,
          [preset, note, sess.user.id, now, latestDoc.id]
        );
      }
      execute(
        "UPDATE users SET verification_status = 'rejected', verification_note = ?, updated_at = ? WHERE id = ?",
        [note || preset, now, row.volunteer_id]
      );
      execute("UPDATE applications SET status = 'declined', decision_note = ?, updated_at = ? WHERE id = ?", [note || preset, now, appId]);
    });
    createNotification(
      row.volunteer_id,
      'verification_rejected',
      `Your ID submission needs resubmission (${preset.replace('_', ' ')}). ${note}`.trim()
    );
    return res.json({ ok: true, status: 'declined' });
  }

  if (action === 'decline') {
    execute("UPDATE applications SET status = 'declined', decision_note = ?, updated_at = ? WHERE id = ?", [note, now, appId]);
    createNotification(row.volunteer_id, 'application_declined', `Your application to "${row.event_title}" was declined.`);
    return res.json({ ok: true, status: 'declined' });
  }

  if (action === 'complete') {
    const hours = Math.max(1, Math.min(24, Number(req.body.hours) || 4));
    execute(
      "UPDATE applications SET status = 'completed', logged_hours = ?, updated_at = ? WHERE id = ?",
      [hours, now, appId]
    );
    createNotification(row.volunteer_id, 'hours_logged', `${hours} volunteer hours were logged for "${row.event_title}".`);
    return res.json({ ok: true, status: 'completed', hours });
  }

  res.status(400).json({ error: 'Unknown review action.' });
});

app.post('/api/org/attendance/scan', requireOrgAttendanceCsrf, (req, res) => {
  const sess = req.activeSession;

  const eventId = Number(req.body.event_id);
  const rawCode = String(req.body.code || '').trim();
  const mode = ['check_in', 'check_out', 'auto'].includes(req.body.mode) ? req.body.mode : 'auto';
  const method = String(req.body.method || 'qr_scan').slice(0, 40);

  if (!eventId || !rawCode) {
    return res.status(400).json({ error: 'Select an event and scan or enter a volunteer pass code.' });
  }

  const ev = queryOne('SELECT * FROM events WHERE id = ? AND org_id = ? AND deleted_at IS NULL', [eventId, sess.user.id]);
  if (!ev) {
    return res.status(404).json({ error: 'Event not found in your organization.' });
  }

  const parsed = verifyAttendanceToken(rawCode, 'VOL');
  if (!parsed) {
    return res.status(400).json({ error: 'Unrecognized or invalid Volunteer QR / Pass Code.' });
  }

  const recordedMethod = parsed.signed ? method : method === 'roster' ? 'roster' : 'pass_code';
  if (recordedMethod !== 'roster') {
    const win = isWithinEventCheckinWindow(ev);
    if (!win.allowed) {
      return res.status(400).json({
        error: `QR scan check-in is only open within 2 hours of the event schedule (${win.windowLabel}). Use the Attendance Roster for manual adjustments.`
      });
    }
  }

  const vol = queryOne(
    "SELECT id, first_name, last_name, verification_status FROM users WHERE id = ? AND role = 'volunteer' AND deleted_at IS NULL",
    [parsed.id]
  );
  if (!vol) {
    return res.status(404).json({ error: 'Volunteer account not found.' });
  }
  if (vol.verification_status !== 'verified') {
    return res.status(400).json({ error: 'Volunteer ID is not yet verified.' });
  }

  const appRow = queryOne('SELECT * FROM applications WHERE event_id = ? AND volunteer_id = ?', [eventId, vol.id]);
  if (!appRow || !['confirmed', 'completed'].includes(appRow.status)) {
    return res.status(400).json({ error: `${vol.first_name} ${vol.last_name} is not confirmed for "${ev.title}".` });
  }

  const now = new Date().toISOString();
  const volName = `${vol.first_name} ${vol.last_name}`.trim();

  let actionDone = mode;
  if (mode === 'auto') {
    actionDone = !appRow.checked_in_at ? 'check_in' : 'check_out';
  }

  if (actionDone === 'check_in') {
    execute(
      "UPDATE applications SET checked_in_at = COALESCE(checked_in_at, ?), attendance_method = ?, attendance_status = 'checked_in', updated_at = ? WHERE id = ?",
      [now, recordedMethod, now, appRow.id]
    );
    createNotification(vol.id, 'attendance_checkin', `Checked in to "${ev.title}" at ${new Date(now).toLocaleTimeString()}.`);
    return res.json({
      ok: true,
      action: 'check_in',
      volunteerName: volName,
      eventTitle: ev.title,
      timestamp: now
    });
  }

  // check_out -> complete & credit hours
  const hours = Math.max(1, Math.min(24, Number(req.body.hours) || Number(ev.hours_credit) || 4));
  execute(
    `UPDATE applications
     SET checked_in_at = COALESCE(checked_in_at, ?), checked_out_at = ?, attendance_method = ?, attendance_status = 'checked_out', status = 'completed', logged_hours = ?, updated_at = ?
     WHERE id = ?`,
    [now, now, recordedMethod, hours, now, appRow.id]
  );
  createNotification(vol.id, 'hours_logged', `Checked out of "${ev.title}". ${hours} verified service hours logged!`);
  logAudit({
    actorType: 'organization',
    actorId: sess.user.id,
    actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
    action: 'qr_attendance_checkout',
    target: `application:${appRow.id} (volunteer:${vol.id})`,
    reason: `Logged ${hours} hrs for ${ev.title}`,
    ipAddress: getClientIp(req)
  });

  res.json({
    ok: true,
    action: 'check_out',
    volunteerName: volName,
    eventTitle: ev.title,
    hours,
    timestamp: now
  });
});

app.post('/api/org/attendance/mark-absent', requireOrgAttendanceCsrf, (req, res) => {
  const sess = req.activeSession;
  const appId = Number(req.body.application_id);
  const note = String(req.body.note || '').trim().slice(0, 300);
  const row = queryOne(
    `SELECT a.*, e.org_id, e.title AS event_title
     FROM applications a
     JOIN events e ON e.id = a.event_id
     WHERE a.id = ? AND e.org_id = ? AND e.deleted_at IS NULL`,
    [appId, sess.user.id]
  );
  if (!row) return res.status(404).json({ error: 'Attendance record not found.' });
  const now = new Date().toISOString();
  execute(
    "UPDATE applications SET attendance_status = 'absent', attendance_note = COALESCE(NULLIF(?, ''), attendance_note), updated_at = ? WHERE id = ?",
    [note, now, appId]
  );
  logAudit({
    actorType: 'organization',
    actorId: sess.user.id,
    actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
    action: 'attendance_absent',
    target: `application:${appId}`,
    reason: note || `Marked absent for ${row.event_title}`,
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

app.post('/api/org/attendance/note', requireOrgAttendanceCsrf, (req, res) => {
  const sess = req.activeSession;
  const appId = Number(req.body.application_id);
  const note = String(req.body.note || '').trim().slice(0, 300);
  const row = queryOne(
    `SELECT a.id, e.org_id
     FROM applications a
     JOIN events e ON e.id = a.event_id
     WHERE a.id = ? AND e.org_id = ? AND e.deleted_at IS NULL`,
    [appId, sess.user.id]
  );
  if (!row) return res.status(404).json({ error: 'Attendance record not found.' });
  execute('UPDATE applications SET attendance_note = ?, updated_at = ? WHERE id = ?', [
    note,
    new Date().toISOString(),
    appId
  ]);
  res.json({ ok: true, note });
});

app.post('/api/org/attendance/bulk', requireOrgAttendanceCsrf, (req, res) => {
  const sess = req.activeSession;
  const ids = Array.isArray(req.body.application_ids) ? req.body.application_ids.map(Number).filter(Boolean) : [];
  const mode = req.body.mode === 'check_out' ? 'check_out' : 'check_in';
  if (ids.length === 0) {
    return res.status(400).json({ error: 'Select at least one volunteer from the roster.' });
  }
  const now = new Date().toISOString();
  let updatedCount = 0;

  withTransaction(() => {
    for (const appId of ids) {
      const row = queryOne(
        `SELECT a.*, e.org_id, e.title AS event_title, e.hours_credit
         FROM applications a
         JOIN events e ON e.id = a.event_id
         WHERE a.id = ? AND e.org_id = ? AND e.deleted_at IS NULL`,
        [appId, sess.user.id]
      );
      if (!row || !['confirmed', 'completed'].includes(row.status)) continue;
      if (mode === 'check_in') {
        execute(
          "UPDATE applications SET checked_in_at = COALESCE(checked_in_at, ?), attendance_method = 'roster', attendance_status = 'checked_in', updated_at = ? WHERE id = ?",
          [now, now, appId]
        );
        createNotification(row.volunteer_id, 'attendance_checkin', `Checked in to "${row.event_title}".`);
      } else {
        const hrs = Math.max(1, Math.min(24, Number(req.body.hours) || Number(row.hours_credit) || 4));
        execute(
          `UPDATE applications
           SET checked_in_at = COALESCE(checked_in_at, ?), checked_out_at = ?, attendance_method = 'roster', attendance_status = 'checked_out', status = 'completed', logged_hours = ?, updated_at = ?
           WHERE id = ?`,
          [now, now, hrs, now, appId]
        );
        createNotification(row.volunteer_id, 'hours_logged', `Checked out of "${row.event_title}". ${hrs} verified service hours logged!`);
      }
      updatedCount += 1;
    }
  });

  res.json({ ok: true, count: updatedCount, mode });
});

app.post('/api/org/attendance/:appId/certificate', requireOrgAttendanceCsrf, (req, res) => {
  const sess = req.activeSession;
  const appId = Number(req.params.appId);
  const row = queryOne(
    `SELECT a.*, e.org_id, e.title AS event_title, e.hours_credit
     FROM applications a
     JOIN events e ON e.id = a.event_id
     WHERE a.id = ? AND e.org_id = ? AND e.deleted_at IS NULL`,
    [appId, sess.user.id]
  );
  if (!row) return res.status(404).json({ error: 'Application not found.' });
  if (row.status !== 'completed' && !row.checked_out_at) {
    return res.status(400).json({ error: 'Volunteer must complete check-out before issuing a certificate.' });
  }
  const now = new Date().toISOString();
  const code = row.certificate_code || `VH-CERT-${new Date().getFullYear()}-${String(row.id).padStart(5, '0')}`;
  execute(
    'UPDATE applications SET certificate_issued_at = COALESCE(certificate_issued_at, ?), certificate_code = ?, updated_at = ? WHERE id = ?',
    [now, code, now, row.id]
  );
  if (!row.certificate_issued_at) {
    createNotification(
      row.volunteer_id,
      'certificate_issued',
      `Certificate ${code} issued for "${row.event_title}" (${row.logged_hours || row.hours_credit || 4} hrs).`
    );
    logAudit({
      actorType: 'organization',
      actorId: sess.user.id,
      actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
      action: 'certificate_issued',
      target: `application:${row.id}`,
      reason: `Issued ${code} for ${row.event_title}`,
      ipAddress: getClientIp(req)
    });
  }
  res.json({ ok: true, certificate_code: code, url: `/api/certificates/${row.id}` });
});

app.post('/api/org/events/:eventId/certificates', requireOrgAttendanceCsrf, (req, res) => {
  const sess = req.activeSession;
  const eventId = Number(req.params.eventId);
  const ev = queryOne('SELECT * FROM events WHERE id = ? AND org_id = ? AND deleted_at IS NULL', [eventId, sess.user.id]);
  if (!ev) return res.status(404).json({ error: 'Event not found in your organization.' });

  const eligible = queryAll(
    `SELECT id, volunteer_id, status, checked_out_at, logged_hours, certificate_issued_at, certificate_code
     FROM applications
     WHERE event_id = ? AND (status = 'completed' OR checked_out_at IS NOT NULL)`,
    [eventId]
  );

  if (eligible.length === 0) {
    return res.status(400).json({ error: 'No checked-out volunteers found for this event yet. Check out attendees in the Roster first.' });
  }

  const now = new Date().toISOString();
  let newlyIssued = 0;

  withTransaction(() => {
    for (const row of eligible) {
      if (row.certificate_issued_at) continue;
      const code = row.certificate_code || `VH-CERT-${new Date().getFullYear()}-${String(row.id).padStart(5, '0')}`;
      execute(
        'UPDATE applications SET certificate_issued_at = ?, certificate_code = ?, updated_at = ? WHERE id = ?',
        [now, code, now, row.id]
      );
      createNotification(
        row.volunteer_id,
        'certificate_issued',
        `Certificate ${code} issued for "${ev.title}" (${row.logged_hours || ev.hours_credit || 4} hrs).`
      );
      newlyIssued += 1;
    }
  });

  if (newlyIssued > 0) {
    logAudit({
      actorType: 'organization',
      actorId: sess.user.id,
      actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
      action: 'event_certificates_issued',
      target: `event:${eventId}`,
      reason: `Batch issued ${newlyIssued} certificates for ${ev.title}`,
      ipAddress: getClientIp(req)
    });
  }

  res.json({ ok: true, issuedCount: newlyIssued, totalEligible: eligible.length });
});

app.get('/api/certificates/:appId', (req, res) => {
  const appId = Number(req.params.appId);
  if (!appId) return res.status(404).send('Certificate not found.');
  const userSess = getUserSession(req);
  const staffSess = getStaffSession(req, res);
  const row = queryOne(
    `SELECT a.*, e.org_id, e.title AS event_title, e.location AS event_location, e.event_date, e.hours_credit,
            v.first_name, v.last_name, o.org_name, o.contact_person
     FROM applications a
     JOIN events e ON e.id = a.event_id
     JOIN users v ON v.id = a.volunteer_id
     JOIN users o ON o.id = e.org_id
     WHERE a.id = ? AND e.deleted_at IS NULL`,
    [appId]
  );
  if (!row || !row.certificate_issued_at) {
    return res.status(404).send('Certificate has not been issued yet.');
  }
  const canView =
    (staffSess && !staffSess.expired) ||
    (userSess && (userSess.user.id === row.org_id || userSess.user.id === row.volunteer_id));
  if (!canView) {
    return res.status(403).send('Not authorized to view this certificate.');
  }
  const volName = escapeHtml(`${row.first_name || ''} ${row.last_name || ''}`.trim());
  const orgName = escapeHtml(row.org_name || 'Partner Organization');
  const eventTitle = escapeHtml(row.event_title || '');
  const eventDate = escapeHtml(row.event_date || '');
  const eventLoc = escapeHtml(row.event_location || '');
  const certCode = escapeHtml(row.certificate_code || `VH-CERT-${row.id}`);
  const hours = Number(row.logged_hours || row.hours_credit) || 4;
  const issuedDate = escapeHtml(new Date(row.certificate_issued_at).toLocaleDateString(undefined, { dateStyle: 'long' }));
  const contactPerson = escapeHtml(row.contact_person || orgName);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Volunteer Certificate - ${certCode}</title>
  <style>
    body { font-family: 'Plus Jakarta Sans', system-ui, sans-serif; background: #f1f5f9; margin: 0; padding: 2rem; color: #1e293b; }
    .cert { max-width: 780px; margin: 0 auto; background: #fff; border: 2px solid #2F9AC4; border-radius: 12px; padding: 3rem 3.25rem; text-align: center; box-shadow: 0 10px 28px rgba(15,23,42,0.08); }
    .brand { color: #2F9AC4; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; font-size: 0.9rem; }
    h1 { font-size: 2rem; margin: 0.5rem 0 0.25rem; color: #0f172a; }
    .sub { color: #5a6577; margin-bottom: 2rem; }
    .name { font-size: 2.1rem; font-weight: 700; color: #2F9AC4; margin: 0.75rem 0; }
    .body { font-size: 1.05rem; line-height: 1.7; max-width: 580px; margin: 0 auto 2rem; }
    .meta { display: flex; justify-content: space-between; border-top: 1px solid #d9e0e8; padding-top: 1.5rem; margin-top: 2rem; text-align: left; font-size: 0.88rem; gap: 1rem; flex-wrap: wrap; }
    .print-bar { max-width: 780px; margin: 0 auto 1rem; display: flex; justify-content: flex-end; gap: 0.5rem; }
    .btn { background: #2F9AC4; color: #fff; border: none; padding: 0.55rem 1.1rem; border-radius: 6px; font-weight: 600; cursor: pointer; }
    @media print { .print-bar { display: none; } body { background: #fff; padding: 0; } .cert { box-shadow: none; } }
  </style>
</head>
<body>
  <div class="print-bar"><button class="btn" onclick="window.print()">Print / Save PDF</button></div>
  <div class="cert">
    <div class="brand">Volunteer Hub · Official Service Record</div>
    <h1>Certificate of Volunteer Service</h1>
    <div class="sub">Issued with verified attendance tracking</div>
    <p>This certificate is proudly presented to</p>
    <div class="name">${volName}</div>
    <p class="body">
      in recognition of completing <strong>${hours} verified volunteer service hours</strong> during
      <strong>${eventTitle}</strong> (${eventDate} · ${eventLoc}), organized by <strong>${orgName}</strong>.
    </p>
    <div class="meta">
      <div><strong>Issued By</strong><br>${contactPerson}<br><span style="color:#5a6577">${orgName}</span></div>
      <div><strong>Date Issued</strong><br>${issuedDate}</div>
      <div><strong>Certificate Code</strong><br>${certCode}</div>
    </div>
  </div>
</body>
</html>`);
});

app.get('/api/org/team', requireOrgAuthCsrf, (req, res) => {
  const members = queryAll(
    'SELECT id, name, email, role, status, created_at FROM org_team_members WHERE org_id = ? ORDER BY id DESC',
    [req.activeSession.user.id]
  );
  res.json({ members });
});

app.post('/api/org/team', requireOrgAuthCsrf, async (req, res) => {
  const sess = req.activeSession;
  const name = String(req.body.name || '').trim().slice(0, 120);
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 191);
  const password = String(req.body.password || '');
  const role = req.body.role === 'admin' ? 'admin' : 'scanner';

  if (!name || !isValidEmail(email)) {
    return res.status(400).json({ error: 'Enter a valid teammate name and email address.' });
  }
  if (!isStrongSignupPassword(password)) {
    return res.status(400).json({ error: 'Temporary password must be at least 8 characters and include 1 number.' });
  }
  const existingUser = queryOne('SELECT id FROM users WHERE email = ?', [email]);
  const existingMember = queryOne('SELECT id FROM org_team_members WHERE email = ?', [email]);
  if (existingUser || existingMember) {
    return res.status(409).json({ error: 'That email address is already in use.' });
  }

  const hash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();
  const ins = execute(
    `INSERT INTO org_team_members (org_id, name, email, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    [sess.user.id, name, email, hash, role, now, now]
  );
  logAudit({
    actorType: 'organization',
    actorId: sess.user.id,
    actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
    action: 'team_updated',
    target: `team_member:${ins.lastInsertRowid}`,
    reason: `Added ${role} team access for ${email}`,
    ipAddress: getClientIp(req)
  });
  res.status(201).json({ ok: true, id: ins.lastInsertRowid });
});

app.patch('/api/org/team/:id', requireOrgAuthCsrf, (req, res) => {
  const sess = req.activeSession;
  const memberId = Number(req.params.id);
  const member = queryOne('SELECT * FROM org_team_members WHERE id = ? AND org_id = ?', [memberId, sess.user.id]);
  if (!member) return res.status(404).json({ error: 'Team member not found.' });
  if (sess.teamMemberId && sess.teamMemberId === memberId) {
    return res.status(403).json({ error: 'You cannot modify your own team membership.' });
  }
  const nextRole = req.body.role === 'admin' ? 'admin' : req.body.role === 'scanner' ? 'scanner' : member.role;
  const nextStatus = req.body.status === 'disabled' ? 'disabled' : req.body.status === 'active' ? 'active' : member.status;
  execute('UPDATE org_team_members SET role = ?, status = ?, updated_at = ? WHERE id = ?', [
    nextRole,
    nextStatus,
    new Date().toISOString(),
    memberId
  ]);
  logAudit({
    actorType: 'organization',
    actorId: sess.user.id,
    actorLabel: sess.teamName ? `${sess.user.org_name} (${sess.teamName})` : sess.user.org_name || sess.user.email,
    action: 'team_updated',
    target: `team_member:${memberId}`,
    reason: `Updated ${member.email} -> role:${nextRole}, status:${nextStatus}`,
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

app.delete('/api/org/team/:id', requireOrgAuthCsrf, (req, res) => {
  const sess = req.activeSession;
  const memberId = Number(req.params.id);
  const member = queryOne('SELECT * FROM org_team_members WHERE id = ? AND org_id = ?', [memberId, sess.user.id]);
  if (!member) return res.status(404).json({ error: 'Team member not found.' });
  if (sess.teamMemberId && sess.teamMemberId === memberId) {
    return res.status(403).json({ error: 'You cannot remove yourself.' });
  }
  execute('DELETE FROM org_team_members WHERE id = ? AND org_id = ?', [memberId, sess.user.id]);
  res.json({ ok: true });
});

// =========================================================================
// Two-Way Reporting, Appeals & Notifications
// =========================================================================
app.post('/api/reports', (req, res) => {
  const sess = requireActiveUser(req, res, ['volunteer', 'organization']);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.account_status === 'suspended') {
    return res.status(403).json({ error: 'Suspended accounts cannot submit reports.' });
  }

  const targetType = String(req.body.target_type || '').trim();
  const targetId = Number(req.body.target_id);
  const category = String(req.body.category || '').trim();
  const description = String(req.body.description || '').trim();

  if (sess.user.role === 'volunteer' && !['organization', 'event'].includes(targetType)) {
    return res.status(403).json({ error: 'Volunteers can only report organizations or events.' });
  }
  if (sess.user.role === 'organization' && targetType !== 'volunteer') {
    return res.status(403).json({ error: 'Organizations can only report volunteers.' });
  }

  const allowedCategories = ['Fake Event', 'Fake Identity', 'Suspicious Behavior', 'Misleading Info', 'Safety Concern', 'Other'];
  if (!targetId || !allowedCategories.includes(category) || description.length < 10) {
    return res.status(400).json({ error: 'Select a valid category and enter at least 10 characters of details.' });
  }

  if (targetType === 'event') {
    const ev = queryOne('SELECT id, org_id FROM events WHERE id = ? AND deleted_at IS NULL', [targetId]);
    if (!ev) return res.status(404).json({ error: 'Reported event not found.' });
    if (ev.org_id === sess.user.id) return res.status(400).json({ error: 'Cannot report your own event.' });
  } else {
    const targetUser = queryOne('SELECT id, role FROM users WHERE id = ? AND role = ? AND deleted_at IS NULL', [targetId, targetType]);
    if (!targetUser) return res.status(404).json({ error: 'Reported user not found.' });
    if (targetUser.id === sess.user.id) return res.status(400).json({ error: 'Cannot report yourself.' });
  }

  // Duplicate check: 1 open/under_review report per reporter + target
  const dup = queryOne(
    "SELECT id FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status IN ('open','under_review') LIMIT 1",
    [sess.user.id, targetType, targetId]
  );
  if (dup) {
    return res.status(409).json({ error: 'You already have an active report on this target.' });
  }

  // Daily limit: 5 reports per account per 24h
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const daily = queryOne(
    'SELECT COUNT(*) AS cnt FROM reports WHERE reporter_id = ? AND created_at >= ?',
    [sess.user.id, since]
  );
  if (daily && daily.cnt >= 5) {
    return res.status(429).json({ error: 'Daily report limit reached (5 reports per 24 hours).' });
  }

  const now = new Date().toISOString();
  const reportId = withTransaction(() => {
    const ins = execute(
      `INSERT INTO reports (reporter_id, reporter_role, target_type, target_id, category, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      [sess.user.id, sess.user.role, targetType, targetId, category, description, now, now]
    );

    // Auto-flag threshold: 3 independent reporters
    const distinctCount = queryOne(
      "SELECT COUNT(DISTINCT reporter_id) AS cnt FROM reports WHERE target_type = ? AND target_id = ? AND status IN ('open','under_review')",
      [targetType, targetId]
    );
    if (distinctCount && distinctCount.cnt >= 3) {
      execute(
        "UPDATE reports SET status = 'under_review', updated_at = ? WHERE target_type = ? AND target_id = ? AND status = 'open'",
        [now, targetType, targetId]
      );
      if (targetType === 'event') {
        const ev = queryOne('SELECT org_id, title FROM events WHERE id = ?', [targetId]);
        execute("UPDATE events SET visibility = 'hidden' WHERE id = ?", [targetId]);
        if (ev) {
          createNotification(
            ev.org_id,
            'event_hidden',
            `Your event "${ev.title}" has been temporarily hidden for safety review after multiple community reports.`
          );
        }
      }
    }
    return ins.lastInsertRowid;
  });

  res.status(201).json({ ok: true, reportId });
});

app.post('/api/appeals', (req, res) => {
  const sess = requireActiveUser(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  if (sess.user.account_status !== 'suspended') {
    return res.status(400).json({ error: 'Only suspended accounts can submit a suspension appeal.' });
  }

  const existingPending = queryOne(
    "SELECT id FROM appeals WHERE user_id = ? AND status = 'pending' LIMIT 1",
    [sess.user.id]
  );
  if (existingPending) {
    return res.status(409).json({ error: 'You already have a pending appeal under review.' });
  }

  const message = String(req.body.message || '').trim();
  if (message.length < 15) {
    return res.status(400).json({ error: 'Please explain your appeal in at least 15 characters.' });
  }

  const now = new Date().toISOString();
  const ins = execute(
    `INSERT INTO appeals (user_id, related_action, original_actor_staff_id, message, status, created_at)
     VALUES (?, 'account_suspension', ?, ?, 'pending', ?)`,
    [sess.user.id, sess.user.suspended_by_staff_id || null, message, now]
  );

  res.status(201).json({ ok: true, appealId: ins.lastInsertRowid });
});

app.post('/api/notifications/read', (req, res) => {
  const sess = requireActiveUser(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;
  execute('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [sess.user.id]);
  res.json({ ok: true });
});

// =========================================================================
// Staff Portal (Moderator & Super Admin)
// =========================================================================
app.get('/api/staff/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const staffCount = queryOne('SELECT COUNT(*) AS cnt FROM staff');
  const needsSetup = !staffCount || staffCount.cnt === 0;
  const inviteToken = String(req.query.invite || '').trim();
  let inviteInfo = null;
  if (inviteToken) {
    const tokenHash = crypto.createHash('sha256').update(inviteToken).digest('hex');
    const inv = queryOne(
      'SELECT id, name, email, role, expires_at, used_at FROM staff_invites WHERE token_hash = ?',
      [tokenHash]
    );
    if (inv && !inv.used_at && inv.expires_at > new Date().toISOString()) {
      inviteInfo = { name: inv.name, email: inv.email, role: inv.role };
    }
  }

  const sess = getStaffSession(req, res);
  const setupTokenRequired = Boolean(ENV_STAFF_SETUP_TOKEN);
  if (sess && sess.expired) {
    const csrfToken = ensurePreAuthCsrf(req, res);
    return res.json({ needsSetup, setupTokenRequired, inviteInfo, staff: null, sessionExpired: true, csrfToken });
  }
  if (!sess) {
    const csrfToken = ensurePreAuthCsrf(req, res);
    return res.json({ needsSetup, setupTokenRequired, inviteInfo, staff: null, csrfToken });
  }

  res.json({
    needsSetup: false,
    setupTokenRequired: false,
    inviteInfo,
    staff: {
      id: sess.staff.id,
      name: sess.staff.name,
      email: sess.staff.email,
      role: sess.staff.role,
      totp_enabled: Boolean(sess.staff.totp_enabled),
      mustSetupTotp: sess.mustSetupTotp
    },
    csrfToken: sess.csrf
  });
});

app.post('/api/staff/setup', async (req, res) => {
  if (!requireCsrf(req, res)) return;
  const ip = getClientIp(req);
  const rl = checkRateLimit(`staff_setup:${ip}`);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Too many setup attempts. Wait ${rl.retryAfterSeconds}s.` });
  }

  const staffCount = queryOne('SELECT COUNT(*) AS cnt FROM staff');
  if (staffCount && staffCount.cnt > 0) {
    return res.status(409).json({ error: 'Super Admin setup has already been completed.' });
  }

  if (ENV_STAFF_SETUP_TOKEN) {
    const providedToken = String(req.body.setup_token || '').trim();
    if (
      providedToken.length !== ENV_STAFF_SETUP_TOKEN.length ||
      !crypto.timingSafeEqual(Buffer.from(providedToken), Buffer.from(ENV_STAFF_SETUP_TOKEN))
    ) {
      recordRateFailure(`staff_setup:${ip}`);
      return res.status(403).json({ error: 'Invalid setup token.' });
    }
  }

  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!name || !isValidEmail(email) || password.length < 10) {
    return res.status(400).json({ error: 'Name, valid email, and a password of at least 10 characters are required.' });
  }

  const hash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();
  const ins = execute(
    "INSERT INTO staff (name, email, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, 'super_admin', 'active', ?, ?)",
    [name, email, hash, now, now]
  );

  clearRateLimit(`staff_setup:${ip}`);

  const csrf = crypto.randomBytes(24).toString('hex');
  res.cookie(
    STAFF_COOKIE_NAME,
    signSession({ sid: ins.lastInsertRowid, role: 'super_admin', csrf, lastActive: Date.now() }),
    cookieOptions(req, STAFF_IDLE_TIMEOUT_MS)
  );
  logAudit({
    actorType: 'staff',
    actorId: ins.lastInsertRowid,
    actorLabel: `${name} (super_admin)`,
    action: 'super_admin_claimed',
    target: `staff:${ins.lastInsertRowid}`,
    reason: 'Initial first-run setup',
    ipAddress: ip
  });
  res.status(201).json({ ok: true, csrfToken: csrf });
});

app.post('/api/staff/accept-invite', async (req, res) => {
  if (!requireCsrf(req, res)) return;
  const token = String(req.body.invite_token || '').trim();
  const password = String(req.body.password || '');
  if (!token || password.length < 10) {
    return res.status(400).json({ error: 'Valid invite token and a password of at least 10 characters are required.' });
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const inv = queryOne('SELECT * FROM staff_invites WHERE token_hash = ?', [tokenHash]);
  const now = new Date().toISOString();
  if (!inv || inv.used_at || inv.expires_at <= now) {
    return res.status(400).json({ error: 'Invite link is invalid or expired.' });
  }

  const existing = queryOne('SELECT id FROM staff WHERE email = ?', [inv.email]);
  if (existing) {
    return res.status(409).json({ error: 'A staff account with this email already exists.' });
  }

  const hash = await bcrypt.hash(password, 10);
  const staffId = withTransaction(() => {
    const ins = execute(
      "INSERT INTO staff (name, email, password_hash, role, status, invited_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)",
      [inv.name, inv.email, hash, inv.role, inv.invited_by, now, now]
    );
    execute('UPDATE staff_invites SET used_at = ? WHERE id = ?', [now, inv.id]);
    return ins.lastInsertRowid;
  });

  logAudit({
    actorType: 'staff',
    actorId: staffId,
    actorLabel: `${inv.name} (${inv.role})`,
    action: 'staff_invite_accepted',
    target: `staff:${staffId}`,
    reason: `Invited by staff:${inv.invited_by}`,
    ipAddress: getClientIp(req)
  });

  const requireTotp = getSetting('require_staff_totp', '0') === '1';
  const csrf = crypto.randomBytes(24).toString('hex');
  res.cookie(
    STAFF_COOKIE_NAME,
    signSession({ sid: staffId, role: inv.role, csrf, lastActive: Date.now(), mustSetupTotp: requireTotp }),
    cookieOptions(req, STAFF_IDLE_TIMEOUT_MS)
  );
  res.status(201).json({ ok: true, csrfToken: csrf, mustSetupTotp: requireTotp });
});

app.post('/api/staff/login', async (req, res) => {
  if (!requireCsrf(req, res)) return;
  const ip = getClientIp(req);
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const totpCode = String(req.body.totp_code || '').trim();

  const ipRate = checkRateLimit(`staff_ip:${ip}`);
  if (!ipRate.allowed) {
    return res.status(429).json({ error: `Too many failed logins. Wait ${ipRate.retryAfterSeconds}s.` });
  }
  const acctRate = checkRateLimit(`staff_acct:${email}`);
  if (!acctRate.allowed) {
    return res.status(429).json({ error: `Staff account locked. Wait ${acctRate.retryAfterSeconds}s.` });
  }

  const staff = queryOne("SELECT * FROM staff WHERE email = ? AND status = 'active'", [email]);
  const validPass = staff && (await bcrypt.compare(password, staff.password_hash));
  if (!validPass) {
    recordRateFailure(`staff_ip:${ip}`);
    if (email) recordRateFailure(`staff_acct:${email}`);
    return res.status(401).json({ error: 'Invalid staff credentials.' });
  }

  if (staff.totp_enabled && staff.totp_secret) {
    if (!totpCode) {
      return res.status(200).json({ requireTotp: true });
    }
    if (!verifyTotpCode(staff.totp_secret, totpCode)) {
      recordRateFailure(`staff_ip:${ip}`);
      recordRateFailure(`staff_acct:${email}`);
      return res.status(401).json({ error: 'Invalid 6-digit authenticator code.' });
    }
  }

  clearRateLimit(`staff_ip:${ip}`);
  clearRateLimit(`staff_acct:${email}`);

  const now = new Date().toISOString();
  execute('UPDATE staff SET last_login = ? WHERE id = ?', [now, staff.id]);

  const requireTotpGlobal = getSetting('require_staff_totp', '0') === '1';
  const mustSetupTotp = requireTotpGlobal && !staff.totp_enabled;
  const csrf = crypto.randomBytes(24).toString('hex');

  res.cookie(
    STAFF_COOKIE_NAME,
    signSession({ sid: staff.id, role: staff.role, csrf, lastActive: Date.now(), mustSetupTotp }),
    cookieOptions(req, STAFF_IDLE_TIMEOUT_MS)
  );
  logAudit({
    actorType: 'staff',
    actorId: staff.id,
    actorLabel: `${staff.name} (${staff.role})`,
    action: 'staff_login',
    target: 'staff_portal',
    reason: 'Authenticated',
    ipAddress: ip
  });
  res.json({ ok: true, csrfToken: csrf, mustSetupTotp });
});

app.post('/api/staff/logout', (req, res) => {
  const sess = getStaffSession(req, null);
  if (sess && !sess.expired && !requireCsrf(req, res, sess.csrf)) return;
  res.clearCookie(STAFF_COOKIE_NAME, clearCookieOptions(req));
  res.json({ ok: true });
});

function getEnrichedStaffReports() {
  return queryAll(
    `SELECT r.*,
            rep.email AS reporter_email, rep.first_name AS rep_first, rep.last_name AS rep_last, rep.org_name AS rep_org_name,
            st.name AS assigned_staff_name,
            (SELECT COUNT(*) FROM reports r2 WHERE r2.reporter_id = r.reporter_id) AS reporter_total_reports,
            (SELECT COUNT(*) FROM reports r3 WHERE r3.reporter_id = r.reporter_id AND r3.status = 'dismissed') AS reporter_dismissed_reports,
            (SELECT COUNT(*) FROM reports r4 WHERE r4.target_type = r.target_type AND r4.target_id = r.target_id AND r4.status IN ('open','under_review')) AS target_active_reports
     FROM reports r
     JOIN users rep ON rep.id = r.reporter_id
     LEFT JOIN staff st ON st.id = r.assigned_staff_id
     ORDER BY r.id DESC`
  ).map(r => {
    let targetLabel = `${r.target_type} #${r.target_id}`;
    let targetStatus = '';
    let targetOwnerUserId = null;
    let evidenceDocId = null;
    if (r.target_type === 'event') {
      const ev = queryOne('SELECT title, visibility, org_id FROM events WHERE id = ?', [r.target_id]);
      if (ev) {
        targetLabel = ev.title;
        targetStatus = ev.visibility;
        targetOwnerUserId = ev.org_id;
      }
    } else {
      const u = queryOne('SELECT first_name, last_name, org_name, email, account_status, verification_status FROM users WHERE id = ?', [r.target_id]);
      if (u) {
        targetLabel = r.target_type === 'organization' ? (u.org_name || u.email) : `${u.first_name} ${u.last_name}`;
        targetStatus = `${u.account_status} · ${u.verification_status}`;
        targetOwnerUserId = r.target_id;
        const doc = queryOne(
          'SELECT id FROM evidence_documents WHERE user_id = ? AND file_purged_at IS NULL ORDER BY id DESC LIMIT 1',
          [r.target_id]
        );
        evidenceDocId = doc ? doc.id : null;
      }
    }
    const reporterName =
      r.reporter_role === 'organization'
        ? r.rep_org_name || r.reporter_email
        : `${r.rep_first || ''} ${r.rep_last || ''}`.trim() || r.reporter_email;
    return {
      ...r,
      reporter_name: reporterName,
      target_label: targetLabel,
      target_status: targetStatus,
      target_owner_user_id: targetOwnerUserId,
      evidence_doc_id: evidenceDocId
    };
  });
}

app.get('/api/staff/dashboard', async (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;

  let reports = getEnrichedStaffReports();

  const openReports = reports.filter(r => r.status === 'open' || r.status === 'under_review');
  const oldestOpen = openReports.length > 0 ? openReports[openReports.length - 1].created_at : null;
  const resolved = reports.filter(r => r.resolved_at);
  let avgHours = 0;
  if (resolved.length > 0) {
    const sumMs = resolved.reduce((acc, r) => acc + Math.max(0, new Date(r.resolved_at) - new Date(r.created_at)), 0);
    avgHours = Math.round((sumMs / resolved.length / 3600000) * 10) / 10;
  }

  let pyAnalytics = null;
  try {
    pyAnalytics = await runPythonJson('staff_analytics', { reports });
    const priorityMap = pyAnalytics?.priority_scores || {};
    reports = reports.map(r => ({
      ...r,
      priority_score: priorityMap[String(r.id)] ?? 0
    }));
  } catch {
    pyAnalytics = null;
  }

  const appeals = queryAll(
    `SELECT a.*, u.email, u.role, u.first_name, u.last_name, u.org_name, u.suspension_reason,
            s1.name AS original_actor_name, s2.name AS decided_by_name
     FROM appeals a
     JOIN users u ON u.id = a.user_id
     LEFT JOIN staff s1 ON s1.id = a.original_actor_staff_id
     LEFT JOIN staff s2 ON s2.id = a.decided_by
     ORDER BY a.id DESC`
  );

  const verifications = queryAll(
    `SELECT d.*, u.email, u.role, u.first_name, u.last_name, u.org_name, u.verification_status
     FROM evidence_documents d
     JOIN users u ON u.id = d.user_id
     WHERE u.deleted_at IS NULL
     ORDER BY CASE WHEN d.review_status = 'pending' THEN 0 ELSE 1 END, d.id DESC
     LIMIT 60`
  );

  const pendingEvents = queryAll(
    `SELECT e.*, u.org_name, u.email AS org_email
     FROM events e
     JOIN users u ON u.id = e.org_id
     WHERE e.deleted_at IS NULL AND (e.visibility = 'pending_approval' OR e.visibility = 'hidden')
     ORDER BY e.id DESC`
  );

  const auditLog =
    sess.staff.role === 'super_admin'
      ? queryAll('SELECT * FROM audit_log ORDER BY id DESC LIMIT 120')
      : queryAll("SELECT * FROM audit_log WHERE actor_type = 'staff' AND actor_id = ? ORDER BY id DESC LIMIT 80", [sess.staff.id]);

  const staffMembers =
    sess.staff.role === 'super_admin'
      ? queryAll('SELECT id, name, email, role, status, totp_enabled, last_login, created_at FROM staff ORDER BY id ASC')
      : [];

  res.json({
    staff: {
      id: sess.staff.id,
      name: sess.staff.name,
      email: sess.staff.email,
      role: sess.staff.role,
      totp_enabled: Boolean(sess.staff.totp_enabled),
      mustSetupTotp: sess.mustSetupTotp
    },
    summary: {
      openCount: pyAnalytics ? pyAnalytics.open_count : openReports.length,
      oldestOpenAt: oldestOpen,
      avgResolutionHours: pyAnalytics ? pyAnalytics.avg_resolution_hours : avgHours,
      topCategory: pyAnalytics ? pyAnalytics.top_category : 'None',
      openRatePct: pyAnalytics ? pyAnalytics.open_rate_pct : 0
    },
    reports,
    appeals,
    verifications,
    pendingEvents,
    auditLog,
    staffMembers,
    settings: {
      require_staff_totp: getSetting('require_staff_totp', '0') === '1',
      id_retention_days: Number(getSetting('id_retention_days', '30')) || 30
    }
  });
});

app.get('/api/staff/reports/export.csv', async (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  const reports = getEnrichedStaffReports();
  try {
    const csvText = await runPythonRaw('export_reports_csv', { reports });
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action: 'export_reports_csv',
      target: `reports:${reports.length}`,
      reason: 'Staff CSV report export',
      ipAddress: getClientIp(req)
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="volunteer-hub-reports.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(csvText);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Unable to generate CSV export.' });
  }
});

app.post('/api/staff/reports/:id/action', (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const reportId = Number(req.params.id);
  const action = String(req.body.action || '');
  const notes = String(req.body.notes || '').trim().slice(0, 500);
  const report = queryOne('SELECT * FROM reports WHERE id = ?', [reportId]);
  if (!report) return res.status(404).json({ error: 'Report not found.' });

  const repUser = queryOne('SELECT email FROM users WHERE id = ?', [report.reporter_id]);
  if (repUser && repUser.email === sess.staff.email) {
    return res.status(403).json({ error: 'Moderators cannot act on reports involving their own email.' });
  }

  const now = new Date().toISOString();
  const ip = getClientIp(req);

  if (action === 'assign_self') {
    execute("UPDATE reports SET assigned_staff_id = ?, status = 'under_review', updated_at = ? WHERE id = ?", [
      sess.staff.id,
      now,
      reportId
    ]);
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action: 'report_assigned',
      target: `report:${reportId}`,
      reason: 'Assigned self to report',
      ipAddress: ip
    });
    return res.json({ ok: true });
  }

  if (action === 'dismiss') {
    execute(
      "UPDATE reports SET status = 'dismissed', assigned_staff_id = ?, action_taken = 'dismissed', moderator_notes = ?, updated_at = ?, resolved_at = ? WHERE id = ?",
      [sess.staff.id, notes, now, now, reportId]
    );
    createNotification(report.reporter_id, 'report_outcome', `Your safety report #${reportId} was reviewed and closed.`);
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action: 'report_dismissed',
      target: `report:${reportId}`,
      reason: notes,
      ipAddress: ip
    });
    return res.json({ ok: true });
  }

  if (action === 'resolve') {
    execute(
      "UPDATE reports SET status = 'resolved', assigned_staff_id = ?, action_taken = 'resolved', moderator_notes = ?, updated_at = ?, resolved_at = ? WHERE id = ?",
      [sess.staff.id, notes, now, now, reportId]
    );
    createNotification(report.reporter_id, 'report_outcome', `Your safety report #${reportId} has been resolved by our moderation team.`);
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action: 'report_resolved',
      target: `report:${reportId}`,
      reason: notes,
      ipAddress: ip
    });
    return res.json({ ok: true });
  }

  if (action === 'suspend_target') {
    let targetUserId = report.target_type === 'event' ? null : report.target_id;
    if (report.target_type === 'event') {
      const ev = queryOne('SELECT org_id FROM events WHERE id = ?', [report.target_id]);
      targetUserId = ev ? ev.org_id : null;
    }
    if (!targetUserId) return res.status(404).json({ error: 'Target account not found.' });

    withTransaction(() => {
      execute(
        "UPDATE users SET account_status = 'suspended', suspension_reason = ?, suspended_by_staff_id = ?, updated_at = ? WHERE id = ?",
        [notes || `Suspended following report #${reportId}`, sess.staff.id, now, targetUserId]
      );
      execute(
        "UPDATE reports SET status = 'resolved', assigned_staff_id = ?, action_taken = 'account_suspended', moderator_notes = ?, updated_at = ?, resolved_at = ? WHERE id = ?",
        [sess.staff.id, notes, now, now, reportId]
      );
    });
    createNotification(targetUserId, 'account_suspended', `Your account has been suspended. Reason: ${notes || 'Safety policy violation'}`);
    createNotification(report.reporter_id, 'report_outcome', `Action has been taken on your safety report #${reportId}.`);
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action: 'suspend_user',
      target: `user:${targetUserId}`,
      reason: notes || `Report #${reportId}`,
      ipAddress: ip
    });
    return res.json({ ok: true });
  }

  if (action === 'reinstate_target') {
    let targetUserId = report.target_type === 'event' ? null : report.target_id;
    if (report.target_type === 'event') {
      const ev = queryOne('SELECT org_id FROM events WHERE id = ?', [report.target_id]);
      targetUserId = ev ? ev.org_id : null;
    }
    if (!targetUserId) return res.status(404).json({ error: 'Target account not found.' });
    execute("UPDATE users SET account_status = 'active', suspension_reason = NULL, updated_at = ? WHERE id = ?", [now, targetUserId]);
    createNotification(targetUserId, 'account_reinstated', 'Your account has been reinstated.');
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action: 'reinstate_user',
      target: `user:${targetUserId}`,
      reason: notes,
      ipAddress: ip
    });
    return res.json({ ok: true });
  }

  if (action === 'hide_event' || action === 'restore_event') {
    if (report.target_type !== 'event') return res.status(400).json({ error: 'Target is not an event.' });
    const ev = queryOne('SELECT id, org_id, title FROM events WHERE id = ?', [report.target_id]);
    if (!ev) return res.status(404).json({ error: 'Event not found.' });
    const nextVis = action === 'hide_event' ? 'hidden' : 'active';
    execute('UPDATE events SET visibility = ? WHERE id = ?', [nextVis, ev.id]);
    if (action === 'hide_event') {
      execute(
        "UPDATE reports SET status = 'resolved', assigned_staff_id = ?, action_taken = 'event_hidden', moderator_notes = ?, updated_at = ?, resolved_at = ? WHERE id = ?",
        [sess.staff.id, notes, now, now, reportId]
      );
    }
    createNotification(ev.org_id, action === 'hide_event' ? 'event_hidden' : 'event_restored', `Event "${ev.title}" is now ${nextVis}.`);
    logAudit({
      actorType: 'staff',
      actorId: sess.staff.id,
      actorLabel: `${sess.staff.name} (${sess.staff.role})`,
      action,
      target: `event:${ev.id}`,
      reason: notes,
      ipAddress: ip
    });
    return res.json({ ok: true });
  }

  res.status(400).json({ error: 'Unknown moderation action.' });
});

app.post('/api/staff/reports/bulk', (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
  const action = req.body.action === 'dismiss' ? 'dismissed' : 'resolved';
  const notes = String(req.body.notes || `Bulk ${action}`).trim().slice(0, 300);
  if (ids.length === 0) return res.status(400).json({ error: 'Select at least one report.' });

  const now = new Date().toISOString();
  withTransaction(() => {
    for (const id of ids) {
      execute(
        'UPDATE reports SET status = ?, assigned_staff_id = ?, action_taken = ?, moderator_notes = ?, updated_at = ?, resolved_at = ? WHERE id = ?',
        [action, sess.staff.id, `bulk_${action}`, notes, now, now, id]
      );
    }
  });
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: `bulk_${action}`,
    target: `reports:${ids.join(',')}`,
    reason: notes,
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true, count: ids.length });
});

app.post('/api/staff/appeals/:id/decide', (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const appealId = Number(req.params.id);
  const decision = req.body.decision === 'approve' ? 'approved' : 'rejected';
  const note = String(req.body.note || '').trim().slice(0, 400);
  const appeal = queryOne('SELECT * FROM appeals WHERE id = ?', [appealId]);
  if (!appeal) return res.status(404).json({ error: 'Appeal not found.' });

  // Separation of duties: require a different staff reviewer when another active staff exists
  if (appeal.original_actor_staff_id && appeal.original_actor_staff_id === sess.staff.id) {
    const otherStaff = queryOne("SELECT id FROM staff WHERE status = 'active' AND id != ? LIMIT 1", [sess.staff.id]);
    if (otherStaff) {
      return res.status(403).json({ error: 'Another staff member must review an appeal of your own suspension.' });
    }
  }

  const now = new Date().toISOString();
  withTransaction(() => {
    execute('UPDATE appeals SET status = ?, decided_by = ?, decision_note = ?, decided_at = ? WHERE id = ?', [
      decision,
      sess.staff.id,
      note,
      now,
      appealId
    ]);
    if (decision === 'approved') {
      execute("UPDATE users SET account_status = 'active', suspension_reason = NULL, updated_at = ? WHERE id = ?", [
        now,
        appeal.user_id
      ]);
    }
  });

  createNotification(
    appeal.user_id,
    'appeal_decision',
    decision === 'approved'
      ? `Your suspension appeal was approved and your account is active again. ${note}`.trim()
      : `Your suspension appeal was declined. ${note}`.trim()
  );
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: `appeal_${decision}`,
    target: `appeal:${appealId} (user:${appeal.user_id})`,
    reason: note,
    ipAddress: getClientIp(req)
  });

  res.json({ ok: true });
});

app.post('/api/staff/verifications/:docId/decide', (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const docId = Number(req.params.docId);
  const decision = req.body.decision === 'approve' ? 'verified' : 'rejected';
  const preset = String(req.body.rejection_preset || 'other');
  const note = String(req.body.note || '').trim().slice(0, 400);

  const doc = queryOne('SELECT * FROM evidence_documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });

  const now = new Date().toISOString();
  const retentionDays = Math.max(1, Number(getSetting('id_retention_days', '30')) || 30);
  const deleteAfter = decision === 'verified' && doc.doc_type !== 'org_permit'
    ? new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString()
    : null;

  withTransaction(() => {
    execute(
      `UPDATE evidence_documents
       SET review_status = ?, rejection_preset = ?, review_note = ?, reviewed_by_type = 'staff', reviewed_by_id = ?, reviewed_at = ?, delete_after = ?
       WHERE id = ?`,
      [decision, decision === 'rejected' ? preset : null, note, sess.staff.id, now, deleteAfter, docId]
    );
    execute('UPDATE users SET verification_status = ?, verification_note = ?, updated_at = ? WHERE id = ?', [
      decision,
      decision === 'rejected' ? note || preset : null,
      now,
      doc.user_id
    ]);
  });

  createNotification(
    doc.user_id,
    decision === 'verified' ? 'verification_approved' : 'verification_rejected',
    decision === 'verified'
      ? 'Your identity/accreditation evidence has been verified by Volunteer Hub staff.'
      : `Your verification submission was rejected (${preset.replace('_', ' ')}). ${note}`.trim()
  );
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: `verification_${decision}`,
    target: `evidence_doc:${docId} (user:${doc.user_id})`,
    reason: note || preset,
    ipAddress: getClientIp(req)
  });

  res.json({ ok: true });
});

app.post('/api/staff/events/:id/moderate', (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const eventId = Number(req.params.id);
  const visibility = req.body.visibility === 'hidden' ? 'hidden' : 'active';
  const ev = queryOne('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL', [eventId]);
  if (!ev) return res.status(404).json({ error: 'Event not found.' });

  execute('UPDATE events SET visibility = ? WHERE id = ?', [visibility, eventId]);
  createNotification(
    ev.org_id,
    visibility === 'active' ? 'event_restored' : 'event_hidden',
    `Your event "${ev.title}" is now ${visibility}.`
  );
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: `event_${visibility}`,
    target: `event:${eventId}`,
    reason: 'Moderator event review',
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

// Super Admin Staff Management & Settings
app.post('/api/staff/invites', (req, res) => {
  const sess = requireStaff(req, res, 'super_admin');
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const role = req.body.role === 'super_admin' ? 'super_admin' : 'moderator';
  if (!name || !isValidEmail(email)) {
    return res.status(400).json({ error: 'Valid name and email are required.' });
  }

  const existing = queryOne('SELECT id FROM staff WHERE email = ?', [email]);
  if (existing) {
    return res.status(409).json({ error: 'Staff account with this email already exists.' });
  }

  const rawToken = crypto.randomBytes(24).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

  execute(
    'INSERT INTO staff_invites (token_hash, name, email, role, invited_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [tokenHash, name, email, role, sess.staff.id, expiresAt, now]
  );

  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: 'staff_invited',
    target: email,
    reason: `Role: ${role}`,
    ipAddress: getClientIp(req)
  });

  res.status(201).json({
    ok: true,
    invitePath: `/admin_dashboard.html?invite=${rawToken}`,
    expiresAt
  });
});

app.post('/api/staff/members/:id/role', (req, res) => {
  const sess = requireStaff(req, res, 'super_admin');
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const targetId = Number(req.params.id);
  const newRole = req.body.role === 'super_admin' ? 'super_admin' : 'moderator';
  if (targetId === sess.staff.id) {
    return res.status(403).json({ error: 'You cannot change your own staff role.' });
  }

  const target = queryOne('SELECT * FROM staff WHERE id = ?', [targetId]);
  if (!target) return res.status(404).json({ error: 'Staff member not found.' });

  if (target.role === 'super_admin' && newRole !== 'super_admin') {
    const activeSupers = queryOne("SELECT COUNT(*) AS cnt FROM staff WHERE role = 'super_admin' AND status = 'active'");
    if (!activeSupers || activeSupers.cnt <= 1) {
      return res.status(400).json({ error: 'At least one active Super Admin must exist.' });
    }
  }

  execute('UPDATE staff SET role = ?, updated_at = ? WHERE id = ?', [newRole, new Date().toISOString(), targetId]);
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: 'staff_role_changed',
    target: `staff:${targetId}`,
    reason: `New role: ${newRole}`,
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

app.post('/api/staff/members/:id/status', (req, res) => {
  const sess = requireStaff(req, res, 'super_admin');
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const targetId = Number(req.params.id);
  const newStatus = req.body.status === 'suspended' ? 'suspended' : 'active';
  if (targetId === sess.staff.id && newStatus === 'suspended') {
    return res.status(403).json({ error: 'You cannot suspend your own account.' });
  }

  const target = queryOne('SELECT * FROM staff WHERE id = ?', [targetId]);
  if (!target) return res.status(404).json({ error: 'Staff member not found.' });

  if (target.role === 'super_admin' && newStatus === 'suspended') {
    const activeSupers = queryOne("SELECT COUNT(*) AS cnt FROM staff WHERE role = 'super_admin' AND status = 'active'");
    if (!activeSupers || activeSupers.cnt <= 1) {
      return res.status(400).json({ error: 'The last active Super Admin cannot be suspended.' });
    }
  }

  execute('UPDATE staff SET status = ?, updated_at = ? WHERE id = ?', [newStatus, new Date().toISOString(), targetId]);
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: `staff_${newStatus}`,
    target: `staff:${targetId}`,
    reason: 'Staff status update',
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

app.post('/api/staff/settings', (req, res) => {
  const sess = requireStaff(req, res, 'super_admin');
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const requireTotp = req.body.require_staff_totp ? '1' : '0';
  const retentionDays = [30, 60, 90].includes(Number(req.body.id_retention_days))
    ? Number(req.body.id_retention_days)
    : 30;

  setSetting('require_staff_totp', requireTotp);
  setSetting('id_retention_days', String(retentionDays));
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: 'settings_updated',
    target: 'system_settings',
    reason: `require_totp=${requireTotp}, retention_days=${retentionDays}`,
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

app.post('/api/staff/totp/setup', async (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const secret = generateTotpSecret();
  execute('UPDATE staff SET totp_secret = ?, totp_enabled = 0, updated_at = ? WHERE id = ?', [
    secret,
    new Date().toISOString(),
    sess.staff.id
  ]);
  const otpauthUri = buildOtpAuthUri(sess.staff.email, secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 180, margin: 1 });
  res.json({ ok: true, secret, qrDataUrl });
});

app.post('/api/staff/totp/verify', (req, res) => {
  const sess = requireStaff(req, res);
  if (!sess) return;
  if (!requireCsrf(req, res, sess.csrf)) return;

  const code = String(req.body.code || '').trim();
  if (!sess.staff.totp_secret || !verifyTotpCode(sess.staff.totp_secret, code)) {
    return res.status(400).json({ error: 'Invalid 6-digit authenticator code.' });
  }
  execute('UPDATE staff SET totp_enabled = 1, updated_at = ? WHERE id = ?', [
    new Date().toISOString(),
    sess.staff.id
  ]);
  res.cookie(
    STAFF_COOKIE_NAME,
    signSession({ sid: sess.staff.id, role: sess.staff.role, csrf: sess.csrf, lastActive: Date.now(), mustSetupTotp: false }),
    cookieOptions(req, STAFF_IDLE_TIMEOUT_MS)
  );
  logAudit({
    actorType: 'staff',
    actorId: sess.staff.id,
    actorLabel: `${sess.staff.name} (${sess.staff.role})`,
    action: 'totp_enabled',
    target: `staff:${sess.staff.id}`,
    reason: 'Staff enabled 2FA',
    ipAddress: getClientIp(req)
  });
  res.json({ ok: true });
});

// =========================================================================
// XAMPP Package Download (Super Admin Only)
// =========================================================================
app.get('/api/xampp/download', async (req, res) => {
  const staffSess = getStaffSession(req, res);
  const isSuperAdmin = staffSess && !staffSess.expired && staffSess.staff.role === 'super_admin';

  if (!isSuperAdmin) {
    return res.status(403).json({ error: 'Only Super Admin can download the XAMPP package.' });
  }

  try {
    const zipBuf = await buildXamppZipBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="volunteer_hub_xampp.zip"');
    res.send(zipBuf);
  } catch (err) {
    console.error('XAMPP ZIP error:', err);
    res.status(500).json({ error: 'Failed to generate XAMPP archive.' });
  }
});

// Multer & Error Handler
app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'Uploaded file exceeds the 5 MB limit.' });
  }
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
app.listen(PORT, HOST, () => {
  console.log(`Volunteer Hub server running at http://${HOST}:${PORT}`);
});
