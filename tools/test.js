// node tools/test.js: hydraulic and operating checks with known answers
const fs = require('fs'), path = require('path'), R = require('../engine.js');
let bad = 0; const ok = (name, c, info = '') => { if (!c) bad++; console.log(`${c ? 'ok  ' : 'FAIL'} ${name} ${info}`); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const series = (f, n, min = 60) => ({ start: 0, interval: min, values: Float64Array.from({ length: n }, (_, i) => f(i)) });
const H = 3600000;
// prismatic pool: 10 km², 10 MCM per metre
const dam = (zones, rules, extra = {}) => ({ id: 'r', name: 'R', type: 'reservoir', inflow: { series: 'q' }, pool: [[0, 10, 0], [100, 10, 1000]], outlets: [{ name: 'g', kind: 'controlled', table: [[0, 1e5], [100, 1e5]] }], opsets: [{ name: 'o', guide: 'C', zones: zones || [{ name: 'F', levels: [['01-01', 90]], rules: [] }, { name: 'C', levels: [['01-01', 50]], rules: [] }], rules: rules || [] }], down: null, ...extra });
const go = (nodes, q, n, opt = {}) => R.run({ units: 'SI', nodes }, { series: { q, ...(opt.series || {}) }, start: 0, end: n * H, dt: 1, alternative: { start: opt.e != null ? { r: opt.e } : {}, startRelease: opt.o != null ? { r: opt.o } : {} } });
const Z = (rules, rc = rules) => [{ name: 'F', levels: [['01-01', 90]], rules }, { name: 'C', levels: [['01-01', 50]], rules: rc }];

{ const r = go([dam()], series(() => 100, 50), 50).nodes.r; ok('on the guide curve outflow = inflow', r.outflow.every(v => near(v, 100, 1e-3)) && near(r.elev[49], 50, 1e-6)); }
{ const r = go([dam()], series(() => 100, 100), 100, { e: 49.9 }).nodes.r; const i = [...r.outflow].findIndex(v => v > 1e-6); ok('fills to the guide in V/Q', near(i + 1, Math.ceil(1e6 / 360000), 1), `step ${i + 1}`); ok('and holds it', near(r.elev[99], 50, 1e-6)); }
{ const r = go([dam(Z(['m']), [{ name: 'm', type: 'max', value: 60 }])], series(() => 100, 50), 50, { o: 60 }).nodes.r; ok('max release rule, storage = ∫(I−O)', r.outflow.every(v => near(v, 60, 1e-3)) && near(r.stor[49], 500 + 40 * 3600 * 50 / 1e6, 1e-6) && r.reason[9] === 'rule:m'); }
{ const rules = [{ name: 'a', type: 'max', value: 30 }, { name: 'b', type: 'min', value: 50 }]; const A = go([dam(Z(['a', 'b']), rules)], series(() => 0, 5), 5).nodes.r, B = go([dam(Z(['b', 'a']), rules)], series(() => 0, 5), 5).nodes.r; ok('the rule with the higher priority wins', near(A.outflow[2], 30, 1e-3) && near(B.outflow[2], 50, 1e-3)); }
{ const r = go([dam(Z(['m', 'i']), [{ name: 'i', type: 'incr', value: 5 }, { name: 'm', type: 'min', value: 10 }])], series(() => 0, 20), 20, { e: 60 }).nodes.r; let good = true; for (let i = 1; i < 20; i++) good = good && near(r.outflow[i] - r.outflow[i - 1], 5, 1e-3); ok('rate of increase', good); }
{ // linear reservoir: O = k·S, exact recession S0·exp(−kt)
  const k = 1e-5, d = dam(Z([]), [], { pool: [[0, 10, 0], [100, 10, 1000]], outlets: [{ name: 'w', kind: 'uncontrolled', table: [[0, 0], [100, k * 1e9]] }] }); const r = go([d], series(() => 0, 48), 48, { e: 40, o: 4000 }).nodes.r, ex = 400 * Math.exp(-k * 48 * 3600); ok('uncontrolled outlet: linear reservoir recession', near(r.stor[47], ex, ex * 1e-3), `${r.stor[47].toFixed(3)} / ${ex.toFixed(3)}`); }
{ const d = dam([{ name: 'F', levels: [['01-01', 90]], rules: ['m'] }, { name: 'C', levels: [['01-01', 50]], rules: ['m'] }, { name: 'I', levels: [['01-01', 49.99]], rules: ['m'], inactive: true }], [{ name: 'm', type: 'min', value: 100 }]); const r = go([d], series(() => 0, 20), 20).nodes.r; ok('no release below the inactive zone', near(r.elev[19], 49.99, 1e-6) && r.outflow[19] < 1e-6 && r.reason[19] === 'inactive'); }
{ const f = R.router({ method: 'muskingum', K: 6, X: 0.2, n: 2 }, 1); let s = 0, m = 0; f(0); for (let i = 0; i < 400; i++) { const v = f(i ? 0 : 1); s += v; m += v * i; } ok('Muskingum keeps volume and travels K hours', near(s, 1, 1e-9) && near(m, 6, 1e-6), `Σ=${s.toFixed(6)} t=${m.toFixed(3)} h`); }
{ const f = R.router({ method: 'lag', lag: 2.5 }, 1); f(0); const o = [10, 0, 0, 0, 0].map(f); ok('lag routing', near(o[2], 5, 1e-9) && near(o[3], 5, 1e-9)); }
for (const [m, d] of [['null', { method: 'null' }], ['lag', { method: 'lag', lag: 6 }], ['muskingum', { method: 'muskingum', K: 6, X: 0.2, n: 3 }]]) {
  const r = dam(Z(['c']), [{ name: 'c', type: 'downmax', at: 'j', value: 300 }], { down: { to: 'j', ...d } }), j = { id: 'j', name: 'J', type: 'junction', limit: 300, inflow: { series: 'l' }, down: null };
  const x = go([r, j], series(i => 100 + 300 * Math.exp(-(((i - 40) / 12) ** 2)), 160), 160, { series: { l: series(i => 50 + 200 * Math.exp(-(((i - 46) / 10) ** 2)), 160) } }).nodes;
  ok(`downstream limit kept (${m})`, Math.max(...x.j.outflow) < 300 * 1.05 && Math.max(...x.j.unreg) > 400 && Math.max(...x.j.outflow) > 290, `max ${Math.max(...x.j.outflow).toFixed(2)}, unregulated ${Math.max(...x.j.unreg).toFixed(0)}`);
  const r2 = dam(Z(['c']), [{ name: 'c', type: 'downmin', at: 'j', value: 120 }], { down: { to: 'j', ...d } });
  const y = go([r2, j], series(() => 0, 160), 160, { e: 45, series: { l: series(i => 50 + 30 * Math.sin(i / 25), 160) } }).nodes; ok(`downstream minimum kept (${m})`, Math.min(...y.j.outflow.slice(12)) > 117, `min ${Math.min(...y.j.outflow).toFixed(2)}`);
}
ok('seasonal table wraps the year', near(R.seasonal([['02-01', 10], ['12-01', 20]], Date.UTC(2025, 0, 1)), 15, 0.2));
ok('Buddhist years in CSV', R.parseTime('20/09/2568 06:00') === Date.UTC(2025, 8, 20, 6));
{ const s = R.parseCsv('time,a\n2025-01-01 01:00,1\n2025-01-01 02:00,3\n2025-01-01 03:00,\n2025-01-01 04:00,5\n').a; const v = R.resample(s, [Date.UTC(2025, 0, 1, 2), Date.UTC(2025, 0, 1, 4)], 2); ok('CSV and resampling', v[0] === 2 && v[1] === 5); }
for (const id of fs.readdirSync(path.join(__dirname, '..', 'data')).filter(x => !/\./.test(x))) {
  const d = path.join(__dirname, '..', 'data', id), f = fs.readdirSync(d), m = JSON.parse(fs.readFileSync(path.join(d, f.find(x => /json$/.test(x))))), s = R.parseCsv(fs.readFileSync(path.join(d, f.find(x => /csv$/.test(x))), 'utf8'));
  if (m.inst) { for (const k in s) s[k].inst = true; for (const r of require('./compare.js').compare({ model: m, series: s })) if (r.k === 'elev' || r.node === 'Beech Ck Station') ok(`${id} / ${r.alt}: ${r.node} ${r.k} against HEC-ResSim`, r.k === 'elev' ? r.max < 0.03 : r.nse > 0.999, `max |Δ| ${r.max.toFixed(3)}, RMSE ${r.rmse.toFixed(3)}`); continue; }
  for (const a of m.alternatives) {
    const o = R.run(m, { alternative: a, series: s, start: R.parseTime(m.window.start), end: R.parseTime(m.window.end), dt: m.window.dt });
    const rs = o.order.filter(k => o.nodes[k].type === 'reservoir').map(k => o.nodes[k]);
    ok(`${id} / ${a.name}: mass balance`, rs.every(r => Math.abs(r.stats.balance) < 1e-6 * Math.max(1, r.stats.volIn)));
    for (const k of o.order) { const r = o.nodes[k], t = r.stats; console.log('      ', k.padEnd(6), t.maxElev ? `in ${t.peakIn.v.toFixed(0)} out ${t.peakOut.v.toFixed(0)} elev ${t.minElev.v.toFixed(2)}–${t.maxElev.v.toFixed(2)} ${[...new Set(r.reason)].join(' | ')}` : `peak ${t.peakOut.v.toFixed(0)} unreg ${t.peakUnreg.v.toFixed(0)} over ${t.overLimit}h/${t.overLimitUnreg}h ${r.demand ? `divert ${t.diverted.toFixed(0)}/${t.demand.toFixed(0)}` : ''}`); }
    if (o.warnings.length) console.log('       warnings', JSON.stringify(o.warnings));
  }
}
console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0);
