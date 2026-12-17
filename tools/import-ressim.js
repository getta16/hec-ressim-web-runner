// node tools/import-ressim.js <ResSim watershed folder> <id> "<label>": keeps an imported watershed as a built-in project in data/<id>/
const fs = require('fs'), path = require('path'), R = require('../engine.js'), C = require('./compare.js');
const [, , dir, id, label] = process.argv, { model, series } = C.load(dir)[0], T = R.parseTime, w = model.window, out = path.join(__dirname, '..', 'data', id);
const used = new Set(); for (const n of model.nodes) if (n.inflow && n.inflow.series) used.add(n.inflow.series);
for (const a of model.alternatives) { Object.values(a.inflows || {}).forEach(x => used.add(x.series)); for (const k of ['lookbackElev', 'lookbackRelease']) Object.values(a[k] || {}).forEach(x => used.add(x)); Object.values(a.ref || {}).forEach(r => Object.values(r).forEach(x => used.add(x))); }
model.inst = true; fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, id + '.json'), JSON.stringify(model)); fs.writeFileSync(path.join(out, id + '_series.csv'), R.seriesCsv(series, [...used], T(w.lookback || w.start), T(w.end), w.dt)); fs.writeFileSync(path.join(out, 'label.txt'), label + '\n');
