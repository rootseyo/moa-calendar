// Dumps the calendar database to a private folder outside the service directory.
// Usage: node --env-file=.env scripts/backup-db.mjs [folder]
// Restore: pg_restore --no-owner --no-privileges --exit-on-error -d <empty database> <file>
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const KEEP_DAYS = 14;
const FILE = /^moa-calendar-\d{8}T\d{6}Z\.dump$/;

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');
const folder = resolve(process.argv[2] || join(homedir(), 'backups', 'moa-calendar'));
process.umask(0o077);
mkdirSync(folder, { recursive: true });
chmodSync(folder, 0o700);

// The password goes through the environment: command lines are visible to every user on the server.
const url = new URL(process.env.DATABASE_URL);
const env = {
  ...process.env,
  PGHOST: url.hostname,
  PGPORT: url.port || '5432',
  PGUSER: decodeURIComponent(url.username),
  PGPASSWORD: decodeURIComponent(url.password),
  PGDATABASE: url.pathname.slice(1),
};
const run = (command, args) => {
  const result = spawnSync(command, args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr.trim()}`);
  return result.stdout;
};

const name = `moa-calendar-${new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '')}.dump`;
const target = join(folder, name);
const partial = `${target}.partial`;
try {
  run('pg_dump', ['--format=custom', '--no-password', `--file=${partial}`]);
  // A dump that cannot be listed, or lacks the events, must not count as a backup.
  if (!/ TABLE DATA public events /.test(run('pg_restore', ['--list', partial]))) throw new Error('The dump has no events table.');
  renameSync(partial, target);
} finally {
  rmSync(partial, { force: true });
}

// Only reached after a good backup, so repeated failures never use up the old ones.
const oldest = Date.now() - KEEP_DAYS * 86_400_000;
const expired = readdirSync(folder).filter(file => FILE.test(file) && file !== name && statSync(join(folder, file)).mtimeMs < oldest);
for (const file of expired) rmSync(join(folder, file));
console.log(`Backed up ${target} (${statSync(target).size} bytes), removed ${expired.length} older than ${KEEP_DAYS} days.`);
