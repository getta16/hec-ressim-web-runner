/* MiniXlsx — writes an Excel workbook (.xlsx) without libraries.
   MiniXlsx.build([{ name, rows: [[cell...]...], widths: [...], freeze: rows }]) → Uint8Array
   cell: a number, a string, null, or { v, s } with s one of the style names below. */
(function (root) {
  'use strict';
  const esc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  // zip with stored (not compressed) entries
  function zip(files) {
    const te = new TextEncoder(), parts = [], dir = []; let at = 0, dirSize = 0;
    const now = new Date(), time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1, date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
    for (const [name, text] of files) {
      const n = te.encode(name), d = te.encode(text), c = crc32(d), h = new DataView(new ArrayBuffer(30)), e = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true);
      e.setUint32(0, 0x02014b50, true); e.setUint16(4, 20, true); e.setUint16(6, 20, true); e.setUint16(8, 0x800, true);
      for (const [v, o] of [[h, 10], [e, 12]]) { v.setUint16(o, time, true); v.setUint16(o + 2, date, true); v.setUint32(o + 4, c, true); v.setUint32(o + 8, d.length, true); v.setUint32(o + 12, d.length, true); v.setUint16(o + 16, n.length, true); }
      e.setUint32(42, at, true);
      parts.push(new Uint8Array(h.buffer), n, d); at += 30 + n.length + d.length; dir.push(new Uint8Array(e.buffer), n); dirSize += 46 + n.length;
    }
    const z = new DataView(new ArrayBuffer(22)); z.setUint32(0, 0x06054b50, true); z.setUint16(8, files.length, true); z.setUint16(10, files.length, true); z.setUint32(12, dirSize, true); z.setUint32(16, at, true);
    const all = [...parts, ...dir, new Uint8Array(z.buffer)], out = new Uint8Array(all.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of all) { out.set(p, o); o += p.length; } return out;
  }
  // styles: number formats, bold header, title, coloured text
  const STYLES = { text: 0, head: 1, title: 2, n0: 3, n2: 4, n3: 5, sci: 6, bad: 7, n3bad: 8, wrap: 9 };
  const styleXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="3"><numFmt numFmtId="164" formatCode="0.000"/><numFmt numFmtId="165" formatCode="0.00E+00"/><numFmt numFmtId="166" formatCode="+0.000;-0.000;0.000"/></numFmts>
<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font><font><color rgb="FFB83433"/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD8EBE8"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">${[[0, 0, 0], [0, 1, 2, 'c'], [0, 2, 0], [1, 0, 0], [2, 0, 0], [164, 0, 0], [165, 0, 0], [0, 3, 0], [166, 3, 0], [0, 0, 0, 'w']].map(([n, f, l, a]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${l}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"${a ? ` applyAlignment="1"><alignment ${a === 'c' ? 'horizontal="center" vertical="center" ' : 'vertical="top" '}wrapText="1"/></xf>` : '/>'}`).join('')}</cellXfs></styleSheet>`;
  const col = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  function build(sheets) {
    const used = new Set(), names = sheets.map(s => { const b = s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || 'Sheet'; let n = b; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${b.slice(0, 27)} ${i}`; used.add(n.toLowerCase()); return n; });
    const sheetXml = (s) => {
      const rows = s.rows.map((r, i) => `<row r="${i + 1}">${r.map((c, j) => {
        const o = c != null && typeof c === 'object' ? c : { v: c }, v = o.v, st = STYLES[o.s] || 0, at = `r="${col(j)}${i + 1}"${st ? ` s="${st}"` : ''}`;
        if (v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v))) return st ? `<c ${at}/>` : '';
        return typeof v === 'number' ? `<c ${at}><v>${v}</v></c>` : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${esc(String(v).slice(0, 32000))}</t></is></c>`;
      }).join('')}</row>`).join('');
      const fr = s.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${s.freeze}" topLeftCell="A${s.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
      const w = s.widths ? `<cols>${s.widths.map((v, i) => `<col min="${i + 1}" max="${i + 1}" width="${v}" customWidth="1"/>`).join('')}</cols>` : '';
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${fr}${w}<sheetData>${rows}</sheetData></worksheet>`;
    };
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    return zip([
      ['[Content_Types].xml', `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', styleXml],
      ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
    ]);
  }
  root.MiniXlsx = { build };
})(typeof window !== 'undefined' ? window : globalThis);
