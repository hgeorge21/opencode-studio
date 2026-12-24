import { createRequire } from 'node:module';

export interface SqlStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

export interface SqlDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

const require = createRequire(import.meta.url);

/**
 * Opens SQLite using `bun:sqlite` under Bun (primary Linux runtime)
 * or built-in `node:sqlite` under Node.js 22+ (local dev/test),
 * avoiding C++ native addon build failures across platforms.
 */
export function openSqlite(dbPath: string): SqlDatabase {
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

  if (isBun) {
    const bunSqlite = require('bun:sqlite') as {
      Database: new (path: string, opts?: { create?: boolean }) => {
        exec(sql: string): void;
        query(sql: string): SqlStatement;
        close(): void;
      };
    };
    const db = new bunSqlite.Database(dbPath, { create: true });
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    return {
      exec: (sql: string) => db.exec(sql),
      prepare: (sql: string) => db.query(sql),
      close: () => db.close(),
    };
  }

  const nodeSqlite = require('node:sqlite') as {
    DatabaseSync: new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): SqlStatement;
      close(): void;
    };
  };
  const db = new nodeSqlite.DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    close: () => db.close(),
  };
}
