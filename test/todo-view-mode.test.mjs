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
    await db.exec(sql('037_user_view_mode'));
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
    await db.exec(sql('038_task_completed_at'));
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
