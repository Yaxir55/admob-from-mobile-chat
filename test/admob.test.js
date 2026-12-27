// Runs src/Code.gs against a fake AdMob and a fake sheet. Request bodies are checked against Google's published schemas (argv[2] v1beta, argv[3] v1alpha).
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path'), crypto = require('crypto');
const [beta, alpha] = process.argv.slice(2, 4).map(f => JSON.parse(fs.readFileSync(f)).schemas);
const OWNER = 'owner@example.com', PUB = 'pub-1111111111111111', APP = `ca-app-${PUB}~1000000001`, U = n => `ca-app-${PUB}/${n}`, WF = '1215381445328257950';
const u = e => ({ getEmail: () => e }), clone = x => JSON.parse(JSON.stringify(x));
let me, prot, sheets, groups, wf, maps, writes, reads, mode, id;

function schema(S, name, o) {
  const p = S[name].properties;
  for (const k in o) {
    const f = p[k]; assert(f, `${name}.${k} not in schema`);
    if (f.$ref) schema(S, f.$ref, o[k]);
    else if (f.type === 'array') { assert(Array.isArray(o[k])); o[k].forEach(x => f.items.$ref && schema(S, f.items.$ref, x)); }
    else if (f.type === 'object') { if (f.additionalProperties && f.additionalProperties.$ref) Object.values(o[k]).forEach(x => schema(S, f.additionalProperties.$ref, x)); }
    else assert.equal(typeof o[k], f.type === 'integer' ? 'number' : f.type, k);
    if (f.enum) assert(f.enum.includes(o[k]), k);
  }
}
class R {
  constructor(s, r, c, n, m) { Object.assign(this, { s, r, c, n, m }); }
  getDisplayValues() { return Array.from({ length: this.n }, (_, i) => Array.from({ length: this.m }, (_, j) => String((this.s.d[this.r - 1 + i] || [])[this.c - 1 + j] ?? ''))); }
  setValues(v) { assert.equal(v.length, this.n); v.forEach((r, i) => { assert.equal(r.length, this.m); r.forEach((x, j) => { const k = this.r - 1 + i; while (this.s.d.length <= k) this.s.d.push([]); this.s.d[k][this.c - 1 + j] = x; }); }); return this; }
  setValue(v) { return this.setValues([[v]]); } setNumberFormat() { return this; } clearContent() { return this.setValues(Array.from({ length: this.n }, () => Array(this.m).fill(''))); }
}
class Sh {
  constructor() { this.d = []; } getMaxRows() { return 999; } setFrozenRows() {} getProtections() { return prot ? [prot] : []; }
  getLastRow() { let k = this.d.length; while (k && !this.d[k - 1].some(x => x !== '')) k--; return k; } getRange(r, c, n = 1, m = 1) { return new R(this, r, c, n, m); }
}
let editors, props;
const ss = { getEditors: () => editors.map(u), getOwner: () => u(OWNER), getSheetByName: n => sheets[n] || null, insertSheet: n => { if (mode === 'nolog' && n === 'Log') throw new Error('sheet full'); return sheets[n] = new Sh(); } };
const reply = (code, o) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(o) });
const apps = { [U(1)]: APP, [U(2)]: APP, [U(9)]: `ca-app-${PUB}~1000000009` };

function fetch(url, o) {
  assert.equal(o.headers.Authorization, 'Bearer tok');
  const m = url.match(new RegExp(`^https://admob\\.googleapis\\.com/(v1beta|v1alpha)/accounts/${PUB}/([^?]+)(?:\\?(.*))?$`)); assert(m, url);
  const [, v, p, qs] = m, b = o.payload && JSON.parse(o.payload), method = o.method;
  if (method === 'get') {
    reads++;
    if (p === 'adUnits') return reply(200, { adUnits: Object.keys(apps).map(k => ({ adUnitId: k, appId: apps[k], adFormat: 'INTERSTITIAL', adTypes: ['VIDEO', 'RICH_MEDIA'] })) });
    if (p === 'mediationGroups') return reply(200, { mediationGroups: clone(groups) });
    if (p === 'adMobNetworkWaterfallAdUnits') { assert.equal(v, 'v1alpha'); return reply(200, { adMobNetworkWaterfallAdUnits: clone(wf) }); }
    const a = p.match(/^adUnits\/(\d+)\/adUnitMappings$/); assert(a, p); return reply(200, { adUnitMappings: maps.filter(x => x.name.includes(`/adUnits/${a[1]}/`)) });
  }
  if (p === 'mediationReport:generate') {
    schema(beta, 'GenerateMediationReportRequest', b); assert.deepEqual(b.reportSpec.dimensionFilters[0].matchesAny.values, [APP]);
    const row = (item, imp, usd) => ({ row: { dimensionValues: { MEDIATION_GROUP: { value: `ca-app-${PUB}:mg:500`, displayLabel: 'x' }, ...(b.reportSpec.dimensions[1] ? { [b.reportSpec.dimensions[1]]: { value: item } } : {}) }, metricValues: { AD_REQUESTS: { integerValue: '2000' }, MATCHED_REQUESTS: { integerValue: '1500' }, IMPRESSIONS: { integerValue: String(imp) }, ESTIMATED_EARNINGS: { microsValue: String(usd * 1e6) } } } });
    return reply(200, [{ header: {} }, row('US', 1000, 10), row('GB', 10, 5), { footer: {} }]);
  }
  writes.push({ p, b });
  if (mode === 'refuse') return reply(403, { error: { message: 'Permission denied' } });
  if (p === 'adMobNetworkWaterfallAdUnits:batchCreate') {
    assert.equal(v, 'v1alpha'); schema(alpha, 'BatchCreateAdMobNetworkWaterfallAdUnitsRequest', b);
    const made = b.requests.map(r => { const x = clone(r.adMobNetworkWaterfallAdUnit), n = ++id; x.admobNetworkWaterfallAdUnitId = U(n); if (mode !== 'nomap') maps.push({ name: `accounts/${PUB}/adUnits/${x.mappingSetting.primaryAdUnitId.split('/').pop()}/adUnitMappings/${n}`, adUnitConfigurations: { 1: U(n) } }); if (mode === 'short') x.mappingSetting.adUnitMappingId = String(n); return x; });
    wf.push(...made); return reply(200, { adMobNetworkWaterfallAdUnits: made });
  }
  if (method === 'post' && p === 'mediationGroups') { schema(beta, 'MediationGroup', b); groups.push({ ...clone(b), mediationGroupId: String(++id) }); }
  else {
    assert.equal(method, 'patch'); schema(beta, 'MediationGroup', b);
    if (mode === 'nopatch') return reply(400, { error: { message: 'bad line' } });
    const g = groups.find(x => 'mediationGroups/' + x.mediationGroupId === p), mask = decodeURIComponent(qs.replace('updateMask=', '')).split(',');
    assert.equal(mask.length, Object.keys(b.mediationGroupLines).length);
    for (const k in b.mediationGroupLines) { const L = b.mediationGroupLines[k], old = g.mediationGroupLines[k]; assert(mask.some(x => x.startsWith(`mediationGroupLines["${k}"]`))); if (old) old.state = L.state; else g.mediationGroupLines[++id] = L; }
  }
  if (mode === 'part') { delete groups[groups.length - 1].mediationGroupLines[-1]; throw new Error('timeout'); }
  if (mode === 'lost') throw new Error('timeout');
  return reply(200, {});
}
const ctx = vm.createContext({ console, ScriptApp: { getOAuthToken: () => 'tok' }, UrlFetchApp: { fetch: (a, b) => fetch(a, b) }, Session: { getEffectiveUser: () => u(me) },
  SpreadsheetApp: { getActive: () => ss, flush() {}, ProtectionType: { SHEET: 1 } }, LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty(k, v) { props[k] = v; } }) },
  Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, computeDigest: (a, t) => [...crypto.createHash('sha256').update(t).digest()].map(x => x > 127 ? x - 256 : x), formatDate: (d, t, f) => f.length > 10 ? d.toISOString().slice(0, 19) + 'Z' : d.toISOString().slice(0, 10) } });
for (const f of ['floors.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), ctx);
ctx.realTick = ctx.amTick; me = OWNER; assert.throws(() => ctx.amTick(), /Fill in/); ctx.AM_PUBLISHER = PUB; ctx.AM_APP = APP;

const good = (o = {}) => ({ isWarningOnly: () => !!o.warn, canDomainEdit: () => !!o.dom, getUnprotectedRanges: () => [], getEditors: () => (o.eds || [OWNER]).map(u) });
const bid = { displayName: 'Bidder', adSourceId: '7', cpmMode: 'LIVE', state: 'ENABLED', adUnitMappings: { [U(1)]: 'm1' } }, floor = { displayName: 'Made by hand', adSourceId: WF, cpmMode: 'MANUAL', cpmMicros: '5000000', state: 'ENABLED', adUnitMappings: { [U(1)]: 'm2' } };
function reset() {
  editors = [OWNER]; props = {}; me = OWNER; mode = ''; prot = good(); writes = []; reads = 0; id = 9000; wf = []; maps = [];
  const g = (n, name, units, codes) => ({ mediationGroupId: n, displayName: name, state: 'ENABLED', targeting: { platform: 'ANDROID', format: 'INTERSTITIAL', adUnitIds: units, targetedRegionCodes: codes }, mediationGroupLines: { 1: clone(bid), 2: clone(floor) } });
  groups = [g('500', 'Worldwide', [U(1), U(2)], []), g('501', 'Germany', [U(1)], ['DE']), g('900', 'Other app', [U(9)], [])];
  const head = [...ctx.AM_REQ_HEAD]; head[12] = 'ON'; sheets = { Requests: new Sh() }; sheets.Requests.d.push(head);
}
const add = (status, job, group, form, o = {}) => sheets.Requests.d.push(['R1', status, job, group, JSON.stringify(form), 'why', o.a ?? 'message-1', '', '', '']) - 1;
const row = i => sheets.Requests.d[i], ok = n => console.log('ok  ' + n);
const fails = (i, re) => { assert.equal(row(i)[1], 'FAILED', row(i)[7]); assert.match(row(i)[7], re); };
function run(job, group, form, before = () => {}) { const i = add('CHECK', job, group, form); ctx.amTick(); if (row(i)[1] !== 'CHECKED') return i; assert.equal(writes.length, 0, 'CHECK must not write'); before(i); row(i)[1] = 'APPROVED'; ctx.amTick(); return i; }

reset(); ctx.amTick(); assert.equal(reads, 0); let i = add('RUN', 'REPORT', '', { period: '7 days' }); ctx.amTick(); assert.equal(row(i)[1], 'DONE', row(i)[7]);
assert.equal(sheets.Groups.d.length, 3); assert(!JSON.stringify(sheets.Groups.d).includes('Other app')); assert.equal(sheets.Report.d.length, 7); assert.equal(sheets.Report.d[1][11], '10.00');
i = add('RUN', 'SUGGEST', '500', {}); ctx.amTick(); assert.match(row(i)[7], /Idea: 20, 15, 10/); assert.match(row(i)[7], /Too little data: GB/); assert.equal(writes.length, 0); ok('REPORT and SUGGEST only read, and leave out other apps');

reset(); const other = JSON.stringify(groups[2]), hand = JSON.stringify(groups[0].mediationGroupLines);
i = run('ADDFLOORS', '500', { add: [3, 8.5] }); assert.equal(row(i)[1], 'DONE', row(i)[7]); assert.equal(wf.length, 4); assert.deepEqual([...ctx.amFloors_(groups[0])], [8.5, 5, 3]);
const mine = Object.values(groups[0].mediationGroupLines).filter(L => L.displayName.startsWith('CHAT_')).flatMap(L => Object.values(L.adUnitMappings)); assert.equal(new Set(mine).size, 4);
assert.equal(JSON.stringify(Object.fromEntries(Object.entries(groups[0].mediationGroupLines).filter(([k]) => k < 3))), hand); assert.equal(sheets.Log.d.length, 2); ctx.amTick(); assert.equal(writes.length, 2);
writes = []; i = run('REMOVEFLOORS', '500', { remove: [3] }); assert.equal(row(i)[1], 'DONE', row(i)[7]); assert.deepEqual([...ctx.amFloors_(groups[0])], [8.5, 5]);
writes = []; i = run('REMOVEFLOORS', '500', { remove: [5] }); fails(i, /not a live floor that was made here/); assert.equal(writes.length, 0); assert.equal(JSON.stringify(groups[2]), other); ok('floors added and removed once; lines made by hand stay the same');

reset(); i = run('COPY', '500', { countries: ['us', 'GB'], name: 'US and GB' }); assert.equal(row(i)[1], 'DONE', row(i)[7]); assert.deepEqual(groups[3].targeting.targetedRegionCodes, ['GB', 'US']); assert.equal(Object.keys(groups[3].mediationGroupLines).length, 2);
groups.push({ mediationGroupId: '902', displayName: 'Shared with another app', state: 'ENABLED', targeting: { format: 'INTERSTITIAL', adUnitIds: [U(1), U(9)], targetedRegionCodes: ['JP'] }, mediationGroupLines: {} });
for (const [f, re] of [[{ countries: ['JP'], name: 'x' }, /already serves JP/], [{ countries: ['DE'], name: 'x' }, /already serves DE/], [{ countries: [], name: 'x' }, /each country once/], [{ countries: ['USA'], name: 'x' }, /each country once/], [{ countries: ['FR'], name: 'Germany' }, /already exists/], [{ countries: ['FR'] }, /needs a name/]]) { writes = []; fails(run('COPY', '500', f), re); assert.equal(writes.length, 0); } reset(); groups[0].mediationGroupLines[2].cpmMicros = '51000000'; fails(run('COPY', '500', { countries: ['US'], name: 'x' }), /above the highest floor/); assert.equal(writes.length, 0);
ok('group copied; taken countries and bad input are refused');

for (const [job, g, f, re] of [['ADDFLOORS', '900', { add: [1] }, /not a group of this app/], ['ADDFLOORS', '500', { add: [5] }, /already live/], ['ADDFLOORS', '500', { add: [51] }, /prices from/], ['ADDFLOORS', '500', { add: [1, 2, 3, 4, 6, 7] }, /1 to 5 prices/], ['ADDFLOORS', '500', { add: [1.234] }, /prices from/], ['ADDFLOORS', '500', { add: [2, 2] }, /twice/], ['DELETE', '500', {}, /Unknown job/]]) { reset(); fails(run(job, g, f), re); assert.equal(writes.length, 0); }
reset(); i = add('APPROVED', 'ADDFLOORS', '500', { add: [2] }); ctx.amTick(); fails(i, /No plan was checked/);
reset(); fails(run('ADDFLOORS', '500', { add: [2] }, i => { row(i)[4] = '{"add":[9]}'; }), /changed after the check/); assert.equal(writes.length, 0);
reset(); fails(run('ADDFLOORS', '500', { add: [2] }, () => { groups[0].mediationGroupLines[2].cpmMicros = '6000000'; }), /changed after the check/); assert.equal(writes.length, 0);
reset(); fails(run('ADDFLOORS', '500', { add: [2] }, i => { row(i)[9] = new Date(Date.now() - 25 * 36e5).toISOString(); }), /No plan was checked/); assert.equal(writes.length, 0);
reset(); fails(run('ADDFLOORS', '500', { add: [2] }, i => { row(i)[6] = ''; }), /no approval/); assert.equal(writes.length, 0);
reset(); groups[0].mediationAbExperimentState = 'RUNNING'; fails(run('ADDFLOORS', '500', { add: [2] }), /A\/B test/); ok('other app, no check, changed plan, old plan, no approval: nothing sent');

for (const p of [null, good({ warn: 1 }), good({ dom: 1 }), good({ eds: [OWNER, 'other@example.com'] })]) { reset(); add('CHECK', 'ADDFLOORS', '500', { add: [2] }); prot = p; assert.throws(() => ctx.amTick(), /Other people can edit/); }
reset(); i = run('ADDFLOORS', '500', { add: [2] }, () => { editors = [OWNER, 'other@example.com']; writes = []; ctx.amTick = (f => () => { try { f(); } catch (e) { assert.match(e.message, /edit this sheet, and so this script/); } })(ctx.amTick); }); assert.equal(writes.length, 0); assert.equal(row(i)[1], 'APPROVED');
reset(); vm.runInContext('amTick = globalThis.realTick', ctx); me = 'other@example.com'; assert.throws(() => ctx.amTick(), /only as the owner/); reset(); sheets.Requests.d[0][12] = 'OFF'; add('CHECK', 'ADDFLOORS', '500', { add: [2] }); ctx.amTick(); assert.equal(reads, 0); ok('open tab, another person or switched off: nothing runs');

const during = m => () => { mode = m; };
reset(); fails(run('ADDFLOORS', '500', { add: [2] }, during('refuse')), /Permission denied/); assert.equal(sheets.Log.d.length, 2);
reset(); fails(run('ADDFLOORS', '500', { add: [2] }, during('nolog')), /sheet full/); assert.equal(writes.length, 0);
reset(); i = run('REMOVEFLOORS', '500', { remove: [5] }); fails(i, /made here/);
reset(); i = run('COPY', '500', { countries: ['US'], name: 'US' }, during('lost')); assert.equal(row(i)[1], 'DONE');
reset(); i = run('COPY', '500', { countries: ['US'], name: 'US' }, during('part')); assert.equal(row(i)[1], 'UNSURE', row(i)[7]);
reset(); i = run('ADDFLOORS', '500', { add: [2] }, during('nopatch')); fails(i, /group was not changed: .*bad line/s); assert.equal(wf.length, 2); mode = ''; writes = []; i = run('ADDFLOORS', '500', { add: [2] }); assert.equal(row(i)[1], 'DONE', row(i)[7]); assert.equal(wf.length, 2); ok('refused, lost answer, log not writable: reported correctly; a retry uses the ad units that exist');
reset(); i = run('ADDFLOORS', '500', { add: [2] }, during('short')); assert.equal(row(i)[1], 'DONE', row(i)[7]); for (const L of Object.values(groups[0].mediationGroupLines).filter(L => L.displayName.startsWith('CHAT_'))) for (const m of Object.values(L.adUnitMappings)) assert(maps.some(x => x.name === m));
reset(); i = run('ADDFLOORS', '500', { add: [2] }, during('nomap')); fails(i, /no mapping yet/);
reset(); for (let k = 0; k < 6; k++) { writes = []; delete sheets.Log; i = run('COPY', '500', { countries: ['A' + 'ABCDEFGHIJK'[k]], name: 'Copy ' + k }); } fails(i, /limit of 5/); assert.equal(writes.length, 0); ok('stops after 5 changes a day, also when the Log is cleared');
const F = rows => clone(ctx.flSuggest_(rows)); assert.deepEqual(F([{ item: 'A', impressions: 499, earnings: 9 }]).floors, []); assert.deepEqual(F([{ item: 'A', impressions: 5, earnings: 9 }, { item: 'B', impressions: 600, earnings: 0.6 }]).floors, []); ok('too little data gives no floors');
