/* ===================== FLOOR IDEAS =====================
   Pure calculation on one group's numbers per country. It calls no service and changes nothing.
   The numbers below are examples to start from, not advice. Test them on your own traffic.
   1. A country counts only with FL_MIN_COUNTRY impressions and a group only with FL_MIN_GROUP, so a few lucky impressions never set a floor.
   2. The best earning countries are used until they cover FL_SHARE of the earnings, at most FL_MAX_COUNTRIES.
   3. Each used country gives floors at FL_STEPS times its real eCPM.
   4. Floors closer to each other than FL_NEAR times are merged. */
var FL_MIN_COUNTRY = 200, FL_MIN_GROUP = 500, FL_SHARE = 0.8, FL_MAX_COUNTRIES = 4;
var FL_STEPS = [1, 1.5, 2], FL_NEAR = 1.2;

// rows: [{ item: country, impressions, earnings }]
function flSuggest_(rows) {
  var out = { floors: [], used: [], thin: [], why: '' }, sum = 0;
  var total = function (k) { return rows.reduce(function (a, r) { return a + r[k]; }, 0); }, all = total('earnings');
  if (total('impressions') < FL_MIN_GROUP) { out.why = 'The group has ' + total('impressions') + ' impressions, ' + FL_MIN_GROUP + ' are needed'; return out; }
  rows.slice().sort(function (a, b) { return b.earnings - a.earnings; }).forEach(function (r) {
    if (!(r.earnings > 0) || sum >= FL_SHARE * all || out.used.length >= FL_MAX_COUNTRIES) return;
    sum += r.earnings;
    if (r.impressions < FL_MIN_COUNTRY) out.thin.push(r);
    else out.used.push({ item: r.item, impressions: r.impressions, ecpm: Math.round(1e5 * r.earnings / r.impressions) / 100 });
  });
  if (!out.used.length) { out.why = 'No top country has ' + FL_MIN_COUNTRY + ' impressions'; return out; }
  var raw = [];
  out.used.forEach(function (c) { FL_STEPS.forEach(function (s) { raw.push(Math.round(c.ecpm * s * 100) / 100); }); });
  raw.filter(function (v) { return v >= 0.01; }).sort(function (a, b) { return a - b; }).forEach(function (v) {
    if (!out.floors.length || v / out.floors[out.floors.length - 1] >= FL_NEAR) out.floors.push(v);
  });
  out.floors.reverse();
  return out;
}
