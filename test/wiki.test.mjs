import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeWikiDate, parseWikiLine, writeWikiLine} from '../public/wiki.js';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createSandboxStore} from '../public/sandbox.js';
import {handleWikiPosts} from '../wiki-posts.mjs';

test('Wiki recognizes checkboxes at the beginning of a line', () => {
  assert.deepEqual(parseWikiLine('- [X] 예약 확인'), {
    kind:'task', checked:true, parts:['예약 확인'],
  });
  const inline = parseWikiLine('Memo [] later');
  assert.equal(inline.kind,'text');
  assert.deepEqual(inline.parts,['Memo ',{checkbox:false},' later']);
  assert.equal(parseWikiLine('h1. 今月の予定').kind,'h1');
  assert.equal(parseWikiLine('## Agenda').kind,'h2');
  assert.equal(parseWikiLine('- Agenda').kind,'bullet');
  const ordinary = 'Email me@example.com or visit https://example.com';
  assert.deepEqual(parseWikiLine(ordinary).parts,[ordinary]);
});

test('Wiki saves dates and multiple mentions in their original order', () => {
  const member = {name:'田中 (編集)', id:'local:123'};
  const line = {kind:'task', checked:true, parts:[
    '', {member}, ' 예약 확인 ', {date:'2026-11-30'}, ' · ', {member}, '',
  ]};
  assert.deepEqual(parseWikiLine(writeWikiLine(line)),line);
  assert.deepEqual(parseWikiLine('Task @[%zz](invalid)').parts,['Task @[%zz](invalid)']);
  assert.deepEqual(parseWikiLine('[] Task //2026-11-30 @[田中](local%3A123)').parts,
    ['Task ',{date:'2026-11-30'},' ',{member:{name:'田中',id:'local:123'}},'']);
});

test('numeric date input validates the calendar date before formatting', () => {
  assert.equal(normalizeWikiDate('20261130'),'2026-11-30');
  assert.equal(normalizeWikiDate('2024-2-29'),'2024-02-29');
  assert.equal(normalizeWikiDate('20260229'),'');
  assert.equal(normalizeWikiDate('20261131'),'');
  assert.equal(normalizeWikiDate('00000101'),'');
});

test('Wiki resources have stable IDs, calendar isolation and date filters', async () => {
  const db = new PGlite();
  try {
    for (const file of ['001_initial','007_calendar_notes','021_calendar_month_notes','036_calendar_wiki_posts']) {
      await db.exec(await readFile(new URL('../db/'+file+'.sql',import.meta.url),'utf8'));
    }
    await db.exec(`
      INSERT INTO users(id,name) VALUES ('owner','Owner'),('reader','Reader');
      INSERT INTO calendars(id,name,owner) VALUES ('first','First','owner'),('other','Other','owner');
      INSERT INTO members VALUES ('first','owner','owner'),('first','reader','viewer'),('other','owner','owner');
      INSERT INTO calendar_notes(calendar_id,date,content,updated_by) VALUES ('first','2026-11-26','Existing daily note','owner');
    `);
    const request = async (method, {id, calendarId='first', payload, query='', userId='owner'} = {}) => {
      const headers = {};
      return handleWikiPosts({
        req:{method},res:{setHeader:(name,value)=>{headers[name]=value;}},url:new URL('https://example.com/'+query),
        calendarId,postId:id,user:{id:userId},body:async()=>payload,
        all:async(sql,...values)=>(await db.query(sql,values)).rows,
        transaction:work=>db.transaction(work),
        json:(data,status=200)=>({data,status,headers}),broadcast:()=>{},
        fail:(status,message)=>{throw Object.assign(new Error(message),{status});},
      });
    };
    const payload = {title:'Planning',period:'2026-11-26',content:'[] Prepare'};
    const one = await request('POST',{payload});
    const two = await request('POST',{payload:{...payload,title:'Retrospective'}});
    await request('POST',{payload:{...payload,period:'2026-11'}});
    assert.equal(one.status,201);
    assert.equal(one.headers.Location,'/api/calendars/first/wiki-posts/'+one.data.id);
    assert.notEqual(one.data.id,two.data.id);
    assert.equal((await request('GET',{query:'?month=2026-11'})).data.length,4);
    assert.equal((await request('GET',{query:'?date=2026-11-26'})).data.length,3);
    assert.equal((await request('GET',{id:one.data.id,userId:'reader'})).data.title,'Planning');
    await assert.rejects(request('GET',{id:one.data.id,calendarId:'other'}),{status:404});
    await assert.rejects(request('GET',{query:'?date=2026-02-29'}),{status:400});
    await assert.rejects(request('PATCH',{id:one.data.id,userId:'reader',payload:{version:1,title:'Changed'}}),{status:403});
    assert.equal((await request('PATCH',{id:one.data.id,payload:{version:1,title:'Changed'}})).data.version,2);
    await assert.rejects(request('PATCH',{id:one.data.id,payload:{version:1,title:'Stale'}}),{status:409});
    await request('PATCH',{id:'day-2026-11-26',payload:{version:1,content:'Updated old note'}});
    assert.equal((await db.query('SELECT content FROM calendar_notes')).rows[0].content,'Updated old note');
  } finally {
    await db.close();
  }
});

test('sandbox contains twenty posts across months and dates', () => {
  const store = createSandboxStore(null,new Date(2026,10,26),'en');
  const path = '/api/calendars/sandbox-default/wiki-posts';
  const all = store.handleApi(path);
  assert.equal(all.length,20);
  assert.equal(new Set(all.map(post=>post.id)).size,20);
  assert.ok(store.handleApi(path+'?month=2026-11').length < 20);
  assert.equal(store.handleApi(path+'?date=2026-11-02').length,1);
});
