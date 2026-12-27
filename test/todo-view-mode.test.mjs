import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const sql = file => readFileSync(new URL(`../db/${file}.sql`, import.meta.url), 'utf8');

test('view mode: existing members keep the calendar, new sign-ups choose once', async () => {
  const db = new PGlite();
  try {
    await db.exec(sql('001_initial'));
    await db.exec("INSERT INTO users(id,name) VALUES ('existing','Existing')");
    await db.exec(sql('041_user_view_mode'));
    await db.exec("INSERT INTO users(id,name) VALUES ('new','New')");
    const modes = Object.fromEntries((await db.query('SELECT id,view_mode FROM users')).rows.map(r => [r.id, r.view_mode]));
    assert.deepEqual(modes, {existing: 'calendar', new: null});
    await db.exec("UPDATE users SET view_mode='todo' WHERE id='new'");
    await assert.rejects(db.exec("UPDATE users SET view_mode='kanban' WHERE id='new'"));
  } finally {
    await db.close();
  }
});

test('server exposes and saves the view mode on /api/me', () => {
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /viewMode:user\.view_mode===undefined\?'calendar':user\.view_mode/);
  assert.match(server, /\['calendar','todo'\]\.includes\(b\.viewMode\)/);
});

test('completed_at is stamped when a task is finished, kept on edits and cleared on reopen', async () => {
  const db = new PGlite();
  try {
    for (const f of ['001_initial', '034_messages_and_task_board']) await db.exec(sql(f));
    await db.exec(`INSERT INTO users(id,name) VALUES ('u','U');
      INSERT INTO calendars(id,name,owner) VALUES ('c','C','u');
      INSERT INTO task_board_cards(id,calendar_id,status,title,updated_at) VALUES
        ('old','c','done','Old',  '2026-01-15T10:00:00Z'),
        ('open','c','todo','Open', '2026-01-15T10:00:00Z');`);
    await db.exec(sql('042_task_completed_at'));
    const at = async id => (await db.query('SELECT completed_at FROM task_board_cards WHERE id=$1', [id])).rows[0].completed_at;

    assert.equal((await at('old')).toISOString(), '2026-01-15T10:00:00.000Z', 'existing done cards are backfilled');
    assert.equal(await at('open'), null);

    await db.exec("UPDATE task_board_cards SET status='done' WHERE id='open'");
    const finished = await at('open');
    assert.ok(finished instanceof Date);

    await db.exec("UPDATE task_board_cards SET title='Renamed' WHERE id='open'");
    assert.equal((await at('open')).getTime(), finished.getTime(), 'editing a done card keeps its completion time');

    await db.exec("UPDATE task_board_cards SET status='in_progress' WHERE id='open'");
    assert.equal(await at('open'), null, 'reopening clears it');

    await db.exec("INSERT INTO task_board_cards(id,calendar_id,status,title) VALUES ('new','c','done','New')");
    assert.ok(await at('new'));
  } finally {
    await db.close();
  }
});

test('migrate applies view_mode and completed_at on a database that already recorded version 37', async () => {
  const {readdirSync} = await import('node:fs');
  const {runMigrations} = await import('../scripts/migrations.mjs');
  const db = new PGlite();
  try {
    const dir = new URL('../db/', import.meta.url);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
      if (file >= '037') break;
      await db.exec(readFileSync(new URL(file, dir), 'utf8'));
    }
    // Production ran the event-assignee migration as db/037_event_assignees.sql, so version 37 is taken.
    await db.exec(`ALTER TABLE events ADD COLUMN assignee_id text;
      INSERT INTO schema_migrations(version) VALUES(37);
      INSERT INTO users(id,name) VALUES ('existing','Existing');`);

    await runMigrations({exec: s => db.exec(s), query: (s, p) => db.query(s, p), log: () => {}});

    const column = async (table, name) => (await db.query(
      'SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2', [table, name])).rows.length === 1;
    assert.ok(await column('users', 'view_mode'), 'users.view_mode exists');
    assert.ok(await column('task_board_cards', 'completed_at'), 'task_board_cards.completed_at exists');
    assert.equal((await db.query("SELECT view_mode FROM users WHERE id='existing'")).rows[0].view_mode, 'calendar');
    const versions = (await db.query('SELECT version FROM schema_migrations WHERE version >= 37 ORDER BY version')).rows.map(r => r.version);
    assert.deepEqual(versions, [37, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);

    await runMigrations({exec: s => db.exec(s), query: (s, p) => db.query(s, p), log: () => {}});
  } finally {
    await db.close();
  }
});
