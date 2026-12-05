import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import { generateSqliteDDL } from './schema/schema.js';

const DATA_DIR = path.resolve('data');
const DB_PATH = path.join(DATA_DIR, 'volunteer_hub.sqlite');

let SQL = null;
let db = null;
let inTransaction = false;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

export function saveDb() {
  if (!db || inTransaction) return;
  ensureDataDir();
  const data = db.export();
  const buffer = Buffer.from(data);
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, buffer, { mode: 0o600 });
  fs.renameSync(tmpPath, DB_PATH);
}

function ensureSqliteMigrations() {
  const ensureColumn = (table, colName, colDef) => {
    const info = queryAll(`PRAGMA table_info(${table})`);
    if (!info.some(c => c.name === colName)) {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
    }
  };

  ensureColumn('users', 'headline', 'TEXT');
  ensureColumn('users', 'bio', 'TEXT');
  ensureColumn('users', 'location_city', 'TEXT');
  ensureColumn('users', 'skills', 'TEXT');
  ensureColumn('users', 'availability', 'TEXT');
  ensureColumn('users', 'website_url', 'TEXT');
  ensureColumn('users', 'operating_areas', 'TEXT');
  ensureColumn('users', 'social_facebook', 'TEXT');
  ensureColumn('users', 'social_instagram', 'TEXT');
  ensureColumn('users', 'contact_email', 'TEXT');
  ensureColumn('users', 'avatar_filename', 'TEXT');
  ensureColumn('users', 'birthday', 'TEXT');
  ensureColumn('users', 'gender', 'TEXT');

  ensureColumn('events', 'end_time', 'TEXT');
  ensureColumn('events', 'schedule_type', "TEXT NOT NULL DEFAULT 'On-site Shift'");
  ensureColumn('events', 'skills_needed', 'TEXT');
  ensureColumn('events', 'hours_credit', 'INTEGER NOT NULL DEFAULT 4');
  ensureColumn('events', 'waitlist_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('events', 'what_to_bring', 'TEXT');
  ensureColumn('events', 'meeting_point', 'TEXT');
  ensureColumn('events', 'image_filename', 'TEXT');
  ensureColumn('events', 'qr_version', 'INTEGER NOT NULL DEFAULT 1');

  ensureColumn('applications', 'checked_in_at', 'TEXT');
  ensureColumn('applications', 'checked_out_at', 'TEXT');
  ensureColumn('applications', 'attendance_method', 'TEXT');
  ensureColumn('applications', 'attendance_status', 'TEXT');
  ensureColumn('applications', 'attendance_note', 'TEXT');
  ensureColumn('applications', 'certificate_issued_at', 'TEXT');
  ensureColumn('applications', 'certificate_code', 'TEXT');
}

export async function initDb() {
  if (db) return db;
  ensureDataDir();
  SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(generateSqliteDDL());
  ensureSqliteMigrations();

  // Ensure default system settings
  const now = new Date().toISOString();
  execute(
    "INSERT OR IGNORE INTO system_settings (setting_key, setting_value, updated_at) VALUES ('require_staff_totp', '0', ?)",
    [now]
  );
  execute(
    "INSERT OR IGNORE INTO system_settings (setting_key, setting_value, updated_at) VALUES ('id_retention_days', '30', ?)",
    [now]
  );

  // Env bootstrap for Super Admin if configured
  const envAdminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const envAdminHash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
  if (envAdminEmail && envAdminHash) {
    const existingStaff = queryOne('SELECT id FROM staff WHERE email = ?', [envAdminEmail]);
    if (!existingStaff) {
      execute(
        "INSERT INTO staff (name, email, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, 'super_admin', 'active', ?, ?)",
        ['Super Admin', envAdminEmail, envAdminHash, now, now]
      );
    }
  }

  // Remove previously seeded demo catalog so only real organization opportunities show
  const demoCleaned = getSetting('removed_demo_catalog_v1', '0');
  if (demoCleaned !== '1') {
    const demoOrg = queryOne("SELECT id FROM users WHERE email = 'demo.greenpilipinas@example.invalid'");
    if (demoOrg) {
      execute('DELETE FROM events WHERE org_id = ?', [demoOrg.id]);
      execute('DELETE FROM users WHERE id = ?', [demoOrg.id]);
    }
    setSetting('removed_demo_catalog_v1', '1');
  }

  saveDb();
  return db;
}

export function queryAll(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

export function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export function execute(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  db.run(sql, params);
  const meta = db.exec('SELECT last_insert_rowid() AS id, changes() AS changes');
  const row = meta?.[0]?.values?.[0] || [0, 0];
  saveDb();
  return {
    lastInsertRowid: Number(row[0]),
    changes: Number(row[1])
  };
}

export function withTransaction(fn) {
  if (!db) throw new Error('Database not initialized');
  inTransaction = true;
  db.run('BEGIN TRANSACTION;');
  try {
    const result = fn();
    db.run('COMMIT;');
    inTransaction = false;
    saveDb();
    return result;
  } catch (err) {
    try {
      db.run('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    inTransaction = false;
    throw err;
  }
}

export function getSetting(key, fallback = '') {
  const row = queryOne('SELECT setting_value FROM system_settings WHERE setting_key = ?', [key]);
  return row ? row.setting_value : fallback;
}

export function setSetting(key, value) {
  const now = new Date().toISOString();
  execute(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`,
    [key, String(value), now]
  );
}
