import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase, BUSY_TIMEOUT_MS } from '../src/db/database.js';
import { initializeSchema, getSchemaVersion, SCHEMA_VERSION } from '../src/db/schema.js';

const dirs: string[] = [];
function tempDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docutrust-db-'));
  dirs.push(dir);
  return path.join(dir, 'test.db');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function pragma(db: DatabaseSync, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>;
  return Object.values(row)[0];
}

describe('database connection settings', () => {
  it('sets WAL, synchronous NORMAL, a busy timeout and foreign keys on the connection', () => {
    const db = createDatabase(tempDb());
    expect(pragma(db, 'journal_mode')).toBe('wal');
    expect(pragma(db, 'synchronous')).toBe(1);
    expect(pragma(db, 'busy_timeout')).toBe(BUSY_TIMEOUT_MS);
    expect(pragma(db, 'foreign_keys')).toBe(1);
    db.close();
  });

  it('refuses a signer row that points at a missing document', () => {
    const db = createDatabase(':memory:');
    initializeSchema(db);
    expect(() =>
      db
        .prepare("INSERT INTO signers (id, document_id, name, email, role, status) VALUES ('s1', 'missing', 'A', 'a@b.co', 'r', 'PENDING')")
        .run()
    ).toThrow(/FOREIGN KEY/i);
    db.close();
  });
});

describe('schema versions', () => {
  it('stamps a new database with the current version and can run twice', () => {
    const db = createDatabase(':memory:');
    initializeSchema(db);
    initializeSchema(db);
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION);
    db.close();
  });

  it('upgrades a database from before versioning and keeps its rows', () => {
    const file = tempDb();
    // The layout shipped in 1.1.1: the same tables, user_version never set.
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT);
      CREATE TABLE signers (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL,
        status TEXT NOT NULL, public_key_pem TEXT, signature_hex TEXT, signed_at TEXT, ip_address TEXT, user_agent TEXT,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE);
      CREATE TABLE audit_events (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, action TEXT NOT NULL, actor_name TEXT NOT NULL,
        actor_email TEXT, details_json TEXT NOT NULL, timestamp TEXT NOT NULL,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE);
      INSERT INTO documents VALUES ('doc_old', 'Old title', 'Old text', 'abc', 'PENDING_SIGNATURES', 't', 't', NULL);
    `);
    expect(getSchemaVersion(legacy)).toBe(0);
    legacy.close();

    const db = createDatabase(file);
    initializeSchema(db);
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION);
    const row = db.prepare('SELECT title FROM documents WHERE id = ?').get('doc_old') as { title: string };
    expect(row.title).toBe('Old title');
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'").all();
    expect(indexes).toHaveLength(3);
    db.close();
  });

  it('refuses a database written by a newer version', () => {
    const db = createDatabase(':memory:');
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1};`);
    expect(() => initializeSchema(db)).toThrow(/schema version/);
    db.close();
  });
});
