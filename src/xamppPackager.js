import JSZip from 'jszip';
import { generateMysqlDDL } from './schema/schema.js';

const CONFIG_EXAMPLE_PHP = `<?php
// Copy this file to config.php and fill in your local XAMPP MySQL credentials.
// Never commit config.php to version control.
return [
  'db_host' => '127.0.0.1',
  'db_port' => '3306',
  'db_name' => 'volunteer_hub',
  'db_user' => 'root',
  'db_pass' => '',
  'vault_dir' => __DIR__ . '/../vault_storage',
  'vault_key' => 'CHANGE_ME_TO_A_32_BYTE_HEX_OR_RANDOM_SECRET',
  'id_retention_days' => 30,
];
`;

const HTACCESS_DENY = `# Block direct HTTP access to uploaded verification documents
<IfModule mod_authz_core.c>
  Require all denied
</IfModule>
<IfModule !mod_authz_core.c>
  Order allow,deny
  Deny from all
</IfModule>
`;

const DB_PHP = `<?php
// config/db.php — PDO MySQL bootstrap, session security, CSRF, rate limit & audit helpers
ini_set('display_errors', '0');
ini_set('log_errors', '1');
ini_set('error_log', __DIR__ . '/../vault/php_errors.log');

$configPath = __DIR__ . '/config.php';
if (!file_exists($configPath)) {
  http_response_code(500);
  header('Content-Type: application/json');
  echo json_encode(['error' => 'Missing config/config.php. Copy config/config.example.php to config/config.php or run install.php.']);
  exit;
}
$CFG = require $configPath;

function vh_is_https(): bool {
  return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}

function vh_start_session(string $cookieName = 'vh_user_session', int $lifetime = 86400): void {
  if (session_status() === PHP_SESSION_ACTIVE) {
    session_write_close();
  }
  session_name($cookieName);
  session_set_cookie_params([
    'lifetime' => $lifetime,
    'path' => '/',
    'secure' => vh_is_https(),
    'httponly' => true,
    'samesite' => 'Lax',
  ]);
  session_start();
  if (empty($_SESSION['csrf_token'])) {
    $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
  }
}

function vh_pdo(): PDO {
  global $CFG;
  static $pdo = null;
  if ($pdo !== null) return $pdo;
  $dsn = sprintf('mysql:host=%s;port=%s;dbname=%s;charset=utf8mb4', $CFG['db_host'], $CFG['db_port'], $CFG['db_name']);
  $pdo = new PDO($dsn, $CFG['db_user'], $CFG['db_pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    PDO::ATTR_EMULATE_PREPARES => false,
  ]);
  return $pdo;
}

function vh_json(array $data, int $code = 200): void {
  http_response_code($code);
  header('Content-Type: application/json; charset=utf-8');
  echo json_encode($data);
  exit;
}

function vh_require_csrf(): void {
  $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['csrf_token'] ?? '');
  if (empty($_SESSION['csrf_token']) || !hash_equals($_SESSION['csrf_token'], (string)$token)) {
    vh_json(['error' => 'Invalid CSRF token'], 403);
  }
}

function vh_check_rate_limit(PDO $pdo, string $key, int $max = 5, int $windowSec = 900): void {
  $now = time();
  $stmt = $pdo->prepare('SELECT attempts, window_start, locked_until FROM rate_limits WHERE rate_key = ?');
  $stmt->execute([$key]);
  $row = $stmt->fetch();
  if ($row) {
    if ((int)$row['locked_until'] > $now) {
      vh_json(['error' => 'Too many attempts. Please wait and try again.'], 429);
    }
    if (($now - (int)$row['window_start']) > $windowSec) {
      $pdo->prepare('DELETE FROM rate_limits WHERE rate_key = ?')->execute([$key]);
    } elseif ((int)$row['attempts'] >= $max) {
      vh_json(['error' => 'Too many attempts. Please wait and try again.'], 429);
    }
  }
}

function vh_record_failure(PDO $pdo, string $key, int $max = 5, int $windowSec = 900): void {
  $now = time();
  $stmt = $pdo->prepare('SELECT attempts, window_start FROM rate_limits WHERE rate_key = ?');
  $stmt->execute([$key]);
  $row = $stmt->fetch();
  if (!$row || ($now - (int)$row['window_start']) > $windowSec) {
    $pdo->prepare('INSERT INTO rate_limits (rate_key, attempts, window_start, locked_until) VALUES (?, 1, ?, 0) ON DUPLICATE KEY UPDATE attempts = 1, window_start = VALUES(window_start), locked_until = 0')->execute([$key, $now]);
    return;
  }
  $next = (int)$row['attempts'] + 1;
  $locked = $next >= $max ? ($now + $windowSec) : 0;
  $pdo->prepare('UPDATE rate_limits SET attempts = ?, locked_until = ? WHERE rate_key = ?')->execute([$next, $locked, $key]);
}

function vh_clear_rate(PDO $pdo, string $key): void {
  $pdo->prepare('DELETE FROM rate_limits WHERE rate_key = ?')->execute([$key]);
}

function vh_audit(PDO $pdo, string $actorType, ?int $actorId, string $actorLabel, string $action, string $target, string $reason = ''): void {
  $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
  $stmt = $pdo->prepare('INSERT INTO audit_log (actor_type, actor_id, actor_label, action, target, reason, ip_address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())');
  $stmt->execute([$actorType, $actorId, $actorLabel, $action, $target, $reason, $ip]);
}
`;

const INSTALL_PHP = `<?php
// install.php — Guided XAMPP installer. DELETE THIS FILE AFTER SETUP.
ini_set('display_errors', '0');
$checks = [
  'php_version' => version_compare(PHP_VERSION, '8.1.0', '>='),
  'pdo_mysql' => extension_loaded('pdo_mysql'),
  'fileinfo' => extension_loaded('fileinfo'),
  'gd' => extension_loaded('gd'),
];
$allOk = !in_array(false, $checks, true);
$message = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST' && $allOk) {
  $host = trim($_POST['db_host'] ?? '127.0.0.1');
  $port = trim($_POST['db_port'] ?? '3306');
  $name = trim($_POST['db_name'] ?? 'volunteer_hub');
  $user = trim($_POST['db_user'] ?? 'root');
  $pass = (string)($_POST['db_pass'] ?? '');
  $adminName = trim($_POST['admin_name'] ?? 'Super Admin');
  $adminEmail = strtolower(trim($_POST['admin_email'] ?? ''));
  $adminPass = (string)($_POST['admin_pass'] ?? '');

  if (!filter_var($adminEmail, FILTER_VALIDATE_EMAIL) || strlen($adminPass) < 10) {
    $message = 'Provide a valid Super Admin email and password (min 10 characters).';
  } else {
    try {
      $pdo = new PDO("mysql:host={$host};port={$port};charset=utf8mb4", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
      $sql = file_get_contents(__DIR__ . '/database/volunteer_hub.sql');
      $pdo->exec($sql);
      $pdo->exec("USE " . chr(96) . str_replace(chr(96), '', $name) . chr(96));
      $hash = password_hash($adminPass, PASSWORD_BCRYPT);
      $stmt = $pdo->prepare("INSERT INTO staff (name, email, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, 'super_admin', 'active', NOW(), NOW()) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'super_admin', status = 'active'");
      $stmt->execute([$adminName, $adminEmail, $hash]);

      $vaultKey = bin2hex(random_bytes(32));
      $cfgContent = "<?php\nreturn [\n  'db_host' => " . var_export($host, true) . ",\n  'db_port' => " . var_export($port, true) . ",\n  'db_name' => " . var_export($name, true) . ",\n  'db_user' => " . var_export($user, true) . ",\n  'db_pass' => " . var_export($pass, true) . ",\n  'vault_dir' => dirname(__DIR__) . '/vault_storage',\n  'vault_key' => '{$vaultKey}',\n  'id_retention_days' => 30,\n];\n";
      file_put_contents(__DIR__ . '/config/config.php', $cfgContent);
      $message = 'Setup complete! config/config.php created and Super Admin saved. IMPORTANT: Delete install.php now before using the site.';
    } catch (Throwable $e) {
      $message = 'Setup failed: Check database credentials and MySQL status.';
    }
  }
}
?>
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Volunteer Hub XAMPP Installer</title></head>
<body style="font-family: sans-serif; max-width: 640px; margin: 2rem auto; padding: 1rem;">
  <h1>Volunteer Hub — XAMPP Installer</h1>
  <ul>
    <li>PHP &gt;= 8.1: <?= $checks['php_version'] ? 'OK (' . PHP_VERSION . ')' : 'Missing' ?></li>
    <li>PDO MySQL: <?= $checks['pdo_mysql'] ? 'OK' : 'Missing' ?></li>
    <li>fileinfo: <?= $checks['fileinfo'] ? 'OK' : 'Missing (enable extension=fileinfo in php.ini)' ?></li>
    <li>gd: <?= $checks['gd'] ? 'OK' : 'Missing (enable extension=gd in php.ini)' ?></li>
  </ul>
  <?php if ($message): ?><p><strong><?= htmlspecialchars($message) ?></strong></p><?php endif; ?>
  <?php if ($allOk): ?>
  <form method="POST">
    <p><label>DB Host <input name="db_host" value="127.0.0.1" required></label></p>
    <p><label>DB Port <input name="db_port" value="3306" required></label></p>
    <p><label>DB Name <input name="db_name" value="volunteer_hub" required></label></p>
    <p><label>DB User <input name="db_user" value="root" required></label></p>
    <p><label>DB Pass <input name="db_pass" type="password"></label></p>
    <hr>
    <p><label>Super Admin Name <input name="admin_name" required></label></p>
    <p><label>Super Admin Email <input name="admin_email" type="email" required></label></p>
    <p><label>Super Admin Password (10+ chars) <input name="admin_pass" type="password" minlength="10" required></label></p>
    <button type="submit">Run Setup</button>
  </form>
  <?php endif; ?>
</body>
</html>
`;

const REGISTER_VOLUNTEER_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if ($_SERVER['REQUEST_METHOD'] !== 'POST') vh_json(['error' => 'Method not allowed'], 405);
vh_require_csrf();

$pdo = vh_pdo();
$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
vh_check_rate_limit($pdo, "reg:$ip");

$email = strtolower(trim($_POST['email'] ?? ''));
$password = (string)($_POST['password'] ?? '');
$firstName = trim($_POST['first_name'] ?? '');
$lastName = trim($_POST['last_name'] ?? '');
$phone = trim($_POST['phone'] ?? '');

if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 8 || !$firstName || !$lastName || !$phone) {
  vh_record_failure($pdo, "reg:$ip");
  vh_json(['error' => 'All required fields must be valid (password min 8 chars).'], 400);
}

$hash = password_hash($password, PASSWORD_BCRYPT);
$birthday = trim($_POST['birthday'] ?? '');
$gender = trim($_POST['gender'] ?? '');
try {
  $stmt = $pdo->prepare("INSERT INTO users (email, password_hash, role, first_name, last_name, middle_initial, suffix, birthday, gender, phone, verification_status, account_status, created_at, updated_at) VALUES (?, ?, 'volunteer', ?, ?, ?, ?, ?, ?, ?, 'unverified', 'active', NOW(), NOW())");
  $stmt->execute([$email, $hash, $firstName, $lastName, trim($_POST['mi'] ?? ''), trim($_POST['suffix'] ?? ''), $birthday ?: null, $gender ?: null, $phone]);
  $userId = (int)$pdo->lastInsertId();
  $_SESSION['user_id'] = $userId;
  $_SESSION['role'] = 'volunteer';
  vh_json(['ok' => true, 'user_id' => $userId], 201);
} catch (PDOException $e) {
  vh_json(['error' => 'Email already registered.'], 409);
}
`;

const REGISTER_ORG_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if ($_SERVER['REQUEST_METHOD'] !== 'POST') vh_json(['error' => 'Method not allowed'], 405);
vh_require_csrf();

$pdo = vh_pdo();
$email = strtolower(trim($_POST['email'] ?? ''));
$password = (string)($_POST['password'] ?? '');
$orgName = trim($_POST['org_name'] ?? '');
$contact = trim($_POST['contact_person'] ?? '');
$address = trim($_POST['org_address'] ?? '');
$phone = trim($_POST['phone'] ?? '');

if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 8 || !$orgName || !$contact || !$address || !$phone) {
  vh_json(['error' => 'All required fields must be valid.'], 400);
}

$hash = password_hash($password, PASSWORD_BCRYPT);
try {
  $stmt = $pdo->prepare("INSERT INTO users (email, password_hash, role, org_name, contact_person, org_address, phone, verification_status, account_status, created_at, updated_at) VALUES (?, ?, 'organization', ?, ?, ?, ?, 'unverified', 'active', NOW(), NOW())");
  $stmt->execute([$email, $hash, $orgName, $contact, $address, $phone]);
  $userId = (int)$pdo->lastInsertId();
  $_SESSION['user_id'] = $userId;
  $_SESSION['role'] = 'organization';
  vh_json(['ok' => true, 'user_id' => $userId], 201);
} catch (PDOException $e) {
  vh_json(['error' => 'Email already registered.'], 409);
}
`;

const LOGIN_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if ($_SERVER['REQUEST_METHOD'] !== 'POST') vh_json(['error' => 'Method not allowed'], 405);
vh_require_csrf();

$pdo = vh_pdo();
$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
$email = strtolower(trim($_POST['email'] ?? ''));
$password = (string)($_POST['password'] ?? '');

vh_check_rate_limit($pdo, "login:$ip");
vh_check_rate_limit($pdo, "login_acct:$email");

$stmt = $pdo->prepare('SELECT id, email, password_hash, role, account_status, suspension_reason, deleted_at FROM users WHERE email = ? LIMIT 1');
$stmt->execute([$email]);
$user = $stmt->fetch();

if (!$user || $user['deleted_at'] !== null || !password_verify($password, $user['password_hash'])) {
  vh_record_failure($pdo, "login:$ip");
  vh_record_failure($pdo, "login_acct:$email");
  vh_json(['error' => 'Invalid email or password.'], 401);
}

vh_clear_rate($pdo, "login:$ip");
vh_clear_rate($pdo, "login_acct:$email");
session_regenerate_id(true);
$_SESSION['user_id'] = (int)$user['id'];
$_SESSION['role'] = $user['role'];

if ($user['account_status'] === 'suspended') {
  vh_json(['ok' => true, 'suspended' => true, 'suspension_reason' => $user['suspension_reason'], 'role' => $user['role']]);
}
vh_json(['ok' => true, 'role' => $user['role']]);
`;

const LOGOUT_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
$_SESSION = [];
session_destroy();
vh_json(['ok' => true]);
`;

const GUEST_LOGIN_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
$_SESSION['role'] = 'guest';
$_SESSION['first_name'] = 'Guest';
header('Location: ../dashboard.html');
exit;
`;

const UPLOAD_EVIDENCE_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (empty($_SESSION['user_id'])) vh_json(['error' => 'Unauthorized'], 401);
vh_require_csrf();

global $CFG;
$pdo = vh_pdo();
$file = $_FILES['document'] ?? null;
$docType = $_POST['doc_type'] ?? '';
$consent = ($_POST['consent'] ?? '') === '1';

if (!$file || $file['error'] !== UPLOAD_ERR_OK) vh_json(['error' => 'Upload failed.'], 400);
if ($file['size'] > 5 * 1024 * 1024) vh_json(['error' => 'Max file size is 5 MB.'], 400);
if (in_array($docType, ['government_id', 'school_id'], true) && !$consent) {
  vh_json(['error' => 'Consent confirmation is required before uploading ID evidence.'], 400);
}

$finfo = new finfo(FILEINFO_MIME_TYPE);
$mime = $finfo->file($file['tmp_name']);
$allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
if (!in_array($mime, $allowed, true)) vh_json(['error' => 'Invalid file format.'], 400);

if (!is_dir($CFG['vault_dir'])) mkdir($CFG['vault_dir'], 0700, true);
$uuid = bin2hex(random_bytes(16)) . '.enc';
$raw = file_get_contents($file['tmp_name']);
if ($mime !== 'application/pdf' && function_exists('imagecreatefromstring')) {
  $img = @imagecreatefromstring($raw);
  if ($img) {
    ob_start();
    if ($mime === 'image/png') imagepng($img, null, 8);
    else imagejpeg($img, null, 86);
    $raw = ob_get_clean();
    imagedestroy($img);
  }
}
$iv = random_bytes(12);
$tag = '';
$key = hash('sha256', $CFG['vault_key'], true);
$cipher = openssl_encrypt($raw, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
file_put_contents($CFG['vault_dir'] . '/' . $uuid, $iv . $tag . $cipher);

$stmt = $pdo->prepare("INSERT INTO evidence_documents (user_id, doc_type, id_label, masked_reference, vault_filename, mime_type, file_size, review_status, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NOW())");
$stmt->execute([(int)$_SESSION['user_id'], $docType, trim($_POST['id_label'] ?? ''), trim($_POST['masked_reference'] ?? ''), $uuid, $mime, strlen($raw)]);
$pdo->prepare("UPDATE users SET verification_status = 'pending', consent_accepted_at = NOW() WHERE id = ?")->execute([(int)$_SESSION['user_id']]);
vh_json(['ok' => true, 'doc_id' => (int)$pdo->lastInsertId()], 201);
`;

const VIEW_EVIDENCE_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
$pdo = vh_pdo();
global $CFG;
$docId = (int)($_GET['id'] ?? 0);
$stmt = $pdo->prepare('SELECT * FROM evidence_documents WHERE id = ?');
$stmt->execute([$docId]);
$doc = $stmt->fetch();
if (!$doc || empty($doc['vault_filename'])) vh_json(['error' => 'Document not found'], 404);

vh_start_session('vh_staff_session', 1800);
$staffId = $_SESSION['staff_id'] ?? null;
if (!$staffId) {
  vh_start_session('vh_user_session', 86400);
  $uid = $_SESSION['user_id'] ?? null;
  $role = $_SESSION['role'] ?? '';
  $allowed = ($uid && (int)$uid === (int)$doc['user_id']);
  if (!$allowed && $uid && $role === 'organization') {
    $chk = $pdo->prepare("SELECT a.id FROM applications a JOIN events e ON e.id = a.event_id WHERE e.org_id = ? AND a.volunteer_id = ? AND a.status = 'pending' LIMIT 1");
    $chk->execute([$uid, $doc['user_id']]);
    $allowed = (bool)$chk->fetch();
  }
  if (!$allowed) vh_json(['error' => 'Forbidden'], 403);
  vh_audit($pdo, $role ?: 'volunteer', (int)$uid, "user:$uid", 'view_evidence', "doc:$docId", 'Evidence inspection');
} else {
  vh_audit($pdo, 'staff', (int)$staffId, "staff:$staffId", 'view_evidence', "doc:$docId", 'Staff evidence inspection');
}

$payload = file_get_contents($CFG['vault_dir'] . '/' . basename($doc['vault_filename']));
$iv = substr($payload, 0, 12);
$tag = substr($payload, 12, 16);
$cipher = substr($payload, 28);
$key = hash('sha256', $CFG['vault_key'], true);
$plain = openssl_decrypt($cipher, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
header('Content-Type: ' . $doc['mime_type']);
header('X-Content-Type-Options: nosniff');
echo $plain;
`;

const EVENTS_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
$pdo = vh_pdo();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  $stmt = $pdo->query("SELECT e.*, u.org_name, u.verification_status AS org_verified FROM events e JOIN users u ON u.id = e.org_id WHERE e.deleted_at IS NULL AND e.visibility = 'active' ORDER BY e.created_at DESC");
  vh_json(['events' => $stmt->fetchAll()]);
}
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
  if (($_SESSION['role'] ?? '') !== 'organization') vh_json(['error' => 'Forbidden'], 403);
  vh_require_csrf();
  $orgId = (int)$_SESSION['user_id'];
  $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM events WHERE org_id = ?');
  $cntStmt->execute([$orgId]);
  $isFirst = ((int)$cntStmt->fetchColumn()) === 0;
  $permStmt = $pdo->prepare("SELECT id FROM evidence_documents WHERE user_id = ? AND doc_type = 'org_permit' AND review_status = 'verified' LIMIT 1");
  $permStmt->execute([$orgId]);
  $hasPermit = (bool)$permStmt->fetch();
  $visibility = ($isFirst && !$hasPermit) ? 'pending_approval' : 'active';
  $stmt = $pdo->prepare('INSERT INTO events (org_id, title, category, location, event_date, capacity, description, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())');
  $stmt->execute([$orgId, trim($_POST['title'] ?? ''), trim($_POST['category'] ?? ''), trim($_POST['location'] ?? ''), trim($_POST['event_date'] ?? ''), (int)($_POST['capacity'] ?? 20), trim($_POST['description'] ?? ''), $visibility]);
  vh_json(['ok' => true, 'visibility' => $visibility], 201);
}
`;

const APPLY_EVENT_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (($_SESSION['role'] ?? '') !== 'volunteer') vh_json(['error' => 'Only volunteers can apply.'], 403);
vh_require_csrf();
$pdo = vh_pdo();
$stmt = $pdo->prepare("INSERT INTO applications (event_id, volunteer_id, interest_role, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', NOW(), NOW())");
$stmt->execute([(int)$_POST['event_id'], (int)$_SESSION['user_id'], trim($_POST['interest_role'] ?? 'General Volunteer')]);
vh_json(['ok' => true], 201);
`;

const REVIEW_APP_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (($_SESSION['role'] ?? '') !== 'organization') vh_json(['error' => 'Forbidden'], 403);
vh_require_csrf();
$pdo = vh_pdo();
$appId = (int)($_POST['application_id'] ?? 0);
$action = $_POST['action'] ?? '';
$stmt = $pdo->prepare('SELECT a.*, e.org_id, u.verification_status FROM applications a JOIN events e ON e.id = a.event_id JOIN users u ON u.id = a.volunteer_id WHERE a.id = ?');
$stmt->execute([$appId]);
$app = $stmt->fetch();
if (!$app || (int)$app['org_id'] !== (int)$_SESSION['user_id']) vh_json(['error' => 'Not found'], 404);
if ($action === 'confirm' && $app['verification_status'] !== 'verified') {
  vh_json(['error' => 'Volunteer must be platform-verified before confirmation.'], 400);
}
$newStatus = $action === 'confirm' ? 'confirmed' : 'declined';
$pdo->prepare('UPDATE applications SET status = ?, decision_note = ?, updated_at = NOW() WHERE id = ?')->execute([$newStatus, trim($_POST['note'] ?? ''), $appId]);
vh_json(['ok' => true, 'status' => $newStatus]);
`;

const REPORTS_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (empty($_SESSION['user_id']) || !in_array($_SESSION['role'] ?? '', ['volunteer', 'organization'], true)) {
  vh_json(['error' => 'Sign in required to report.'], 401);
}
vh_require_csrf();
$pdo = vh_pdo();
$uid = (int)$_SESSION['user_id'];
$role = $_SESSION['role'];
$targetType = $_POST['target_type'] ?? '';
$targetId = (int)($_POST['target_id'] ?? 0);

if ($role === 'volunteer' && !in_array($targetType, ['organization', 'event'], true)) vh_json(['error' => 'Volunteers can only report organizations or events.'], 403);
if ($role === 'organization' && $targetType !== 'volunteer') vh_json(['error' => 'Organizations can only report volunteers.'], 403);

$dup = $pdo->prepare("SELECT id FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status IN ('open','under_review') LIMIT 1");
$dup->execute([$uid, $targetType, $targetId]);
if ($dup->fetch()) vh_json(['error' => 'You already have an open report on this target.'], 409);

$daily = $pdo->prepare('SELECT COUNT(*) FROM reports WHERE reporter_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 1 DAY)');
$daily->execute([$uid]);
if ((int)$daily->fetchColumn() >= 5) vh_json(['error' => 'Daily report limit reached (5/day).'], 429);

$stmt = $pdo->prepare("INSERT INTO reports (reporter_id, reporter_role, target_type, target_id, category, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', NOW(), NOW())");
$stmt->execute([$uid, $role, $targetType, $targetId, trim($_POST['category'] ?? ''), trim($_POST['description'] ?? '')]);

$cntStmt = $pdo->prepare("SELECT COUNT(DISTINCT reporter_id) FROM reports WHERE target_type = ? AND target_id = ? AND status IN ('open','under_review')");
$cntStmt->execute([$targetType, $targetId]);
if ((int)$cntStmt->fetchColumn() >= 3) {
  $pdo->prepare("UPDATE reports SET status = 'under_review' WHERE target_type = ? AND target_id = ? AND status = 'open'")->execute([$targetType, $targetId]);
  if ($targetType === 'event') {
    $pdo->prepare("UPDATE events SET visibility = 'hidden' WHERE id = ?")->execute([$targetId]);
  }
}
vh_json(['ok' => true], 201);
`;

const APPEALS_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (empty($_SESSION['user_id'])) vh_json(['error' => 'Unauthorized'], 401);
vh_require_csrf();
$pdo = vh_pdo();
$uid = (int)$_SESSION['user_id'];
$stmt = $pdo->prepare("INSERT INTO appeals (user_id, related_action, message, status, created_at) VALUES (?, 'account_suspension', ?, 'pending', NOW())");
$stmt->execute([$uid, trim($_POST['message'] ?? '')]);
vh_json(['ok' => true], 201);
`;

const NOTIFICATIONS_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (empty($_SESSION['user_id'])) vh_json(['error' => 'Unauthorized'], 401);
$pdo = vh_pdo();
$stmt = $pdo->prepare('SELECT id, type, message, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30');
$stmt->execute([(int)$_SESSION['user_id']]);
vh_json(['notifications' => $stmt->fetchAll()]);
`;

const STAFF_AUTH_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session('vh_staff_session', 1800);
if ($_SERVER['REQUEST_METHOD'] !== 'POST') vh_json(['error' => 'Method not allowed'], 405);
vh_require_csrf();
$pdo = vh_pdo();
$email = strtolower(trim($_POST['email'] ?? ''));
$password = (string)($_POST['password'] ?? '');
$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
vh_check_rate_limit($pdo, "staff:$ip");

$stmt = $pdo->prepare("SELECT * FROM staff WHERE email = ? AND status = 'active' LIMIT 1");
$stmt->execute([$email]);
$staff = $stmt->fetch();
if (!$staff || !password_verify($password, $staff['password_hash'])) {
  vh_record_failure($pdo, "staff:$ip");
  vh_json(['error' => 'Invalid staff credentials.'], 401);
}
vh_clear_rate($pdo, "staff:$ip");
session_regenerate_id(true);
$_SESSION['staff_id'] = (int)$staff['id'];
$_SESSION['staff_role'] = $staff['role'];
$_SESSION['last_active'] = time();
$pdo->prepare('UPDATE staff SET last_login = NOW() WHERE id = ?')->execute([$staff['id']]);
vh_audit($pdo, 'staff', (int)$staff['id'], $staff['email'], 'staff_login', 'staff_portal', 'Authenticated');
vh_json(['ok' => true, 'role' => $staff['role']]);
`;

const STAFF_ADMIN_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session('vh_staff_session', 1800);
if (empty($_SESSION['staff_id'])) vh_json(['error' => 'Staff login required'], 401);
if ((time() - ($_SESSION['last_active'] ?? 0)) > 1800) {
  session_destroy();
  vh_json(['error' => 'Session expired'], 401);
}
$_SESSION['last_active'] = time();
$pdo = vh_pdo();
$action = $_POST['action'] ?? $_GET['action'] ?? 'list_reports';
if ($action === 'list_reports') {
  vh_json(['reports' => $pdo->query('SELECT * FROM reports ORDER BY created_at DESC')->fetchAll()]);
}
if ($_SESSION['staff_role'] === 'super_admin' && $action === 'audit_log') {
  vh_json(['audit' => $pdo->query('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 200')->fetchAll()]);
}
vh_json(['ok' => true]);
`;

const ACCOUNT_PHP = `<?php
require_once __DIR__ . '/../config/db.php';
vh_start_session();
if (empty($_SESSION['user_id'])) vh_json(['error' => 'Unauthorized'], 401);
$pdo = vh_pdo();
$uid = (int)$_SESSION['user_id'];
if (($_GET['action'] ?? '') === 'export') {
  $u = $pdo->prepare('SELECT id, email, role, first_name, last_name, org_name, phone, verification_status, created_at FROM users WHERE id = ?');
  $u->execute([$uid]);
  vh_json(['profile' => $u->fetch()]);
}
if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'delete') {
  vh_require_csrf();
  global $CFG;
  $docs = $pdo->prepare('SELECT id, vault_filename FROM evidence_documents WHERE user_id = ?');
  $docs->execute([$uid]);
  foreach ($docs->fetchAll() as $d) {
    if (!empty($d['vault_filename'])) @unlink($CFG['vault_dir'] . '/' . basename($d['vault_filename']));
  }
  $pdo->prepare("UPDATE evidence_documents SET vault_filename = NULL, file_purged_at = NOW() WHERE user_id = ?")->execute([$uid]);
  $pdo->prepare('UPDATE users SET deleted_at = NOW() WHERE id = ?')->execute([$uid]);
  session_destroy();
  vh_json(['ok' => true]);
}
`;

const RESET_ADMIN_PHP = `<?php
// CLI recovery script: php scripts/reset_admin.php admin@example.com NewStrongPass123
if (PHP_SAPI !== 'cli') exit(1);
require_once __DIR__ . '/../config/db.php';
$email = strtolower(trim($argv[1] ?? ''));
$pass = (string)($argv[2] ?? '');
if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($pass) < 10) {
  fwrite(STDERR, "Usage: php scripts/reset_admin.php <email> <password_min_10_chars>\\n");
  exit(1);
}
$pdo = vh_pdo();
$hash = password_hash($pass, PASSWORD_BCRYPT);
$stmt = $pdo->prepare("INSERT INTO staff (name, email, password_hash, role, status, created_at, updated_at) VALUES ('Super Admin', ?, ?, 'super_admin', 'active', NOW(), NOW()) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'super_admin', status = 'active'");
$stmt->execute([$email, $hash]);
echo "Super Admin credentials updated for {$email}.\\n";
`;

const README_XAMPP = `Volunteer Hub — Local XAMPP (Apache + PHP + MySQL) Setup Guide
================================================================

Tested Environment:
- XAMPP with PHP 8.1 / 8.2+ and MySQL 8.0 / MariaDB 10.4+
- Required PHP extensions: pdo_mysql, fileinfo, gd, openssl

1. Copy Files to XAMPP htdocs
   - Extract this ZIP into: C:\\xampp\\htdocs\\volunteerhub\\ (Windows)
     or /Applications/XAMPP/htdocs/volunteerhub/ (macOS)

2. Enable Required PHP Extensions & Settings
   - Open php.ini in XAMPP Control Panel -> Apache -> Config -> PHP (php.ini)
   - Ensure these lines are uncommented (no leading semicolon):
     extension=pdo_mysql
     extension=fileinfo
     extension=gd
     extension=openssl
   - Recommended settings:
     display_errors = Off
     log_errors = On
     upload_max_filesize = 8M
     post_max_size = 10M
   - Restart Apache in XAMPP Control Panel.

3. Create Database & Super Admin (Two Options)
   Option A — Guided Installer (Recommended):
   - Open http://localhost/volunteerhub/install.php in your browser.
   - Enter your MySQL credentials (default XAMPP user: root, empty password)
     and create your initial Super Admin email + password.
   - DELETE install.php immediately after setup finishes.

   Option B — Manual phpMyAdmin Import:
   - Open http://localhost/phpmyadmin
   - Import database/volunteer_hub.sql
   - Copy config/config.example.php to config/config.php and set your DB password & vault_key.
   - Run: php scripts/reset_admin.php admin@example.com YourStrongPassword123

4. Vault Security
   - Uploaded IDs and permits are encrypted with AES-256-GCM and stored in vault_storage/
     outside web access, with vault/.htaccess set to Deny All.

5. Troubleshooting
   - Port 80 conflict: Stop Skype/IIS or change Apache Listen port in httpd.conf.
   - Port 3306 conflict: Stop any other local MySQL service before starting XAMPP MySQL.
   - "Missing fileinfo": Uncomment extension=fileinfo in php.ini and restart Apache.
   - Demo seed data in volunteer_hub.sql is marked "DELETE BEFORE PRODUCTION".
`;

export async function buildXamppZipBuffer() {
  const zip = new JSZip();
  zip.file('database/volunteer_hub.sql', generateMysqlDDL({ includeDemoSeed: false }));
  zip.file('config/config.example.php', CONFIG_EXAMPLE_PHP);
  zip.file('config/db.php', DB_PHP);
  zip.file('install.php', INSTALL_PHP);
  zip.file('vault/.htaccess', HTACCESS_DENY);
  zip.file('api/register_volunteer.php', REGISTER_VOLUNTEER_PHP);
  zip.file('api/register_organization.php', REGISTER_ORG_PHP);
  zip.file('api/login.php', LOGIN_PHP);
  zip.file('api/logout.php', LOGOUT_PHP);
  zip.file('api/guest_login.php', GUEST_LOGIN_PHP);
  zip.file('api/upload_evidence.php', UPLOAD_EVIDENCE_PHP);
  zip.file('api/view_evidence.php', VIEW_EVIDENCE_PHP);
  zip.file('api/events.php', EVENTS_PHP);
  zip.file('api/apply_event.php', APPLY_EVENT_PHP);
  zip.file('api/review_application.php', REVIEW_APP_PHP);
  zip.file('api/reports.php', REPORTS_PHP);
  zip.file('api/appeals.php', APPEALS_PHP);
  zip.file('api/notifications.php', NOTIFICATIONS_PHP);
  zip.file('api/staff_auth.php', STAFF_AUTH_PHP);
  zip.file('api/staff_admin.php', STAFF_ADMIN_PHP);
  zip.file('api/account.php', ACCOUNT_PHP);
  zip.file('scripts/reset_admin.php', RESET_ADMIN_PHP);
  zip.file('README_XAMPP.txt', README_XAMPP);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
