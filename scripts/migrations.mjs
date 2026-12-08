import { readdir, readFile } from 'node:fs/promises';

const defaultDir = new URL('../db/', import.meta.url);

// Applies every db/NNN_*.sql whose number is not yet in schema_migrations.
// `exec(sql)` runs a multi-statement script; `query(sql, params)` runs one statement.
export async function runMigrations({ exec, query, dir = defaultDir, log = console.log }) {
  await query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  const appliedRows = (await query('SELECT version FROM schema_migrations')).rows;
  const applied = new Set(appliedRows.map(r => Number(r.version)));

  const files = (await readdir(dir))
    .filter(f => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const match = file.match(/^(\d+)_/);
    if (!match) continue;
    const version = Number(match[1]);
    if (applied.has(version)) continue;

    log(`Applying migration ${version} (${file})...`);
    await exec(await readFile(new URL(file, dir), 'utf8'));
    await query('INSERT INTO schema_migrations(version) VALUES($1) ON CONFLICT DO NOTHING', [version]);
    log(`Migration ${version} applied successfully.`);
  }

  log('All database migrations up to date.');
}
