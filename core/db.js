// The database: MySQL, a separate server (the "db" container in the stack; see docker-compose.yml). Settings: DB_* (core/config.js).
// Every query is async: `await q('SELECT * FROM users WHERE id = ?').get(id)`. .get = one row (or undefined), .all = rows,
// .run = { changes, lastInsertRowid }. Tables are created on the first start; newer columns are added when they are missing.
import { createHash } from 'node:crypto';
import mysql from 'mysql2/promise';
import { DB } from './config.js';

export const pool = mysql.createPool({
  host: DB.host, port: DB.port, user: DB.user, password: DB.password, database: DB.name,
  charset: 'utf8mb4', timezone: 'Z', connectionLimit: 10, waitForConnections: true,
  stringifyObjects: true, // an object passed as a value is only ever text, never part of the SQL. Several statements in one query are off (the default).
  supportBigNumbers: true, bigNumberStrings: false,
  // Encrypted by default. The server's own certificate is accepted unless DB_TLS_VERIFY=on: inside the stack's private network it is made locally.
  ssl: DB.tls ? { rejectUnauthorized: DB.verifyTls } : undefined,
});

// SQLite let undefined stand for NULL; MySQL needs null.
const nulls = (args) => args.map((v) => (v === undefined ? null : v));

// A statement on the pool, or on one transaction's connection.
export const q = (sql, conn = pool) => ({
  get: async (...args) => (await conn.query(sql, nulls(args)))[0][0],
  all: async (...args) => (await conn.query(sql, nulls(args)))[0],
  run: async (...args) => {
    const [res] = await conn.query(sql, nulls(args));
    return { changes: res.affectedRows ?? 0, lastInsertRowid: res.insertId ?? 0 };
  },
});

// A schema change: one statement, no values. Nothing is returned.
export const exec = async (sql, conn = pool) => { await conn.query(sql); };

// Runs fn(tx) in one transaction: committed if fn finishes, rolled back if it throws. tx(sql) works like q(sql).
export async function transaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn((sql) => q(sql, conn));
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

// Every table, in the order they are created (a table comes after the tables it refers to). Backups use the same order.
const SCHEMA = [
['users', `CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass TEXT NOT NULL,                       -- scrypt hash, never the password itself
  admin INT NOT NULL DEFAULT 0,             -- 1 = full admin
  vatsim TEXT, ivao TEXT, simbrief TEXT,
  apikey VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, -- sha256 of the key the ACARS app logs in with
  created BIGINT NOT NULL) ENGINE=InnoDB`],
['sessions', `CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,   -- sha256 of the browser's cookie (auth.js)
  user_id INT NOT NULL,
  expires BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['routes', `CREATE TABLE IF NOT EXISTS routes (
  id INT AUTO_INCREMENT PRIMARY KEY, flight TEXT NOT NULL, dep TEXT NOT NULL, arr TEXT NOT NULL,
  aircraft TEXT NOT NULL, active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['bookings', `CREATE TABLE IF NOT EXISTS bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  route_id INT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'booked',   -- booked | flown | cancelled
  created BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (route_id) REFERENCES routes(id)) ENGINE=InnoDB`],
['pireps', `CREATE TABLE IF NOT EXISTS pireps (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  booking_id INT,
  flight TEXT NOT NULL, dep TEXT NOT NULL, arr TEXT NOT NULL, aircraft TEXT,
  flight_time_min INT NOT NULL, fuel_kg DOUBLE, landing_rate DOUBLE,
  network VARCHAR(32) NOT NULL,             -- VATSIM | IVAO | Offline | Claim
  status VARCHAR(32) NOT NULL DEFAULT 'pending',   -- pending | accepted | rejected
  created BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['pirep_comments', `CREATE TABLE IF NOT EXISTS pirep_comments ( -- comments on a PIREP by its pilot and staff (pireps.js addComment)
  id INT AUTO_INCREMENT PRIMARY KEY,
  pirep_id INT NOT NULL,
  user_id INT,                              -- who wrote it; null once their account is deleted
  staff INT NOT NULL DEFAULT 0,             -- 1: written by staff (the pilot sees "vQFA staff", not who)
  action VARCHAR(16),                       -- accepted | rejected: the note that came with a decision or a change of decision
  body TEXT NOT NULL, created BIGINT NOT NULL,
  FOREIGN KEY (pirep_id) REFERENCES pireps(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL) ENGINE=InnoDB`],
['positions', `CREATE TABLE IF NOT EXISTS positions (       -- latest ACARS position per pilot, for the live map
  user_id INT PRIMARY KEY,
  callsign TEXT NOT NULL, lat DOUBLE, lon DOUBLE, alt DOUBLE, gs DOUBLE, hdg DOUBLE, dep TEXT, arr TEXT,
  updated BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['aircraft', `CREATE TABLE IF NOT EXISTS aircraft (
  id INT AUTO_INCREMENT PRIMARY KEY, type TEXT NOT NULL, reg VARCHAR(32) NOT NULL UNIQUE, name TEXT,
  active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['airports', `CREATE TABLE IF NOT EXISTS airports (
  id INT AUTO_INCREMENT PRIMARY KEY, icao VARCHAR(8) NOT NULL UNIQUE, name TEXT NOT NULL, country TEXT,
  hub INT NOT NULL DEFAULT 0) ENGINE=InnoDB`],
['tours', `CREATE TABLE IF NOT EXISTS tours (
  id INT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL,
  legs TEXT NOT NULL,                       -- "YSSY-YMML,YMML-YBBN"
  description TEXT, active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['events', `CREATE TABLE IF NOT EXISTS events (
  id INT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, starts BIGINT NOT NULL,
  dep TEXT, arr TEXT, link TEXT, description TEXT) ENGINE=InnoDB`],
['notams', `CREATE TABLE IF NOT EXISTS notams (          -- Admin > NOTAMs: notices to pilots (closures, events, operations), shown on /notams
  id INT AUTO_INCREMENT PRIMARY KEY, title TEXT NOT NULL, body TEXT, airport TEXT,
  starts BIGINT NOT NULL, ends BIGINT, active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['resources', `CREATE TABLE IF NOT EXISTS resources (       -- Admin > Resources: links pilots may find useful (liveries, scenery, tools), shown on /resources
  id INT AUTO_INCREMENT PRIMARY KEY, title TEXT NOT NULL, link TEXT NOT NULL, category VARCHAR(40) NOT NULL DEFAULT 'Other',
  description TEXT, active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['holidays', `CREATE TABLE IF NOT EXISTS holidays (        -- days of leave a pilot has booked (75 a year), see members/profile.js
  id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, starts DATE NOT NULL, days INT NOT NULL,
  INDEX holidays_user (user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['network_requests', `CREATE TABLE IF NOT EXISTS network_requests (  -- a pilot asked for a flying network we don't list; staff delete it once handled (Admin > Network requests)
  id INT AUTO_INCREMENT PRIMARY KEY, network TEXT NOT NULL, pilot TEXT, created BIGINT NOT NULL DEFAULT 0,
  user_id INT NULL,                         -- the pilot who asked: removed with their account
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['review_rules', `CREATE TABLE IF NOT EXISTS review_rules (   -- which flights go to staff review: see core/review.js, Admin > Review rules
  \`key\` VARCHAR(64) PRIMARY KEY, enabled INT NOT NULL, percent DOUBLE NOT NULL, threshold DOUBLE) ENGINE=InnoDB`],
['review_custom_rules', `CREATE TABLE IF NOT EXISTS review_custom_rules (  -- rules staff add at Admin > Review rules: one flight field tested against a value
  id INT AUTO_INCREMENT PRIMARY KEY, label TEXT NOT NULL, field VARCHAR(32) NOT NULL, op VARCHAR(2) NOT NULL,
  value VARCHAR(64) NOT NULL, percent DOUBLE NOT NULL, action VARCHAR(16) NOT NULL DEFAULT 'review') ENGINE=InnoDB`],
['airspaces', `CREATE TABLE IF NOT EXISTS airspaces (       -- circles for the "entered an airspace" review rule
  id INT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, lat DOUBLE NOT NULL, lon DOUBLE NOT NULL, radius_nm DOUBLE NOT NULL,
  active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['track', `CREATE TABLE IF NOT EXISTS track (           -- the path of a flight in progress (ACARS positions); deleted when it's filed
  user_id INT NOT NULL,
  callsign TEXT NOT NULL, lat DOUBLE NOT NULL, lon DOUBLE NOT NULL, at BIGINT NOT NULL,
  INDEX track_user (user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['announced', `CREATE TABLE IF NOT EXISTS announced (       -- ACARS versions already announced to members, so each goes out once
  version VARCHAR(64) PRIMARY KEY, at BIGINT NOT NULL, \`by\` INT) ENGINE=InnoDB`],
['partners', `CREATE TABLE IF NOT EXISTS partners (       -- shown on /partners
  id INT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, link TEXT, description TEXT,
  active INT NOT NULL DEFAULT 1) ENGINE=InnoDB`],
['partner_images', `CREATE TABLE IF NOT EXISTS partner_images (  -- a partner's logo, uploaded in Admin > Partners and served at /partners/image
  partner_id INT PRIMARY KEY,
  type TEXT NOT NULL,                       -- image/png, image/jpeg or image/webp, from the file's own first bytes
  data LONGBLOB NOT NULL,                   -- in the database, so backups and restores carry the logos too
  updated BIGINT NOT NULL,                  -- ms; part of the picture's address, so a new logo shows straight away
  FOREIGN KEY (partner_id) REFERENCES partners(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['passkeys', `CREATE TABLE IF NOT EXISTS passkeys (        -- see api/passkeys.js
  id VARCHAR(1500) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,   -- the credential id the browser gives (base64url)
  user_id INT NOT NULL,
  public_key BLOB NOT NULL,                 -- SPKI DER; public, not a secret
  alg INT NOT NULL,                         -- COSE algorithm: -7 ES256, -257 RS256, -8 Ed25519
  sign_count INT NOT NULL DEFAULT 0,        -- a count that goes backwards means a cloned key
  name TEXT, created BIGINT NOT NULL, last_used BIGINT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['errors', `CREATE TABLE IF NOT EXISTS errors (          -- error log, see errors.js; read at Admin > Errors
  id INT AUTO_INCREMENT PRIMARY KEY, code VARCHAR(32) NOT NULL, at BIGINT NOT NULL,
  where_ TEXT NOT NULL,                     -- the page ("POST /verify") or job ("daily backup")
  user_id INT,                              -- who hit it, if logged in (no foreign key: keep the entry if the pilot is deleted)
  message TEXT, stack TEXT) ENGINE=InnoDB`],
['system_checks', `CREATE TABLE IF NOT EXISTS system_checks ( -- issues found in filed flights' data (checks.js), read at Admin > System checks
  id INT AUTO_INCREMENT PRIMARY KEY,
  check_key VARCHAR(190) NOT NULL UNIQUE,   -- the issue, plus the simulator and aircraft when it depends on them
  kind VARCHAR(64) NOT NULL, message TEXT NOT NULL, sim TEXT, aircraft TEXT,
  count INT NOT NULL DEFAULT 1, first_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
  pirep_id INT) ENGINE=InnoDB`],
['places', `CREATE TABLE IF NOT EXISTS places (         -- airport coordinates from aviationweather.gov, for the booking globe
  icao VARCHAR(8) PRIMARY KEY, name TEXT, lat DOUBLE NOT NULL, lon DOUBLE NOT NULL) ENGINE=InnoDB`],
['ranks', `CREATE TABLE IF NOT EXISTS ranks (           -- Admin > Ranks: a pilot holds the highest rank whose hours and points they have
  id INT AUTO_INCREMENT PRIMARY KEY, name TEXT NOT NULL, min_hours DOUBLE NOT NULL, min_points INT NOT NULL DEFAULT 0,
  discord_role_id TEXT) ENGINE=InnoDB`],
['app_logins', `CREATE TABLE IF NOT EXISTS app_logins (      -- one row per vQFA ACARS app logged in (see auth.js); token = sha256 of what the app holds
  token VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  user_id INT NOT NULL,
  created BIGINT NOT NULL, last_used BIGINT NOT NULL,
  expires BIGINT NOT NULL,                  -- moves on with each use: APP_DAYS without use ends it
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['flight_messages', `CREATE TABLE IF NOT EXISTS flight_messages ( -- what a pilot sends from ACARS during a flight (go-around, diversion...); core/flight-messages.js
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  pirep_id INT,                             -- set when the flight is filed
  dep TEXT, arr TEXT,                       -- the flight it was sent from
  kind VARCHAR(32) NOT NULL,                -- go_around | diversion | maintenance | other
  body TEXT NOT NULL,
  created BIGINT NOT NULL,
  staff_reply TEXT,                         -- answer from staff: shown to the pilot in ACARS and on the dashboard
  replied BIGINT,
  replied_by INT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (pirep_id) REFERENCES pireps(id) ON DELETE SET NULL,
  FOREIGN KEY (replied_by) REFERENCES users(id) ON DELETE SET NULL) ENGINE=InnoDB`],
['transfers', `CREATE TABLE IF NOT EXISTS transfers (       -- a pilot's request to bring their hours and points over from vAMSYS; see web/pages/members/transfer.js
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  old_id TEXT,                              -- their vAMSYS pilot ID, as they typed it
  hours DOUBLE NOT NULL, points INT NOT NULL, -- what they asked for
  proof TEXT NOT NULL,                      -- link to a screenshot of their vAMSYS profile
  note TEXT,                                -- from the pilot
  status VARCHAR(32) NOT NULL DEFAULT 'pending',   -- pending | changes | approved | rejected
  approved_hours DOUBLE, approved_points INT, -- what staff approved (may differ from what was asked); counts towards rank
  staff_note TEXT,                          -- why it was rejected or what to change; shown to the pilot
  reviewed_by INT, reviewed BIGINT,
  created BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`],
['settings', `CREATE TABLE IF NOT EXISTS settings (        -- site settings changed in the admin panel, e.g. inactivity reminders (Admin > Settings)
  \`key\` VARCHAR(64) PRIMARY KEY, value TEXT) ENGINE=InnoDB`],
['departments', `CREATE TABLE IF NOT EXISTS departments (     -- Admin > Staff structure: staff departments, e.g. Flight Operations
  id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL UNIQUE,
  flight_ops INT NOT NULL DEFAULT 0,        -- 1 = its staff manage the review rules (Admin > Review rules, Airspaces)
  discord_role_id TEXT,                     -- optional: members with this Discord role are in the department
  sort INT NOT NULL DEFAULT 0) ENGINE=InnoDB`],
['staff_positions', `CREATE TABLE IF NOT EXISTS staff_positions ( -- staff positions in a department; the staff hierarchy (/staff) lists them by level
  id INT AUTO_INCREMENT PRIMARY KEY, title TEXT NOT NULL,
  department_id INT,
  level INT NOT NULL DEFAULT 5,             -- 1 = top of the hierarchy (CEO)
  role VARCHAR(16),                         -- 'ceo' | 'dceo' | null: the CEO and DCEO change Admin > Settings
  user_id INT,                              -- who holds it (null = vacant)
  sort INT NOT NULL DEFAULT 0,
  FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL) ENGINE=InnoDB`],
['app_connect', `CREATE TABLE IF NOT EXISTS app_connect (       -- ACARS app logins waiting for the pilot to type their code: see core/app-connect.js
  token VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,   -- sha256 of the secret the app holds
  code VARCHAR(16) NOT NULL,                -- what the pilot types, without the dash
  user_id INT,                              -- set once the pilot typed the code on the website
  expires BIGINT NOT NULL,
  INDEX app_connect_code (code)) ENGINE=InnoDB`],
['login_failures', `CREATE TABLE IF NOT EXISTS login_failures (  -- login throttle, see auth.js
  email VARCHAR(254) PRIMARY KEY, count INT NOT NULL,
  \`until\` BIGINT NOT NULL) ENGINE=InnoDB`], // end of the 15-minute window, ms
];
export const TABLE_NAMES = SCHEMA.map(([name]) => name);

const columnExists = async (table, column) => (await q(`SELECT 1 AS found FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`).get(table, column)) !== undefined;

// Columns added after the first release. Added only if missing, so older databases upgrade in place.
async function addColumn(table, column, definition) {
  if (!(await columnExists(table, column))) await exec(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
}
async function addIndex(table, name, columns, unique = false) {
  const found = await q(`SELECT 1 AS found FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`).get(table, name);
  if (!found) await exec(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX \`${name}\` ON \`${table}\` (${columns})`);
}
// One-off conversions are recorded in settings, so they run once (see hashOldSessions below).
const flagSet = async (key) => (await q('SELECT value FROM settings WHERE `key` = ?').get(key)) !== undefined;
const setFlag = (key) => q("INSERT INTO settings (`key`, value) VALUES (?, '1') ON DUPLICATE KEY UPDATE value = '1'").run(key);

async function createSchema() {
  for (const [, sql] of SCHEMA) await exec(sql);
  await addColumn('users', 'perms', 'TEXT');                    // manual staff permissions, "pireps,events"
  await addColumn('users', 'discord_id', 'VARCHAR(32)');
  await addColumn('users', 'discord_perms', 'TEXT');            // permissions from Discord roles
  await addColumn('users', 'suspended', 'INT NOT NULL DEFAULT 0');
  await addColumn('users', 'terms_accepted', 'BIGINT');         // when they agreed to the terms (ms); null = joined before terms existed
  await addColumn('users', 'email_verified', 'BIGINT');         // when they confirmed their email with a code (ms); null = not yet
  await addColumn('users', 'email_code', 'VARCHAR(64)');        // sha256 of the code we last emailed, until it's used
  await addColumn('users', 'email_code_sent', 'BIGINT');        // when it was sent (ms); codes last 15 minutes
  await addColumn('users', 'google_id', 'VARCHAR(255)');
  await addColumn('users', 'reset_token', 'VARCHAR(64)');       // sha256 of the emailed password-reset link token, until used
  await addColumn('users', 'reset_sent', 'BIGINT');             // when it was sent (ms); links last 1 hour
  await addColumn('users', 'totp_secret', 'TEXT');              // authenticator-app secret; null = 2FA off
  await addColumn('users', 'totp_last', 'BIGINT');              // last 2FA time step used, so a code can't be reused
  await addColumn('users', 'location', 'TEXT');                 // airport the pilot is at: set by each filed flight and by jumpseats
  await addColumn('ranks', 'honorary', 'INT NOT NULL DEFAULT 0'); // 1 = given to staff, never earned by hours (e.g. Staff Team)
  await addColumn('users', 'imperial', 'INT NOT NULL DEFAULT 0');           // 1 = show weights in pounds and distances in feet/miles
  await addColumn('users', 'pref_network', 'VARCHAR(16) NULL');              // VATSIM | IVAO | Offline
  await addColumn('users', 'ofp_format', 'VARCHAR(16) NULL');                // how the dashboard shows the SimBrief plan: summary | full
  await addColumn('aircraft', 'simbrief', 'TEXT NULL');                      // SimBrief airframe/profile link or id for this aircraft
  // Admin form fields modelled on vamsys (Admin > Routes / Fleet / Airports / NOTAMs). All optional.
  await addColumn('routes', 'dep_time', 'VARCHAR(5) NULL');      // scheduled departure, UTC HH:MM
  await addColumn('routes', 'arr_time', 'VARCHAR(5) NULL');      // scheduled arrival, UTC HH:MM
  await addColumn('routes', 'flight_level', 'INT NULL');         // planned cruise level, e.g. 350
  await addColumn('routes', 'cost_index', 'INT NULL');           // planned cost index, 0-999
  await addColumn('routes', 'alternate', 'VARCHAR(4) NULL');     // planned alternate airport (ICAO)
  await addColumn('routes', 'pax_load', 'INT NULL');             // passenger load factor, percent
  await addColumn('routes', 'remarks', 'TEXT NULL');             // notes for pilots (shown on the route list)
  await addColumn('aircraft', 'selcal', 'VARCHAR(5) NULL');      // e.g. AB-CD
  await addColumn('aircraft', 'fin', 'VARCHAR(10) NULL');        // fin number
  await addColumn('aircraft', 'remarks', 'TEXT NULL');           // staff notes, not shown to pilots
  await addColumn('airports', 'alternates', 'VARCHAR(60) NULL'); // preferred alternates, comma list of ICAO codes
  await addColumn('notams', 'kind', "VARCHAR(12) NOT NULL DEFAULT 'info'"); // info | warning | closure: the badge on /notams
  await addColumn('users', 'show_honorary', 'INT NOT NULL DEFAULT 1'); // a staff member's choice: show the honorary rank instead of the earned one
  await addColumn('users', 'rank_id', 'INT');                   // rank last synced to Discord (negative for staff, see discordRank), so role calls happen only when it changes
  await addColumn('sessions', 'unlocked', 'BIGINT NULL'); // until when (ms) this login has entered the password/2FA code for account settings
  await addColumn('sessions', 'totp_ok', 'INT NOT NULL DEFAULT 0'); // 1 once this login passed a second factor (2FA code, or it was a passkey)
  await addColumn('pireps', 'source', "VARCHAR(16) NOT NULL DEFAULT 'acars'"); // acars | claim | jumpseat (0 min, 0 points)
  await addColumn('pireps', 'proof', 'TEXT');                   // link a pilot gives with a manual claim
  await addColumn('flight_messages', 'closed', 'BIGINT');       // when its flight was aborted or a new one started (ms): it never goes with a later PIREP
  await addColumn('positions', 'briefed', 'BIGINT');            // when the 30-minutes-out Discord message went to this flight (ms)
  await addColumn('pireps', 'aircraft_title', 'TEXT');          // the simulator's aircraft name incl. livery (MSFS/P3D/FSX), for the new-livery rule
  await addColumn('pireps', 'points', 'INT');                   // see pointsFor in review.js; only accepted flights count
  await addColumn('pireps', 'review_reasons', 'TEXT');          // why it went to staff review, e.g. "Landing -720 fpm; First flight in B789"
  await addColumn('pireps', 'reviewed_by', 'INT');              // staff member who accepted/rejected it; they can't also overturn their own rejection
  await addColumn('pireps', 'reject_reason', 'TEXT');           // shown to the pilot and sent to them on Discord
  await addColumn('pireps', 'landing_lat', 'DOUBLE');           // where ACARS saw the touchdown; null for claims and older apps
  await addColumn('pireps', 'landing_lon', 'DOUBLE');
  await addColumn('pireps', 'landing_g', 'DOUBLE');             // ACARS touchdown telemetry, all null for claims and older apps
  await addColumn('pireps', 'landing_pitch', 'DOUBLE');         // degrees
  await addColumn('pireps', 'landing_roll', 'DOUBLE');
  await addColumn('pireps', 'touchdowns', 'INT');               // more than 1 = bounced
  await addColumn('pireps', 'sim_rate_max', 'DOUBLE');          // 1 = normal speed
  await addColumn('pireps', 'paused_s', 'INT');                 // seconds paused between blocks-off and landing
  await addColumn('pireps', 'slew', 'INT');                     // 1/0 flags
  await addColumn('pireps', 'refuelled', 'INT');                // fuel rose 50 kg or more in the air
  await addColumn('pireps', 'crashed', 'INT');
  await addColumn('pireps', 'gear_up', 'INT');
  await addColumn('pireps', 'fuel_out_kg', 'DOUBLE');           // fuel at blocks-off, compared with the SimBrief plan
  await addColumn('pireps', 'fuel_in_kg', 'DOUBLE');            // fuel at touchdown
  await addColumn('pireps', 'landed_nm', 'INT');                // touchdown distance from the arrival airport, worked out when filed
  await addColumn('pireps', 'autoland', 'INT');                  // 1 = ACARS saw the autopilot on at touchdown; the pilot is asked why
  await addColumn('pireps', 'autoland_answer', 'TEXT');          // the pilot's reason, for staff reviewing the flight
  await addColumn('pireps', 'score', 'INT');                     // flight score 0-100 (score.js); null for claims, jumpseats and older flights
  await addColumn('pireps', 'score_notes', 'TEXT');             // JSON [{ text, points }]: what lost points
  await addColumn('pireps', 'events', 'MEDIUMTEXT');            // ACARS flight log as JSON (300 entries can pass TEXT's 64 KB): lights, flaps, gear, engines... (pireps.js flightEvents)
  // Emails (notify.js). Accounts that existed before the welcome email are marked as welcomed, so they aren't sent one now.
  if (!(await columnExists('users', 'welcomed'))) {
    await addColumn('users', 'welcomed', 'BIGINT');             // when the welcome email went (ms)
    await exec('UPDATE users SET welcomed = created');
  }
  await addColumn('users', 'inactive_emailed', 'BIGINT');       // last "we miss you" email (ms), see remindInactive in notify.js
  await addColumn('users', 'discord_roles', 'TEXT');
  await addColumn('users', 'discord_nick', 'VARCHAR(16)');
  await addColumn('staff_positions', 'discord_role_id', 'VARCHAR(32)'); // Discord role the bot gives whoever holds this position (external.js discordStaff)       // the pilot's own choice of Discord nickname (Profile): full | first | staff; null = the site default            // their Discord role IDs at last login, "123,456": department membership
  await addColumn('review_rules', 'action', "VARCHAR(16) NOT NULL DEFAULT 'review'"); // review | reject
  await addColumn('airspaces', 'fir', 'VARCHAR(8)');             // the FIR code the centre was looked up from (Admin > Airspaces), if any
  await addColumn('partners', 'discount_code', 'TEXT');         // optional: a code members can use with the partner, shown on /partners
  await addIndex('users', 'users_discord', 'discord_id', true);
  await addIndex('users', 'users_google', 'google_id', true);
  // A new site starts with the usual departments and the CEO and DCEO positions (vacant); full admins change them.
  if (!(await flagSet('staff_seeded'))) {
    for (const [i, [name, flightOps]] of [['Executive', 0], ['Flight Operations', 1], ['Human Resources', 0], ['Events', 0]].entries()) {
      await q('INSERT IGNORE INTO departments (name, flight_ops, sort) VALUES (?, ?, ?)').run(name, flightOps, i);
    }
    const idOf = async (name) => (await q('SELECT id FROM departments WHERE name = ?').get(name))?.id ?? null;
    const pos = q('INSERT INTO staff_positions (title, department_id, level, role, sort) VALUES (?, ?, ?, ?, ?)');
    await pos.run('Chief Executive Officer (CEO)', await idOf('Executive'), 1, 'ceo', 0);
    await pos.run('Deputy Chief Executive Officer (DCEO)', await idOf('Executive'), 2, 'dceo', 1);
    await pos.run('Director of Flight Operations', await idOf('Flight Operations'), 3, null, 2);
    await setFlag('staff_seeded');
  }
}

// sessions.token holds the sha256 of the browser's cookie (see auth.js). Sessions started before that stored the cookie
// itself: they're converted once, so nobody is logged out by the change. The "sessions_hashed" flag records that it ran.
export async function hashOldSessions() {
  if (await flagSet('sessions_hashed')) return 0;
  const rows = await q('SELECT token FROM sessions').all();
  await transaction(async (tx) => {
    for (const { token } of rows) await tx('UPDATE sessions SET token = ? WHERE token = ?').run(createHash('sha256').update(token).digest('hex'), token);
    await setFlag('sessions_hashed');
  });
  return rows.length;
}

// users.apikey holds the sha256 of the pilot's API key (see auth.js). Keys made before that were stored as they are:
// converted once, so clients already using a key keep working. The "apikeys_hashed" flag records that it ran.
export async function hashOldApiKeys() {
  if (await flagSet('apikeys_hashed')) return 0;
  const rows = await q('SELECT id, apikey FROM users').all();
  await transaction(async (tx) => {
    for (const { id, apikey } of rows) await tx('UPDATE users SET apikey = ? WHERE id = ?').run(createHash('sha256').update(apikey).digest('hex'), id);
    await setFlag('apikeys_hashed');
  });
  return rows.length;
}

// The website and the API can start at the same time on a new database: a MySQL lock lets one of them change the schema at a time.
const schemaLock = await pool.getConnection();
try {
  await schemaLock.query("SELECT GET_LOCK('vqfa_schema', 120)");
  await createSchema();
  await hashOldSessions();
  await hashOldApiKeys();
} finally {
  await schemaLock.query("SELECT RELEASE_LOCK('vqfa_schema')");
  schemaLock.release();
}
