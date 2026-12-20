import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { defaultDbPath } from '../config.js';

export const BUSY_TIMEOUT_MS = 5000;

export function createDatabase(dbPath?: string): DatabaseSync {
  const finalPath = dbPath || defaultDbPath;

  // path.dirname(':memory:') resolves harmlessly to '.', which always
  // exists, so in-memory databases (used by the test suite) skip this.
  const dir = path.dirname(finalPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(finalPath);
  // Per-connection settings: none of these are stored in the database file
  // (except the journal mode), so every connection has to set them again.
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  return db;
}
