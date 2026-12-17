// Reads the text files of a HEC-ResSim 4 watershed (.rsys network, .ralt alternative, .fits time-series set, .simperiod).
(function (root) {
  'use strict';
  // HEC "AsciiSerializer" object graph → plain objects; $c = class name, REF resolved to the same object
  function parseGraph(text) {
    const L = text.split(/\r?\n/), byId = new Map(); let i = 0;
    while (i < L.length && !L[i].trim().startsWith('{=')) i++;
    if (i >= L.length) return null;
    function value() {
      const s = L[i].trim();
      if (s.startsWith('{=')) return object();
      if (s.startsWith('{[')) { i++; const a = []; while (i < L.length && L[i].trim() !== '}]') a.push(value()); i++; return a; }
      if (s === '{ENUM') { let v = null; i++; while (i < L.length && L[i].trim() !== '}ENUM') { const t = L[i++].trim(); if (t.startsWith('STR=')) v = t.slice(4); } i++; return v; }
      i++;
      const m = /^([A-Z]+)=(.*)$/s.exec(s);
      if (!m) return s;
      const [, k, v] = m;
      if (k === 'REF') return byId.get(v);
      if (k === 'Z') return v === 'true';
      if (k === 'STR') return v;
      if (k === 'NULL') return null;
      const n = v === '-Infinity' ? -Infinity : v === 'Infinity' ? Infinity : +v;
      return Number.isNaN(n) ? v : n;
    }
    function object() {
      const o = { $c: L[i++].trim().slice(2) };
      while (i < L.length) {
        const s = L[i].trim();
        if (s === '}') { i++; if (o.$c[0] !== '[') return o; const a = (o.$arr && o.$arr[0]) || o.$items || []; byId.set(o.$id, a); return a; }
        if (s.startsWith('ID=')) { byId.set(s.slice(3), o); o.$id = s.slice(3); i++; }
        else if (s.startsWith('FLD=')) { i++; const n = L[i].trim(); if (n.startsWith('FLD=') || n === '}') continue; o[s.slice(4)] = value(); }
        else if (/^\{\[=/.test(s)) { i++; const a = []; while (i < L.length && L[i].trim() !== '}]') { const t = L[i].trim(); if (t.startsWith('{')) a.push(value()); else { i++; for (const v of t.replace(/^[A-Z]=/, '').split(',')) if (v !== '') a.push(v === '-Infinity' ? -Infinity : +v); } } i++; (o.$arr = o.$arr || []).push(a); }
        else if (/^\{[A-Z]+$/.test(s)) { const end = '}' + s.slice(1); i++; const a = []; while (i < L.length && L[i].trim() !== end) a.push(value()); i++; if (o.$items) o.$more = a; else o.$items = a; }
        else { (o.$raw = o.$raw || []).push(s); i++; }
      }
      return o;
    }
    return object();
  }

  const base = (p) => p.split(/[\\/]/).pop();
  const latin = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; };
  // dBase IV table with memo fields → rows; the operations of every reservoir are object graphs kept in memos
  function readDbf(dbf, dbt) {
    const v = new DataView(dbf.buffer, dbf.byteOffset, dbf.byteLength), n = v.getUint32(4, true), head = v.getUint16(8, true), len = v.getUint16(10, true), fields = [], rows = [];
    for (let p = 32, at = 1; p + 32 <= head && dbf[p] !== 0x0d; p += 32) { const w = dbf[p + 16]; fields.push({ name: latin(dbf.subarray(p, p + 11)).replace(/\0.*$/, ''), type: String.fromCharCode(dbf[p + 11]), at, w }); at += w; }
    const m = dbt && new DataView(dbt.buffer, dbt.byteOffset, dbt.byteLength), bs = m ? m.getUint16(20, true) || 512 : 512;
    for (let r = 0; r < n; r++) {
      const o = head + r * len; if (o + len > dbf.length || dbf[o] === 0x2a) continue; // deleted
      const row = {};
      for (const f of fields) {
        const t = latin(dbf.subarray(o + f.at, o + f.at + f.w)).trim();
        if (f.type === 'M') { const k = +t * bs; row[f.name] = t && m && k + 8 <= dbt.length ? latin(dbt.subarray(k + 8, k + m.getUint32(k + 4, true))) : ''; } else row[f.name] = t;
      }
      rows.push(row);
    }
    return rows;
  }
  const items = (c) => (Array.isArray(c) ? c : c && c.$items) || [];
  const pairs = (p) => p && p.$arr && p.$arr.length >= 2 && p.$arr[0].length ? p.$arr[0].map((x, i) => [x, p.$arr[1][i]]) : [];
  const table = (o) => { if (!o || typeof o !== 'object') return []; for (const k in o) if (k[0] !== '$' && o[k] && o[k].$arr) { const p = pairs(o[k]); if (p.length) return p; } return pairs(o); };
  const cls = (o) => o && o.$c ? o.$c.split('.').pop() : '';
  const clean = (n) => String(n).replace(/^~E\d+~/, '');
  const MD = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function seasonal(rec) { // minutes of a leap year, 1440 = 1 January 24:00
    const t = rec && rec._timeArray || [], d = rec && rec._dataArray || [];
    if (!d.length) return [];
    if (d.every(v => v === d[0])) return [['01-01', d[0]]];
    return t.map((m, i) => { let k = Math.max(1, Math.round(m / 1440)), mo = 0; while (mo < 11 && k > MD[mo]) k -= MD[mo++]; return [String(mo + 1).padStart(2, '0') + '-' + String(Math.min(k, MD[mo])).padStart(2, '0'), d[i]]; });
  }
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const simTime = (s) => { const m = /^(\d{1,2})([A-Za-z]{3})(\d{4}),?\s*(\d{2}):?(\d{2})$/.exec(String(s || '').trim()); return m ? Date.UTC(+m[3], MON.indexOf(m[2].toUpperCase()), +m[1], +m[4], +m[5]) : NaN; };
  const iso = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

  // files: [{ path, bytes: Uint8Array }]; dss: the MiniDss module → [{ model, series }], one per network
  function readWatershed(files, dss) {
    const txt = (f) => new TextDecoder().decode(f.bytes), notBak = files.filter(f => !/\.bak$/i.test(f.path)), depth = (p) => p.split(/[\\/]/).length;
    const pickFile = (name) => notBak.filter(f => base(f.path).toLowerCase() === name.toLowerCase()).sort((a, b) => depth(a.path) - depth(b.path))[0];
    const cache = new Map(), openDss = (name) => { const f = pickFile(name); if (!f) return null; if (!cache.has(f.path)) { let d = null; try { d = dss.read(f.bytes); } catch (_) { /* not a DSS file */ } cache.set(f.path, d); } return cache.get(f.path); };
    const seen = new Set(), nets = notBak.filter(f => /\.rsys$/i.test(f.path)).sort((a, b) => depth(a.path) - depth(b.path)).filter(f => { if (/-\d_|-{2}/.test(base(f.path)) || seen.has(base(f.path))) return false; seen.add(base(f.path)); return true; });
    const simFiles = notBak.filter(f => /\.simperiod$/i.test(f.path)).sort((a, b) => depth(a.path) - depth(b.path)).filter((f, i, l) => l.findIndex(x => base(x.path) === base(f.path)) === i);
    return nets.map(f => readNetwork(f)).filter(Boolean);

    function paired(p, folderDss) { // a table kept in the object or in the network's DSS file
      const own = pairs(p); if (own.length) return own.map(([x, y]) => [x, [y]]);
      const path = ((p && p.$raw || []).find(r => r.startsWith('DSSPATH=')) || '').slice(8);
      if (!path || !folderDss) return [];
      const norm = (q) => q.split('/').slice(1, 4).join('/').toUpperCase(), full = path.toUpperCase();
      const r = folderDss.records.find(x => x.x && x.path.toUpperCase() === full) || folderDss.records.find(x => x.x && norm(x.path) === norm(path));
      return r ? r.x.map((x, i) => [x, r.curves.map(c => c[i])]) : [];
    }

    function readNetwork(file) {
      const g = parseGraph(txt(file)); if (!g) return null;
      const name = g._name || base(file.path).replace(/\.rsys$/i, ''), notes = [], note = (s) => { if (!notes.includes(s)) notes.push(s); };
      const folder = file.path.replace(/[^\\/]*$/, ''), stem = base(file.path).replace(/\.rsys$/i, '');
      const near = (n) => notBak.find(f => f.path.toLowerCase() === (folder + n).toLowerCase()) || pickFile(n);
      const tf = near(stem + '.dss'); let tables = null; if (tf) try { tables = dss.read(tf.bytes); } catch (_) { note('tables: ' + base(tf.path)); }
      const dbf = near(stem + 'Op.dbf'), dbt = near(stem + 'Op.dbt'), ops = [];
      if (dbf && dbt) for (const r of readDbf(dbf.bytes, dbt.bytes)) { try { const o = parseGraph(r.F_OBJ || ''); if (o) ops.push({ id: +r.F_ID, name: r.F_NAME, o }); } catch (_) { note('operations: ' + r.F_NAME); } } else note('operations: ' + stem + 'Op.dbf / .dbt');
      const els = items(g._elementVector), ends = (e, d) => items(e._nodeVector).filter((_, i) => e._nodeDirVector[i] === d || (items(e._nodeDirVector)[i] === d));
      const takes = (node) => els.find(e => ends(e, 1).includes(node));
      const nodes = [], byEl = new Map(), series = {}, factors = {};
      const xy = (e) => { const p = items(e._nodeVector).map(n => n._location).filter(l => l && Number.isFinite(l.e)); return p.length ? [p.reduce((a, l) => a + l.e, 0) / p.length, p.reduce((a, l) => a + l.n, 0) / p.length] : null; };
      let english = true;

      for (const e of els) {
        const c = cls(e);
        if (c !== 'JunctionElement' && c !== 'ReservoirElement') { if (c !== 'ReachElement') note(c + ' “' + e._name + '”'); continue; }
        const n = { id: 'e' + e._index, name: e._name, type: c === 'ReservoirElement' ? 'reservoir' : 'junction', pos: xy(e), down: null };
        byEl.set(e, n); nodes.push(n); factors[n.id] = [];
        for (const nd of ends(e, 1)) if (!(nd._upstreamElement && nd._upstreamElement.id > 0)) for (const p of items(nd._tsrecordVector).filter(p => /^flow$/i.test(p._paramName || '')).slice(0, 1)) factors[n.id].push({ name: clean(nd._name), factor: p._factor == null || !Number.isFinite(p._factor) ? 1 : p._factor });
      }
      const routing = (r) => {
        const f = r._function || items(r._timeStepRoutingFunctionMap).find(x => /Routing$/.test(cls(x))), k = cls(f);
        if (k === 'MuskingumRouting') return { method: 'muskingum', K: (f._muskingumK || [0])[0], X: (f._muskingumX || [0])[0], n: f._numberReaches || 1 };
        if (k === 'CoefRouting') { const c = f._coefArray || [1]; return c.length === 1 && Math.abs(c[0] - 1) < 1e-9 && !f._lag ? { method: 'null' } : { method: 'coef', coef: [...new Array(Math.round(f._lag || 0)).fill(0), ...c] }; }
        if (k === 'LagRouting' && Number.isFinite(f._lag)) return { method: 'lag', lag: f._lag };
        if (k !== 'NullRouting' && k) note('routing ' + k + ' “' + r._name + '” → no routing');
        return { method: 'null' };
      };
      const node2el = (idx) => { for (const e of els) if (items(e._nodeVector).some(n => n._index === idx) && cls(e) === 'JunctionElement') return byEl.get(e); return null; };
      for (const [e, n] of byEl) {
        let outs = ends(e, 0);
        if (outs.length > 1) note('“' + n.name + '”: ' + (outs.length - 1) + ' diverted outlet → joined to the main release');
        for (let o = outs[0], guard = 0, route = null; o && guard < 50; guard++) {
          const d = takes(o); if (!d) break;
          if (byEl.has(d)) { n.down = Object.assign({ to: byEl.get(d).id }, route || { method: 'null' }); break; }
          if (cls(d) !== 'ReachElement') break;
          if (route && route.method !== 'null') note('reaches in series below “' + n.name + '”'); else route = routing(d);
          if (Number.isFinite(d._constSeepage) && d._constSeepage) note('reach loss “' + d._name + '”');
          o = ends(d, 0)[0];
        }
        if (n.type === 'reservoir') reservoir(e, n);
      }

      function reservoir(e, n) {
        const all = []; const walk = (x) => { all.push(x); items(x._childElementVector || x._elemVector).forEach(walk); }; walk(e);
        n.outlets = []; n.opsets = []; n.seepage = 0;
        for (const x of all) {
          const f = x._function, k = cls(f);
          if (k === 'Storage') {
            const t = paired(f._capacityValues, tables); let rows = t.map(([el, c]) => [el, c.length > 1 && Number.isFinite(c[1]) ? c[1] : NaN, c[0]]);
            if (!rows.length) rows = items(f._capacityVector).map(r => [r.elev, r.area, r.stor]);
            n.pool = rows.filter((r, i) => !i || (r[0] > rows[i - 1][0] && r[2] > rows[i - 1][2]));
            if (f._useConicInterpolation && n.pool.every(r => Number.isFinite(r[1]))) n.conic = true;
            if ((f._monthlyEvap || []).some(v => Number.isFinite(v) && v)) n.evap = f._monthlyEvap.map(v => Number.isFinite(v) ? v : 0);
          } else if (k === 'AdjustableFlow' || k === 'Spillway') {
            let t = paired(k === 'Spillway' ? f._elevOutValues : f._capacityValuesBySetting, tables);
            if (!t.length && f._capacityValues) t = paired(f._capacityValues, tables);
            if (!t.length && k === 'Spillway' && !f._spillFunctionType && f._weirCoef > 0 && f._topLength > 0 && n.pool) { const top = n.pool[n.pool.length - 1][0]; for (let h = 0, st = Math.max(0.25, (top - f._topOfDam) / 40); f._topOfDam + h <= top + 1e-6; h += st) t.push([f._topOfDam + h, [f._weirCoef * f._topLength * h ** 1.5]]); }
            let m = 0; const table = t.map(([el, c]) => [el, m = Math.max(m, 0, ...c.filter(Number.isFinite))]).filter((r, i, l) => !i || r[0] > l[i - 1][0]);
            const fp = f._flowParam || {}, ok = (v) => Number.isFinite(v) && v > 0 && v < 1e30;
            if (table.length) n.outlets.push(Object.assign({ name: clean(x._name), kind: k === 'Spillway' ? 'uncontrolled' : 'controlled', table }, ok(fp._maxRateOfIncrease) && { rateUp: fp._maxRateOfIncrease }, ok(fp._maxRateOfDecrease) && { rateDown: fp._maxRateOfDecrease })); else note('outlet “' + x._name + '” has no rating table');
          }
        }
        const op = ops.find(o => o.id === e._resOpDbfId) || ops.find(o => o.name.endsWith('_' + n.name));
        n.$op = op && op.o;
        if (op) operations(op.o, n, all);
        if (!n.opsets.length) { note('“' + n.name + '”: no operation set'); const top = n.pool[n.pool.length - 1][0]; n.opsets = [{ name: 'Default', guide: 'Conservation', zones: [{ name: 'Conservation', levels: [['01-01', top]], rules: [] }], rules: [] }]; }
      }

      function operations(op, n, all) {
        const ctrl = new Map(), walk = (c) => { ctrl.set(c._index || 0, c); items(c._controllableVec).forEach(x => cls(x) === 'OpController' && walk(x)); };
        if (op._controller) walk(op._controller);
        const pool = all.find(x => cls(x._function) === 'Storage');
        const rule = (r) => {
          const k = cls(r), iv = r._independentVariable || {}, out = { name: r._name }, season = r._seasonalRecord;
          if (season && season.m_unitSystem === 2) english = false;
          if (k === 'RateChangeLimitOpRule') {
            out.type = r._type === 1 ? 'incr' : 'decr';
            if (r._functionType === 2 && table(r).length) { const fn = Object.values(r).find(v => v && v.$arr && pairs(v).length) || {}; return Object.assign(out, { by: 'release', table: table(r) }, fn._interpolationType === 2 ? { step: true } : {}); }
            if (r._functionType) return null;
            return Object.assign(out, { value: Number.isFinite(r._maxRate) ? r._maxRate : 0 });
          }
          if (k === 'InducedSurchargeOpRule') { const t = table(r); if (!t.length) return null; note('rule “' + r._name + '” → only its envelope curve'); return Object.assign(out, { type: 'min', by: 'elev', table: t }); }
          if (k !== 'ReleaseFuncOpRule' && k !== 'DownstreamCntrlOpRule') return null;
          const lim = r._limitType === 1 ? 'max' : r._limitType === -1 ? 'min' : r._limitType ? null : 'spec';
          if (!lim) return null;
          let by = null;
          if (!iv._type) by = 'date'; else if (iv._type === 2 && pool && iv._elementIndex === pool._index) by = iv._modelVariableId === 10 ? 'elev' : iv._modelVariableId === 12 ? 'inflow' : null;
          if (!by) return null;
          if (by === 'date') { const t = seasonal(season); if (!t.length) return null; if (t.length === 1) Object.assign(out, { by: 'const', value: t[0][1] }); else Object.assign(out, { by, table: t }); }
          else { const vs = items((r._seasonalPairedValues || {})._dataVector); if (!vs.length || (vs[0].yval || []).length > 1) return null; Object.assign(out, { by, table: vs.map(v => [v.xval, v.yval[0]]) }); }
          if (k === 'DownstreamCntrlOpRule') { const at = node2el(r._downstreamLocationID); if (lim === 'spec' || out.by !== 'const' || r._downstreamCntrlParam > 1 || !at) return null; return { name: out.name, type: 'down' + lim, at: at.id, value: out.value }; }
          out.type = lim; return out;
        };
        for (const o of items(op._opSetTable)) {
          if (cls(o) !== 'OpSet') continue;
          const rules = new Map(), zones = items(o._zoneVec).map(z => {
            const levels = seasonal(z._zoneElevation), names = [];
            for (const q of items(z._zoneObjectList)) {
              if (cls(q) !== 'OpRuleRef') { note('“' + n.name + '”: ' + cls(q).replace(/Ref$/, '') + ' “' + q._name + '” skipped'); continue; }
              const src = items((ctrl.get(q._opControllerIndex || 0) || {})._ruleTable).find(r => r.$c && r._name === q._name), r = src && rule(src);
              if (!r) { note('“' + n.name + '”: rule “' + q._name + '” (' + cls(src || {}).replace(/OpRule$/, '') + ') skipped'); continue; }
              rules.set(r.name, r); names.push(r.name);
            }
            return { name: z._name, levels, rules: names, $i: z._index || 0 };
          }).filter(z => z.levels.length);
          if (!zones.length) continue;
          const mean = (z) => z.levels.reduce((a, l) => a + l[1], 0) / z.levels.length; zones.sort((a, b) => mean(b) - mean(a));
          const guide = zones.find(z => z.$i === (o._gczoneId || 0)) || zones[0];
          for (const z of zones) { if (z.$i === 0 && /inactive/i.test(z.name)) z.inactive = true; }
          const set = { name: o._name, guide: guide.name, zones: zones.map(({ $i, ...z }) => z), rules: [...rules.values()] };
          Object.defineProperty(set, '$i', { value: o._index || 0, enumerable: false });
          n.opsets.push(set);
        }
      }

      // ---------- alternatives ----------
      const alternatives = [], windows = simFiles.map(f => { const p = parseGraph(txt(f)) || {}; return { name: p._name || '', start: simTime(p._startDate), end: simTime(p._endDate), lookback: simTime(p._lookbackDate), folder: base(f.path).replace(/\.simperiod$/i, '') }; }).filter(w => w.end > w.start);
      const hours = (a, k) => k === 1 ? a / 60 : k === 2 ? a : k === 3 ? 24 * a : NaN;
      const load = (d, path) => { const s = d && dss.series(d, path, NaN); return s && s.values ? { start: s.start, interval: s.interval, values: s.values, units: s.units, inst: true } : null; };
      const add = (key, s) => { let k = key; for (let i = 2; series[k] && (series[k].start !== s.start || series[k].values.length !== s.values.length || series[k].values.some((v, j) => v !== s.values[j] && !(Number.isNaN(v) && Number.isNaN(s.values[j])))); i++) k = key + ' (' + i + ')'; series[k] = s; return k; };
      const altFiles = notBak.filter(f => /\.ralt$/i.test(f.path)).sort((a, b) => depth(a.path) - depth(b.path));
      const names = new Set(); let dt = 1; let first = null;
      for (const f of altFiles) {
        const t = txt(f), get = (k) => { const m = new RegExp('^' + k + '=(.*)$', 'm').exec(t); return m ? m[1].trim() : ''; }, an = get('RssAlt Name');
        if (!an || names.has(an) || +get('NetworkID') !== g._index) continue;
        names.add(an);
        const h = hours(+get('TimeStep'), +get('TimeIncrement')); if (h > 0) dt = h;
        const alt = { name: an, ops: {}, start: {}, startRelease: {}, lookbackElev: {}, lookbackRelease: {}, inflows: {}, ref: {} };
        for (const m of t.matchAll(/^resOpSelection=(\d+),(-?\d+)/gm)) { const n = nodes.find(x => x.id === 'e' + m[1]), o = n && (n.opsets || []).find(x => x.$i === +m[2]); if (o) alt.ops[n.id] = o.name; }
        const ff = pickFile(base(get('InputTSData Path'))), recs = [];
        if (ff) for (const b of txt(ff).split(/^TSRecord=\d+\s*$/m).slice(1)) { const q = (k) => { const m = new RegExp('^TSRecord ' + k + '=(.*)$', 'm').exec(b); return m ? m[1].trim() : ''; }; recs.push({ name: q('Name'), param: q('ParamName'), file: base(q('DssFilename')), path: q('DssPathname') }); }
        const fetch = (r) => { const s = load(openDss(r.file), r.path); if (!s) { note('no data for “' + r.name + '” (' + r.file + ' ' + r.path + ')'); return null; } return add(r.path.split('/')[2] + ' · ' + r.path.split('/')[6], s); };
        for (const n of nodes) {
          const parts = factors[n.id].map(p => { const r = recs.find(x => clean(x.name) === p.name && /^flow/i.test(x.param)); const k = r && fetch(r); return k ? { k, factor: p.factor, name: p.name } : null; }).filter(Boolean);
          if (parts.length === 1) alt.inflows[n.id] = { series: parts[0].k, factor: parts[0].factor };
          else if (parts.length) { const s0 = series[parts[0].k], same = parts.every(p => series[p.k].start === s0.start && series[p.k].interval === s0.interval && series[p.k].values.length === s0.values.length); if (!same) note('“' + n.name + '”: local flows with different time steps'); const v = new Float64Array(s0.values.length); for (const p of same ? parts : parts.slice(0, 1)) series[p.k].values.forEach((x, i) => { v[i] += x * p.factor; }); alt.inflows[n.id] = { series: add(n.name + ' local', Object.assign({}, s0, { values: v })), factor: 1 }; }
        }
        for (const m of t.matchAll(/^Hindcast=~E(\d+):F;(\d+);(\d+);(.*)$/gm)) {
          const e = [...byEl].find(([x]) => { let hit = false; const w = (y) => { if (y._index === +m[1]) hit = true; items(y._childElementVector || y._elemVector).forEach(w); }; w(x); return hit; });
          if (!e) continue; const id = e[1].id, what = m[2] === '14' ? 'Elev' : m[2] === '41' ? 'Release' : null; if (!what) continue;
          if (m[3] === '1' && Number.isFinite(+m[4])) alt[what === 'Elev' ? 'start' : 'startRelease'][id] = +m[4];
          else if (m[3] === '0') { const r = recs.find(x => x.name === '~E' + m[1] + ':F' && (what === 'Elev' ? /^elev/i : /release/i).test(x.param)), k = r && fetch(r); if (k) alt['lookback' + what][id] = k; }
        }
        for (const w of windows) { // results that HEC-ResSim left in the simulation's DSS file
          const sf = notBak.find(x => base(x.path).toLowerCase() === 'simulation.dss' && x.path.split(/[\\/]/).slice(-2)[0] === w.folder); if (!sf) continue;
          if (!cache.has(sf.path)) { try { cache.set(sf.path, dss.read(sf.bytes)); } catch (_) { cache.set(sf.path, null); } }
          const d = cache.get(sf.path), run = an.padEnd(10, '-') + '0'; if (!d) continue;
          const rec = (b, c) => { const r = d.records.find(x => { const p = x.path.split('/'); return x.values && p[2] === b && p[3].toLowerCase() === c && p[6] === run; }), s = r && load(d, r.path); return s ? add('HEC-ResSim ' + an + ' · ' + b + ' ' + c, s) : null; };
          for (const n of nodes) { const flow = n.type === 'reservoir' ? rec(n.name + '-Pool', 'flow-out') : rec(n.name, 'flow') || rec(n.name, 'flow-in'), elev = n.type === 'reservoir' && rec(n.name + '-Pool', 'elev'); if (flow || elev) alt.ref[n.id] = Object.assign({}, flow && { flow }, elev && { elev }); }
        }
        first = first || alt; alternatives.push(alt);
      }
      if (!alternatives.length) alternatives.push({ name: 'Alternative 1', ops: {}, start: {} });
      else for (const n of nodes) { n.inflow = first.inflows[n.id] || (factors[n.id].length ? { series: null, factor: factors[n.id][0].factor } : undefined); for (const a of alternatives) if (a.inflows[n.id] && n.inflow && a.inflows[n.id].series === n.inflow.series && a.inflows[n.id].factor === n.inflow.factor) delete a.inflows[n.id]; }
      for (const n of nodes) { delete n.$op; if (!n.inflow) delete n.inflow; }

      // map coordinates → drawing
      const p = nodes.filter(n => n.pos), x0 = Math.min(...p.map(n => n.pos[0])), x1 = Math.max(...p.map(n => n.pos[0])), y0 = Math.min(...p.map(n => n.pos[1])), y1 = Math.max(...p.map(n => n.pos[1])), k = 560 / Math.max(1, x1 - x0, y1 - y0);
      nodes.forEach((n, i) => { n.x = Math.round(n.pos ? (n.pos[0] - x0) * k : i * 60); n.y = Math.round(n.pos ? (y1 - n.pos[1]) * k : 0); delete n.pos; });
      const w = windows[0];
      if (!english) { for (const n of nodes) if (n.pool) n.pool = n.pool.map(r => [r[0], r[1], r[2] / 1000]); note('SI storage taken as 1000 m³'); }
      for (const n of nodes) if (n.pool) n.pool.forEach((r, i, l) => { if (!Number.isFinite(r[1])) { const a = l[Math.max(0, i - 1)], b = l[Math.min(l.length - 1, i + 1)]; r[1] = (b[2] - a[2]) / (b[0] - a[0]); } });
      const model = { format: 'ressim-web/1', name, units: english ? 'EN' : 'SI', note: 'HEC-ResSim ' + (g._ressimVersion || ''), window: w ? { start: iso(w.start), end: iso(w.end), dt } : { start: '', end: '', dt }, nodes, alternatives, importNotes: notes };
      if (w && w.lookback < w.start) model.window.lookback = iso(w.lookback);
      return { model, series };
    }
  }
  const api = { parseGraph, readDbf, readWatershed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ResSimFiles = api;
})(typeof window !== 'undefined' ? window : globalThis);
