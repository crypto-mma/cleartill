import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

-- ============================================================
-- LIVE MAINNET LEDGER TABLES (physically isolated from sim_*)
-- ============================================================
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_memo TEXT NOT NULL,
  item_note TEXT NOT NULL DEFAULT '',
  base_amount_stroops TEXT NOT NULL,
  micro_tag_stroops TEXT NOT NULL,
  expected_amount_stroops TEXT NOT NULL,
  paid_amount_stroops TEXT NOT NULL DEFAULT '0',
  status TEXT NOT NULL,
  match_mode TEXT,
  merchant_address TEXT NOT NULL,
  store_name TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  late_grace_until_ms INTEGER NOT NULL,
  settled_at_ms INTEGER,
  refund_note TEXT NOT NULL DEFAULT '',
  receipt_sha256 TEXT,
  receipt_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_status_exp ON orders(status, expires_at_ms);
CREATE INDEX IF NOT EXISTS idx_orders_memo ON orders(order_memo);
CREATE INDEX IF NOT EXISTS idx_orders_expected ON orders(expected_amount_stroops);

CREATE TABLE IF NOT EXISTS order_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  tx_hash TEXT NOT NULL,
  op_id TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  amount_stroops TEXT NOT NULL,
  memo_type TEXT NOT NULL DEFAULT 'none',
  memo TEXT NOT NULL DEFAULT '',
  match_mode TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(tx_hash, op_id)
);

CREATE INDEX IF NOT EXISTS idx_order_payments_order ON order_payments(order_id);

CREATE TABLE IF NOT EXISTS unmatched_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_hash TEXT NOT NULL,
  op_id TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  amount_stroops TEXT NOT NULL,
  memo_type TEXT NOT NULL DEFAULT 'none',
  memo TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  linked_order_id TEXT,
  resolution_note TEXT NOT NULL DEFAULT '',
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(tx_hash, op_id)
);

CREATE TABLE IF NOT EXISTS quarantined_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_hash TEXT NOT NULL,
  op_id TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  amount_stroops TEXT NOT NULL,
  memo_type TEXT NOT NULL DEFAULT 'none',
  memo TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(tx_hash, op_id, reason)
);

-- ============================================================
-- SIMULATED PREVIEW TABLES (completely separate physical tables)
-- ============================================================
CREATE TABLE IF NOT EXISTS sim_sessions (
  session_id TEXT PRIMARY KEY,
  created_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sim_orders (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  order_memo TEXT NOT NULL,
  item_note TEXT NOT NULL DEFAULT '',
  base_amount_stroops TEXT NOT NULL,
  micro_tag_stroops TEXT NOT NULL,
  expected_amount_stroops TEXT NOT NULL,
  paid_amount_stroops TEXT NOT NULL DEFAULT '0',
  status TEXT NOT NULL,
  match_mode TEXT,
  merchant_address TEXT NOT NULL,
  store_name TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  late_grace_until_ms INTEGER NOT NULL,
  settled_at_ms INTEGER,
  refund_note TEXT NOT NULL DEFAULT '',
  receipt_sha256 TEXT,
  receipt_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_sim_orders_session_status ON sim_orders(session_id, status, expires_at_ms);
CREATE INDEX IF NOT EXISTS idx_sim_orders_session_memo ON sim_orders(session_id, order_memo);

CREATE TABLE IF NOT EXISTS sim_order_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES sim_orders(id) ON DELETE CASCADE,
  tx_hash TEXT NOT NULL,
  op_id TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  amount_stroops TEXT NOT NULL,
  memo_type TEXT NOT NULL DEFAULT 'none',
  memo TEXT NOT NULL DEFAULT '',
  match_mode TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(session_id, tx_hash, op_id)
);

CREATE INDEX IF NOT EXISTS idx_sim_order_payments_order ON sim_order_payments(order_id);

CREATE TABLE IF NOT EXISTS sim_unmatched_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  op_id TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  amount_stroops TEXT NOT NULL,
  memo_type TEXT NOT NULL DEFAULT 'none',
  memo TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  linked_order_id TEXT,
  resolution_note TEXT NOT NULL DEFAULT '',
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(session_id, tx_hash, op_id)
);

CREATE TABLE IF NOT EXISTS sim_quarantined_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  op_id TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  amount_stroops TEXT NOT NULL,
  memo_type TEXT NOT NULL DEFAULT 'none',
  memo TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  recorded_at_ms INTEGER NOT NULL,
  UNIQUE(session_id, tx_hash, op_id, reason)
);
`;

export function openDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  return db;
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value, nowMs = Date.now()) {
  db.prepare(`
    INSERT INTO settings (key, value, updated_at_ms)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms
  `).run(key, String(value), nowMs);
}

export function getAllSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const row of rows) {
    out[row.key] = row.value;
  }
  return out;
}

export function touchSimSession(db, sessionId, nowMs = Date.now()) {
  db.prepare(`
    INSERT INTO sim_sessions (session_id, created_at_ms, last_seen_ms)
    VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET last_seen_ms = excluded.last_seen_ms
  `).run(sessionId, nowMs, nowMs);
}

export function cleanupExpiredSimSessions(db, ttlMs = 24 * 60 * 60 * 1000, nowMs = Date.now()) {
  const cutoff = nowMs - ttlMs;
  const expired = db.prepare('SELECT session_id FROM sim_sessions WHERE last_seen_ms < ?').all(cutoff);
  if (expired.length === 0) return 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of expired) {
      const sid = row.session_id;
      db.prepare('DELETE FROM sim_order_payments WHERE session_id = ?').run(sid);
      db.prepare('DELETE FROM sim_orders WHERE session_id = ?').run(sid);
      db.prepare('DELETE FROM sim_unmatched_events WHERE session_id = ?').run(sid);
      db.prepare('DELETE FROM sim_quarantined_events WHERE session_id = ?').run(sid);
      db.prepare('DELETE FROM sim_sessions WHERE session_id = ?').run(sid);
    }
    db.exec('COMMIT');
    return expired.length;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function clearSimSession(db, sessionId) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM sim_order_payments WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM sim_orders WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM sim_unmatched_events WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM sim_quarantined_events WHERE session_id = ?').run(sessionId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function laneTables(lane) {
  if (lane === 'live') {
    return {
      isSim: false,
      orders: 'orders',
      payments: 'order_payments',
      unmatched: 'unmatched_events',
      quarantined: 'quarantined_events'
    };
  }
  return {
    isSim: true,
    orders: 'sim_orders',
    payments: 'sim_order_payments',
    unmatched: 'sim_unmatched_events',
    quarantined: 'sim_quarantined_events'
  };
}
