// Writes the two synthetic sample projects to data/<id>/ and bundles them in data/samples.js
const fs = require('fs'), path = require('path'), R = require('../engine.js');
const root = path.join(__dirname, '..', 'data'), DAY = 86400000;
const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
// pool table of a valley: storage = V·((e−e0)/H)^m
const pool = (e0, e1, H, V, m) => { const t = []; for (let e = e0; e <= e1; e += 2) { const x = (e - e0) / H; t.push([e, r3(e === e0 ? 0 : V * m / H * x ** (m - 1)), r3(V * x ** m)]); } return t; };
const orifice = (inv, qRef, hRef, top) => { const t = [[inv, 0]]; for (const h of [1, 2, 5, 10, 15, 20, 25, 30]) if (inv + h <= top) t.push([inv + h, r1(qRef * Math.sqrt(h / hRef))]); return t; };
const weir = (crest, C, L, top) => { const t = []; for (let h = 0; crest + h <= top + 1e-9; h += 0.5) t.push([crest + h, r1(C * L * h ** 1.5)]); return t; };
const gamma = (t, peak, tp, k) => t <= 0 ? 0 : peak * (t / tp * Math.exp(1 - t / tp)) ** k;
const csv = (times, cols) => ['time,' + Object.keys(cols).map(R.csvCell).join(','), ...times.map((t, i) => R.iso(t) + ',' + Object.values(cols).map(c => r1(c[i])).join(','))].join('\n') + '\n';
const EVAP = [115, 125, 165, 175, 160, 135, 130, 125, 115, 115, 110, 110];

function seasonalDam() {
  const times = Array.from({ length: 365 }, (_, i) => Date.UTC(2025, 0, 2) + i * DAY);
  const ev = [[135, 60, 4, 2], [172, 85, 5, 2], [205, 120, 5, 2], [228, 190, 6, 2], [246, 330, 6, 2.4], [262, 420, 7, 2.4], [281, 260, 6, 2], [300, 110, 6, 2]];
  const season = (d) => 4 + 30 * Math.exp(-(((d - 255) / 46) ** 2));
  const flow = times.map((_, d) => season(d) + ev.reduce((s, [d0, p, tp, k]) => s + gamma(d - d0, p * 0.8, tp, k), 0));
  const side = flow.map((q, d) => 1.2 + 0.16 * (q * 0.6 + (flow[Math.max(0, d - 1)]) * 0.4));
  const zones = (con) => [
    { name: 'Top of Dam', levels: [['01-01', 166]], rules: ['Release up to inflow', 'Min environmental flow'] },
    { name: 'Flood Control', levels: [['01-01', 162]], rules: ['Max channel release', 'Rate of increase', 'Rate of decrease', 'Min environmental flow'] },
    { name: 'Conservation', levels: con, rules: ['Max channel release', 'Irrigation supply', 'Min environmental flow', 'Rate of decrease'] },
    { name: 'Drought', levels: [['01-01', 142]], rules: ['Min environmental flow'] },
    { name: 'Inactive', levels: [['01-01', 136]], rules: [], inactive: true },
  ];
  const rules = [
    { name: 'Max channel release', type: 'max', by: 'const', value: 220 },
    { name: 'Min environmental flow', type: 'min', by: 'const', value: 5 },
    { name: 'Irrigation supply', type: 'min', by: 'date', table: [['01-01', 26], ['04-15', 26], ['05-15', 12], ['10-31', 12], ['11-20', 26], ['12-31', 26]] },
    { name: 'Release up to inflow', type: 'max', by: 'inflow', table: [[0, 0], [5000, 5000]] },
    { name: 'Rate of increase', type: 'incr', value: 4 }, { name: 'Rate of decrease', type: 'decr', value: 4 },
  ];
  const model = {
    format: 'ressim-web/1', name: 'Seasonal Dam', units: 'SI',
    note: 'ข้อมูลสมมติเพื่อการสาธิต ไม่ใช่เขื่อนจริง / Synthetic data for demonstration, not a real dam',
    window: { start: '2025-01-01 00:00', end: '2026-01-01 00:00', dt: 24 },
    nodes: [
      { id: 'dam', name: 'Upper Dam', type: 'reservoir', x: 260, y: 90, inflow: { series: 'Dam Inflow' }, pool: pool(126, 168, 40, 620, 2.4), evap: EVAP, seepage: 0.3,
        outlets: [{ name: 'River outlet', kind: 'controlled', table: orifice(134, 90, 25, 168) }, { name: 'Gated spillway', kind: 'controlled', table: weir(154, 1.9, 24, 168) }, { name: 'Emergency spillway', kind: 'uncontrolled', table: weir(162, 1.7, 60, 168) }],
        opsets: [{ name: 'Seasonal guide curve', guide: 'Conservation', zones: zones([['01-01', 159], ['02-01', 158.5], ['05-31', 151], ['08-15', 152], ['10-15', 157], ['11-20', 159.5], ['12-31', 159]]), rules }, { name: 'Fixed guide curve', guide: 'Conservation', zones: zones([['01-01', 159.5]]), rules: JSON.parse(JSON.stringify(rules)) }],
        down: { to: 'weir', method: 'muskingum', K: 24, X: 0.2, n: 1 } },
      { id: 'weir', name: 'Irrigation Weir', type: 'junction', x: 340, y: 250, inflow: { series: 'Side Flow' }, divert: { name: 'Main canal', monthly: [22, 24, 22, 14, 10, 16, 16, 10, 4, 4, 14, 22] }, down: { to: 'town', method: 'null' } },
      { id: 'town', name: 'Town Gauge', type: 'junction', x: 300, y: 390, limit: 250, down: null },
    ],
    alternatives: [{ name: 'Seasonal', ops: { dam: 'Seasonal guide curve' }, start: { dam: 157 } }, { name: 'Fixed', ops: { dam: 'Fixed guide curve' }, start: { dam: 157 } }],
  };
  return { id: 'seasonal', label: 'Seasonal Dam (1 เขื่อน · รายวัน 1 ปี · ข้อมูลสมมติ)', files: { 'seasonal_dam.json': JSON.stringify(model, null, 1), 'seasonal_dam_inflow.csv': csv(times, { 'Dam Inflow': flow, 'Side Flow': side }) } };
}

function twinDams() {
  const H = 3600000, times = Array.from({ length: 24 * 18 }, (_, i) => Date.UTC(2025, 8, 20, 1) + i * H);
  const hyd = (b, l) => times.map((_, h) => b + l.reduce((s, [h0, p, tp, k]) => s + gamma(h - h0, p, tp, k), 0));
  const rules = (city) => [
    { name: 'Max channel release', type: 'max', by: 'const', value: 700 }, { name: 'Min release', type: 'min', by: 'const', value: 10 },
    ...(city ? [{ name: 'City limit', type: 'downmax', at: 'city', value: 1100 }] : []),
    { name: 'Rate of increase', type: 'incr', value: 50 }, { name: 'Rate of decrease', type: 'decr', value: 50 },
  ];
  const ops = (top, flood, con, ina) => [true, false].map(city => ({ name: city ? 'Downstream control' : 'Local control only', guide: 'Conservation',
    zones: [{ name: 'Top of Dam', levels: [['01-01', top]], rules: ['Min release'] }, { name: 'Flood Control', levels: [['01-01', flood]], rules: [...(city ? ['City limit'] : []), 'Max channel release', 'Min release', 'Rate of increase', 'Rate of decrease'] }, { name: 'Conservation', levels: [['01-01', con]], rules: [...(city ? ['City limit'] : []), 'Max channel release', 'Min release', 'Rate of increase', 'Rate of decrease'] }, { name: 'Inactive', levels: [['01-01', ina]], rules: [], inactive: true }], rules: rules(city) }));
  const model = {
    format: 'ressim-web/1', name: 'Twin Dams', units: 'SI',
    note: 'ข้อมูลสมมติเพื่อการสาธิต ไม่ใช่ลุ่มน้ำจริง / Synthetic data for demonstration, not a real basin',
    window: { start: '2025-09-20 00:00', end: '2025-10-08 00:00', dt: 1 },
    nodes: [
      { id: 'north', name: 'North Dam', type: 'reservoir', x: 170, y: 80, inflow: { series: 'North Inflow' }, pool: pool(180, 226, 40, 300, 2.3), evap: EVAP, seepage: 0,
        outlets: [{ name: 'Sluice', kind: 'controlled', table: orifice(188, 160, 25, 226) }, { name: 'Gated spillway', kind: 'controlled', table: weir(206, 1.9, 30, 226) }, { name: 'Emergency spillway', kind: 'uncontrolled', table: weir(220, 1.7, 80, 226) }],
        opsets: ops(225, 220, 212, 192), down: { to: 'conf', method: 'muskingum', K: 5, X: 0.2, n: 3 } },
      { id: 'east', name: 'East Dam', type: 'reservoir', x: 450, y: 110, inflow: { series: 'East Inflow' }, pool: pool(150, 192, 36, 210, 2.2), evap: EVAP, seepage: 0,
        outlets: [{ name: 'Sluice', kind: 'controlled', table: orifice(156, 120, 25, 192) }, { name: 'Gated spillway', kind: 'controlled', table: weir(174, 1.9, 24, 192) }, { name: 'Emergency spillway', kind: 'uncontrolled', table: weir(186, 1.7, 70, 192) }],
        opsets: ops(191, 186, 179, 160), down: { to: 'conf', method: 'muskingum', K: 3, X: 0.2, n: 2 } },
      { id: 'conf', name: 'Confluence', type: 'junction', x: 310, y: 250, down: { to: 'city', method: 'lag', lag: 4 } },
      { id: 'city', name: 'City', type: 'junction', x: 330, y: 390, limit: 1100, inflow: { series: 'City Local' }, down: null },
    ],
    alternatives: [{ name: 'City control', ops: { north: 'Downstream control', east: 'Downstream control' }, start: { north: 212, east: 179 } }, { name: 'No downstream control', ops: { north: 'Local control only', east: 'Local control only' }, start: { north: 212, east: 179 } }],
  };
  const cols = { 'North Inflow': hyd(45, [[40, 1150, 22, 3], [150, 420, 20, 3]]), 'East Inflow': hyd(30, [[34, 820, 18, 3], [146, 300, 18, 3]]), 'City Local': hyd(60, [[44, 680, 16, 3], [152, 240, 16, 3]]) };
  return { id: 'twin', label: 'Twin Dams (2 เขื่อนขนาน · น้ำหลากรายชั่วโมง · ข้อมูลสมมติ)', files: { 'twin_dams.json': JSON.stringify(model, null, 1), 'twin_dams_inflow.csv': csv(times, cols) } };
}

const synthetic = [twinDams(), seasonalDam()];
for (const s of synthetic) { const d = path.join(root, s.id); fs.mkdirSync(d, { recursive: true }); for (const f in s.files) fs.writeFileSync(path.join(d, f), s.files[f]); }
// projects brought in with tools/import-ressim.js
const imported = fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, 'label.txt'))).map(id => { const d = path.join(root, id); return { id, label: fs.readFileSync(path.join(d, 'label.txt'), 'utf8').trim(), files: Object.fromEntries(fs.readdirSync(d).filter(f => /\.(json|csv)$/.test(f)).map(f => [f, fs.readFileSync(path.join(d, f), 'utf8')])) }; });
const all = [...imported, ...synthetic];
fs.writeFileSync(path.join(root, 'samples.js'), '// generated by tools/make-samples.js\nwindow.RESSIM_SAMPLES = ' + JSON.stringify(all) + ';\n');
