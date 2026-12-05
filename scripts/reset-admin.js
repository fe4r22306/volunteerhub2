import bcrypt from 'bcryptjs';
import { initDb, queryOne, execute } from '../src/db.js';

const args = process.argv.slice(2);
const emailArg = args[0];
const passwordArg = args[1];

if (!emailArg || !passwordArg || passwordArg.length < 10) {
  console.error('Usage: node scripts/reset-admin.js <super_admin_email> <new_password_min_10_chars>');
  process.exit(1);
}

await initDb();
const email = emailArg.trim().toLowerCase();
const hash = await bcrypt.hash(passwordArg, 10);
const now = new Date().toISOString();

const existing = queryOne('SELECT id, role FROM staff WHERE email = ?', [email]);
if (existing) {
  execute(
    "UPDATE staff SET password_hash = ?, role = 'super_admin', status = 'active', updated_at = ? WHERE id = ?",
    [hash, now, existing.id]
  );
  console.log(`Super Admin password reset for ${email}.`);
} else {
  execute(
    "INSERT INTO staff (name, email, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, 'super_admin', 'active', ?, ?)",
    ['Super Admin', email, hash, now, now]
  );
  console.log(`Super Admin account created for ${email}.`);
}
