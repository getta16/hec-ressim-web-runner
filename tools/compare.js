// node tools/compare.js <ResSim watershed folder>: imports it, runs every alternative and compares with HEC-ResSim's own simulation.dss
const fs = require('fs'), path = require('path'), R = require('../engine.js'), F = require('../rsys.js'), D = require('../dss.js');
function load(dir) { const out = [], walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(rsys|ralt|fits|simperiod|dss|dbf|dbt)$/i.test(e.name)) out.push({ path: path.relative(dir, p), bytes: new Uint8Array(fs.readFileSync(p)) }); } }; walk(dir); return F.readWatershed(out, D); }
function compare({ model, series }, log = () => {}) {
  const T = R.parseTime, w = model.window, rows = [];
  for (const a of model.alternatives) {
    const o = R.run(model, { alternative: a, series, start: T(w.start), end: T(w.end), lookback: w.lookback && T(w.lookback), dt: w.dt });
    for (const id of o.order) for (const k of ['flow', 'elev']) { const ref = (a.ref && a.ref[id] || {})[k]; if (!ref) continue; const f = R.fit(k === 'flow' ? o.nodes[id].outflow : o.nodes[id].elev, R.resample(series[ref], o.times, o.dtH)); if (f) rows.push({ alt: a.name, node: model.nodes.find(n => n.id === id).name, k, ...f }); }
    log(a.name, o.warnings);
  }
  return rows;
}
module.exports = { load, compare };
if (require.main === module) for (const p of load(process.argv[2])) {
  console.log(`\n# ${p.model.name} (${p.model.units}), ${p.model.nodes.length} nodes, window ${JSON.stringify(p.model.window)}`); p.model.importNotes.forEach(n => console.log('  note:', n));
  for (const r of compare(p, (a, w) => w.length && console.log('  ', a, JSON.stringify(w)))) console.log('  ', r.alt.padEnd(12), r.node.padEnd(26), r.k, 'n', r.n, 'max', r.max.toFixed(3), 'rmse', r.rmse.toFixed(3), 'bias', r.bias.toFixed(3), 'NSE', r.nse.toFixed(5));
}
