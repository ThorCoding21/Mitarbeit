/*
 * Copyright (C) 2026 ThorCoding21
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option) any later version.
 * This program is distributed in the hope that it will be useful, but WITHOUT ANY
 * WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
 * PARTICULAR PURPOSE. See the GNU General Public License (file LICENSE) for details.
 *
 * MiniPDF – kleiner PDF-Erzeuger ohne externe Bibliotheken.
 * Kann Überschriften, Absätze und Tabellen (mit Zeilenumbruch und Seitenumbruch)
 * mit den PDF-Standardschriften Helvetica / Helvetica-Bold erzeugen.
 * Läuft komplett offline im Browser; es werden keine Daten übertragen.
 */
'use strict';
(() => {
  // Zeichenbreiten der Helvetica (1/1000 em) für ASCII 32–126
  const ASCII_W = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
    278, 278, 584, 584, 584, 556, 1015,
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
    278, 278, 278, 469, 556, 333,
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
    334, 260, 334, 584,
  ];
  // Zeichen außerhalb von Latin-1, die WinAnsiEncoding kennt
  const SPECIAL = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
  const SPECIAL_W = { 0x80: 556, 0x82: 222, 0x84: 333, 0x85: 1000, 0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333, 0x95: 350, 0x96: 556, 0x97: 1000 };
  const LATIN_W = { 0xB7: 278, 0xD8: 778, 0xDF: 611, 0xF8: 611, 0xB0: 400, 0xA7: 556 };
  const REPLACE = { '−': '\x96', '≈': '~', '✓': '', '✋': '', ' ': ' ', '​': '', '\t': ' ', '\r': '' };

  // Text in WinAnsi-taugliche Zeichen (Codes < 256) umwandeln
  function clean(s) {
    let out = '';
    for (const ch of String(s ?? '')) {
      if (ch in REPLACE) { out += REPLACE[ch]; continue; }
      if (ch in SPECIAL) { out += String.fromCharCode(SPECIAL[ch]); continue; }
      const c = ch.charCodeAt(0);
      if (c === 10 || (c >= 32 && c < 127) || (c >= 160 && c <= 255)) out += ch;
      else out += '?';
    }
    return out.replace(/\x96\x96/g, '\x96 \x96'); // „−−“ gut von „−“ unterscheidbar
  }
  function charW(code) {
    if (code >= 32 && code <= 126) return ASCII_W[code - 32];
    if (SPECIAL_W[code]) return SPECIAL_W[code];
    if (LATIN_W[code]) return LATIN_W[code];
    if (code >= 160) {
      const base = String.fromCharCode(code).normalize('NFD').charCodeAt(0);
      if (base >= 32 && base <= 126) return ASCII_W[base - 32];
    }
    return 556;
  }
  function width(s, size, bold) {
    let w = 0;
    for (let i = 0; i < s.length; i++) w += charW(s.charCodeAt(i));
    return (w * size) / 1000 * (bold ? 1.08 : 1);
  }
  // Zeilenumbruch auf maxW; zu lange Wörter werden hart getrennt
  function wrap(s, maxW, size, bold) {
    const out = [];
    for (const para of s.split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const cand = line ? line + ' ' + word : word;
        if (width(cand, size, bold) <= maxW) { line = cand; continue; }
        if (line) out.push(line);
        if (width(word, size, bold) <= maxW) { line = word; continue; }
        let part = '';
        for (const ch of word) {
          if (width(part + ch, size, bold) > maxW && part) { out.push(part); part = ch; } else part += ch;
        }
        line = part;
      }
      out.push(line);
    }
    return out.length ? out : [''];
  }
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const f = (n) => (Math.round(n * 100) / 100).toString();

  class Doc {
    constructor({ landscape = false, title = '' } = {}) {
      this.W = landscape ? 842 : 595;
      this.H = landscape ? 595 : 842;
      this.m = 40;
      this.bottom = 52;
      this.title = title;
      this.footer = '';
      this.pages = [];
      this.newPage();
    }
    get avail() { return this.W - 2 * this.m; }
    newPage() { this.ops = []; this.pages.push(this.ops); this.y = this.H - this.m; }
    ensure(h) { if (this.y - h < this.bottom) { this.newPage(); return true; } return false; }
    text(x, y, s, size, bold = false, gray = 0) {
      this.ops.push(`BT ${gray} g /${bold ? 'F2' : 'F1'} ${size} Tf ${f(x)} ${f(y)} Td (${esc(s)}) Tj ET`);
    }
    rect(x, y, w, h, gray) { this.ops.push(`${gray} g ${f(x)} ${f(y)} ${f(w)} ${f(h)} re f`); }
    line(x1, y1, x2, y2, gray = 0.75, lw = 0.5) { this.ops.push(`${gray} G ${lw} w ${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l S`); }

    heading(s, size = 16) {
      s = clean(s);
      this.ensure(size + 50); // keine Überschrift allein am Seitenende
      this.y -= size;
      this.text(this.m, this.y, s, size, true);
      this.y -= size * 0.45;
    }
    para(s, { size = 10, bold = false, gray = 0 } = {}) {
      for (const l of wrap(clean(s), this.avail, size, bold)) {
        this.ensure(size * 1.4);
        this.y -= size * 1.4;
        this.text(this.m, this.y, l, size, bold, gray);
      }
      this.y -= size * 0.45; // Abstand zur Unterlänge
    }
    gap(h = 8) { this.y -= h; }

    // cols: [{ h: 'Kopf\nzweite Zeile', align: 'left'|'center'|'right', grow, max, min }]
    // rows: Array von Zellen oder { cells, bold, boldCols }
    table(cols, rows, { size = 9 } = {}) {
      const pad = 4;
      const lh = size * 1.25;
      const head = cols.map((c) => clean(c.h));
      const body = rows.map((r) => {
        const o = Array.isArray(r) ? { cells: r } : r;
        return { cells: cols.map((_, i) => clean(o.cells[i] ?? '')), bold: !!o.bold, boldCols: o.boldCols || [] };
      });
      // natürliche Spaltenbreiten
      const nat = cols.map((c, i) => {
        let w = Math.max(...head[i].split('\n').map((l) => width(l, size, true)));
        for (const r of body) for (const l of r.cells[i].split('\n')) w = Math.max(w, width(l, size, r.bold || r.boldCols.includes(i)));
        return Math.min(w + 2 * pad, c.max || 240);
      });
      const total = nat.reduce((a, b) => a + b, 0);
      const avail = this.avail;
      let ws;
      if (total <= avail) {
        const grow = cols.map((c) => (c.grow ? 1 : 0));
        const g = grow.reduce((a, b) => a + b, 0);
        ws = nat.map((w, i) => w + (g ? ((avail - total) * grow[i]) / g : ((avail - total) * w) / total));
      } else {
        // Mindestbreite = längstes Wort der Spalte (so wird nicht mitten im Wort getrennt)
        const words = (t) => t.split(/[\s\n]+/).filter(Boolean);
        const min = cols.map((c, i) => {
          let w = 0;
          for (const t of [head[i], ...body.map((r) => r.cells[i])]) for (const wd of words(t)) w = Math.max(w, width(wd, size, true));
          return Math.min(nat[i], Math.max(c.min || 30, w + 2 * pad));
        });
        ws = [...nat];
        let over = total - avail;
        // erst die dehnbaren Spalten (z. B. Notiz) schmaler machen, danach alle anderen
        for (const pick of [(i) => cols[i].grow, () => true]) {
          const idx = cols.map((_, i) => i).filter((i) => pick(i) && ws[i] > min[i]);
          const room = idx.reduce((a, i) => a + ws[i] - min[i], 0);
          if (over <= 0 || !room) continue;
          const take = Math.min(over, room);
          for (const i of idx) ws[i] -= (take * (ws[i] - min[i])) / room;
          over -= take;
        }
        // notfalls (sehr viele Spalten) gleichmäßig stauchen
        if (over > 0) { const k = avail / ws.reduce((a, b) => a + b, 0); ws = ws.map((w) => w * k); }
      }
      const xs = [];
      let x = this.m;
      for (const w of ws) { xs.push(x); x += w; }

      const layout = (cells, boldAt) => {
        const lines = cells.map((s, i) => wrap(s, ws[i] - 2 * pad, size, boldAt(i)));
        return { lines, h: Math.max(...lines.map((l) => l.length)) * lh + 2 * pad - (lh - size) };
      };
      const draw = ({ lines, h }, boldAt, bg) => {
        const top = this.y;
        if (bg != null) this.rect(this.m, top - h, avail, h, bg);
        lines.forEach((ls, i) => {
          ls.forEach((l, j) => {
            const bold = boldAt(i);
            const tw = width(l, size, bold);
            const al = cols[i].align || 'left';
            const tx = al === 'right' ? xs[i] + ws[i] - pad - tw : al === 'center' ? xs[i] + (ws[i] - tw) / 2 : xs[i] + pad;
            this.text(tx, top - pad - size * 0.8 - j * lh, l, size, bold);
          });
        });
        this.y = top - h;
        this.line(this.m, this.y, this.m + avail, this.y);
      };
      const headLayout = layout(head, () => true);
      const drawHead = () => {
        draw(headLayout, () => true, 0.9);
      };
      this.ensure(headLayout.h + lh * 2 + 2 * pad);
      drawHead();
      body.forEach((r, idx) => {
        const boldAt = (i) => r.bold || r.boldCols.includes(i);
        const lay = layout(r.cells, boldAt);
        if (this.ensure(lay.h)) drawHead();
        draw(lay, boldAt, idx % 2 ? 0.965 : null);
      });
    }

    output() {
      const n = this.pages.length;
      const now = new Date();
      const p2 = (v) => String(v).padStart(2, '0');
      const date = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
      const foot = clean(this.footer);
      const objs = [];
      objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
      objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
      objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
      objs[5] = `<< /Title (${esc(clean(this.title))}) /Producer (Muendliche Noten) /CreationDate (D:${date}) >>`;
      const kids = [];
      this.pages.forEach((ops, i) => {
        const pid = 6 + i * 2;
        kids.push(`${pid} 0 R`);
        const pageLabel = `Seite ${i + 1} von ${n}`;
        const footOps = [
          `0.8 G 0.5 w ${this.m} 34 m ${this.W - this.m} 34 l S`,
          `BT 0.45 g /F1 8 Tf ${this.m} 24 Td (${esc(foot)}) Tj ET`,
          `BT 0.45 g /F1 8 Tf ${f(this.W - this.m - width(pageLabel, 8, false))} 24 Td (${pageLabel}) Tj ET`,
        ];
        const stream = [...ops, ...footOps].join('\n');
        objs[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pid + 1} 0 R >>`;
        objs[pid + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
      });
      objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>`;

      let out = '%PDF-1.4\n%âãÏÓ\n';
      const offsets = [];
      for (let k = 1; k < objs.length; k++) {
        offsets[k] = out.length;
        out += `${k} 0 obj\n${objs[k]}\nendobj\n`;
      }
      const xref = out.length;
      out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
      for (let k = 1; k < objs.length; k++) out += `${String(offsets[k]).padStart(10, '0')} 00000 n \n`;
      out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      const bytes = new Uint8Array(out.length);
      for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
      return bytes;
    }
  }

  window.MiniPDF = { Doc };
})();
