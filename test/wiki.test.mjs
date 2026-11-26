import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeWikiDate, parseWikiLine, writeWikiLine} from '../public/wiki.js';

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
