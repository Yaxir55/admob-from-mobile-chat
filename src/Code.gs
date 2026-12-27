/* ===================== ADMOB MEDIATION FROM THE CHAT =====================
   A timer in one private Google Sheet checks and applies mediation changes that the owner approved in the chat.
   Fill in the settings below first. Setup: docs/SETUP.md
   Status of a row:  RUN      -> REPORT or SUGGEST. Reads AdMob only.
                     CHECK    -> asks AdMob what would change and writes the plan in Result, then CHECKED. Changes nothing.
                     APPROVED -> written only after the owner said yes to that plan in the chat. Applied once, then DONE, FAILED or UNSURE.
   - Only groups whose ad units all belong to AM_APP can be read or changed.
   - A plan is good for AM_FRESH_HOURS hours, and only while AdMob still gives the same plan.
   - Existing lines are never edited, except that REMOVEFLOORS switches off lines that this script made.
   - At most AM_MAX_DAY changes a day. The log row is written before AdMob is touched.
   - Off switch: cell M1 of the Requests tab. Anything but ON stops the timer. */
var AM_PUBLISHER = '';       // pub-0000000000000000
var AM_APP = '';             // AdMob app ID: ca-app-pub-0000000000000000~0000000000
var AM_PREFIX = 'CHAT';      // floors made here are named <prefix>_<format>_<group ID>_$<price>. Do not change it later
var AM_MAX_DAY = 5;          // changes a day
var AM_MAX_PRICES = 5;       // floors in one change
var AM_FRESH_HOURS = 24;     // how long a checked plan can be approved
var AM_MAX_FLOOR = 50;       // highest floor in USD

var AM_BETA = 'https://admob.googleapis.com/v1beta/accounts/';
var AM_ALPHA = 'https://admob.googleapis.com/v1alpha/accounts/'; // waterfall ad units exist only here, so Google may change this part
var AM_WATERFALL = '1215381445328257950'; // Google's public ID of the ad source "AdMob Network Waterfall"
var AM_REQ_HEAD = ['Request', 'Status', 'Job (REPORT / SUGGEST / COPY / ADDFLOORS / REMOVEFLOORS)', 'Group ID', 'Details (JSON)', 'Why', 'Approval in chat', 'Result', 'Plan code', 'Time'];
var AM_LOG_HEAD = ['Time', 'Person', 'Job', 'Group ID', 'Plan', 'Result', 'Request', 'Approval in chat'];
var AM_REP_HEAD = ['Period', 'From', 'To', 'Group ID', 'Group', 'Level', 'Item', 'Requests', 'Matched', 'Impressions', 'Earnings USD', 'eCPM USD', 'Saved'];
var AM_GRP_HEAD = ['Group ID', 'Group', 'State', 'Format', 'Platform', 'Countries', 'Excluded countries', 'Ad units', 'Bidders', 'Floors USD', 'Saved'];
var AM_PERIODS = { today: [0, 0], yesterday: [1, 1], '7 days': [7, 1], '30 days': [30, 1] }; // days back: first, last

/* ---------- AdMob ---------- */

function amCall_(method, url, body) {
  var o = { method: method, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (body) { o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
  var r = UrlFetchApp.fetch(url, o), code = r.getResponseCode(), out = null;
  try { out = JSON.parse(r.getContentText()); } catch (e) {}
  if (code === 200 && out) return out;
  var why = (((out && out[0]) || out || {}).error || {}).message || 'no reason given';
  throw new Error('AdMob said no (' + code + '): ' + why + (code === 403 ? '. Google gives some of these calls only to accounts that asked their account manager' : ''));
}

function amList_(base, path, key, size) {
  var out = [], token = '';
  do {
    var r = amCall_('get', base + AM_PUBLISHER + '/' + path + '?pageSize=' + size + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    out = out.concat(r[key] || []);
    token = r.nextPageToken || '';
  } while (token);
  return out;
}

// { units: { ad unit ID: ad unit }, groups: [mediation groups that serve only AM_APP], every: [all groups of the account, only to see overlaps] }
function amLoad_() {
  var units = {};
  amList_(AM_BETA, 'adUnits', 'adUnits', 1000).forEach(function (u) { if (u.appId === AM_APP) units[u.adUnitId] = u; });
  var every = amList_(AM_BETA, 'mediationGroups', 'mediationGroups', 1000), groups = every.filter(function (g) {
    var ids = (g.targeting || {}).adUnitIds || [];
    return ids.length && ids.every(function (id) { return units[id]; });
  });
  return { units: units, groups: groups, every: every };
}

function amGroup_(all, id) {
  var g = all.groups.filter(function (x) { return String(x.mediationGroupId) === String(id); })[0];
  if (!g) throw new Error('Group ' + id + ' is not a group of this app');
  return g;
}

function amLines_(g) {
  var L = g.mediationGroupLines || {};
  return Object.keys(L).filter(function (k) { return L[k].state === 'ENABLED'; }).map(function (k) { return Object.assign({}, L[k], { id: k }); });
}

function amUsd_(micros) { return Math.round(Number(micros || 0) / 1e4) / 100; }
function amIsFloor_(L) { return String(L.adSourceId) === AM_WATERFALL && L.cpmMode === 'MANUAL'; }
function amFloors_(g) { return amLines_(g).filter(amIsFloor_).map(function (L) { return amUsd_(L.cpmMicros); }).sort(function (a, b) { return b - a; }); }
function amName_(g, price) { return [AM_PREFIX, g.targeting.format, g.mediationGroupId, '$' + price.toFixed(2)].join('_'); }

/* ---------- reading: REPORT and SUGGEST ---------- */

function amRange_(period) {
  var own = String(period).match(/^(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)$/), back = AM_PERIODS[period];
  if (own && own[1] <= own[2]) return { from: own[1], to: own[2] };
  if (!back) throw new Error('Unknown period. Use today, yesterday, 7 days, 30 days, or 2026-01-01 to 2026-01-31');
  // AdMob reports use Los Angeles days.
  var day = function (n) { return Utilities.formatDate(new Date(Date.now() - n * 864e5), 'America/Los_Angeles', 'yyyy-MM-dd'); };
  return { from: day(back[0]), to: day(back[1]) };
}

function amReport_(range, dims) {
  var day = function (d) { var p = d.split('-').map(Number); return { year: p[0], month: p[1], day: p[2] }; };
  var r = amCall_('post', AM_BETA + AM_PUBLISHER + '/mediationReport:generate', { reportSpec: {
    dateRange: { startDate: day(range.from), endDate: day(range.to) }, dimensions: dims,
    metrics: ['AD_REQUESTS', 'MATCHED_REQUESTS', 'IMPRESSIONS', 'ESTIMATED_EARNINGS'],
    dimensionFilters: [{ dimension: 'APP', matchesAny: { values: [AM_APP] } }],
    localizationSettings: { currencyCode: 'USD', languageCode: 'en-US' }
  } });
  return r.filter(function (x) { return x.row; }).map(function (x) {
    var d = x.row.dimensionValues || {}, m = x.row.metricValues || {}, item = d[dims[1]] || {};
    var n = function (k) { return Number((m[k] || {}).integerValue || 0); };
    return { group: String((d.MEDIATION_GROUP || {}).value || '').split(/[\/:~]/).pop(), groupName: (d.MEDIATION_GROUP || {}).displayLabel || '', item: dims[1] ? item.displayLabel || item.value || '' : '',
      requests: n('AD_REQUESTS'), matched: n('MATCHED_REQUESTS'), impressions: n('IMPRESSIONS'), earnings: Number((m.ESTIMATED_EARNINGS || {}).microsValue || 0) / 1e6 };
  });
}

// Saves the live groups and the numbers of one period for the assistant to read.
function amSaveReport_(period) {
  var range = amRange_(period), all = amLoad_(), now = amNow_(), rows = [], names = {};
  all.groups.forEach(function (g) { names[String(g.mediationGroupId)] = g.displayName; });
  [['GROUP', ['MEDIATION_GROUP']], ['LINE', ['MEDIATION_GROUP', 'AD_SOURCE_INSTANCE']], ['COUNTRY', ['MEDIATION_GROUP', 'COUNTRY']]].forEach(function (p) {
    amReport_(range, p[1]).sort(function (a, b) { return b.earnings - a.earnings; }).forEach(function (r) {
      rows.push([period, range.from, range.to, r.group, names[r.group] || r.groupName, p[0], r.item, r.requests, r.matched, r.impressions, r.earnings.toFixed(4), r.impressions ? (1000 * r.earnings / r.impressions).toFixed(2) : '', now]);
    });
  });
  amFill_('Report', AM_REP_HEAD, rows);
  amFill_('Groups', AM_GRP_HEAD, all.groups.map(function (g) {
    var t = g.targeting;
    return [g.mediationGroupId, g.displayName, g.state, t.format, t.platform, (t.targetedRegionCodes || []).join(',') || 'all', (t.excludedRegionCodes || []).join(','), t.adUnitIds.join(','),
      amLines_(g).filter(function (L) { return L.cpmMode === 'LIVE'; }).map(function (L) { return L.displayName; }).join(', '), amFloors_(g).join(', '), now];
  }));
  return range.from + ' to ' + range.to + ', ' + all.groups.length + ' groups saved in the Groups and Report tabs';
}

// Floor ideas for one group from its own country prices. See floors.gs for the rules. Changes nothing.
function amSuggest_(id, period) {
  var g = amGroup_(amLoad_(), id);
  var s = flSuggest_(amReport_(amRange_(period), ['MEDIATION_GROUP', 'COUNTRY']).filter(function (r) { return r.group === String(id); }));
  return 'Live floors: ' + (amFloors_(g).join(', ') || 'none') + '\nIdea: ' + (s.floors.join(', ') || 'none. ' + s.why) +
    '\nUsed: ' + (s.used.map(function (c) { return c.item + ' eCPM $' + c.ecpm + ' (' + c.impressions + ' impressions)'; }).join(', ') || 'none') +
    '\nToo little data: ' + (s.thin.map(function (c) { return c.item + ' (' + c.impressions + ' impressions)'; }).join(', ') || 'none');
}

/* ---------- planning: reads only. Every limit is enforced here ---------- */

function amPrices_(list) {
  var out = (Array.isArray(list) ? list : []).map(Number);
  if (!out.length || out.length > AM_MAX_PRICES || out.some(function (v) { return !(v >= 0.01 && v <= AM_MAX_FLOOR) || Math.abs(v * 100 - Math.round(v * 100)) > 1e-6; })) throw new Error('Give 1 to ' + AM_MAX_PRICES + ' prices from $0.01 to $' + AM_MAX_FLOOR + ', with at most 2 decimals');
  out.sort(function (a, b) { return b - a; });
  if (out.some(function (v, i) { return i && v === out[i - 1]; })) throw new Error('The same price is given twice');
  return out;
}

// Returns { text: [lines for the owner], ... }. The hash of all of it must be the same at CHECK and at APPROVED.
function amPlan_(job, id, form) {
  var all = amLoad_(), g = amGroup_(all, id), t = g.targeting, p;
  if (g.state !== 'ENABLED') throw new Error('This group is not live');
  if (g.mediationAbExperimentState === 'RUNNING') throw new Error('This group has a running A/B test. End it in AdMob first');
  var live = amFloors_(g);
  if (job === 'COPY') p = amPlanCopy_(all, g, form);
  else if (job === 'REMOVEFLOORS') {
    p = { lines: amPrices_(form.remove).map(function (v) {
      var L = amLines_(g).filter(function (x) { return amIsFloor_(x) && amUsd_(x.cpmMicros) === v && x.displayName === amName_(g, v); })[0];
      if (!L) throw new Error('$' + v + ' is not a live floor that was made here');
      return { id: L.id, price: v, name: L.displayName };
    }) };
    p.text = p.lines.map(function (L) { return 'Switch off floor ' + L.name; });
  } else if (job === 'ADDFLOORS') {
    var made = amList_(AM_ALPHA, 'adMobNetworkWaterfallAdUnits', 'adMobNetworkWaterfallAdUnits', 1000).filter(function (u) { return u.appId === AM_APP; });
    p = { lines: amPrices_(form.add).map(function (v, i) {
      if (live.indexOf(v) !== -1) throw new Error('$' + v + ' is already live');
      return { id: String(-1 - i), price: v, name: amName_(g, v), units: t.adUnitIds.slice().sort().map(function (u) { return amPlanUnit_(all, made, g, u, v); }) };
    }) };
    p.text = p.lines.map(function (L) { return 'New floor ' + L.name + ', with ' + L.units.map(function (x) { return (x.id ? 'the ad unit made earlier ' : 'a new waterfall ad unit ') + x.name; }).join(' and '); });
  } else throw new Error('Unknown job: ' + job);
  p.job = job; p.group = String(id); p.format = t.format; p.live = live;
  p.text = ['Group: ' + g.displayName, 'Live floors now: ' + (live.join(', ') || 'none')].concat(p.text);
  return p;
}

/* A floor needs its own "AdMob waterfall ad unit", a special ad unit that carries the price. An ordinary ad unit would not hold the price.
   One that an earlier try already made is used again, so a retry never makes a second one. */
function amPlanUnit_(all, made, g, unit, price) {
  var name = amName_(g, price) + (g.targeting.adUnitIds.length > 1 ? '_' + unit.split('/').pop() : '');
  if (name.length > 80) throw new Error('The ad unit name "' + name + '" is over 80 characters. Use a shorter AM_PREFIX');
  var old = made.filter(function (u) { return u.displayName === name; }), id = '', map = '';
  if (old.length > 1) throw new Error('AdMob has more than one waterfall ad unit named ' + name);
  if (old[0]) {
    if (old[0].format !== g.targeting.format || amUnitPrice_(old[0]) !== price) throw new Error('A waterfall ad unit named ' + name + ' exists with another price or format');
    id = old[0].admobNetworkWaterfallAdUnitId;
    map = amMapping_(unit, id);
    if (!map) throw new Error(name + ' exists without a mapping to its ad unit. Look at it in AdMob');
    var lines = g.mediationGroupLines || {};
    if (Object.keys(lines).some(function (k) { return (lines[k].adUnitMappings || {})[unit] === map; })) throw new Error(name + ' is already in this group, but switched off. Switch it on in AdMob');
  }
  return { unit: unit, name: name, id: id, map: map, types: (all.units[unit].adTypes || []).slice().sort() };
}

function amUnitPrice_(u) {
  var f = u.cpmFloorSettings || {};
  return (f.regionCpmFloors || []).length ? -1 : amUsd_(f.globalFloorMicros);
}

// The mapping that ties an app's ad unit to a waterfall ad unit, or ''.
function amMapping_(unit, id) {
  var m = amList_(AM_BETA, 'adUnits/' + unit.split('/').pop() + '/adUnitMappings', 'adUnitMappings', 100).filter(function (x) {
    var c = x.adUnitConfigurations || {};
    return Object.keys(c).some(function (k) { return c[k] === id; });
  })[0];
  return m ? m.name : '';
}

function amPlanCopy_(all, g, form) {
  var t = g.targeting, name = String(form.name || '').trim();
  var codes = (Array.isArray(form.countries) ? form.countries : []).map(function (c) { return String(c).trim().toUpperCase(); }).sort();
  if (!codes.length || codes.some(function (c, i) { return !/^[A-Z]{2}$/.test(c) || c === codes[i - 1]; })) throw new Error('Give each country once, as a 2-letter code');
  if (!name || name.length > 120) throw new Error('The new group needs a name of up to 120 characters');
  if (all.every.some(function (x) { return x.displayName === name; })) throw new Error('A group with this name already exists');
  // Traffic that another group was made for is never taken. Leaving a worldwide group for a country group is the purpose of a copy.
  all.every.forEach(function (x) {
    var o = x.targeting || {};
    if (x.state !== 'ENABLED' || !(o.adUnitIds || []).some(function (u) { return t.adUnitIds.indexOf(u) !== -1; })) return;
    var hit = (o.targetedRegionCodes || []).filter(function (c) { return codes.indexOf(c) !== -1; });
    if (hit.length) throw new Error('"' + x.displayName + '" already serves ' + hit.join(', '));
  });
  var lines = {};
  amLines_(g).forEach(function (L, i) {
    var c = { id: String(-1 - i), displayName: L.displayName, adSourceId: String(L.adSourceId), cpmMode: L.cpmMode, state: 'ENABLED' };
    if (L.cpmMode !== 'LIVE' && L.cpmMode !== 'MANUAL') throw new Error('The line "' + L.displayName + '" has a type that cannot be copied here');
    if (L.cpmMode === 'MANUAL') {
      if (amUsd_(L.cpmMicros) > AM_MAX_FLOOR) throw new Error('The line "' + L.displayName + '" is above the highest floor of $' + AM_MAX_FLOOR);
      c.cpmMicros = String(L.cpmMicros);
    }
    if (L.adUnitMappings) c.adUnitMappings = L.adUnitMappings;
    lines[c.id] = c;
  });
  var n = Object.keys(lines).length;
  if (!n) throw new Error('This group has no live lines to copy');
  var target = { platform: t.platform, format: t.format, adUnitIds: t.adUnitIds, targetedRegionCodes: codes };
  if (t.idfaTargeting) target.idfaTargeting = t.idfaTargeting;
  return { text: ['New live group: ' + name, 'It takes ' + codes.join(', ') + ' for the same ad units, with ' + n + ' copied lines'],
    body: { displayName: name, state: 'ENABLED', targeting: target, mediationGroupLines: lines } };
}

function amHash_(p) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(p), Utilities.Charset.UTF_8).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/* ---------- applying ---------- */

// Sends the plan and reads it back. Returns { status, text }.
function amApply_(p) {
  var made = [], fail = '';
  try {
    if (p.job === 'COPY') amCall_('post', AM_BETA + AM_PUBLISHER + '/mediationGroups', p.body);
    else {
      if (p.job === 'ADDFLOORS') made = amMakeUnits_(p);
      var body = {}, mask = [];
      p.lines.forEach(function (L) {
        mask.push('mediationGroupLines["' + L.id + '"]' + (p.job === 'REMOVEFLOORS' ? '.state' : ''));
        if (p.job === 'REMOVEFLOORS') { body[L.id] = { id: L.id, state: 'DISABLED' }; return; }
        var maps = {};
        L.units.forEach(function (x) { maps[x.unit] = x.map; });
        body[L.id] = { id: L.id, displayName: L.name, adSourceId: AM_WATERFALL, cpmMode: 'MANUAL', cpmMicros: String(Math.round(L.price * 100) * 10000), state: 'ENABLED', adUnitMappings: maps };
      });
      amCall_('patch', AM_BETA + AM_PUBLISHER + '/mediationGroups/' + p.group + '?updateMask=' + encodeURIComponent(mask.join(',')), { mediationGroupLines: body });
    }
  } catch (e) { fail = e.message; }
  // A lost answer does not say whether the change was made, so AdMob is always read again.
  var is = null;
  try { is = amIsDone_(p); } catch (e) { fail = fail || e.message; }
  var units = made.length ? '\nWaterfall ad units: ' + made.join(', ') : '';
  if (is) return { status: 'DONE', text: p.text.slice(2).join('\n') + units };
  if (is === false && fail) return { status: 'FAILED', text: 'The group was not changed: ' + fail + units };
  return { status: 'UNSURE', text: 'Look at the group in AdMob. ' + fail + units };
}

function amMakeUnits_(p) {
  var fresh = [], list = [];
  p.lines.forEach(function (L) { L.units.forEach(function (x) { if (x.id) list.push(x.name + ' = ' + x.id); else fresh.push({ x: x, price: L.price }); }); });
  if (!fresh.length) return list;
  var got = amCall_('post', AM_ALPHA + AM_PUBLISHER + '/adMobNetworkWaterfallAdUnits:batchCreate', { requests: fresh.map(function (f) {
    return { parent: 'accounts/' + AM_PUBLISHER, adMobNetworkWaterfallAdUnit: { displayName: f.x.name, appId: AM_APP, format: p.format, adTypes: f.x.types,
      cpmFloorSettings: { globalFloorMicros: String(Math.round(f.price * 100) * 10000) }, mappingSetting: { primaryAdUnitId: f.x.unit } } };
  }) }).adMobNetworkWaterfallAdUnits || [];
  fresh.forEach(function (f) {
    var u = got.filter(function (g) { return g.displayName === f.x.name; })[0];
    if (!u || !u.admobNetworkWaterfallAdUnitId) throw new Error('AdMob did not return the new ad unit ' + f.x.name);
    if (amUnitPrice_(u) !== f.price) throw new Error(f.x.name + ' was made with another price');
    f.x.id = u.admobNetworkWaterfallAdUnitId;
    // AdMob names the new mapping in its answer, as a full name or only its number. If it does not, look it up.
    var m = String((u.mappingSetting || {}).adUnitMappingId || '');
    f.x.map = m ? (m.indexOf('/') === -1 ? 'accounts/' + AM_PUBLISHER + '/adUnits/' + f.x.unit.split('/').pop() + '/adUnitMappings/' + m : m) : amMapping_(f.x.unit, f.x.id);
    if (!f.x.map) throw new Error('AdMob has no mapping yet for ' + f.x.name + ' (' + f.x.id + '). CHECK the row again in a few minutes');
    list.push(f.x.name + ' = ' + f.x.id);
  });
  return list;
}

function amIsDone_(p) {
  var all = amLoad_();
  if (p.job === 'COPY') {
    var same = all.every.filter(function (g) { return g.displayName === p.body.displayName; });
    if (!same.length) return false;
    // A group with the name but with other contents is neither done nor unchanged.
    return same.some(function (g) { return g.state === 'ENABLED' && (g.targeting.targetedRegionCodes || []).slice().sort().join() === p.body.targeting.targetedRegionCodes.join() &&
      amLines_(g).length === Object.keys(p.body.mediationGroupLines).length; }) || null;
  }
  var lines = amLines_(amGroup_(all, p.group)).filter(amIsFloor_);
  return p.lines.every(function (L) {
    var on = lines.some(function (x) { return x.displayName === L.name && amUsd_(x.cpmMicros) === L.price; });
    return p.job === 'REMOVEFLOORS' ? !on : on;
  });
}

/* ---------- sheet and timer ---------- */

function amNow_() { return Utilities.formatDate(new Date(), 'Etc/UTC', "yyyy-MM-dd'T'HH:mm:ss'Z'"); }

// Returns the email that the timer runs as, or throws if that is not the owner of the sheet.
function amOwner_() {
  if (!/^pub-\d+$/.test(AM_PUBLISHER) || AM_APP.indexOf('ca-app-' + AM_PUBLISHER + '~') !== 0) throw new Error('Fill in AM_PUBLISHER and AM_APP at the top of the code first');
  var me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(), owner = SpreadsheetApp.getActive().getOwner();
  if (!me || !owner || owner.getEmail().toLowerCase() !== me) throw new Error('This runs only as the owner of the sheet');
  return me;
}

function amTab_(name, head) {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, head.length).setValues([head]); sh.setFrozenRows(1); }
  if (sh.getRange(1, 1, 1, head.length).getDisplayValues()[0].join('|') !== head.join('|')) throw new Error('The columns of the ' + name + ' tab were changed');
  return sh;
}

// Plain text, so IDs keep every digit and a name that starts with "=" is not run as a formula.
function amWrite_(sh, row, rows) {
  if (row + rows.length - 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 50);
  sh.getRange(row, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows.map(function (r) { return r.map(String); }));
}

function amFill_(name, head, rows) {
  var sh = amTab_(name, head);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, head.length).clearContent();
  if (rows.length) amWrite_(sh, 2, rows);
}

/* The Requests tab, only if nobody but the owner can edit the sheet.
   Anyone who can edit the sheet can also edit this script, which runs with the owner's access, so locking the tab alone is not enough.
   People who come in through a shared link are not in this list, so never share this sheet by link. */
function amRequests_(who) {
  if (SpreadsheetApp.getActive().getEditors().some(function (u) { return u.getEmail().toLowerCase() !== who; })) throw new Error('Other people can edit this sheet, and so this script. Remove them first');
  var sh = amTab_('Requests', AM_REQ_HEAD), lock = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET)[0];
  var safe = lock && !lock.isWarningOnly() && !lock.canDomainEdit() && !lock.getUnprotectedRanges().length &&
    lock.getEditors().every(function (u) { return u.getEmail().toLowerCase() === who; });
  if (!safe) throw new Error('Other people can edit the Requests tab, so nothing is applied');
  return sh;
}

// Counts one more change today, or throws. Kept in the script, so clearing the Log does not reset it.
function amCount_() {
  var props = PropertiesService.getScriptProperties(), day = amNow_().slice(0, 10), old = String(props.getProperty('changes') || '').split('|');
  var n = old[0] === day ? Number(old[1]) : 0;
  if (n >= AM_MAX_DAY) throw new Error('The limit of ' + AM_MAX_DAY + ' changes a day is reached');
  props.setProperty('changes', day + '|' + (n + 1));
}

// Handles one row and returns { status, text, hash }.
function amRow_(q, who) {
  var form = null;
  try { form = JSON.parse(q.details || '{}'); } catch (e) {}
  if (!form || typeof form !== 'object' || Array.isArray(form)) throw new Error('The Details cell is not a JSON object');
  if (q.status === 'RUN') {
    if (q.job === 'REPORT') return { status: 'DONE', text: amSaveReport_(form.period || '7 days') };
    if (q.job === 'SUGGEST') return { status: 'DONE', text: amSuggest_(q.group, form.period || '30 days') };
    throw new Error('RUN is only for REPORT and SUGGEST');
  }
  if (q.status === 'APPROVED') {
    var age = (Date.now() - Date.parse(q.time)) / 36e5;
    if (!q.request || !q.approval) throw new Error('The row has no request number or no approval from the chat');
    if (!/^[0-9a-f]{64}$/.test(q.hash) || !(age >= 0 && age <= AM_FRESH_HOURS)) throw new Error('No plan was checked in the last ' + AM_FRESH_HOURS + ' hours. Set the row to CHECK first');
  }
  var p = amPlan_(q.job, q.group, form), hash = amHash_(p);
  if (q.status === 'CHECK') return { status: 'CHECKED', text: p.text.join('\n'), hash: hash };
  if (hash !== q.hash) throw new Error('AdMob or the row changed after the check, so nothing was done. Set the row to CHECK again');
  var log = amTab_('Log', AM_LOG_HEAD);
  amCount_();
  var n = log.getLastRow() + 1, line = function (r) { return [[amNow_(), who, p.job, p.group, p.text.join('\n'), r, q.request, q.approval]]; };
  amWrite_(log, n, line('STARTED'));
  SpreadsheetApp.flush();
  var out = amApply_(p);
  amWrite_(log, n, line(out.status + ': ' + out.text));
  return out;
}

// The timer runs this. Without a row to do it does not call AdMob at all. One row per run, because AdMob limits calls per minute.
function amTick() {
  var who = amOwner_(), lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var sh = amRequests_(who), n = sh.getLastRow() - 1;
    if (n < 1 || String(sh.getRange(1, 13).getDisplayValues()[0][0]).trim().toUpperCase() !== 'ON') return;
    var rows = sh.getRange(2, 1, n, AM_REQ_HEAD.length).getDisplayValues();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].map(function (v) { return v.trim(); }), out;
      var q = { request: r[0], status: r[1].toUpperCase(), job: r[2].toUpperCase(), group: r[3], details: r[4], approval: r[6], hash: r[8], time: r[9] };
      if (['RUN', 'CHECK', 'APPROVED'].indexOf(q.status) === -1) continue;
      // Taken out of its status first, so a run that breaks half way is never repeated.
      sh.getRange(i + 2, 2).setValue('WORKING');
      SpreadsheetApp.flush();
      try { out = amRow_(q, who); } catch (e) { out = { status: 'FAILED', text: e.message }; }
      sh.getRange(i + 2, 2).setValue(out.status);
      sh.getRange(i + 2, 8, 1, 3).setNumberFormat('@').setValues([[String(out.text).slice(0, 5000), out.hash || '', amNow_()]]);
      return;
    }
  } finally { lock.releaseLock(); }
}

// Run once by hand: makes the tabs, locks Requests to you, switches the timer on.
function amSetup() {
  var who = amOwner_(), sh = amTab_('Requests', AM_REQ_HEAD);
  sh.getRange(1, 1, sh.getMaxRows(), AM_REQ_HEAD.length).setNumberFormat('@');
  sh.getRange(1, 12, 1, 2).setValues([['Timer (ON / OFF)', 'ON']]);
  sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach(function (p) { p.remove(); });
  var lock = sh.protect().setDescription('Only the owner may write requests');
  lock.removeEditors(lock.getEditors().filter(function (u) { return u.getEmail().toLowerCase() !== who; }));
  if (lock.canDomainEdit()) lock.setDomainEdit(false);
  amRequests_(who);
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'amTick') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('amTick').timeBased().everyMinutes(1).create();
}
