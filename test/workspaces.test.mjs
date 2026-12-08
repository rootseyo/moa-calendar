import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import {
  listWorkspaces, createWorkspace, getWorkspace, renameWorkspace,
  createWorkspaceInvite, revokeWorkspaceInvite, acceptWorkspaceInvite,
  updateWorkspaceMemberRole, removeWorkspaceMember, calendarWorkspaceFor,
  transferCalendarOwnership, joinCalendarWorkspaceAsGuest,
} from '../workspaces.mjs';
import { deleteUserAccount } from '../account-and-feeds.mjs';
import { english, translateSource } from '../public/translations.js';
import { japanese } from '../public/japanese.js';

const dbDir = new URL('../db/', import.meta.url);
const migrationFiles = readdirSync(dbDir).filter(f => f.endsWith('.sql')).sort();

async function setup({ until } = {}) {
  const pg = new PGlite();
  for (const file of migrationFiles) {
    if (until && file >= until) break;
    await pg.exec(readFileSync(new URL(file, dbDir), 'utf8'));
  }
  const one = async (sql, ...params) => (await pg.query(sql, params)).rows[0];
  const all = async (sql, ...params) => (await pg.query(sql, params)).rows;
  const transaction = async fn => {
    await pg.query('BEGIN');
    try {
      const value = await fn({ query: (s, p = []) => pg.query(s, p) });
      await pg.query('COMMIT');
      return value;
    } catch (error) {
      await pg.query('ROLLBACK');
      throw error;
    }
  };
  return { pg, one, all, transaction };
}

const LEGACY_037_EVENT_ASSIGNEES = `BEGIN;

ALTER TABLE events ADD COLUMN assignee_id text;
ALTER TABLE events ADD CONSTRAINT events_assignee_membership
 FOREIGN KEY (calendar_id, assignee_id) REFERENCES members(calendar_id, user_id);
CREATE INDEX events_assignee_idx ON events(calendar_id, assignee_id) WHERE assignee_id IS NOT NULL;

CREATE FUNCTION clear_departing_member_assignments() RETURNS trigger LANGUAGE plpgsql AS \$\$
BEGIN
 UPDATE events SET assignee_id = NULL, version = version + 1
  WHERE calendar_id = OLD.calendar_id AND assignee_id = OLD.user_id;
 RETURN OLD;
END;
\$\$;

CREATE TRIGGER clear_departing_member_assignments
 BEFORE DELETE ON members FOR EACH ROW EXECUTE FUNCTION clear_departing_member_assignments();

COMMIT;
`;

const rejectsWith = (promise, status) => assert.rejects(promise, error => error.status === status);

test('040 migration backfills one personal workspace per existing user and keeps calendars with their owner', async () => {
  const { pg, one, all } = await setup({ until: '040' });
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('u1','민수'),('u2','지영'),('u3','현우')");
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('c1','가족','u1','fam'),('c2','회사','u1','work'),('c3','지영 캘린더','u2','jy')");
    await pg.query("INSERT INTO members VALUES('c1','u1','owner'),('c1','u2','editor'),('c2','u1','owner'),('c3','u2','owner')");

    await pg.exec(readFileSync(new URL('040_workspaces.sql', dbDir), 'utf8'));

    const workspaces = await all('SELECT kind, personal_user_id FROM workspaces ORDER BY personal_user_id');
    assert.deepEqual(workspaces, [
      { kind: 'personal', personal_user_id: 'u1' },
      { kind: 'personal', personal_user_id: 'u2' },
      { kind: 'personal', personal_user_id: 'u3' },
    ]);
    const roles = await all('SELECT user_id, role FROM workspace_members ORDER BY user_id');
    assert.deepEqual(roles, [{ user_id: 'u1', role: 'admin' }, { user_id: 'u2', role: 'admin' }, { user_id: 'u3', role: 'admin' }]);
    const calendars = await all(
      'SELECT c.id, w.personal_user_id FROM calendars c JOIN workspaces w ON w.id = c.workspace_id ORDER BY c.id'
    );
    assert.deepEqual(calendars, [
      { id: 'c1', personal_user_id: 'u1' },
      { id: 'c2', personal_user_id: 'u1' },
      { id: 'c3', personal_user_id: 'u2' },
    ]);
    // Calendar-level sharing is untouched: u2 is still an editor of u1's family calendar.
    assert.equal((await one("SELECT role FROM members WHERE calendar_id='c1' AND user_id='u2'")).role, 'editor');

    // Re-running the migration is a no-op.
    await pg.exec(readFileSync(new URL('040_workspaces.sql', dbDir), 'utf8'));
    assert.equal((await one('SELECT count(*)::int AS n FROM workspaces')).n, 3);

    // Existing insert paths that do not know about workspaces still work.
    await pg.query("INSERT INTO users(id, name) VALUES('u4','새 사용자')");
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('c4','새 캘린더','u4','new')");
    const created = await one("SELECT w.kind, w.personal_user_id FROM calendars c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = 'c4'");
    assert.deepEqual(created, { kind: 'personal', personal_user_id: 'u4' });
    await assert.rejects(pg.query("UPDATE calendars SET workspace_id = NULL WHERE id = 'c4'"));
  } finally {
    await pg.close();
  }
});

test('team workspace lifecycle: invites, roles, last-admin guard, guests and removal', async () => {
  const db = await setup();
  const { pg, one, all, transaction } = db;
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('admin','관리자'),('alice','앨리스'),('bob','밥'),('outsider','외부인')");
    const personal = (await listWorkspaces({ all, userId: 'admin' }))[0];
    assert.equal(personal.kind, 'personal');

    await rejectsWith(createWorkspace({ transaction, userId: 'admin', name: '  ' }), 400);
    const team = await createWorkspace({ transaction, userId: 'admin', name: 'Acme Cleaning' });
    assert.deepEqual((await listWorkspaces({ all, userId: 'admin' })).map(w => [w.kind, w.role]), [['personal', 'admin'], ['team', 'admin']]);

    // Personal workspaces never take members.
    await rejectsWith(createWorkspaceInvite({ transaction, actorId: 'admin', workspaceId: personal.id, role: 'member' }), 400);

    const memberInvite = await createWorkspaceInvite({ transaction, actorId: 'admin', workspaceId: team.id, role: 'member' });
    const guestInvite = await createWorkspaceInvite({ transaction, actorId: 'admin', workspaceId: team.id, role: 'guest' });
    assert.notEqual(memberInvite.id, memberInvite.token, 'only the hash is stored');
    assert.equal((await one('SELECT count(*)::int AS n FROM workspace_invites WHERE token = $1', memberInvite.token)).n, 0);
    await rejectsWith(createWorkspaceInvite({ transaction, actorId: 'alice', workspaceId: team.id, role: 'member' }), 403);

    assert.equal((await acceptWorkspaceInvite({ transaction, userId: 'alice', token: memberInvite.token })).id, team.id);
    await acceptWorkspaceInvite({ transaction, userId: 'bob', token: guestInvite.token });
    // Re-using a guest link never downgrades an existing member.
    await acceptWorkspaceInvite({ transaction, userId: 'alice', token: guestInvite.token });
    await rejectsWith(acceptWorkspaceInvite({ transaction, userId: 'bob', token: 'nope' }), 404);
    await rejectsWith(acceptWorkspaceInvite({ transaction, userId: 'bob', token: memberInvite.token, now: memberInvite.expires + 1 }), 404);

    const detail = await getWorkspace({ one, all, userId: 'admin', workspaceId: team.id });
    assert.deepEqual(detail.members.map(m => [m.id, m.role]), [['admin', 'admin'], ['alice', 'member'], ['bob', 'guest']]);
    assert.equal(detail.invites.length, 2);
    assert.equal((await getWorkspace({ one, all, userId: 'bob', workspaceId: team.id })).invites.length, 0, 'non-admins do not see invites');
    await rejectsWith(getWorkspace({ one, all, userId: 'outsider', workspaceId: team.id }), 403);

    await revokeWorkspaceInvite({ transaction, actorId: 'admin', workspaceId: team.id, inviteId: guestInvite.id });
    assert.equal((await getWorkspace({ one, all, userId: 'admin', workspaceId: team.id })).invites.length, 1);

    await rejectsWith(renameWorkspace({ transaction, actorId: 'alice', workspaceId: team.id, name: 'x' }), 403);
    await renameWorkspace({ transaction, actorId: 'admin', workspaceId: team.id, name: 'Acme Co' });
    assert.equal((await one('SELECT name FROM workspaces WHERE id = $1', team.id)).name, 'Acme Co');

    // Calendar creation: members yes, guests no, outsiders no, default is personal.
    const create = userId => transaction(client => calendarWorkspaceFor({ client, userId, workspaceId: team.id }));
    assert.equal(await create('alice'), team.id);
    await rejectsWith(create('bob'), 403);
    await rejectsWith(create('outsider'), 403);
    const aliceDefault = await transaction(client => calendarWorkspaceFor({ client, userId: 'alice', workspaceId: null }));
    assert.equal(aliceDefault, (await one("SELECT id FROM workspaces WHERE personal_user_id = 'alice'")).id);

    // Role changes and the last-admin guard.
    await rejectsWith(updateWorkspaceMemberRole({ transaction, actorId: 'admin', workspaceId: team.id, targetUserId: 'admin', role: 'member' }), 400);
    await rejectsWith(updateWorkspaceMemberRole({ transaction, actorId: 'admin', workspaceId: team.id, targetUserId: 'bob', role: 'owner' }), 400);
    await rejectsWith(updateWorkspaceMemberRole({ transaction, actorId: 'alice', workspaceId: team.id, targetUserId: 'bob', role: 'member' }), 403);
    await updateWorkspaceMemberRole({ transaction, actorId: 'admin', workspaceId: team.id, targetUserId: 'alice', role: 'admin' });
    await updateWorkspaceMemberRole({ transaction, actorId: 'alice', workspaceId: team.id, targetUserId: 'admin', role: 'member' });
    await rejectsWith(removeWorkspaceMember({ transaction, actorId: 'alice', workspaceId: team.id, targetUserId: 'alice' }), 400);

    // Removing a member also ends their access to the workspace's calendars, but not to others.
    await pg.query("INSERT INTO calendars(id, name, owner, slug, workspace_id) VALUES('team-cal','현장 일정','alice','crew',$1)", [team.id]);
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('alice-own','앨리스 개인','alice','alice-own')");
    await pg.query("INSERT INTO members VALUES('team-cal','alice','owner'),('team-cal','bob','viewer'),('alice-own','alice','owner'),('alice-own','bob','editor')");
    await rejectsWith(removeWorkspaceMember({ transaction, actorId: 'bob', workspaceId: team.id, targetUserId: 'admin' }), 403);
    const removed = await removeWorkspaceMember({ transaction, actorId: 'alice', workspaceId: team.id, targetUserId: 'bob' });
    assert.deepEqual(removed.calendars, ['team-cal']);
    assert.deepEqual((await all("SELECT calendar_id FROM members WHERE user_id = 'bob'")).map(r => r.calendar_id), ['alice-own']);
    assert.ok(await one("SELECT 1 FROM removed_members WHERE calendar_id = 'team-cal' AND user_id = 'bob'"));
    // A member who owns a workspace calendar cannot be removed until ownership moves.
    await updateWorkspaceMemberRole({ transaction, actorId: 'alice', workspaceId: team.id, targetUserId: 'admin', role: 'admin' });
    await rejectsWith(removeWorkspaceMember({ transaction, actorId: 'admin', workspaceId: team.id, targetUserId: 'alice' }), 409);
    // Anyone can leave on their own.
    await updateWorkspaceMemberRole({ transaction, actorId: 'admin', workspaceId: team.id, targetUserId: 'admin', role: 'admin' });
    await rejectsWith(removeWorkspaceMember({ transaction, actorId: 'admin', workspaceId: personal.id, targetUserId: 'admin' }), 400);
  } finally {
    await pg.close();
  }
});

test('account deletion moves handed-over calendars out of the personal workspace and keeps team workspaces administered', async () => {
  const { pg, one, all, transaction } = await setup();
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('leaver','떠나는 사람'),('heir','이어받는 사람'),('crew','팀원')");
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('shared','공유','leaver','shared'),('solo','혼자','leaver','solo')");
    await pg.query("INSERT INTO members VALUES('shared','leaver','owner'),('shared','heir','editor'),('solo','leaver','owner')");
    const team = await createWorkspace({ transaction, userId: 'leaver', name: 'Studio' });
    const invite = await createWorkspaceInvite({ transaction, actorId: 'leaver', workspaceId: team.id, role: 'member' });
    await acceptWorkspaceInvite({ transaction, userId: 'crew', token: invite.token });

    await deleteUserAccount({ transaction, userId: 'leaver' });

    const shared = await one("SELECT c.owner, w.personal_user_id FROM calendars c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = 'shared'");
    assert.deepEqual(shared, { owner: 'heir', personal_user_id: 'heir' });
    assert.equal(await one("SELECT 1 FROM calendars WHERE id = 'solo'"), undefined);
    assert.equal(await one("SELECT 1 FROM workspaces WHERE personal_user_id = 'leaver'"), undefined);
    assert.deepEqual(await all('SELECT user_id, role FROM workspace_members WHERE workspace_id = $1', team.id), [{ user_id: 'crew', role: 'admin' }]);
  } finally {
    await pg.close();
  }
});

test('workspace settings UI is wired and translated to English and Japanese', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const pages = readFileSync(new URL('../public-pages.mjs', import.meta.url), 'utf8');
  assert.match(html, /data-settings-section="workspaces"/);
  assert.match(html, /data-settings-panel="workspaces"/);
  assert.match(html, /<option value="workspaces">/);
  assert.match(html, /id="create-workspace-select"/);
  assert.match(app, /workspaces:\{title:'워크스페이스 관리'/);
  assert.match(app, /\/api\/workspace-invites\//);
  assert.match(pages, /\|workspaces\)\)\?/);
  assert.match(pages, /invite\\\/\(\?:workspace\\\/\)\?/);

  const keys = [
    '워크스페이스 관리', '새 팀 워크스페이스', '워크스페이스 만들기', '멤버', '게스트', '관리자', '개인 워크스페이스',
    '워크스페이스 멤버', '멤버 초대', '워크스페이스에는 관리자가 한 명 이상 있어야 합니다.',
    '게스트는 워크스페이스에 캘린더를 만들 수 없습니다.', '이 워크스페이스에 접근할 권한이 없습니다.',
  ];
  for (const key of keys) {
    assert.ok(english[key], `missing English for ${key}`);
    assert.ok(japanese[key], `missing Japanese for ${key}`);
  }
  // Every Korean string the server can throw from the workspace module has both translations.
  const source = readFileSync(new URL('../workspaces.mjs', import.meta.url), 'utf8');
  for (const [, message] of source.matchAll(/httpError\(\d+, '([^']+)'\)/g)) {
    assert.ok(english[message], `missing English for ${message}`);
    assert.ok(japanese[message], `missing Japanese for ${message}`);
  }
  // Translations are spliced into single-quoted JS source by translateSource.
  const workspaceKeys = Object.keys(english).filter(key => key.includes('워크스페이스') || key.includes('멤버') || key.includes('게스트'));
  for (const key of workspaceKeys) {
    assert.ok(!english[key].includes("'"), `apostrophe in English for ${key}`);
    assert.ok(japanese[key] && !japanese[key].includes("'"), `missing or unsafe Japanese for ${key}`);
  }
  const translated = translateSource(html);
  assert.match(translated, />Workspace settings</);
  assert.match(translated, />Create workspace<\/button>/);
  const translatedJa = translateSource(html, 'ja');
  assert.match(translatedJa, />ワークスペース管理</);
  assert.match(translatedJa, />ワークスペースを作成<\/button>/);
});

test('039 event assignees re-applies cleanly on databases that ran it as 037, and 040 follows', async () => {
  const pg = new PGlite();
  try {
    for (const file of migrationFiles) {
      if (file >= '039') break;
      await pg.exec(readFileSync(new URL(file, dbDir), 'utf8'));
    }
    // Exactly what production may already have run as db/037_event_assignees.sql.
    await pg.exec(LEGACY_037_EVENT_ASSIGNEES);
    await pg.exec(readFileSync(new URL('039_event_assignees.sql', dbDir), 'utf8'));
    await pg.exec(readFileSync(new URL('039_event_assignees.sql', dbDir), 'utf8'));
    await pg.exec(readFileSync(new URL('040_workspaces.sql', dbDir), 'utf8'));
    const constraints = (await pg.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'events_assignee_membership'")).rows[0].n;
    assert.equal(constraints, 1);
    const triggers = (await pg.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'clear_departing_member_assignments'")).rows[0].n;
    assert.equal(triggers, 1);

    // Removing a workspace member clears their event assignments through the 039 trigger.
    await pg.query("INSERT INTO users(id, name) VALUES('boss','사장'),('staff','직원')");
    const transaction = async fn => { await pg.query('BEGIN'); try { const v = await fn({ query: (s, p = []) => pg.query(s, p) }); await pg.query('COMMIT'); return v; } catch (e) { await pg.query('ROLLBACK'); throw e; } };
    const team = await createWorkspace({ transaction, userId: 'boss', name: 'Salon' });
    const invite = await createWorkspaceInvite({ transaction, actorId: 'boss', workspaceId: team.id, role: 'member' });
    await acceptWorkspaceInvite({ transaction, userId: 'staff', token: invite.token });
    await pg.query("INSERT INTO calendars(id, name, owner, slug, workspace_id) VALUES('shifts','근무표','boss','shifts',$1)", [team.id]);
    await pg.query("INSERT INTO members VALUES('shifts','boss','owner'),('shifts','staff','editor')");
    await pg.query(`INSERT INTO events(id, calendar_id, title, start, "end", color, assignee_id) VALUES('e1','shifts','오픈','2026-12-08T09:00','2026-12-08T13:00','sage','staff')`);
    await removeWorkspaceMember({ transaction, actorId: 'boss', workspaceId: team.id, targetUserId: 'staff' });
    assert.equal((await pg.query("SELECT assignee_id FROM events WHERE id = 'e1'")).rows[0].assignee_id, null);
  } finally {
    await pg.close();
  }
});

test('043 adds team calendar owners who are outside the workspace as members, idempotently', async () => {
  const { pg, all, transaction } = await setup({ until: '043' });
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('boss','사장'),('stranger','외부 관리자'),('visitor','게스트 관리자'),('crew','팀원'),('solo','개인')");
    const team = await createWorkspace({ transaction, userId: 'boss', name: 'Legacy' });
    for (const [userId, role] of [['visitor', 'guest'], ['crew', 'member']]) {
      const invite = await createWorkspaceInvite({ transaction, actorId: 'boss', workspaceId: team.id, role });
      await acceptWorkspaceInvite({ transaction, userId, token: invite.token });
    }
    await pg.query(
      "INSERT INTO calendars(id, name, owner, slug, workspace_id) VALUES('a','A','stranger','cal-a',$1),('b','B','visitor','cal-b',$1),('c','C','crew','cal-c',$1)",
      [team.id]
    );
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('p','P','solo','cal-p')");
    await pg.query("INSERT INTO members VALUES('a','stranger','owner'),('b','visitor','owner'),('c','crew','owner'),('p','solo','owner'),('p','stranger','editor')");
    const sql = readFileSync(new URL('043_team_calendar_owners_in_workspace.sql', dbDir), 'utf8');
    await pg.exec(sql);
    await pg.exec(sql);
    const roles = await all('SELECT user_id, role FROM workspace_members WHERE workspace_id = $1 ORDER BY user_id', team.id);
    assert.deepEqual(roles, [
      { user_id: 'boss', role: 'admin' },
      { user_id: 'crew', role: 'member' },
      { user_id: 'stranger', role: 'member' },
      { user_id: 'visitor', role: 'member' },
    ]);
    // Calendars stay where they were; personal workspaces are untouched.
    assert.deepEqual((await all("SELECT id FROM calendars WHERE workspace_id = $1 ORDER BY id", team.id)).map(r => r.id), ['a', 'b', 'c']);
    assert.deepEqual(await all("SELECT user_id FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id WHERE w.personal_user_id = 'solo'"), [{ user_id: 'solo' }]);
  } finally {
    await pg.close();
  }
});

test('team calendar ownership transfer and account deletion only hand calendars to workspace admins and members', async () => {
  const { pg, one, all, transaction } = await setup();
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('lead','리더'),('mate','동료'),('visitor','게스트'),('stranger','외부인')");
    const team = await createWorkspace({ transaction, userId: 'lead', name: 'Ops' });
    for (const [userId, role] of [['mate', 'member'], ['visitor', 'guest']]) {
      const invite = await createWorkspaceInvite({ transaction, actorId: 'lead', workspaceId: team.id, role });
      await acceptWorkspaceInvite({ transaction, userId, token: invite.token });
    }
    await pg.query("INSERT INTO calendars(id, name, owner, slug, workspace_id) VALUES('ops','운영','lead','ops',$1)", [team.id]);
    await pg.query("INSERT INTO members VALUES('ops','lead','owner'),('ops','visitor','editor'),('ops','stranger','editor')");

    await rejectsWith(transferCalendarOwnership({ transaction, actorId: 'lead', calendarId: 'ops', targetUserId: 'stranger' }), 409);
    await rejectsWith(transferCalendarOwnership({ transaction, actorId: 'lead', calendarId: 'ops', targetUserId: 'visitor' }), 409);
    await rejectsWith(transferCalendarOwnership({ transaction, actorId: 'visitor', calendarId: 'ops', targetUserId: 'lead' }), 403);
    await rejectsWith(transferCalendarOwnership({ transaction, actorId: 'lead', calendarId: 'ops', targetUserId: 'mate' }), 404);

    // The guest joining as calendar participant keeps the guest role.
    await transaction(client => joinCalendarWorkspaceAsGuest({ client, calendarId: 'ops', userId: 'visitor' }));
    await transaction(client => joinCalendarWorkspaceAsGuest({ client, calendarId: 'ops', userId: 'mate' }));
    assert.equal((await one('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', team.id, 'mate')).role, 'member');

    // Account deletion skips the guest and outsider and hands the calendar to a workspace member.
    await updateWorkspaceMemberRole({ transaction, actorId: 'lead', workspaceId: team.id, targetUserId: 'mate', role: 'admin' });
    await deleteUserAccount({ transaction, userId: 'lead' });
    assert.deepEqual(await one("SELECT owner, workspace_id FROM calendars WHERE id = 'ops'"), { owner: 'mate', workspace_id: team.id });
    assert.deepEqual(await all("SELECT user_id, role FROM members WHERE calendar_id = 'ops' ORDER BY user_id"), [
      { user_id: 'mate', role: 'owner' }, { user_id: 'stranger', role: 'editor' }, { user_id: 'visitor', role: 'editor' },
    ]);
  } finally {
    await pg.close();
  }
});
