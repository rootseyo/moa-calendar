import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { recordUsageClicks } from '../usage-clicks.mjs';
import { featureFor, startUsageClicks, usageFeatures } from '../public/usage-clicks.js';

test('reports add up per day, feature and device, and hold nothing else', async () => {
 const pg = new PGlite();
 try {
  await pg.exec('CREATE TABLE schema_migrations(version integer PRIMARY KEY)');
  await pg.exec(readFileSync(new URL('../db/051_usage_clicks.sql', import.meta.url), 'utf8'));
  const run = (sql, ...params) => pg.query(sql, params);
  await recordUsageClicks({ run }, { device: 'mobile', clicks: { today: 3, event_open: 1 }, first: ['today'] });
  await recordUsageClicks({ run }, { device: 'mobile', clicks: { today: 2 }, first: [] });
  await recordUsageClicks({ run }, { device: 'desktop', clicks: { today: 1 }, first: ['today', 'inbox'] });
  const { rows } = await pg.query("SELECT feature,device,clicks::int,browsers FROM usage_clicks WHERE day=(now() AT TIME ZONE 'Asia/Seoul')::date ORDER BY device,feature");
  assert.deepEqual(rows, [{ feature: 'today', device: 'desktop', clicks: 1, browsers: 1 }, { feature: 'event_open', device: 'mobile', clicks: 1, browsers: 0 }, { feature: 'today', device: 'mobile', clicks: 5, browsers: 1 }]);
  for (const bad of [null, {}, { device: 'mobile', clicks: {} }, { device: 'tv', clicks: { today: 1 } }, { device: 'mobile', clicks: { 'my secret title': 1 } }, { device: 'mobile', clicks: { today: 0 } }, { device: 'mobile', clicks: { today: 501 } }, { device: 'mobile', clicks: { today: '1' } }]) {
   await assert.rejects(recordUsageClicks({ run }, bad), { status: 400 });
  }
 } finally { await pg.close(); }
});

test('feature names are unique, short and fall back to other', () => {
 assert.ok(usageFeatures.every(name => /^[a-z_]{2,40}$/.test(name)));
 const target = matches => ({ closest: selector => matches.some(part => selector.split(',').includes(part)) || null });
 assert.equal(featureFor(target(['#new-event', 'button'])), 'event_create');
 assert.equal(featureFor(target(['[data-event]', '[data-date]'])), 'event_open');
 assert.equal(featureFor(target(['button'])), 'other');
 assert.equal(featureFor(target([])), null);
 // The wrapper around the whole app carries this attribute; matching it would swallow every click.
 assert.equal(featureFor(target(['[data-workspace-mode=calendar]', 'button'])), 'other');
 assert.equal(featureFor(target(['button[data-workspace-mode=calendar]'])), 'space_calendar');
});

test('only real clicks of signed-in people are counted, and a browser is new once a day', () => {
 const listeners = {}, sent = [], saved = new Map();
 let active = true, day = '2027-01-01';
 const doc = { visibilityState: 'visible', addEventListener: (type, fn) => { listeners[type] = fn; } };
 const usage = startUsageClicks({ isActive: () => active, isMobile: () => true, send: report => sent.push(report), storage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) }, doc, win: { addEventListener() {}, setInterval() {} }, today: () => day });
 const click = (selector, isTrusted = true) => listeners.click({ isTrusted, target: { closest: list => list.split(',').includes(selector) } });
 click('#today'); click('#today'); click('#today', false);
 active = false; click('#today'); active = true;
 usage.flush(); usage.flush();
 click('#today'); usage.flush();
 day = '2027-01-02';
 listeners.change({ isTrusted: true, target: { id: 'settings-mobile-navigation', value: 'ai' } });
 click('#today'); doc.visibilityState = 'hidden'; listeners.visibilitychange();
 assert.deepEqual(sent, [
  { device: 'mobile', clicks: { today: 2 }, first: ['today'] },
  { device: 'mobile', clicks: { today: 1 }, first: [] },
  { device: 'mobile', clicks: { settings_ai: 1, today: 1 }, first: ['settings_ai', 'today'] },
 ]);
});
