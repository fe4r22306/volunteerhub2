// Single-source canonical database schema generating both SQLite (Node.js) and MySQL (XAMPP)

export const SCHEMA_TABLES = [
  {
    name: 'users',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'email', sqlite: 'TEXT NOT NULL UNIQUE', mysql: 'VARCHAR(191) NOT NULL UNIQUE' },
      { name: 'password_hash', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(255) NOT NULL' },
      { name: 'role', sqlite: "TEXT NOT NULL CHECK(role IN ('volunteer','organization'))", mysql: "ENUM('volunteer','organization') NOT NULL" },
      { name: 'first_name', sqlite: 'TEXT', mysql: 'VARCHAR(100) NULL' },
      { name: 'last_name', sqlite: 'TEXT', mysql: 'VARCHAR(100) NULL' },
      { name: 'middle_initial', sqlite: 'TEXT', mysql: 'VARCHAR(20) NULL' },
      { name: 'suffix', sqlite: 'TEXT', mysql: 'VARCHAR(20) NULL' },
      { name: 'birthday', sqlite: 'TEXT', mysql: 'DATE NULL' },
      { name: 'gender', sqlite: 'TEXT', mysql: 'VARCHAR(32) NULL' },
      { name: 'org_name', sqlite: 'TEXT', mysql: 'VARCHAR(191) NULL' },
      { name: 'contact_person', sqlite: 'TEXT', mysql: 'VARCHAR(191) NULL' },
      { name: 'org_address', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'phone', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(40) NOT NULL' },
      { name: 'headline', sqlite: 'TEXT', mysql: 'VARCHAR(160) NULL' },
      { name: 'bio', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'location_city', sqlite: 'TEXT', mysql: 'VARCHAR(120) NULL' },
      { name: 'skills', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'availability', sqlite: 'TEXT', mysql: 'VARCHAR(120) NULL' },
      { name: 'website_url', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'operating_areas', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'social_facebook', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'social_instagram', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'contact_email', sqlite: 'TEXT', mysql: 'VARCHAR(191) NULL' },
      { name: 'avatar_filename', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'verification_status', sqlite: "TEXT NOT NULL DEFAULT 'unverified'", mysql: "ENUM('unverified','pending','verified','rejected','resubmitted') NOT NULL DEFAULT 'unverified'" },
      { name: 'verification_note', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'account_status', sqlite: "TEXT NOT NULL DEFAULT 'active'", mysql: "ENUM('active','suspended') NOT NULL DEFAULT 'active'" },
      { name: 'suspension_reason', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'suspended_by_staff_id', sqlite: 'INTEGER', mysql: 'INT UNSIGNED NULL' },
      { name: 'consent_accepted_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'updated_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' },
      { name: 'deleted_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' }
    ],
    indexes: [
      { name: 'idx_users_email', columns: ['email'] },
      { name: 'idx_users_status', columns: ['account_status'] },
      { name: 'idx_users_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'staff',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'name', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(150) NOT NULL' },
      { name: 'email', sqlite: 'TEXT NOT NULL UNIQUE', mysql: 'VARCHAR(191) NOT NULL UNIQUE' },
      { name: 'password_hash', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(255) NOT NULL' },
      { name: 'role', sqlite: "TEXT NOT NULL CHECK(role IN ('moderator','super_admin'))", mysql: "ENUM('moderator','super_admin') NOT NULL" },
      { name: 'status', sqlite: "TEXT NOT NULL DEFAULT 'active'", mysql: "ENUM('active','suspended') NOT NULL DEFAULT 'active'" },
      { name: 'totp_secret', sqlite: 'TEXT', mysql: 'VARCHAR(128) NULL' },
      { name: 'totp_enabled', sqlite: 'INTEGER NOT NULL DEFAULT 0', mysql: 'TINYINT(1) NOT NULL DEFAULT 0' },
      { name: 'invited_by', sqlite: 'INTEGER REFERENCES staff(id) ON DELETE SET NULL', mysql: 'INT UNSIGNED NULL' },
      { name: 'last_login', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'updated_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_staff_invited_by FOREIGN KEY (invited_by) REFERENCES staff(id) ON DELETE SET NULL'
    ],
    indexes: [
      { name: 'idx_staff_email', columns: ['email'] },
      { name: 'idx_staff_status', columns: ['status'] },
      { name: 'idx_staff_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'staff_invites',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'token_hash', sqlite: 'TEXT NOT NULL UNIQUE', mysql: 'CHAR(64) NOT NULL UNIQUE' },
      { name: 'name', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(150) NOT NULL' },
      { name: 'email', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(191) NOT NULL' },
      { name: 'role', sqlite: "TEXT NOT NULL CHECK(role IN ('moderator','super_admin'))", mysql: "ENUM('moderator','super_admin') NOT NULL" },
      { name: 'invited_by', sqlite: 'INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'expires_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL' },
      { name: 'used_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_invite_staff FOREIGN KEY (invited_by) REFERENCES staff(id) ON DELETE CASCADE'
    ],
    indexes: [
      { name: 'idx_invites_email', columns: ['email'] },
      { name: 'idx_invites_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'system_settings',
    columns: [
      { name: 'setting_key', sqlite: 'TEXT PRIMARY KEY', mysql: 'VARCHAR(100) NOT NULL PRIMARY KEY' },
      { name: 'setting_value', sqlite: 'TEXT NOT NULL', mysql: 'TEXT NOT NULL' },
      { name: 'updated_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' }
    ],
    indexes: []
  },
  {
    name: 'evidence_documents',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'user_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'doc_type', sqlite: "TEXT NOT NULL CHECK(doc_type IN ('government_id','school_id','org_permit'))", mysql: "ENUM('government_id','school_id','org_permit') NOT NULL" },
      { name: 'id_label', sqlite: 'TEXT', mysql: 'VARCHAR(120) NULL' },
      { name: 'masked_reference', sqlite: 'TEXT', mysql: 'VARCHAR(64) NULL' },
      { name: 'vault_filename', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'mime_type', sqlite: 'TEXT', mysql: 'VARCHAR(100) NULL' },
      { name: 'file_size', sqlite: 'INTEGER', mysql: 'INT UNSIGNED NULL' },
      { name: 'review_status', sqlite: "TEXT NOT NULL DEFAULT 'pending'", mysql: "ENUM('pending','verified','rejected') NOT NULL DEFAULT 'pending'" },
      { name: 'rejection_preset', sqlite: 'TEXT', mysql: 'VARCHAR(80) NULL' },
      { name: 'review_note', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'reviewed_by_type', sqlite: 'TEXT', mysql: 'VARCHAR(30) NULL' },
      { name: 'reviewed_by_id', sqlite: 'INTEGER', mysql: 'INT UNSIGNED NULL' },
      { name: 'uploaded_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'reviewed_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'delete_after', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'file_purged_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_evidence_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE'
    ],
    indexes: [
      { name: 'idx_evidence_status', columns: ['review_status'] },
      { name: 'idx_evidence_user', columns: ['user_id'] }
    ]
  },
  {
    name: 'events',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'org_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'title', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(200) NOT NULL' },
      { name: 'category', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(100) NOT NULL' },
      { name: 'location', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(191) NOT NULL' },
      { name: 'event_date', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(64) NOT NULL' },
      { name: 'end_time', sqlite: 'TEXT', mysql: 'VARCHAR(20) NULL' },
      { name: 'schedule_type', sqlite: "TEXT NOT NULL DEFAULT 'On-site Shift'", mysql: "VARCHAR(80) NOT NULL DEFAULT 'On-site Shift'" },
      { name: 'skills_needed', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'hours_credit', sqlite: 'INTEGER NOT NULL DEFAULT 4', mysql: 'INT UNSIGNED NOT NULL DEFAULT 4' },
      { name: 'capacity', sqlite: 'INTEGER NOT NULL DEFAULT 20', mysql: 'INT UNSIGNED NOT NULL DEFAULT 20' },
      { name: 'waitlist_enabled', sqlite: 'INTEGER NOT NULL DEFAULT 0', mysql: 'TINYINT(1) NOT NULL DEFAULT 0' },
      { name: 'what_to_bring', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'meeting_point', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'description', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'image_filename', sqlite: 'TEXT', mysql: 'VARCHAR(255) NULL' },
      { name: 'qr_version', sqlite: 'INTEGER NOT NULL DEFAULT 1', mysql: 'INT UNSIGNED NOT NULL DEFAULT 1' },
      { name: 'visibility', sqlite: "TEXT NOT NULL DEFAULT 'active'", mysql: "ENUM('draft','pending_approval','active','hidden') NOT NULL DEFAULT 'active'" },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'deleted_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_events_org FOREIGN KEY (org_id) REFERENCES users(id) ON DELETE CASCADE'
    ],
    indexes: [
      { name: 'idx_events_visibility', columns: ['visibility'] },
      { name: 'idx_events_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'applications',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'event_id', sqlite: 'INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'volunteer_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'interest_role', sqlite: 'TEXT', mysql: 'VARCHAR(120) NULL' },
      { name: 'status', sqlite: "TEXT NOT NULL DEFAULT 'pending'", mysql: "ENUM('pending','confirmed','declined','completed') NOT NULL DEFAULT 'pending'" },
      { name: 'logged_hours', sqlite: 'INTEGER NOT NULL DEFAULT 0', mysql: 'INT UNSIGNED NOT NULL DEFAULT 0' },
      { name: 'checked_in_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'checked_out_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'attendance_method', sqlite: 'TEXT', mysql: 'VARCHAR(40) NULL' },
      { name: 'attendance_status', sqlite: 'TEXT', mysql: 'VARCHAR(32) NULL' },
      { name: 'attendance_note', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'certificate_issued_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' },
      { name: 'certificate_code', sqlite: 'TEXT', mysql: 'VARCHAR(64) NULL' },
      { name: 'decision_note', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'updated_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_app_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE',
      'CONSTRAINT fk_app_volunteer FOREIGN KEY (volunteer_id) REFERENCES users(id) ON DELETE CASCADE',
      'UNIQUE KEY uq_event_volunteer (event_id, volunteer_id)'
    ],
    sqliteConstraints: [
      'UNIQUE(event_id, volunteer_id)'
    ],
    indexes: [
      { name: 'idx_app_status', columns: ['status'] },
      { name: 'idx_app_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'reports',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'reporter_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'reporter_role', sqlite: "TEXT NOT NULL CHECK(reporter_role IN ('volunteer','organization'))", mysql: "ENUM('volunteer','organization') NOT NULL" },
      { name: 'target_type', sqlite: "TEXT NOT NULL CHECK(target_type IN ('volunteer','organization','event'))", mysql: "ENUM('volunteer','organization','event') NOT NULL" },
      { name: 'target_id', sqlite: 'INTEGER NOT NULL', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'category', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(80) NOT NULL' },
      { name: 'description', sqlite: 'TEXT NOT NULL', mysql: 'TEXT NOT NULL' },
      { name: 'status', sqlite: "TEXT NOT NULL DEFAULT 'open'", mysql: "ENUM('open','under_review','resolved','dismissed') NOT NULL DEFAULT 'open'" },
      { name: 'assigned_staff_id', sqlite: 'INTEGER REFERENCES staff(id) ON DELETE SET NULL', mysql: 'INT UNSIGNED NULL' },
      { name: 'action_taken', sqlite: 'TEXT', mysql: 'VARCHAR(120) NULL' },
      { name: 'moderator_notes', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'updated_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' },
      { name: 'resolved_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_report_reporter FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE',
      'CONSTRAINT fk_report_staff FOREIGN KEY (assigned_staff_id) REFERENCES staff(id) ON DELETE SET NULL'
    ],
    indexes: [
      { name: 'idx_reports_status', columns: ['status'] },
      { name: 'idx_reports_target_id', columns: ['target_id'] },
      { name: 'idx_reports_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'appeals',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'user_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'related_action', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(120) NOT NULL' },
      { name: 'original_actor_staff_id', sqlite: 'INTEGER REFERENCES staff(id) ON DELETE SET NULL', mysql: 'INT UNSIGNED NULL' },
      { name: 'message', sqlite: 'TEXT NOT NULL', mysql: 'TEXT NOT NULL' },
      { name: 'status', sqlite: "TEXT NOT NULL DEFAULT 'pending'", mysql: "ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending'" },
      { name: 'decided_by', sqlite: 'INTEGER REFERENCES staff(id) ON DELETE SET NULL', mysql: 'INT UNSIGNED NULL' },
      { name: 'decision_note', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'decided_at', sqlite: 'TEXT', mysql: 'DATETIME NULL' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_appeal_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE',
      'CONSTRAINT fk_appeal_orig_staff FOREIGN KEY (original_actor_staff_id) REFERENCES staff(id) ON DELETE SET NULL',
      'CONSTRAINT fk_appeal_decided_staff FOREIGN KEY (decided_by) REFERENCES staff(id) ON DELETE SET NULL'
    ],
    indexes: [
      { name: 'idx_appeals_status', columns: ['status'] },
      { name: 'idx_appeals_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'notifications',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'user_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'type', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(60) NOT NULL' },
      { name: 'message', sqlite: 'TEXT NOT NULL', mysql: 'TEXT NOT NULL' },
      { name: 'is_read', sqlite: 'INTEGER NOT NULL DEFAULT 0', mysql: 'TINYINT(1) NOT NULL DEFAULT 0' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE'
    ],
    indexes: [
      { name: 'idx_notif_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'audit_log',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'actor_type', sqlite: "TEXT NOT NULL CHECK(actor_type IN ('staff','organization','volunteer','system'))", mysql: "ENUM('staff','organization','volunteer','system') NOT NULL" },
      { name: 'actor_id', sqlite: 'INTEGER', mysql: 'INT UNSIGNED NULL' },
      { name: 'actor_label', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(191) NOT NULL' },
      { name: 'action', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(120) NOT NULL' },
      { name: 'target', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(191) NOT NULL' },
      { name: 'reason', sqlite: 'TEXT', mysql: 'TEXT NULL' },
      { name: 'ip_address', sqlite: 'TEXT', mysql: 'VARCHAR(64) NULL' },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' }
    ],
    indexes: [
      { name: 'idx_audit_created_at', columns: ['created_at'] }
    ]
  },
  {
    name: 'rate_limits',
    columns: [
      { name: 'rate_key', sqlite: 'TEXT PRIMARY KEY', mysql: 'VARCHAR(191) NOT NULL PRIMARY KEY' },
      { name: 'attempts', sqlite: 'INTEGER NOT NULL DEFAULT 0', mysql: 'INT UNSIGNED NOT NULL DEFAULT 0' },
      { name: 'window_start', sqlite: 'INTEGER NOT NULL', mysql: 'BIGINT UNSIGNED NOT NULL' },
      { name: 'locked_until', sqlite: 'INTEGER NOT NULL DEFAULT 0', mysql: 'BIGINT UNSIGNED NOT NULL DEFAULT 0' }
    ],
    indexes: []
  },
  {
    name: 'opportunity_preferences',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'user_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'event_id', sqlite: 'INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'pref_type', sqlite: "TEXT NOT NULL CHECK(pref_type IN ('saved','hidden'))", mysql: "ENUM('saved','hidden') NOT NULL" },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_pref_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE',
      'CONSTRAINT fk_pref_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE',
      'UNIQUE KEY uq_user_event_pref (user_id, event_id)'
    ],
    sqliteConstraints: [
      'UNIQUE(user_id, event_id)'
    ],
    indexes: [
      { name: 'idx_pref_user', columns: ['user_id'] }
    ]
  },
  {
    name: 'org_team_members',
    columns: [
      { name: 'id', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', mysql: 'INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' },
      { name: 'org_id', sqlite: 'INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE', mysql: 'INT UNSIGNED NOT NULL' },
      { name: 'name', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(160) NOT NULL' },
      { name: 'email', sqlite: 'TEXT NOT NULL UNIQUE', mysql: 'VARCHAR(191) NOT NULL UNIQUE' },
      { name: 'password_hash', sqlite: 'TEXT NOT NULL', mysql: 'VARCHAR(255) NOT NULL' },
      { name: 'role', sqlite: "TEXT NOT NULL CHECK(role IN ('admin','scanner')) DEFAULT 'scanner'", mysql: "ENUM('admin','scanner') NOT NULL DEFAULT 'scanner'" },
      { name: 'status', sqlite: "TEXT NOT NULL CHECK(status IN ('active','disabled')) DEFAULT 'active'", mysql: "ENUM('active','disabled') NOT NULL DEFAULT 'active'" },
      { name: 'created_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
      { name: 'updated_at', sqlite: 'TEXT NOT NULL', mysql: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' }
    ],
    mysqlConstraints: [
      'CONSTRAINT fk_org_team_org FOREIGN KEY (org_id) REFERENCES users(id) ON DELETE CASCADE'
    ],
    indexes: [
      { name: 'idx_org_team_org_id', columns: ['org_id'] }
    ]
  }
];

export function generateSqliteDDL() {
  const statements = ['PRAGMA foreign_keys = ON;'];
  for (const table of SCHEMA_TABLES) {
    const colLines = table.columns.map(c => `  ${c.name} ${c.sqlite}`);
    if (table.sqliteConstraints) {
      colLines.push(...table.sqliteConstraints.map(c => `  ${c}`));
    }
    statements.push(`CREATE TABLE IF NOT EXISTS ${table.name} (\n${colLines.join(',\n')}\n);`);
    for (const idx of table.indexes || []) {
      statements.push(`CREATE INDEX IF NOT EXISTS ${idx.name} ON ${table.name}(${idx.columns.join(', ')});`);
    }
  }
  return statements.join('\n\n');
}

export function generateMysqlDDL({ includeDemoSeed = false } = {}) {
  const statements = [
    '-- Volunteer Hub MySQL Schema (Generated from single canonical schema)',
    '-- Compatible with MySQL 8.0+ / MariaDB 10.4+ (XAMPP)',
    'SET NAMES utf8mb4;',
    'SET FOREIGN_KEY_CHECKS = 0;',
    'CREATE DATABASE IF NOT EXISTS volunteer_hub CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;',
    'USE volunteer_hub;'
  ];

  for (const table of SCHEMA_TABLES) {
    const lines = table.columns.map(c => `  \`${c.name}\` ${c.mysql}`);
    if (table.mysqlConstraints) {
      lines.push(...table.mysqlConstraints.map(c => `  ${c}`));
    }
    for (const idx of table.indexes || []) {
      lines.push(`  INDEX \`${idx.name}\` (${idx.columns.map(col => `\`${col}\``).join(', ')})`);
    }
    statements.push(`CREATE TABLE IF NOT EXISTS \`${table.name}\` (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`);
  }

  statements.push("INSERT IGNORE INTO `system_settings` (`setting_key`, `setting_value`) VALUES ('require_staff_totp', '0'), ('id_retention_days', '30');");

  if (includeDemoSeed) {
    statements.push(
      '-- OPTIONAL DEMO DATA (DELETE BEFORE PRODUCTION)',
      "INSERT IGNORE INTO `users` (`id`, `email`, `password_hash`, `role`, `org_name`, `contact_person`, `org_address`, `phone`, `verification_status`, `account_status`) VALUES (1, 'demo.greenpilipinas@example.invalid', '$2b$10$demoPlaceholderHashNotForLogin00000000000000000000000', 'organization', 'Green Pilipinas', 'Maria Santos', 'Trece Martires, Cavite', '0917-000-1111', 'verified', 'active');",
      "INSERT IGNORE INTO `events` (`id`, `org_id`, `title`, `category`, `location`, `event_date`, `capacity`, `description`, `visibility`) VALUES (1, 1, 'Coastal Clean-Up Drive', 'Environment', 'Tanza, Cavite', '2026-11-10 07:00', 25, 'Community coastal cleanup and waste sorting initiative.', 'active'), (2, 1, 'Tree Planting Initiative', 'Environment', 'Dasmariñas, Cavite', '2026-11-18 06:30', 30, 'Native seedling planting at the watershed reserve.', 'active');"
    );
  }

  statements.push('SET FOREIGN_KEY_CHECKS = 1;');
  return statements.join('\n\n');
}

export function getSchemaContract() {
  return SCHEMA_TABLES.map(t => ({
    name: t.name,
    columns: t.columns.map(c => c.name)
  }));
}
