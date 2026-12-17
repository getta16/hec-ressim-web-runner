// HEC-DSS 6/7 reader (time series and paired data), taken from the HEC-HMS Web Runner engine.
(function (root) {
  'use strict';
  const MSG = { notDss: 'Not a DSS file', dss7: 'Only DSS versions 6 and 7 are supported' };
  const msg = (k, ...a) => MSG[k] || [k, ...a].join(' ');
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MON3 = MONTHS.map(m => m.slice(0, 3).toUpperCase());
  function monthIndex(s) { return MON3.indexOf(s.slice(0, 3).toUpperCase()); }
  // "1 September 2026" + "07:00", or "01Sep2026" + "07:00"
  // DSS E part / HMS interval text -> minutes
  function intervalMinutes(s) {
    const m = /^(\d+)\s*(MIN|MINUTE|MINUTES|HOUR|HOURS|DAY|DAYS|WEEK|MON|MONTH)/i.exec(String(s).trim());
    if (!m) return null;
    const u = m[2].toUpperCase();
    return +m[1] * (u.startsWith('MIN') ? 1 : u.startsWith('HOUR') ? 60 : u.startsWith('DAY') ? 1440 : u.startsWith('WEEK') ? 10080 : 43200);
  }

  // ---------- DSS 7 reader ----------
  // Scans for record info blocks (flag -97534), keeps live records (status 1)
  // and decodes regular time series / patterns stored as float or double,
  // including DSS 7 repeat compression (bit set = repeat previous value).
  const DSS_INFO_FLAG = -97534, DSS_MISSING = -3.402823466e38;
  function readDss(buf) {
    const dv = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const bytes = new Uint8Array(dv.buffer);
    if (String.fromCharCode(...bytes.slice(0, 4)) !== 'ZDSS') throw new Error(msg('notDss'));
    if (bytes[16] === 0x36) return readDss6(dv, bytes);
    if (bytes[16] !== 0x37) throw new Error(msg('dss7'));
    const nw = Math.floor(dv.byteLength / 8);
    const W = (i) => dv.getInt32(i * 8, true) + dv.getInt32(i * 8 + 4, true) * 4294967296;
    const records = [];
    for (let s = 0; s < nw - 31; s++) {
      if (dv.getInt32(s * 8, true) !== DSS_INFO_FLAG || dv.getInt32(s * 8 + 4, true) !== -1) continue;
      if (W(s + 1) !== 1) continue; // live record only
      const plen = W(s + 2);
      if (plen < 7 || plen > 400) continue;
      let path = '';
      for (let k = 0; k < plen; k++) path += String.fromCharCode(bytes[(s + 30) * 8 + k]);
      if (path[0] !== '/') continue;
      const type = dv.getInt32((s + 4) * 8, true);
      const rec = { path, type, writeTime: W(s + 6) };
      try { if (type >= 100 && type < 110) decodeRts(rec, s); else if (type >= 200 && type < 210) decodePaired(rec, s); else if (type >= 400 && type < 450) decodeGrid(rec, s); } catch (e) { rec.error = e.message; }
      records.push(rec);
    }
    function decodeRts(rec, s) {
      const ia = W(s + 13), ni = W(s + 14), h2 = W(s + 15), nh2 = W(s + 16);
      const va = W(s + 19), nvals = W(s + 26);
      const I = (k) => k < ni ? dv.getInt32(ia * 8 + k * 4, true) : 0;
      const dbl = rec.type === 105 || rec.type === 106;
      rec.pattern = rec.type === 101 || rec.type === 106;
      rec.firstIndex = I(4);
      rec.n = nvals;
      // units + data type strings start at int 17 of the internal header
      const txt = ni > 17 ? String.fromCharCode(...bytes.slice(ia * 8 + 68, ia * 8 + ni * 4)) : '';
      const words = txt.replace(/[^\x21-\x7e]/g, ' ').trim().split(/\s+/);
      rec.units = words[0] || ''; rec.dataType = words[1] || '';
      // int 9: 0 = none, 1 = repeat bits in header 2, 2 = every value equals the first
      const compression = I(9);
      const vals = new Float64Array(nvals);
      let k = 0, prev = 0;
      const rd = (j) => dbl ? dv.getFloat64(va * 8 + j * 8, true) : dv.getFloat32(va * 8 + j * 4, true);
      for (let i = 0; i < nvals; i++) {
        const rep = compression === 2 ? i > 0 : nh2 > 0 ? (dv.getUint32(h2 * 8 + (i >> 5) * 4, true) >>> (i & 31)) & 1 : 0;
        if (!rep) { prev = rd(k); k++; }
        vals[i] = prev;
      }
      for (let i = 0; i < nvals; i++) if (vals[i] < -3e38 || vals[i] === -901 || vals[i] === -902) vals[i] = NaN;
      rec.values = vals;
    }
    // Grid (DSS 7): internal header ints 4–9 = lower-left x/y, cells x/y, compression (26 =
    // zlib, 0 = none), compressed bytes; data (float32) at the record's data address.
    function decodeGrid(rec, s) {
      const ia = W(s + 13), I = (k) => dv.getInt32(ia * 8 + k * 4, true), da = W(s + 21);
      const g = { type: I(1), llx: I(4), lly: I(5), nx: I(6), ny: I(7), method: I(8), bytes: I(9), units: rec.units || '' };
      // units string follows the numeric part of the second header block
      const vb = W(s + 19), nv = W(s + 20);
      g.units = String.fromCharCode(...bytes.slice(vb * 8 + 64, vb * 8 + nv * 4)).replace(/[^!-~]+/g, ' ').trim().split(' ')[0] || '';
      g.decode = () => {
        const n = g.nx * g.ny, out = new Float32Array(n), raw = bytes.subarray(da * 8, da * 8 + g.bytes);
        const data = g.method === 26 ? inflate(raw) : g.method === 0 ? raw : null;
        if (!data) throw new Error(msg('unsupported', 'DSS grid compression', g.method));
        const f = new DataView(data.buffer, data.byteOffset, data.byteLength);
        for (let i = 0; i < n && i * 4 + 3 < data.length; i++) { const v = f.getFloat32(i * 4, true); out[i] = v < -1e37 ? NaN : v; }
        return out;
      };
      rec.grid = g;
    }
    // Paired data: int 0 = ordinates, int 1 = curves; values = all X then each curve's Y.
    function decodePaired(rec, s) {
      const ia = W(s + 13), va = W(s + 19), n = dv.getInt32(ia * 8, true), nc = dv.getInt32(ia * 8 + 4, true);
      const dbl = rec.type === 205, rd = (j) => dbl ? dv.getFloat64(va * 8 + j * 8, true) : dv.getFloat32(va * 8 + j * 4, true);
      if (!(n > 0 && n < 100000 && nc > 0)) return;
      rec.x = []; rec.curves = [];
      for (let i = 0; i < n; i++) rec.x.push(rd(i));
      // float columns are padded to whole 8-byte words
      const stride = dbl ? n : n + (n % 2);
      for (let c = 0; c < nc; c++) { const y = []; for (let i = 0; i < n; i++) y.push(rd(stride * (c + 1) + i)); rec.curves.push(y); }
    }
    return { records };
  }
  function dssPaired(dss, pathname) {
    const want = pathParts(pathname);
    const r = dss.records.find(r => r.x && ['A', 'B', 'C', 'D', 'E', 'F'].every(k => upEq(pathParts(r.path)[k], want[k])));
    return r ? { x: r.x, y: r.curves[0] } : null;
  }

  // DSS 6 (HEC-DSS 6, written by HEC-HMS 3.x and older): 4-byte words in 128-word physical
  // blocks whose last word is a control word; record addresses are 1-based logical word numbers
  // that skip those control words. A record's info block is: flag −9753, status (1 = live),
  // pathname length, pathname, then data address/length, record type, internal header address/length.
  function readDss6(dv, bytes) {
    const nPhys = Math.floor(dv.byteLength / 4), nLog = nPhys - Math.floor(nPhys / 128);
    const log = new Int32Array(nLog);
    for (let p = 0, l = 0; p < nPhys; p++) if (p % 128 !== 127) log[l++] = dv.getInt32(p * 4, true);
    const f32 = new Float32Array(log.buffer), lb = new Uint8Array(log.buffer);
    const f64 = (i) => new DataView(log.buffer).getFloat64(i * 4, true);
    const text = (i, n) => String.fromCharCode(...lb.slice(i * 4, (i + n) * 4)).replace(/[^\x21-\x7e]+/g, ' ').trim();
    const records = [];
    for (let f = 0; f < nLog - 30; f++) {
      if (log[f] !== -9753 || log[f + 1] !== 1) continue;
      const plen = log[f + 2];
      if (plen < 7 || plen > 400 || lb[(f + 3) * 4] !== 47) continue;
      const path = String.fromCharCode(...lb.slice((f + 3) * 4, (f + 3) * 4 + plen));
      const g = f + 3 + Math.ceil(plen / 4);
      const type = log[g + 14], dAddr = log[g + 2] - 1, dLen = log[g + 3], hAddr = log[g + 17] - 1, hLen = log[g + 18], cLen = log[g + 20];
      const rec = { path, type, dss6: true };
      try {
        if (dAddr < 0 || dAddr + dLen > nLog) throw new Error('bad address');
        if (type >= 100 && type < 110) {
          const dbl = type === 105 || type === 106;
          let n = dbl ? dLen / 2 : dLen, raw = null;
          if (cLen > 0) { raw = dss6Uncompress(lb.slice((log[g + 19] - 1) * 4, (log[g + 19] - 1 + cLen) * 4), lb.slice(dAddr * 4, (dAddr + dLen) * 4)); n = raw.length; }
          const words = text(hAddr + 1, Math.max(0, hLen - 1)).split(/\s+/);
          rec.units = words[0] || ''; rec.dataType = words[1] || '';
          rec.pattern = type === 101 || type === 106; rec.firstIndex = 0; rec.n = n;
          const vals = new Float64Array(n);
          for (let i = 0; i < n; i++) { const v = raw ? raw[i] : dbl ? f64(dAddr + 2 * i) : f32[dAddr + i]; vals[i] = v < -3e38 || v === -901 || v === -902 ? NaN : v; }
          rec.values = vals;
        } else if (type >= 400 && type < 450) {
          rec.grid = dss6Grid(log, lb, f32, hAddr, dAddr);
        } else if (type >= 200 && type < 210) {
          const nOrd = log[hAddr], nc = log[hAddr + 1], dbl = type === 205, rd = (i) => dbl ? f64(dAddr + 2 * i) : f32[dAddr + i];
          if (nOrd > 0 && nOrd < 100000 && nc > 0) {
            rec.x = []; rec.curves = [];
            for (let i = 0; i < nOrd; i++) rec.x.push(rd(i));
            for (let c = 0; c < nc; c++) { const y = []; for (let i = 0; i < nOrd; i++) y.push(rd(nOrd * (c + 1) + i)); rec.curves.push(y); }
          }
        }
      } catch (e) { rec.error = e.message; }
      records.push(rec);
      f = g + 20;
    }
    return { records, version: 6 };
  }
  function dss6Uncompress(hb, db) {
    const B = (k) => hb[k - 1], method = B(4), n = new DataView(hb.buffer, hb.byteOffset + 4, 4).getInt32(0, true);
    const repeat = method & 1, delta = method & 2;
    if (method & 4) throw new Error('DSS 6 significant-digit compression');
    const bit = (i) => (hb[32 + ((i - 1) >> 3)] >> ((i - 1) & 7)) & 1;
    let stored = n;
    if (repeat) { stored = 0; for (let i = 1; i <= n; i++) if (!bit(i)) stored++; }
    const v = new Float64Array(stored);
    if (delta) {
      const size = B(12), prec = Math.pow(10, B(13) - 10), base = new DataView(hb.buffer, hb.byteOffset + 15, 4).getFloat32(0, true), full = Math.pow(2, 8 * size) - 1;
      for (let i = 0; i < stored; i++) { let x = 0; for (let j = size - 1; j >= 0; j--) x = x * 256 + db[i * size + j]; v[i] = x === full ? -901 : base + x * prec; }
    } else { const f = new DataView(db.buffer, db.byteOffset, db.byteLength); for (let i = 0; i < stored; i++) v[i] = f.getFloat32(i * 4, true); }
    if (!repeat) return v;
    const out = new Float64Array(n);
    out[0] = v[0];
    for (let i = 2, c = 0; i <= n; i++) out[i - 1] = bit(i) ? out[i - 2] : v[++c];
    return out;
  }
  function pathParts(p) { const a = p.split('/'); return { A: a[1] || '', B: a[2] || '', C: a[3] || '', D: a[4] || '', E: a[5] || '', F: a[6] || '' }; }
  const upEq = (a, b) => a.trim().toUpperCase() === b.trim().toUpperCase();

  // Merge every live block of a regular time series (D part ignored) into {start, interval, values}
  // where values[i] is the value for the period ending at start + (i+1)*interval; gaps hold `missing`.
  function dssSeries(dss, pathname, missing = 0) {
    const want = pathParts(pathname), dtw = intervalMinutes(want.E);
    const recs = dss.records.filter(r => {
      const p = pathParts(r.path);
      return r.values && upEq(p.A, want.A) && upEq(p.B, want.B) && upEq(p.C, want.C) && upEq(p.F, want.F) && intervalMinutes(p.E) === dtw;
    });
    if (!recs.length) return null;
    if (recs[0].pattern) return { pattern: true, interval: dtw, values: Array.from(recs[0].values, v => isNaN(v) ? 0 : v), units: recs[0].units };
    const pts = new Map();
    let units = null; // empty blocks may carry other units, so take them from a block with data
    for (const r of recs) {
      const D = pathParts(r.path).D;
      const m = /^(\d{2})([A-Za-z]{3})(\d{4})$/.exec(D);
      if (!m) continue;
      const blockStart = Date.UTC(+m[3], monthIndex(m[2]), +m[1]);
      for (let i = 0; i < r.n; i++) {
        const v = r.values[i];
        if (isNaN(v)) continue;
        if (units == null) units = r.units;
        pts.set(blockStart + (r.firstIndex + i + 1) * dtw * 60000, v);
      }
    }
    const times = [...pts.keys()].sort((a, b) => a - b);
    if (!times.length) return null;
    const step = dtw * 60000, start = times[0] - step;
    const n = Math.round((times[times.length - 1] - start) / step);
    const values = new Float64Array(n).fill(missing);
    for (const [t, v] of pts) values[Math.round((t - start) / step) - 1] = v;
    return { start, interval: dtw, values, units: units == null ? recs[0].units : units };
  }
  // one entry per time series in the file: { path, parts, units, type, get() }
  function catalog(dss) {
    const seen = new Map();
    for (const r of dss.records) {
      if (!r.values || r.pattern) continue;
      const p = pathParts(r.path), k = [p.A, p.B, p.C, p.E, p.F].join('/').toUpperCase();
      if (!seen.has(k)) seen.set(k, { path: `/${p.A}/${p.B}/${p.C}//${p.E}/${p.F}/`, parts: p, units: r.units, dataType: r.dataType, get: () => dssSeries(dss, r.path, NaN) });
    }
    return [...seen.values()];
  }
  const api = { read: readDss, series: dssSeries, catalog, intervalMinutes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MiniDss = api;
})(typeof window !== 'undefined' ? window : globalThis);
