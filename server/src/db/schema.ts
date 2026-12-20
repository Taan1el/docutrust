import { DatabaseSync } from 'node:sqlite';

// Schema changes are numbered steps. PRAGMA user_version holds the number of
// the last step that ran, so each step runs once and in order. To change the
// schema, append a step; never edit one that has shipped.
const MIGRATIONS: Array<(db: DatabaseSync) => void> = [
  // 1: the original tables. Databases created before versioning have these
  // tables and user_version 0, and the IF NOT EXISTS clauses make this step a
  // no-op for them, so they are simply stamped as version 1.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS signers (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        public_key_pem TEXT,
        signature_hex TEXT,
        signed_at TEXT,
        ip_address TEXT,
        user_agent TEXT,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        actor_email TEXT,
        details_json TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_signers_document_id ON signers(document_id);
      CREATE INDEX IF NOT EXISTS idx_audit_document_id ON audit_events(document_id);
      CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
    `);
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

export function initializeSchema(db: DatabaseSync): void {
  const current = getSchemaVersion(db);
  if (current > SCHEMA_VERSION) {
    throw new Error(
      `The database uses schema version ${current}, but this build only knows version ${SCHEMA_VERSION}. Update DocuTrust or use another database file.`
    );
  }
  for (let version = current + 1; version <= SCHEMA_VERSION; version += 1) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      MIGRATIONS[version - 1](db);
      db.exec(`PRAGMA user_version = ${version};`);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}
