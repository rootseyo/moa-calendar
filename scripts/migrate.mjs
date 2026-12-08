import { db } from '../db.mjs';
import { runMigrations } from './migrations.mjs';

try {
  await runMigrations({ exec: sql => db.query(sql), query: (sql, params) => db.query(sql, params) });
} finally {
  if (db) await db.end();
}
