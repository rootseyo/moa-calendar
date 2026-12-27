import { isUsageFeature, MAX_CLICKS_PER_REPORT } from './public/usage-clicks.js';

const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };

// Adds one browser's report to the daily totals. Only known feature names are accepted, so nothing personal can be sent here.
export async function recordUsageClicks({ run }, input) {
 const entries = input?.clicks && typeof input.clicks === 'object' && !Array.isArray(input.clicks) ? Object.entries(input.clicks) : [];
 const device = input?.device;
 const first = Array.isArray(input?.first) ? input.first : [];
 if (!entries.length || entries.length > 100 || !['mobile', 'desktop'].includes(device)
  || entries.some(([feature, count]) => !isUsageFeature(feature) || !Number.isInteger(count) || count < 1 || count > MAX_CLICKS_PER_REPORT)) fail('잘못된 요청입니다.');
 await run(`INSERT INTO usage_clicks(day,feature,device,clicks,browsers)
  SELECT (now() AT TIME ZONE 'Asia/Seoul')::date,feature,$1,clicks,browsers FROM unnest($2::text[],$3::int[],$4::int[]) AS report(feature,clicks,browsers) ORDER BY feature
  ON CONFLICT(day,feature,device) DO UPDATE SET clicks=usage_clicks.clicks+EXCLUDED.clicks,browsers=usage_clicks.browsers+EXCLUDED.browsers`,
  device, entries.map(([feature]) => feature), entries.map(([, count]) => count), entries.map(([feature]) => first.includes(feature) ? 1 : 0));
}
