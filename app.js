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
 * Mündliche Noten – lokale, verschlüsselte Web-App
 *
 * Datenschutz:
 *  - Alle Daten liegen ausschließlich auf diesem Gerät (IndexedDB).
 *  - Gespeichert wird nur verschlüsselt: AES-256-GCM, Schlüssel per PBKDF2-SHA256
 *    (600.000 Iterationen) aus dem Passwort abgeleitet. Das Passwort selbst wird nie gespeichert.
 *  - Es gibt keine Verbindung zu fremden Servern (siehe Content-Security-Policy in index.html).
 */
'use strict';
(() => {
  const REPO_URL = 'https://github.com/ThorCoding21/Mitarbeit';
  const VERSION = '1.3.2';
  const DB_NAME = 'muendliche-noten';
  const STORE = 'kv';
  const VAULT = 'vault';
  const PREV = 'vault-before-update'; // Sicherheitskopie vor einer Datenumstellung
  const DATA_V = 2; // Version des Datenformats (nicht der App)
  const ITER = 600000;
  const MIN_PW = 8;
  const SYMBOLS = ['++', '+', 'o', '−', '−−'];
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const $ = (s, r = document) => r.querySelector(s);
  const app = $('#app');
  const modalRoot = $('#modal');
  const toastRoot = $('#toast');

  let session = null; // { key, salt, iter, data }
  const ui = {
    view: 'courses', courseId: null, studentId: null, helpBack: 'courses',
    mode: 'rate', onlyUnrated: false, period: 'all',
    highlight: null, lastPick: null, draft: null,
    date: null, seatEdit: false, seatSel: null, calMonth: null,
  };
  let modalState = null;
  let lastActivity = Date.now();
  let hiddenAt = null;
  let waitingWorker = null;
  let lastEnvelope = null; // zuletzt gespeicherter, verschlüsselter Stand (für Backups)
  let prevCopy = null; // Sicherheitskopie vor der letzten Datenumstellung (für Export ohne await)

  // ---------------------------------------------------------------- Hilfsfunktionen
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  const pad = (n) => String(n).padStart(2, '0');
  const todayStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const nowStr = (d = new Date()) => `${todayStr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fmtDate = (s) => { const [y, m, d] = s.slice(0, 10).split('-'); return `${d}.${m}.${y}`; };
  const fmtDateTime = (s) => fmtDate(s) + (s.length > 10 ? ', ' + s.slice(11, 16) + ' Uhr' : '');
  const nf = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const collator = new Intl.Collator('de', { sensitivity: 'base', numeric: true });
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const data = () => session.data;
  const course = (id = ui.courseId) => data().courses.find((c) => c.id === id);
  const sortedStudents = (c) => [...c.students].sort((a, b) => collator.compare(a.name, b.name));
  // Gewählter Tag (null = heute) – ermöglicht nachträgliche Erfassung
  const curDate = () => ui.date || todayStr();
  const isToday = () => curDate() === todayStr();
  const stamp = () => { const n = new Date(); return `${curDate()}T${pad(n.getHours())}:${pad(n.getMinutes())}`; };
  const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const parseDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDayLong = (s) => parseDate(s).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return todayStr(d); };

  // ---------------------------------------------------------------- IndexedDB
  function idbOpen() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function idbGet(k) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const q = db.transaction(STORE).objectStore(STORE).get(k);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
  }
  async function idbSet(k, v) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(v, k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async function idbDel(k) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------------------------------------------------------------- Verschlüsselung
  function b64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(s) {
    const b = atob(s);
    const u = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    return u;
  }
  async function deriveKey(password, salt, iter) {
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }
  async function encryptJSON(key, salt, iter, json) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(json));
    return { app: 'muendliche-noten', format: 1, kdf: 'PBKDF2-SHA256', iter, salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)), saved: new Date().toISOString() };
  }
  async function decryptEnvelope(env, password) {
    if (!env || env.app !== 'muendliche-noten' || !env.ct) throw new Error('format');
    const salt = unb64(env.salt);
    const iter = env.iter || ITER;
    const key = await deriveKey(password, salt, iter);
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, key, unb64(env.ct));
    } catch {
      throw new Error('password');
    }
    const raw = JSON.parse(dec.decode(plain));
    const fromV = raw.v || 1;
    if (fromV > DATA_V) throw new Error('newer');
    return { key, salt, iter, fromV, data: migrate(raw) };
  }

  let saveChain = Promise.resolve();
  function save() {
    if (!session) return saveChain;
    const { key, salt, iter } = session;
    const json = JSON.stringify(session.data);
    saveChain = saveChain
      .then(async () => { const env = await encryptJSON(key, salt, iter, json); await idbSet(VAULT, env); lastEnvelope = env; })
      .catch((err) => { console.error(err); toast('Speichern fehlgeschlagen: ' + err.message, { type: 'err' }); });
    return saveChain;
  }

  // ---------------------------------------------------------------- Datenmodell
  function emptyData() {
    return { v: DATA_V, settings: { lockMin: 5, backupDays: 7, lastBackup: 0, pickMode: 'random' }, courses: [] };
  }
  function migrate(d) {
    const base = emptyData();
    d.settings = { ...base.settings, ...(d.settings || {}) };
    d.courses = d.courses || [];
    d.courses.forEach((c) => {
      c.att = c.att || {}; c.entries = c.entries || []; c.students = c.students || [];
      c.hands = c.hands || {}; c.seats = c.seats || {}; c.days = c.days || [];
      c.rows = c.rows || 5; c.cols = c.cols || 6; c.layout = c.layout || 'tiles'; c.frontBottom = !!c.frontBottom;
    });
    // Format 2: Notizen ohne Bewertung (Eintrag mit cat = null), Modus der Zufallsauswahl
    d.v = DATA_V;
    return d;
  }
  function newCourse() {
    return {
      id: uid(), name: '', subject: '', term: '', scale: 'symbol', tendency: true,
      symbolMap: { '++': 1, '+': 2, 'o': 3, '−': 4, '−−': 5 },
      categories: [{ id: uid(), name: 'Qualität', weight: 60 }, { id: uid(), name: 'Quantität', weight: 40 }],
      h2Start: '', students: [], entries: [], att: {},
      days: [], rows: 5, cols: 6, frontBottom: false, layout: 'tiles', seats: {}, hands: {},
    };
  }
  const SCALE_NAMES = { symbol: 'Symbole (++ bis −−)', grade: 'Noten 1–6', points: 'Punkte 0–15' };

  function scaleOptions(c) {
    if (c.scale === 'symbol') return SYMBOLS.map((l) => ({ l, v: Number(c.symbolMap[l]) }));
    if (c.scale === 'grade') {
      const o = [];
      for (let n = 1; n <= 6; n++) {
        // Mit Tendenzen: 1, 1−, 2+, 2, 2−, … 5−, 6+, 6 (keine 1+ und keine 6−)
        if (c.tendency && n > 1) o.push({ l: n + '+', v: n - 0.3 });
        o.push({ l: String(n), v: n });
        if (c.tendency && n < 6) o.push({ l: n + '−', v: n + 0.3 });
      }
      return o;
    }
    const o = [];
    for (let p = 15; p >= 0; p--) o.push({ l: String(p), v: p });
    return o;
  }
  function entryValue(c, e) {
    if (c.scale === 'symbol') { const v = Number(c.symbolMap[e.l]); return Number.isFinite(v) ? v : null; }
    return Number.isFinite(e.v) ? e.v : null;
  }
  function inPeriod(c, dateStr, period) {
    if (period === 'all' || !c.h2Start) return true;
    const d = dateStr.slice(0, 10);
    return period === 'h1' ? d < c.h2Start : d >= c.h2Start;
  }
  function stats(c, sid, period = 'all') {
    const per = {};
    c.categories.forEach((k) => { per[k.id] = { sum: 0, n: 0 }; });
    let count = 0;
    for (const e of c.entries) {
      if (e.sid !== sid || !per[e.cat] || !inPeriod(c, e.d, period)) continue;
      const v = entryValue(c, e);
      if (v == null) continue;
      per[e.cat].sum += v; per[e.cat].n++; count++;
    }
    let wTotal = 0; let wSum = 0;
    const cats = {};
    for (const k of c.categories) {
      const p = per[k.id];
      const avg = p.n ? p.sum / p.n : null;
      cats[k.id] = { avg, n: p.n };
      if (avg != null && k.weight > 0) { wTotal += k.weight; wSum += k.weight * avg; }
    }
    const missing = c.categories.filter((k) => k.weight > 0 && !per[k.id].n).map((k) => k.name);
    return { cats, overall: wTotal ? wSum / wTotal : null, count, missing };
  }
  function absences(c, sid, period = 'all') {
    let e = 0; let u = 0;
    for (const [d, m] of Object.entries(c.att || {})) {
      if (!inPeriod(c, d, period)) continue;
      if (m[sid] === 'e') e++; else if (m[sid] === 'u') u++;
    }
    return { e, u };
  }
  // Meldungen: Summe und Durchschnitt je Stunde (nur Tage, an denen gezählt wurde und der Schüler anwesend war)
  function handStats(c, sid, period = 'all') {
    let total = 0; let lessons = 0;
    for (const [d, m] of Object.entries(c.hands || {})) {
      if (!inPeriod(c, d, period) || (c.att[d] || {})[sid]) continue;
      lessons++; total += m[sid] || 0;
    }
    return { total, lessons, avg: lessons ? total / lessons : null };
  }
  const pointsToGrade = (p) => Math.min(6, Math.max(0.7, (17 - p) / 3));
  function fmtAvg(c, v) {
    if (v == null) return '–';
    return c.scale === 'points' ? nf.format(v) + ' P' : nf.format(v);
  }
  function fmtAvgLong(c, v) {
    if (v == null) return '–';
    return c.scale === 'points' ? `${nf.format(v)} P (≈ Note ${nf.format(pointsToGrade(v))})` : nf.format(v);
  }
  const isNote = (e) => e.cat == null; // Notiz ohne Bewertung
  const isRating = (e) => e.cat != null;
  const catName = (c, id) => (id == null ? 'Notiz' : (c.categories.find((k) => k.id === id) || {}).name || '?');
  const entryHTML = (c, e) => (isNote(e)
    ? `📝 <em>Notiz:</em> ${esc(e.n)}`
    : `${esc(catName(c, e.cat))}: <strong>${esc(e.l)}</strong>${e.n ? ` – ${esc(e.n)}` : ''}`);
  // Durchschnitt der Meldungen je Stunde im ganzen Kurs (Mittel über alle Schüler mit gezählten Stunden)
  function courseHandAvg(c) {
    const avgs = c.students.map((s) => handStats(c, s.id).avg).filter((v) => v != null);
    return avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : null;
  }
  const studentName = (c, id) => (c.students.find((s) => s.id === id) || {}).name || '?';
  const periodLabel = (p) => ({ all: 'Gesamt', h1: '1. Halbjahr', h2: '2. Halbjahr' }[p]);

  // ---------------------------------------------------------------- CSV / Dateien
  // Jede Zelle in Anführungszeichen: Namen wie „Müller, Anna“ und Zahlen wie „1,4“
  // bleiben so in einer Spalte – auch in Programmen, die Kommas als Trennzeichen erwarten.
  function csvCell(v) {
    if (v == null || v === '') return '';
    let s = typeof v === 'number' ? nf.format(v) : String(v);
    if (typeof v !== 'number') {
      if (/^[=@]/.test(s)) s = "'" + s; // Schutz vor Formel-Injection in Excel
      else if (/^[+\-\t\r]/.test(s)) s = ' ' + s; // „+“, „++“ usw. nicht als Formel deuten
    }
    return '"' + s.replace(/"/g, '""') + '"';
  }
  const toCSV = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
  const safeName = (s) => String(s).replace(/[^\wäöüÄÖÜß\- ]+/g, '').trim().replace(/\s+/g, '_') || 'export';
  const cellStr = (v) => (v == null ? '' : typeof v === 'number' ? nf.format(v) : String(v));

  function overviewRows(c, period) {
    const head = ['Name'];
    for (const k of c.categories) head.push(`${k.name} Ø (${k.weight} %)`, `${k.name} Anzahl`);
    head.push('Gesamt Ø (gewichtet)');
    if (c.scale === 'points') head.push('Note (ca.)');
    head.push('Bewertungen gesamt', 'Meldungen gesamt', 'Meldungen Ø je Stunde', 'Fehlt entschuldigt', 'Fehlt unentschuldigt');
    const rows = [[`Übersicht ${c.name} – ${periodLabel(period)} – Skala: ${SCALE_NAMES[c.scale]} – Stand ${fmtDate(todayStr())}`], [], head];
    for (const s of sortedStudents(c)) {
      const st = stats(c, s.id, period);
      const ab = absences(c, s.id, period);
      const hs = handStats(c, s.id, period);
      const r = [s.name];
      for (const k of c.categories) r.push(st.cats[k.id].avg, String(st.cats[k.id].n));
      r.push(st.overall);
      if (c.scale === 'points') r.push(st.overall == null ? null : pointsToGrade(st.overall));
      r.push(String(st.count), String(hs.total), hs.avg, String(ab.e), String(ab.u));
      rows.push(r);
    }
    return rows;
  }
  function handRows(c, sid = null, period = 'all') {
    const rows = [['Datum', 'Name', 'Meldungen']];
    for (const d of Object.keys(c.hands).sort()) {
      if (!inPeriod(c, d, period)) continue;
      for (const [s, n] of Object.entries(c.hands[d])) {
        if (sid && s !== sid) continue;
        rows.push([fmtDate(d), studentName(c, s), String(n)]);
      }
    }
    return rows;
  }
  function entryRows(c, sid = null, period = 'all') {
    const rows = [['Datum', 'Name', 'Kategorie', 'Bewertung', 'Wert', 'Notiz']];
    const list = c.entries.filter((e) => (!sid || e.sid === sid) && inPeriod(c, e.d, period)).sort((a, b) => a.d.localeCompare(b.d));
    for (const e of list) rows.push([fmtDateTime(e.d), studentName(c, e.sid), catName(c, e.cat), e.l, entryValue(c, e), e.n || '']);
    return rows;
  }
  function attendanceRows(c, sid = null, period = 'all') {
    const rows = [['Datum', 'Name', 'Fehlzeit']];
    for (const d of Object.keys(c.att).sort()) {
      if (!inPeriod(c, d, period)) continue;
      for (const [s, t] of Object.entries(c.att[d])) {
        if (sid && s !== sid) continue;
        rows.push([fmtDate(d), studentName(c, s), t === 'e' ? 'entschuldigt' : 'unentschuldigt']);
      }
    }
    return rows;
  }

  const curPeriod = (c) => (c.h2Start ? ui.period : 'all');
  const periodFile = (p) => ({ all: 'gesamt', h1: '1HJ', h2: '2HJ' }[p]);

  // CSV „Alle Einträge“: jeder Abschnitt hat eine Titelzeile und eine eigene Kopfzeile
  function entriesSections(c, p) {
    return [
      [`Einträge ${c.name} – ${periodLabel(p)} – Stand ${fmtDate(todayStr())}`], [],
      ...entryRows(c, null, p), [],
      ['Fehlzeiten'], ...attendanceRows(c, null, p), [],
      ['Meldungen'], ...handRows(c, null, p),
    ];
  }

  // CSV-Auskunft für einen Schüler: getrennte Tabellen mit jeweils passender Kopfzeile
  function studentCSVRows(c, s, p) {
    const st = stats(c, s.id, p);
    const ab = absences(c, s.id, p);
    const hs = handStats(c, s.id, p);
    return [
      ['Auskunft über gespeicherte Daten'],
      [`Name: ${s.name}`], [`Kurs: ${c.name}`], [`Fach: ${c.subject || '–'}`], [`Schuljahr: ${c.term || '–'}`],
      [`Zeitraum: ${periodLabel(p)}`], [`Stand: ${fmtDate(todayStr())}`], [],
      ['Bewertungen'],
      ['Kategorie', 'Gewichtung', 'Durchschnitt', 'Anzahl Bewertungen'],
      ...c.categories.map((k) => [k.name, `${k.weight} %`, st.cats[k.id].avg, String(st.cats[k.id].n)]),
      ['Gesamt (gewichtet)', '', st.overall, String(st.count)], [],
      ['Meldungen und Fehlzeiten'],
      ['Meldungen gesamt', 'Meldungen Ø je Stunde', 'Stunden gezählt', 'Fehlt entschuldigt', 'Fehlt unentschuldigt'],
      [String(hs.total), hs.avg, String(hs.lessons), String(ab.e), String(ab.u)], [],
      ['Einzelne Einträge'], ...entryRows(c, s.id, p), [],
      ['Fehlzeiten je Tag'], ...attendanceRows(c, s.id, p), [],
      ['Meldungen je Tag'], ...handRows(c, s.id, p),
    ];
  }

  // ---------------------------------------------------------------- PDF
  function pdfIntro(doc, title, meta) {
    doc.heading(title);
    doc.para(meta.filter(Boolean).join('  ·  '), { size: 9.5, gray: 0.35 });
    doc.gap(10);
  }
  const fmtPdfAvg = (c, v) => (v == null ? '–' : c.scale === 'points' ? `${nf.format(v)} P` : nf.format(v));
  const courseMeta = (c, p) => [c.subject, c.term, `Zeitraum: ${periodLabel(p)}`, `Skala: ${SCALE_NAMES[c.scale]}`, `Stand: ${fmtDate(todayStr())}`];

  function overviewPDF(c, p) {
    const doc = new MiniPDF.Doc({ landscape: c.categories.length > 2, title: `Übersicht ${c.name}` });
    doc.footer = `Übersicht ${c.name} · ${periodLabel(p)} · Stand ${fmtDate(todayStr())}`;
    pdfIntro(doc, `Übersicht ${c.name}`, courseMeta(c, p));
    const cols = [{ h: 'Name', grow: true }];
    for (const k of c.categories) cols.push({ h: `${k.name}\n${k.weight} % · Ø (Anz.)`, align: 'center' });
    cols.push({ h: 'Gesamt Ø\n(gewichtet)', align: 'center' });
    if (c.scale === 'points') cols.push({ h: 'Note\n(ca.)', align: 'center' });
    cols.push({ h: 'Bewer-\ntungen', align: 'center' }, { h: 'Meldungen\nges. / Ø Std.', align: 'center' }, { h: 'Fehlt\nentsch. / unent.', align: 'center' });
    const rows = sortedStudents(c).map((s) => {
      const st = stats(c, s.id, p);
      const ab = absences(c, s.id, p);
      const hs = handStats(c, s.id, p);
      const r = [s.name, ...c.categories.map((k) => `${fmtPdfAvg(c, st.cats[k.id].avg)} (${st.cats[k.id].n})`), fmtPdfAvg(c, st.overall)];
      if (c.scale === 'points') r.push(st.overall == null ? '–' : nf.format(pointsToGrade(st.overall)));
      r.push(String(st.count), `${hs.total} / ${hs.avg == null ? '–' : nf.format(hs.avg)}`, `${ab.e} / ${ab.u}`);
      return { cells: r, boldCols: [c.categories.length + 1] };
    });
    doc.table(cols, rows.length ? rows : [['Keine Schüler']]);
    doc.gap(8);
    doc.para('Ø (Anz.) = Durchschnitt und Anzahl der Bewertungen je Kategorie. Der Gesamtschnitt ist der gewichtete Mittelwert der Kategorien; Kategorien ohne Bewertung werden ausgelassen und die übrigen anteilig gewichtet. Meldungen Ø Std. = Durchschnitt über die Tage, an denen Meldungen gezählt wurden und der Schüler anwesend war.', { size: 8, gray: 0.4 });
    return doc.output();
  }

  function entriesPDF(c, p) {
    const doc = new MiniPDF.Doc({ title: `Einträge ${c.name}` });
    doc.footer = `Einträge ${c.name} · ${periodLabel(p)} · Stand ${fmtDate(todayStr())}`;
    pdfIntro(doc, `Einträge ${c.name}`, courseMeta(c, p));
    const er = entryRows(c, null, p).slice(1);
    doc.table([{ h: 'Datum' }, { h: 'Name' }, { h: 'Kategorie' }, { h: 'Bewertung', align: 'center' }, { h: 'Wert', align: 'center' }, { h: 'Notiz', grow: true, max: 400 }],
      er.length ? er.map((r) => r.map(cellStr)) : [['Keine Einträge', '', '', '', '', '']]);
    const ar = attendanceRows(c, null, p).slice(1);
    if (ar.length) { doc.gap(14); doc.heading('Fehlzeiten', 12); doc.table([{ h: 'Datum' }, { h: 'Name', grow: true }, { h: 'Fehlzeit' }], ar); }
    const hr = handRows(c, null, p).slice(1);
    if (hr.length) { doc.gap(14); doc.heading('Meldungen', 12); doc.table([{ h: 'Datum' }, { h: 'Name', grow: true }, { h: 'Meldungen', align: 'center' }], hr); }
    return doc.output();
  }

  function studentPDF(c, s, p) {
    const st = stats(c, s.id, p);
    const ab = absences(c, s.id, p);
    const hs = handStats(c, s.id, p);
    const doc = new MiniPDF.Doc({ title: `Auskunft ${s.name}` });
    doc.footer = `Auskunft ${s.name} · ${c.name} · Stand ${fmtDate(todayStr())}`;
    pdfIntro(doc, s.name, [`Kurs: ${c.name}`, ...courseMeta(c, p)]);
    doc.heading('Bewertungen', 12);
    doc.table([{ h: 'Kategorie', grow: true }, { h: 'Gewichtung', align: 'center' }, { h: 'Durchschnitt', align: 'center' }, { h: 'Anzahl', align: 'center' }], [
      ...c.categories.map((k) => [k.name, `${k.weight} %`, fmtAvgLong(c, st.cats[k.id].avg).replace('≈', 'ca.'), String(st.cats[k.id].n)]),
      { cells: ['Gesamt (gewichtet)', '', fmtAvgLong(c, st.overall).replace('≈', 'ca.'), String(st.count)], bold: true },
    ]);
    if (st.missing.length && st.overall != null) { doc.gap(4); doc.para(`Noch ohne Bewertung: ${st.missing.join(', ')}. Der Gesamtschnitt wird anteilig aus den übrigen Kategorien berechnet.`, { size: 8, gray: 0.4 }); }
    doc.gap(12);
    doc.heading('Meldungen und Fehlzeiten', 12);
    doc.table([{ h: 'Meldungen gesamt', align: 'center' }, { h: 'Ø je Stunde', align: 'center' }, { h: 'Stunden gezählt', align: 'center' }, { h: 'Fehlt entschuldigt', align: 'center' }, { h: 'Fehlt unentschuldigt', align: 'center' }],
      [[String(hs.total), hs.avg == null ? '–' : nf.format(hs.avg), String(hs.lessons), String(ab.e), String(ab.u)]]);
    doc.gap(12);
    doc.heading('Einzelne Einträge', 12);
    const er = entryRows(c, s.id, p).slice(1).map((r) => [r[0], r[2], r[3], cellStr(r[4]), r[5]]);
    doc.table([{ h: 'Datum' }, { h: 'Kategorie' }, { h: 'Bewertung', align: 'center' }, { h: 'Wert', align: 'center' }, { h: 'Notiz', grow: true, max: 400 }],
      er.length ? er : [['Keine Einträge', '', '', '', '']]);
    const ar = attendanceRows(c, s.id, p).slice(1).map((r) => [r[0], r[2]]);
    if (ar.length) { doc.gap(12); doc.heading('Fehlzeiten je Tag', 12); doc.table([{ h: 'Datum' }, { h: 'Fehlzeit', grow: true }], ar); }
    const hr = handRows(c, s.id, p).slice(1).map((r) => [r[0], r[2]]);
    if (hr.length) { doc.gap(12); doc.heading('Meldungen je Tag', 12); doc.table([{ h: 'Datum' }, { h: 'Meldungen', grow: true }], hr); }
    return doc.output();
  }

  async function deliverFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    if (isIOS && navigator.canShare) {
      const file = new File([blob], filename, { type: mime });
      if (navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  }
  const readFile = (file) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });

  // ---------------------------------------------------------------- UI-Bausteine
  function toast(msg, { type = '', undo = null, ms = 3500 } = {}) {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML = `<span>${esc(msg)}</span>`;
    if (undo) {
      const b = document.createElement('button');
      b.textContent = 'Rückgängig';
      b.addEventListener('click', () => { undo(); el.remove(); });
      el.appendChild(b);
    }
    toastRoot.appendChild(el);
    setTimeout(() => el.remove(), undo ? ms + 2500 : ms);
  }

  function openModal(html, state = {}) {
    modalState = state;
    modalRoot.innerHTML = `<div class="backdrop" data-act="modal-close"></div><div class="dialog" role="dialog" aria-modal="true">${html}</div>`;
    modalRoot.classList.add('open');
    const f = modalRoot.querySelector('[autofocus]');
    if (f) setTimeout(() => f.focus(), 50);
  }
  function closeModal(result) {
    const st = modalState;
    modalState = null;
    modalRoot.classList.remove('open');
    modalRoot.innerHTML = '';
    if (st && st.resolve) st.resolve(result);
  }
  function confirmDialog({ title, text, ok = 'OK', danger = false, requireText = null }) {
    return new Promise((resolve) => {
      openModal(`
        <form data-form="confirm">
          <h2>${esc(title)}</h2>
          <p>${text}</p>
          ${requireText ? `<label>Zur Bestätigung „${esc(requireText)}“ eingeben<input name="confirm" autocomplete="off" autocapitalize="characters" autofocus></label>` : ''}
          <div class="row end">
            <button type="button" data-act="modal-close">Abbrechen</button>
            <button type="submit" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button>
          </div>
        </form>`, { type: 'confirm', resolve, requireText });
    });
  }
  function askPassword(title, text = '') {
    return new Promise((resolve) => {
      openModal(`
        <form data-form="askpw">
          <h2>${esc(title)}</h2>
          ${text ? `<p>${text}</p>` : ''}
          <label>Passwort<input type="password" name="pw" autocomplete="current-password" autofocus required></label>
          <div class="row end">
            <button type="button" data-act="modal-close">Abbrechen</button>
            <button type="submit" class="primary">Weiter</button>
          </div>
        </form>`, { type: 'askpw', resolve });
    });
  }

  function bar(title, { back = null, actions = '' } = {}) {
    return `<header class="bar">
      ${back ? `<button class="icon-btn back" data-act="nav" data-view="${back}" aria-label="Zurück">‹</button>` : '<span class="bar-logo">✎</span>'}
      <h1>${esc(title)}</h1>
      <div class="bar-actions">${actions}${ui.view === 'help' ? '' : '<button class="icon-btn" data-act="help" title="Hilfe" aria-label="Hilfe">?</button>'}<button class="icon-btn" data-act="lock" title="Sperren" aria-label="Sperren">🔒</button></div>
    </header>`;
  }
  function periodSelect(c) {
    if (!c.h2Start) return '';
    return `<select data-change="period" aria-label="Zeitraum">
      ${['all', 'h1', 'h2'].map((p) => `<option value="${p}" ${ui.period === p ? 'selected' : ''}>${periodLabel(p)}</option>`).join('')}
    </select>`;
  }
  function banners() {
    let h = '';
    if (waitingWorker) h += `<div class="banner info">Eine neue Version ist verfügbar. <button data-act="update-app">Jetzt aktualisieren</button></div>`;
    if (isIOS && !isStandalone()) {
      h += `<div class="banner warn"><strong>Wichtig:</strong> Bitte die App über <em>Teilen → Zum Home-Bildschirm</em> installieren und von dort starten. Im normalen Safari-Tab kann iOS die Daten nach 7 Tagen ohne Nutzung löschen.</div>`;
    }
    const s = data().settings;
    const hasData = data().courses.some((c) => c.entries.length);
    if (hasData && s.backupDays > 0 && Date.now() - (s.lastBackup || 0) > s.backupDays * 864e5) {
      const last = s.lastBackup ? `Letztes Backup: ${fmtDate(todayStr(new Date(s.lastBackup)))}.` : 'Es wurde noch kein Backup erstellt.';
      h += `<div class="banner warn">${last} <button data-act="backup-export">Backup jetzt speichern</button></div>`;
    }
    return h;
  }

  // ---------------------------------------------------------------- Ansichten
  function render() {
    if (!session && ui.view !== 'help') { renderLogin(); return; }
    const views = { help: viewHelp, courses: viewCourses, course: viewCourse, edit: viewEdit, overview: viewOverview, student: viewStudent, settings: viewSettings, calendar: viewCalendar };
    if (['course', 'overview', 'student'].includes(ui.view) && !course()) ui.view = 'courses';
    const y = window.scrollY;
    app.innerHTML = (views[ui.view] || viewCourses)();
    if (ui.keepScroll) window.scrollTo(0, y);
    ui.keepScroll = false;
  }

  async function renderLogin() {
    if (!window.isSecureContext || !window.crypto || !crypto.subtle || !window.indexedDB) {
      app.innerHTML = `<main class="login"><div class="panel">
        <h1>Mündliche Noten</h1>
        <p class="error">Dieser Browser bietet hier keine sichere Verschlüsselung an.</p>
        <p>Die App muss über <strong>https://</strong> (z. B. GitHub Pages) oder lokal über <strong>http://localhost</strong> geöffnet werden.</p>
      </div></main>`;
      return;
    }
    let vault = null;
    try { vault = await idbGet(VAULT); } catch (e) { console.error(e); }
    const restore = `<label class="btn secondary">Aus Backup wiederherstellen<input type="file" accept=".json,application/json" data-change="restore-file" hidden></label>`;
    if (!vault) {
      app.innerHTML = `<main class="login"><form class="panel" data-form="setup">
        <h1>Mündliche Noten</h1>
        <p>Willkommen! Legen Sie ein Passwort fest. Damit werden alle Daten auf diesem Gerät verschlüsselt.</p>
        <label>Passwort (mind. ${MIN_PW} Zeichen)<input type="password" name="pw" autocomplete="new-password" minlength="${MIN_PW}" required autofocus></label>
        <label>Passwort wiederholen<input type="password" name="pw2" autocomplete="new-password" minlength="${MIN_PW}" required></label>
        <label class="chk"><input type="checkbox" name="ack" required> Ich habe verstanden: Wenn ich das Passwort vergesse, sind die Daten <strong>unwiederbringlich verloren</strong>. Es gibt keine Wiederherstellung.</label>
        <button type="submit" class="primary big">Einrichten</button>
        <p class="muted center">oder</p>
        ${restore}
        <p class="center"><button type="button" data-act="help">? Hilfe &amp; Anleitung</button></p>
        <p class="legal">Privates Open-Source-Projekt ohne Gewähr. Für den Einsatz mit Schülerdaten gelten die Vorgaben der eigenen Schule bzw. des Landes (z. B. Genehmigung privater Endgeräte) – bitte vorher klären. Lizenz: GNU GPL v3.</p>
      </form></main>`;
    } else {
      app.innerHTML = `<main class="login"><form class="panel" data-form="login">
        <h1>Mündliche Noten</h1>
        <p>Die Daten sind verschlüsselt. Bitte Passwort eingeben.</p>
        <label>Passwort<input type="password" name="pw" autocomplete="current-password" required autofocus></label>
        <button type="submit" class="primary big">Entsperren</button>
        <p class="center"><button type="button" data-act="help">? Hilfe &amp; Anleitung</button></p>
        <details class="muted"><summary>Weitere Optionen</summary>
          <p>Daten aus einem Backup wiederherstellen (ersetzt die Daten auf diesem Gerät):</p>
          ${restore}
        </details>
        <p class="legal">Privates Open-Source-Projekt ohne Gewähr. Für den Einsatz mit Schülerdaten gelten die Vorgaben der eigenen Schule bzw. des Landes (z. B. Genehmigung privater Endgeräte) – bitte vorher klären. Lizenz: GNU GPL v3.</p>
      </form></main>`;
    }
    const f = app.querySelector('[autofocus]');
    if (f) f.focus();
  }

  function viewCourses() {
    const cs = data().courses;
    const wd = new Date().getDay();
    return bar('Mündliche Noten', {
      actions: `<button class="icon-btn" data-act="nav" data-view="calendar" title="Kalender" aria-label="Kalender">📅</button>
                <button class="icon-btn" data-act="nav" data-view="settings" title="Einstellungen" aria-label="Einstellungen">⚙︎</button>`,
    }) + `<main>${banners()}
      <div class="cards">
        ${cs.map((c) => {
          const today = (c.days || []).includes(wd);
          return `
          <div class="card ${today ? 'today-course' : ''}">
            <button class="card-main" data-act="open-course" data-id="${c.id}">
              <strong>${esc(c.name)} ${today ? '<span class="today-tag">heute</span>' : ''}</strong>
              <span>${esc([c.subject, c.term].filter(Boolean).join(' · '))}</span>
              <span class="muted">${c.students.length} Schüler · ${c.entries.filter(isRating).length} Bewertungen${c.days && c.days.length ? ' · ' + c.days.map((w) => WEEKDAYS[w]).join(', ') : ''}</span>
            </button>
            <div class="card-actions">
              <button data-act="open-overview" data-id="${c.id}">Übersicht</button>
              <button data-act="edit-course" data-id="${c.id}">Bearbeiten</button>
            </div>
          </div>`;
        }).join('')}
        <button class="card add" data-act="new-course"><span>＋</span>Neuer Kurs</button>
      </div>
      ${cs.length ? '' : '<p class="muted center">Legen Sie zuerst einen Kurs an.</p>'}
    </main>`;
  }

  function dateNavHTML(c) {
    const day = curDate();
    const planned = c.days && c.days.length && !c.days.includes(parseDate(day).getDay()) ? ' <span class="muted">(laut Plan kein Unterricht)</span>' : '';
    return `<div class="datenav ${isToday() ? '' : 'past'}">
      <button class="icon-btn" data-act="day" data-delta="-1" aria-label="Vorheriger Unterrichtstag" title="Vorheriger Unterrichtstag">‹</button>
      <input type="date" data-change="date" value="${day}" aria-label="Datum wählen">
      <button class="icon-btn" data-act="day" data-delta="1" aria-label="Nächster Unterrichtstag" title="Nächster Unterrichtstag">›</button>
      <span class="datenav-label">${isToday() ? `Heute, ${fmtDayLong(day)}` : `<strong>Nachträgliche Erfassung:</strong> ${fmtDayLong(day)}`}${planned}</span>
      ${isToday() ? '' : '<button data-act="day-today">Zu heute</button>'}
    </div>`;
  }

  function tileHTML(ctx, s, extra = '') {
    const { c, day, att, hands } = ctx;
    const ab = att[s.id];
    const h = hands[s.id] || 0;
    const name = `<span class="t-name">${esc(s.name)}</span>`;
    if (ui.mode === 'hands' && !ab) {
      return `<div class="tile hand ${h ? 'rated' : ''} ${extra}">
        <button class="hand-plus" data-act="hand" data-id="${s.id}" data-d="1" aria-label="${esc(s.name)}: Meldung plus eins">${name}<span class="t-count">✋ ${h}</span></button>
        <button class="hand-minus" data-act="hand" data-id="${s.id}" data-d="-1" aria-label="${esc(s.name)}: Meldung minus eins" ${h ? '' : 'disabled'}>−</button>
      </div>`;
    }
    const dayE = c.entries.filter((e) => e.sid === s.id && e.d.startsWith(day));
    const n = dayE.filter(isRating).length;
    const note = dayE.some(isNote) ? ' · 📝' : '';
    const st = stats(c, s.id);
    const cls = ['tile', ab ? 'absent' : (n ? 'rated' : 'unrated'), ab === 'u' ? 'absent-u' : '', ui.highlight === s.id ? 'hl' : '', extra].join(' ');
    const meta = (ab ? (ab === 'e' ? 'fehlt (entsch.)' : 'fehlt (unentsch.)') : `Ø ${fmtAvg(c, st.overall)} · ${st.count}×${h ? ` · ✋${h}` : ''}`) + note;
    const badge = n && !ab ? `<span class="t-badge" title="an diesem Tag bewertet">${n}</span>` : '';
    if (ui.mode === 'att') {
      return `<div class="${cls} wrap">
        <button class="tile-main" data-act="tile" data-id="${s.id}">${name}<span class="t-meta">${meta}</span></button>${badge}
        <button class="tile-note" data-act="note" data-id="${s.id}" aria-label="${esc(s.name)}: Notiz eintragen" title="Notiz">📝</button>
      </div>`;
    }
    return `<button class="${cls}" data-act="tile" data-id="${s.id}">
      ${name}<span class="t-meta">${meta}</span>${badge}
    </button>`;
  }

  function seatPlanHTML(ctx, list) {
    const { c, ratedDay, att } = ctx;
    const edit = ui.seatEdit;
    const pos = {};
    for (const s of list) {
      const p = c.seats[s.id];
      if (!p || p[0] >= c.rows || p[1] >= c.cols) continue;
      const key = p[0] + ':' + p[1];
      if (!pos[key]) pos[key] = s;
    }
    const placed = new Set(Object.values(pos).map((s) => s.id));
    const unplaced = list.filter((s) => !placed.has(s.id));
    const editTile = (s) => `<button class="tile seat-stu ${ui.seatSel === s.id ? 'sel' : ''}" data-act="seat-stu" data-id="${s.id}"><span class="t-name">${esc(s.name)}</span></button>`;
    const rowsIdx = [...Array(c.rows).keys()];
    if (c.frontBottom) rowsIdx.reverse();
    let cells = '';
    for (const r of rowsIdx) {
      for (let col = 0; col < c.cols; col++) {
        const s = pos[r + ':' + col];
        if (s && edit) cells += editTile(s);
        else if (s) {
          const dim = ui.onlyUnrated && ui.mode === 'rate' && (ratedDay.has(s.id) || att[s.id]) ? 'dim' : '';
          cells += tileHTML(ctx, s, dim);
        } else if (edit) {
          cells += `<button class="seat-empty ${ui.seatSel ? 'target' : ''}" data-act="seat-cell" data-r="${r}" data-c="${col}" aria-label="Freier Platz, Reihe ${r + 1}, Platz ${col + 1}"></button>`;
        } else cells += '<div class="seat-empty"></div>';
      }
    }
    const front = '<div class="front">Tafel / Pult</div>';
    const grid = `<div class="seatplan cols-${c.cols}">${cells}</div>`;
    const sel = ui.seatSel ? c.students.find((s) => s.id === ui.seatSel) : null;
    const tools = edit ? `<div class="panel seat-tools">
        <h2>Sitzplan bearbeiten</h2>
        <div class="row">
          <label class="inline-num">Reihen <input type="number" inputmode="numeric" min="1" max="12" value="${c.rows}" data-change="rows"></label>
          <label class="inline-num">Plätze je Reihe <input type="number" inputmode="numeric" min="1" max="12" value="${c.cols}" data-change="cols"></label>
          <label class="chk inline"><input type="checkbox" data-change="frontBottom" ${c.frontBottom ? 'checked' : ''}> Tafel unten anzeigen</label>
        </div>
        <p class="hint">${sel ? `<strong>${esc(sel.name)}</strong> ist ausgewählt: Tippen Sie jetzt auf einen freien Platz, oder auf einen anderen Schüler, um zu tauschen.` : 'Tippen Sie auf einen Schüler und dann auf einen freien Platz. Zwei Schüler nacheinander antippen tauscht ihre Plätze.'}</p>
        <div class="row">
          ${sel && placed.has(sel.id) ? '<button data-act="seat-unplace">Vom Platz nehmen</button>' : ''}
          <button data-act="seat-auto" ${unplaced.length ? '' : 'disabled'}>Übrige alphabetisch verteilen</button>
          <button data-act="seat-clear">Alle Plätze leeren</button>
          <button class="primary" data-act="seat-edit">Fertig</button>
        </div>
      </div>` : '';
    const rest = unplaced.length
      ? `<h3>${edit ? 'Noch ohne Platz' : 'Ohne festen Platz'} (${unplaced.length})</h3>
         <div class="grid">${unplaced.map((s) => (edit ? editTile(s) : tileHTML(ctx, s))).join('')}</div>`
      : '';
    return tools + (c.frontBottom ? '' : front) + grid + (c.frontBottom ? front : '') + rest;
  }

  function viewCourse() {
    const c = course();
    const day = curDate();
    const att = c.att[day] || {};
    const hands = c.hands[day] || {};
    const list = sortedStudents(c);
    const ratedDay = new Set(c.entries.filter((e) => isRating(e) && e.d.startsWith(day)).map((e) => e.sid));
    const present = list.filter((s) => !att[s.id]);
    const ratedCount = present.filter((s) => ratedDay.has(s.id)).length;
    const handTotal = Object.values(hands).reduce((a, b) => a + b, 0);
    const ctx = { c, day, att, hands, ratedDay };
    const seats = c.layout === 'seats';

    let body;
    if (!list.length) {
      body = `<p class="muted center">Noch keine Schüler. <button data-act="edit-course" data-id="${c.id}">Schüler hinzufügen</button></p>`;
    } else if (seats) {
      body = seatPlanHTML(ctx, list);
    } else {
      const shown = ui.onlyUnrated && ui.mode === 'rate' ? present.filter((s) => !ratedDay.has(s.id)) : list;
      body = `<div class="grid">${shown.map((s) => tileHTML(ctx, s)).join('')}</div>`
        + (ui.onlyUnrated && ui.mode === 'rate' && !shown.length ? '<p class="center success">Alle anwesenden Schüler wurden an diesem Tag bewertet. ✓</p>' : '');
    }
    const hint = {
      rate: '',
      hands: '<strong>Meldungen zählen:</strong> Kachel antippen = +1, „−“ = −1.',
      att: '<strong>Anwesenheit:</strong> Tippen wechselt: anwesend → fehlt entschuldigt → fehlt unentschuldigt. 📝 = Notiz ohne Bewertung.',
    }[ui.mode];
    const absent = list.length - present.length;

    return bar(c.name, {
      back: 'courses',
      actions: `<button class="icon-btn" data-act="open-overview" data-id="${c.id}" title="Übersicht" aria-label="Übersicht">📊</button>
                <button class="icon-btn" data-act="edit-course" data-id="${c.id}" title="Kurs bearbeiten" aria-label="Kurs bearbeiten">✎</button>`,
    }) + `<main>${banners()}
      ${dateNavHTML(c)}
      ${ui.seatEdit ? '' : `<div class="subbar">
        <div class="seg" role="group" aria-label="Modus">
          <button class="${ui.mode === 'rate' ? 'on' : ''}" data-act="mode" data-mode="rate">Bewerten</button>
          <button class="${ui.mode === 'hands' ? 'on' : ''}" data-act="mode" data-mode="hands">✋ Meldungen</button>
          <button class="${ui.mode === 'att' ? 'on' : ''}" data-act="mode" data-mode="att">Anwesenheit</button>
        </div>
        <div class="seg" role="group" aria-label="Ansicht">
          <button class="${seats ? '' : 'on'}" data-act="layout" data-layout="tiles">Kacheln</button>
          <button class="${seats ? 'on' : ''}" data-act="layout" data-layout="seats">Sitzplan</button>
        </div>
        <span class="btn-group pick-group"><button data-act="random" ${present.length ? '' : 'disabled'}>🎲 Wer ist dran?</button><select data-change="pickMode" aria-label="Art der Zufallsauswahl" title="Art der Zufallsauswahl">
          ${Object.entries(PICK_MODES).map(([k, v]) => `<option value="${k}" ${pickMode() === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select></span>
        ${ui.mode === 'rate' ? `<label class="chk inline"><input type="checkbox" data-act="toggle-unrated" ${ui.onlyUnrated ? 'checked' : ''}> nur noch nicht bewertet</label>` : ''}
        ${seats ? '<button data-act="seat-edit">✎ Sitzplan bearbeiten</button>' : ''}
      </div>`}
      <p class="info">${ratedCount} von ${present.length} bewertet${absent ? ` · ${absent} fehlen` : ''}${handTotal ? ` · ${handTotal} Meldungen` : ''}${hint ? '<br>' + hint : ''}</p>
      ${body}
    </main>`;
  }

  function ratingModalHTML(c, sid) {
    const day = curDate();
    const st = stats(c, sid);
    const opts = scaleOptions(c);
    const dayEntries = c.entries.filter((e) => e.sid === sid && e.d.startsWith(day)).sort((a, b) => b.d.localeCompare(a.d));
    const sel = modalState?.sel || {};
    const h = (c.hands[day] || {})[sid] || 0;
    const ab = (c.att[day] || {})[sid];
    const hs = handStats(c, sid);
    const ca = courseHandAvg(c);
    let cmp = '';
    if (hs.avg != null && ca != null && ca > 0) {
      const r = hs.avg / ca;
      cmp = r < 0.75 ? 'meldet sich seltener als der Kurs' : r > 1.25 ? 'meldet sich häufiger als der Kurs' : 'etwa wie der Kurs';
    }
    const handInfo = hs.lessons
      ? `Ø ${nf.format(hs.avg)} je Stunde · Kurs Ø ${ca == null ? '–' : nf.format(ca)} · ${hs.total} gesamt in ${hs.lessons} Std.${cmp ? ` – <strong>${cmp}</strong>` : ''}`
      : 'Noch keine Meldungen gezählt.';
    return `
      <div class="rate">
        <div class="rate-head">
          <h2>${esc(studentName(c, sid))}</h2>
          <span class="muted">Ø gesamt ${fmtAvgLong(c, st.overall)}</span>
        </div>
        ${isToday() ? '' : `<p class="banner warn">Erfassung für ${fmtDayLong(day)}</p>`}
        <div class="seg att-seg" role="group" aria-label="Anwesenheit">
          <button class="${ab ? '' : 'on'}" data-act="att-modal" data-v="">Anwesend</button>
          <button class="${ab === 'e' ? 'on' : ''}" data-act="att-modal" data-v="e">Fehlt entsch.</button>
          <button class="${ab === 'u' ? 'on' : ''}" data-act="att-modal" data-v="u">Fehlt unentsch.</button>
        </div>
        ${ab ? '<p class="hint">Als fehlend markiert. Eine Notiz ist optional.</p>' : `
        <div class="hand-row">
          <span>✋ Meldungen ${isToday() ? 'heute' : 'am ' + fmtDate(day)}</span>
          <button class="icon-btn" data-act="hand-modal" data-d="-1" aria-label="Meldung minus eins" ${h ? '' : 'disabled'}>−</button>
          <strong class="hand-num">${h}</strong>
          <button class="icon-btn" data-act="hand-modal" data-d="1" aria-label="Meldung plus eins">＋</button>
        </div>
        <p class="hand-info muted">${handInfo}</p>`}
        ${ab ? '' : c.categories.map((k) => `
          <div class="cat-row">
            <div class="cat-name">${esc(k.name)} <span class="muted">${k.weight} % · Ø ${fmtAvg(c, st.cats[k.id].avg)} (${st.cats[k.id].n})</span></div>
            <div class="scale scale-${c.scale}">
              ${opts.map((o) => `<button class="sv ${sel[k.id] === o.l ? 'on' : ''}" data-act="pick" data-cat="${k.id}" data-l="${esc(o.l)}">${esc(o.l)}</button>`).join('')}
            </div>
          </div>`).join('')}
        <label>Notiz (sachlich; auch ohne Bewertung speicherbar)<input name="note" id="rateNote" maxlength="200" autocomplete="off" value="${esc(modalState?.note || '')}"></label>
        <div class="row end">
          <button data-act="modal-close">Schließen</button>
          <button class="primary" data-act="save-rating">Speichern</button>
        </div>
        ${dayEntries.length ? `<h3>${isToday() ? 'Heute' : 'Am ' + fmtDate(day)}</h3><ul class="entries">${dayEntries.map((e) => `
          <li><span>${e.d.slice(11, 16)} · ${entryHTML(c, e)}</span>
          <button class="icon-btn small" data-act="del-entry" data-id="${e.id}" aria-label="Löschen">✕</button></li>`).join('')}</ul>` : ''}
      </div>`;
  }

  function viewCalendar() {
    const today = todayStr();
    const month = ui.calMonth || today.slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const offset = (first.getDay() + 6) % 7; // Woche beginnt am Montag
    const daysInMonth = new Date(y, m, 0).getDate();
    const cs = data().courses;
    const activity = {};
    const mark = (d, id) => { (activity[d] || (activity[d] = new Set())).add(id); };
    for (const c of cs) {
      c.entries.forEach((e) => mark(e.d.slice(0, 10), c.id));
      Object.keys(c.att).forEach((d) => mark(d, c.id));
      Object.keys(c.hands).forEach((d) => mark(d, c.id));
    }
    let cells = '';
    for (let i = 0; i < offset; i++) cells += '<div class="cal-cell empty"></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const ds = `${y}-${pad(m)}-${pad(d)}`;
      const wd = new Date(y, m - 1, d).getDay();
      const act = activity[ds] || new Set();
      const list = cs.filter((c) => act.has(c.id) || (c.days || []).includes(wd));
      cells += `<div class="cal-cell ${ds === today ? 'today' : ''} ${wd === 0 || wd === 6 ? 'weekend' : ''}">
        <div class="cal-day">${d}</div>
        ${list.map((c) => `<button class="chip ${act.has(c.id) ? 'has' : ''}" data-act="cal-open" data-id="${c.id}" data-date="${ds}" title="${esc(c.name)}">${esc(c.name)}</button>`).join('')}
      </div>`;
    }
    const monthName = first.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
    return bar('Kalender', { back: 'courses' }) + `<main>
      <div class="subbar cal-nav">
        <button class="icon-btn" data-act="cal-nav" data-delta="-1" aria-label="Vorheriger Monat">‹</button>
        <h2>${monthName}</h2>
        <button class="icon-btn" data-act="cal-nav" data-delta="1" aria-label="Nächster Monat">›</button>
        <button data-act="cal-nav" data-delta="0">Heute</button>
      </div>
      <div class="cal-head">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((w) => `<div>${w}</div>`).join('')}</div>
      <div class="cal">${cells}</div>
      <p class="hint"><span class="chip has demo">Kurs</span> = an diesem Tag wurde etwas erfasst · <span class="chip demo">Kurs</span> = laut Unterrichtstagen geplant.<br>
      Tippen auf einen Kurs öffnet ihn für diesen Tag, so lässt sich auch nachträglich erfassen. Die Unterrichtstage legen Sie unter „Kurs bearbeiten“ fest.</p>
    </main>`;
  }
  function openRating(sid) {
    const c = course();
    modalState = { type: 'rate', sid, sel: {}, note: '' };
    openModal(ratingModalHTML(c, sid), modalState);
  }
  function refreshRating() {
    if (!modalState || modalState.type !== 'rate') return;
    const note = $('#rateNote');
    if (note) modalState.note = note.value;
    $('.dialog', modalRoot).innerHTML = ratingModalHTML(course(), modalState.sid);
  }

  function viewEdit() {
    const d = ui.draft;
    const existing = course(d.id);
    const hasEntries = existing && existing.entries.length > 0;
    const wsum = d.categories.reduce((a, k) => a + (Number(k.weight) || 0), 0);
    return bar(existing ? 'Kurs bearbeiten' : 'Neuer Kurs', { back: existing ? 'course' : 'courses' }) + `<main class="narrow">
      <section class="panel">
        <h2>Kurs</h2>
        <label>Kursname *<input data-bind="name" value="${esc(d.name)}" placeholder="z. B. 7b Englisch" autocomplete="off"></label>
        <div class="row2">
          <label>Fach<input data-bind="subject" value="${esc(d.subject)}" autocomplete="off"></label>
          <label>Schuljahr<input data-bind="term" value="${esc(d.term)}" placeholder="2026/27" autocomplete="off"></label>
        </div>
        <label>Beginn 2. Halbjahr (optional)<input type="date" data-bind="h2Start" value="${esc(d.h2Start)}"></label>
        <p class="hint">Wenn gesetzt, lassen sich die Halbjahre getrennt auswerten.</p>
        <div class="days-pick">
          <span class="lbl">Unterrichtstage (für Kalender und die Tage-Pfeile ‹ ›)</span>
          ${[1, 2, 3, 4, 5, 6].map((w) => `<label class="chk inline"><input type="checkbox" data-day="${w}" ${(d.days || []).includes(w) ? 'checked' : ''}> ${WEEKDAYS[w]}</label>`).join('')}
        </div>
      </section>

      <section class="panel">
        <h2>Bewertungsskala</h2>
        <label>Skala<select data-bind="scale" ${hasEntries ? 'disabled' : ''}>
          ${Object.entries(SCALE_NAMES).map(([k, v]) => `<option value="${k}" ${d.scale === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select></label>
        ${hasEntries ? '<p class="hint">Die Skala kann nicht mehr geändert werden, weil bereits Bewertungen vorliegen.</p>' : ''}
        ${d.scale === 'grade' ? `<label class="chk"><input type="checkbox" data-bind="tendency" ${d.tendency ? 'checked' : ''}> Tendenzen verwenden: 1, 1−, 2+, 2, 2−, … 5−, 6+, 6 (2+ = 1,7 · 2− = 2,3)</label>` : ''}
        ${d.scale === 'symbol' ? `<p class="hint">Zahlenwert je Symbol für die Durchschnittsberechnung (wie eine Note):</p>
          <div class="symmap">${SYMBOLS.map((s) => `<label><span class="sym">${s}</span><input type="number" inputmode="decimal" step="0.1" min="0" max="15" data-sym="${s}" value="${esc(d.symbolMap[s])}"></label>`).join('')}</div>` : ''}
        ${d.scale === 'points' ? '<p class="hint">Der Durchschnitt wird in Punkten angezeigt, zusätzlich mit ungefährer Note.</p>' : ''}
      </section>

      <section class="panel">
        <h2>Kategorien &amp; Gewichtung</h2>
        <div class="cats">
          ${d.categories.map((k) => `
            <div class="cat-edit" data-cat="${k.id}">
              <input data-catf="name" value="${esc(k.name)}" placeholder="Name der Kategorie" autocomplete="off">
              <input type="number" inputmode="numeric" data-catf="weight" value="${esc(k.weight)}" min="0" max="100" step="1" aria-label="Gewichtung in Prozent"><span>%</span>
              <button class="icon-btn small" data-act="cat-del" data-id="${k.id}" aria-label="Kategorie entfernen">✕</button>
            </div>`).join('')}
        </div>
        <button data-act="cat-add">＋ Kategorie</button>
        <p class="hint" id="wsum">${wsumText(wsum)}</p>
      </section>

      <section class="panel">
        <h2>Schüler (${d.students.length})</h2>
        ${d.students.length ? `<ul class="student-list">${[...d.students].sort((a, b) => collator.compare(a.name, b.name)).map((s) => `
          <li><input data-stu="${s.id}" value="${esc(s.name)}" aria-label="Name" autocomplete="off"><button class="icon-btn small" data-act="stu-del" data-id="${s.id}" aria-label="Entfernen">✕</button></li>`).join('')}</ul>` : ''}
        <label>Namen hinzufügen – ein Name pro Zeile, z. B. „Müller, Anna“
          <textarea data-bind="_names" rows="4" placeholder="Müller, Anna&#10;Schmidt, Ben">${esc(d._names || '')}</textarea></label>
        <div class="row">
          <button data-act="stu-add">Namen übernehmen</button>
          <label class="btn secondary">Aus CSV-/Textdatei<input type="file" accept=".csv,.txt,text/csv,text/plain" data-change="students-file" hidden></label>
        </div>
        <p class="hint">CSV: Spalten mit Semikolon getrennt, z. B. „Nachname;Vorname“.</p>
      </section>

      <div class="row end sticky">
        <button data-act="nav" data-view="${existing ? 'course' : 'courses'}">Abbrechen</button>
        <button class="primary" data-act="course-save">Speichern</button>
      </div>

      ${existing ? `<section class="panel danger-zone">
        <h2>Schuljahr abschließen</h2>
        <p>Exportiert alle Daten dieses Kurses als CSV-Datei und löscht den Kurs anschließend <strong>endgültig</strong> von diesem Gerät (Löschfristen).</p>
        <button class="danger" data-act="course-close">Kurs exportieren &amp; löschen</button>
      </section>` : ''}
    </main>`;
  }
  const wsumText = (w) => `Summe der Gewichte: ${w} %${w !== 100 ? ' – wird automatisch anteilig umgerechnet.' : ' ✓'}`;

  function viewOverview() {
    const c = course();
    const p = c.h2Start ? ui.period : 'all';
    const rows = sortedStudents(c).map((s) => {
      const st = stats(c, s.id, p);
      const ab = absences(c, s.id, p);
      const hs = handStats(c, s.id, p);
      return `<tr>
        <th scope="row"><button class="link" data-act="open-student" data-id="${s.id}">${esc(s.name)}</button></th>
        ${c.categories.map((k) => `<td>${fmtAvg(c, st.cats[k.id].avg)} <span class="muted">(${st.cats[k.id].n})</span></td>`).join('')}
        <td class="total">${fmtAvgLong(c, st.overall)}${st.missing.length && st.overall != null ? ' <span class="warn-dot" title="Fehlende Kategorien: ' + esc(st.missing.join(', ')) + '">!</span>' : ''}</td>
        <td>${st.count}</td>
        <td>${hs.total} <span class="muted">/ ${hs.avg == null ? '–' : nf.format(hs.avg)}</span></td>
        <td>${ab.e} / ${ab.u}</td>
      </tr>`;
    }).join('');
    return bar(`Übersicht ${c.name}`, { back: 'course' }) + `<main>
      <div class="subbar">
        ${periodSelect(c)}
        <span class="btn-group"><span class="lbl">Übersicht</span><button data-act="export-overview">⤓ CSV</button><button data-act="export-overview-pdf">⤓ PDF</button></span>
        <span class="btn-group"><span class="lbl">Alle Einträge</span><button data-act="export-entries">⤓ CSV</button><button data-act="export-entries-pdf">⤓ PDF</button></span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Name</th>${c.categories.map((k) => `<th>${esc(k.name)}<br><span class="muted">${k.weight} %</span></th>`).join('')}<th>Gesamt</th><th>Anzahl</th><th>✋ Meldungen<br><span class="muted">gesamt / Ø je Std.</span></th><th>Fehlt<br><span class="muted">e / u</span></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="${c.categories.length + 5}" class="muted">Keine Schüler</td></tr>`}</tbody>
      </table></div>
      <p class="hint">! = mindestens eine Kategorie hat noch keine Bewertung; der Gesamtschnitt wird aus den vorhandenen Kategorien anteilig berechnet. Zahlen in Klammern = Anzahl Bewertungen. Meldungen Ø je Std. = Durchschnitt über die Tage, an denen Meldungen gezählt wurden und der Schüler anwesend war.</p>
    </main>`;
  }

  function viewStudent() {
    const c = course();
    const s = c.students.find((x) => x.id === ui.studentId);
    if (!s) { ui.view = 'overview'; return viewOverview(); }
    const p = c.h2Start ? ui.period : 'all';
    const st = stats(c, s.id, p);
    const ab = absences(c, s.id, p);
    const hs = handStats(c, s.id, p);
    const handDays = Object.keys(c.hands).filter((d) => inPeriod(c, d, p) && c.hands[d][s.id]).sort().reverse();
    const list = c.entries.filter((e) => e.sid === s.id && inPeriod(c, e.d, p)).sort((a, b) => b.d.localeCompare(a.d));
    return bar(s.name, { back: 'overview' }) + `<main class="narrow">
      <div class="subbar">${periodSelect(c)}<span class="btn-group"><span class="lbl">Auskunft</span><button data-act="export-student">⤓ CSV</button><button data-act="export-student-pdf">⤓ PDF</button></span><button data-act="rate-student">＋ Bewerten</button></div>
      <section class="panel">
        <h2>${esc(c.name)} · ${periodLabel(p)}</h2>
        <table class="kv">
          ${c.categories.map((k) => `<tr><th>${esc(k.name)} <span class="muted">(${k.weight} %)</span></th><td>${fmtAvgLong(c, st.cats[k.id].avg)} <span class="muted">(${st.cats[k.id].n} Bewertungen)</span></td></tr>`).join('')}
          <tr class="total"><th>Gesamt (gewichtet)</th><td>${fmtAvgLong(c, st.overall)}</td></tr>
          <tr><th>✋ Meldungen</th><td>${hs.total} insgesamt · Ø ${hs.avg == null ? '–' : nf.format(hs.avg)} je Stunde <span class="muted">(${hs.lessons} Stunden gezählt)</span></td></tr>
          <tr><th>Fehlzeiten</th><td>${ab.e} entschuldigt, ${ab.u} unentschuldigt</td></tr>
        </table>
        ${handDays.length ? `<details><summary>Meldungen je Tag</summary><ul class="entries">${handDays.map((d) => `<li><span>${fmtDayLong(d)}</span><strong>${c.hands[d][s.id]}</strong></li>`).join('')}</ul></details>` : ''}
        ${st.missing.length && st.overall != null ? `<p class="hint">Noch ohne Bewertung: ${esc(st.missing.join(', '))}. Der Gesamtschnitt wird anteilig aus den übrigen Kategorien berechnet.</p>` : ''}
      </section>
      <section class="panel">
        <h2>Einträge (${list.filter(isRating).length} Bewertung${list.filter(isRating).length === 1 ? '' : 'en'}${list.some(isNote) ? `, ${list.filter(isNote).length} Notiz${list.filter(isNote).length === 1 ? '' : 'en'}` : ''})</h2>
        ${list.length ? `<ul class="entries">${list.map((e) => `
          <li><span><span class="muted">${fmtDateTime(e.d)}</span><br>${entryHTML(c, e)}</span>
          <button class="icon-btn small" data-act="del-entry" data-id="${e.id}" aria-label="Löschen">✕</button></li>`).join('')}</ul>` : '<p class="muted">Noch keine Einträge.</p>'}
      </section>
    </main>`;
  }

  // ---------------------------------------------------------------- Hilfe
  function viewHelp() {
    const sec = (title, body, open = false) => `<details class="help-sec" ${open ? 'open' : ''}><summary>${title}</summary><div class="help-body">${body}</div></details>`;
    return bar('Hilfe & Anleitung', { back: ui.helpBack || 'courses' }) + `<main class="narrow help">
      <p class="muted">Version ${VERSION} · Tippen Sie auf ein Thema, um es aufzuklappen.</p>
      ${sec('Erste Schritte', `
        <ol>
          <li><strong>Passwort festlegen.</strong> Damit werden alle Daten auf diesem Gerät verschlüsselt. Wenn Sie es vergessen, sind die Daten verloren – es gibt keine Wiederherstellung ohne Passwort.</li>
          <li><strong>Kurs anlegen</strong> (＋ Neuer Kurs): Name, Fach, Schuljahr, Notenskala und Kategorien mit Gewichtung festlegen.</li>
          <li><strong>Schüler eintragen:</strong> eine Zeile pro Name einfügen (z. B. aus einer Tabelle kopiert) oder eine CSV-/Textdatei laden.</li>
          <li>Optional: <strong>Unterrichtstage</strong> ankreuzen (für Kalender und Tageswechsel) und den <strong>Beginn des 2. Halbjahres</strong> eintragen.</li>
          <li><strong>Backup</strong> regelmäßig speichern (⚙︎ Einstellungen).</li>
        </ol>`, true)}
      ${sec('Im Unterricht: Bewerten, Meldungen, Anwesenheit', `
        <p>Oben im Kurs wählen Sie den <strong>Modus</strong>:</p>
        <ul>
          <li><strong>Bewerten:</strong> Kachel antippen öffnet das Bewertungsfenster. Pro Eintrag bewerten Sie nur die Kategorie(n), die gerade passen. Nach dem Speichern kann man die Eingabe kurz rückgängig machen.</li>
          <li><strong>✋ Meldungen:</strong> Kachel antippen = +1, kleines „−“ = −1.</li>
          <li><strong>Anwesenheit:</strong> Antippen wechselt anwesend → fehlt entschuldigt → fehlt unentschuldigt. 📝 öffnet eine Notiz.</li>
        </ul>
        <p><strong>Kacheln:</strong> oranger Punkt = an diesem Tag noch nicht bewertet · grün mit Zahl = bewertet (Anzahl) · gestrichelt = fehlt · 📝 = Notiz vorhanden.</p>
        <p><strong>Bewertungsfenster:</strong> Hier können Sie zusätzlich die Anwesenheit setzen und Meldungen zählen. Beides wird sofort gespeichert; „Speichern“ geht auch ohne Bewertung oder Notiz. Unter dem Zähler steht, wie oft sich der Schüler im Schnitt je Stunde meldet – im Vergleich zum Kursdurchschnitt.</p>
        <p><strong>„nur noch nicht bewertet“</strong> blendet alle aus, die an diesem Tag schon eine Bewertung haben.</p>`)}
      ${sec('Notizen', `
        <p>Eine Notiz kann <strong>mit oder ohne Bewertung</strong> gespeichert werden – auch bei fehlenden Schülern (z. B. „Attest nachgereicht“). Einfach im Bewertungsfenster das Notizfeld ausfüllen und „Speichern“ tippen.</p>
        <p>Notizen ohne Bewertung erscheinen als „📝 Notiz“ in der Schüleransicht und in den Exporten. Sie <strong>zählen nicht</strong> zur Note. Bitte nur sachliche, für die Notengebung nötige Angaben notieren.</p>`)}
      ${sec('Zufallsauswahl „Wer ist dran?“', `
        <p>Gezogen wird nur unter den anwesenden Schülern, nie zweimal hintereinander derselbe. Ist „nur noch nicht bewertet“ aktiv, kommen zuerst die an diesem Tag noch nicht Bewerteten dran. Neben dem Würfel wählen Sie die Art:</p>
        <ul>
          <li><strong>rein zufällig:</strong> alle haben die gleiche Chance.</li>
          <li><strong>wenig Meldungen bevorzugt:</strong> Wer sich im Schnitt seltener meldet, wird wahrscheinlicher gezogen (Gewicht = 1 ÷ (0,5 + Ø Meldungen je Stunde)). Wer sich 0-mal meldet, kommt etwa 3-mal so oft dran wie jemand mit 1 Meldung je Stunde.</li>
          <li><strong>wenig bewertet bevorzugt:</strong> Wer im gewählten Zeitraum weniger Bewertungen hat, wird wahrscheinlicher gezogen. Das hilft, am Ende für alle genug Noten zu haben.</li>
        </ul>
        <p>Es bleibt immer Zufall – auch Schüler mit vielen Meldungen können drankommen. So ist die Auswahl für die Klasse nicht vorhersehbar.</p>`)}
      ${sec('Sitzplan', `
        <p>Umschalten mit <strong>Kacheln / Sitzplan</strong>. Unter „✎ Sitzplan bearbeiten“ legen Sie Reihen und Plätze fest, tippen einen Schüler und dann einen freien Platz an. Zwei Schüler nacheinander antippen tauscht die Plätze. „Übrige alphabetisch verteilen“ füllt freie Plätze auf. „Tafel unten anzeigen“ dreht die Ansicht.</p>`)}
      ${sec('Nachträglich erfassen & Kalender', `
        <p>Mit ‹ und › über dem Kurs springen Sie zum vorherigen/nächsten Unterrichtstag, oder Sie wählen ein Datum. Alles, was Sie dann eingeben, wird für diesen Tag gespeichert (Hinweis „Nachträgliche Erfassung“ über den Kacheln).</p>
        <p>📅 <strong>Kalender</strong> (Startseite): zeigt pro Tag die Kurse. Umrandet = laut Plan Unterricht, gefüllt = an diesem Tag wurde etwas erfasst. Antippen öffnet den Kurs an diesem Tag.</p>`)}
      ${sec('Berechnung und Bewertung', `
        <h3>Notenskalen (pro Kurs einstellbar)</h3>
        <ul>
          <li><strong>Symbole ++ / + / o / − / −−</strong>: werden in Zahlen umgerechnet, standardmäßig 1 / 2 / 3 / 4 / 5. Die Werte sind pro Kurs änderbar.</li>
          <li><strong>Noten 1–6</strong>, wahlweise mit Tendenzen: 1, 1−, 2+, 2, 2−, … 5−, 6+, 6. Ein Plus zählt 0,3 besser, ein Minus 0,3 schlechter (2+ = 1,7 · 2− = 2,3).</li>
          <li><strong>Punkte 0–15</strong> (Oberstufe). Zusätzlich wird eine ungefähre Note angezeigt: Note ≈ (17 − Punkte) ÷ 3, z. B. 11 Punkte ≈ 2,0.</li>
        </ul>
        <h3>Schritt 1: Durchschnitt je Kategorie</h3>
        <p>Alle Bewertungen einer Kategorie werden gleich stark gemittelt (arithmetisches Mittel).</p>
        <h3>Schritt 2: Gewichteter Gesamtwert</h3>
        <p class="formula">Gesamt = Σ (Gewicht × Kategorie-Ø) ÷ Σ Gewichte</p>
        <p>Es zählen nur Kategorien, in denen es schon Bewertungen gibt. Fehlt eine Kategorie noch, werden die übrigen anteilig hochgerechnet (die App weist darauf hin). Gewichte müssen nicht 100 % ergeben – sie werden immer anteilig verrechnet.</p>
        <h3>Beispiel</h3>
        <table class="kv">
          <tr><th>Qualität (60 %)</th><td>Bewertungen 2 und 3 → Ø 2,5</td></tr>
          <tr><th>Quantität (40 %)</th><td>Bewertung 1 → Ø 1,0</td></tr>
          <tr class="total"><th>Gesamt</th><td>(60 × 2,5 + 40 × 1,0) ÷ 100 = <strong>1,9</strong></td></tr>
        </table>
        <p>Gäbe es noch keine Quantitäts-Bewertung, wäre der Gesamtwert 2,5 (nur Qualität).</p>
        <h3>Was nicht in die Note einfließt</h3>
        <ul>
          <li><strong>Meldungen</strong> sind eine reine Zählung. Der Ø je Stunde zählt nur Tage, an denen Meldungen gezählt wurden und der Schüler anwesend war. Er dient als Anhaltspunkt, z. B. für eine Bewertung in der Kategorie „Quantität“.</li>
          <li><strong>Fehlzeiten</strong> und <strong>Notizen</strong> werden nur aufgelistet.</li>
        </ul>
        <h3>Halbjahre</h3>
        <p>Ist ein Beginn des 2. Halbjahres eingetragen, können Übersicht, Schüleransicht und Exporte nach Gesamt, 1. oder 2. Halbjahr gefiltert werden. Maßgeblich ist das Datum des Eintrags.</p>
        <p class="hint">Der berechnete Wert ist eine <strong>Entscheidungshilfe</strong>. Die Note legen Sie pädagogisch fest.</p>`)}
      ${sec('Übersicht & Exporte', `
        <p>📊 <strong>Übersicht</strong>: alle Schüler mit Ø je Kategorie, Gesamtwert, Meldungen und Fehlzeiten. Ein Name öffnet die Schüleransicht mit allen Einträgen.</p>
        <p>Exporte gibt es als <strong>CSV</strong> (für Excel/Numbers) und <strong>PDF</strong> (zum Drucken): Übersicht, alle Einträge und die Auskunft für einen einzelnen Schüler (z. B. für Elterngespräche oder eine Auskunftsanfrage nach DSGVO).</p>
        <p class="hint">Exportierte Dateien sind <strong>nicht verschlüsselt</strong>. Bitte sicher aufbewahren und nicht per privater Mail verschicken.</p>`)}
      ${sec('Backup, Sicherheit & Datenschutz', `
        <ul>
          <li>Alle Daten liegen nur auf diesem Gerät, verschlüsselt mit AES-256. Es gibt keinen Server und keine Übertragung.</li>
          <li>Die App sperrt sich nach der eingestellten Zeit ohne Bedienung automatisch.</li>
          <li><strong>Backup</strong> (⚙︎ Einstellungen) speichert eine verschlüsselte Datei – geschützt mit dem Passwort, das beim Speichern galt. Einspielen ersetzt alle Daten auf dem Gerät (es wird nichts zusammengeführt).</li>
          <li>Auf dem iPad die App über <em>Teilen → Zum Home-Bildschirm</em> installieren und immer über das Symbol starten. Safari-Tab und Home-Bildschirm-App haben <strong>getrennte</strong> Datenspeicher.</li>
        </ul>`)}
      ${sec('Wann gehen Daten verloren?', `
        <p>Die Daten liegen verschlüsselt in der Datenbank des Browsers (IndexedDB) – nicht im „Cache“. Der Browser löscht sie ohne Rückfrage an die App, wenn Website-Daten entfernt werden:</p>
        <table class="kv loss"><tr><th>Nur den <strong>Cache</strong> leeren (z. B. „Bilder und Dateien im Cache“ in Chrome/Edge, „Zwischengespeicherte Webinhalte“ in Firefox)</th><td class="ok">bleiben erhalten – das Programm wird beim nächsten Start mit Internet neu geladen</td></tr><tr><th><strong>Cookies und Websitedaten</strong> löschen (Chrome, Edge, Firefox)</th><td class="bad"><strong>gelöscht</strong></td></tr><tr><th>Website-Daten für <code>thorcoding21.github.io</code> entfernen</th><td class="bad"><strong>gelöscht</strong></td></tr><tr><th>Safari: <strong>Verlauf und Websitedaten löschen</strong></th><td class="bad">im Safari-Tab <strong>gelöscht</strong>; die installierte Home-Bildschirm-App hat einen eigenen Speicher, kann aber je nach iOS-Version ebenfalls betroffen sein – nicht darauf verlassen</td></tr><tr><th><strong>App-Symbol</strong> vom Home-Bildschirm löschen (iPad)</th><td class="bad"><strong>gelöscht</strong></td></tr><tr><th>Privates Surfen / Inkognito-Fenster</th><td class="bad"><strong>gelöscht</strong> beim Schließen des Fensters</td></tr><tr><th>Browser neu installieren oder Gerät zurücksetzen</th><td class="bad"><strong>gelöscht</strong></td></tr><tr><th>Safari-Tab (nicht installiert) 7 Tage nicht benutzt (iOS)</th><td class="bad">kann von iOS <strong>gelöscht</strong> werden</td></tr><tr><th>App-Update von GitHub</th><td class="ok">bleiben erhalten (bei Formatänderung mit automatischer Sicherheitskopie)</td></tr></table>
        <h3>So schützen Sie sich</h3>
        <ol><li><strong>Regelmäßig ein Backup speichern</strong> (⚙︎ Einstellungen → Backup speichern) und die Datei <strong>außerhalb des Geräts</strong> aufbewahren, z. B. auf dem Dienstrechner oder einem USB-Stick. Die App erinnert daran (einstellbar 3–30 Tage).</li><li>Auf dem iPad nur die <strong>installierte App</strong> nutzen, nicht den Safari-Tab.</li><li>Das <strong>App-Symbol nicht löschen</strong> (verschieben ist unbedenklich).</li><li>Vor dem Aufräumen des Browsers im Zweifel <strong>zuerst ein Backup</strong> machen.</li></ol>
        <p><strong>Wiederherstellen:</strong> Anmeldebildschirm → „Weitere Optionen“ → „Aus Backup wiederherstellen“, Datei wählen und das Passwort eingeben, das beim Erstellen des Backups galt.</p>`)}
      ${sec('Updates & Kompatibilität', `
        <p>Gibt es eine neue Version, erscheint beim Start mit Internet „Neue Version verfügbar → Jetzt aktualisieren“. Ihre Daten bleiben dabei erhalten, sie liegen getrennt vom Programm.</p>
        <ul>
          <li>Braucht eine neue Version ein geändertes Datenformat, stellt sie die Daten beim Entsperren automatisch um und legt vorher eine <strong>Sicherheitskopie</strong> des alten Stands an (⚙︎ Einstellungen → Sicherheitskopie vor Update).</li>
          <li>Backups älterer Versionen lassen sich immer in neuere einspielen.</li>
          <li>Eine ältere App-Version öffnet keine Daten einer neueren, sondern zeigt eine Warnung. Dabei wird nichts verändert.</li>
          <li>Empfehlung: vor einem Update ein Backup speichern.</li>
        </ul>`)}
      ${sec('Lizenz & Haftung', `
        <p><strong>Mündliche Noten</strong> ist freie Software unter der <strong>GNU General Public License, Version 3</strong> (oder neuer). Sie dürfen das Programm nutzen, untersuchen, verändern und weitergeben. Veröffentlichte veränderte Fassungen müssen ebenfalls unter der GPL stehen und ihren Quelltext offenlegen.</p>
        <p>Das Programm wird <strong>ohne jede Gewährleistung</strong> bereitgestellt. Für den Einsatz mit Schülerdaten gelten die Vorgaben der eigenen Schule bzw. des Landes (z. B. Genehmigung privater Endgeräte) – bitte vorher klären.</p>
        <p>Die Daten verarbeitet allein die Person, die die App auf ihrem Gerät nutzt. Der Anbieter der Webseite erhält keine Daten.</p>
        <p>Quelltext und vollständiger Lizenztext: <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${REPO_URL.replace('https://', '')}</a> (Datei LICENSE).</p>`)}
      ${sec('Schuljahr abschließen', `
        <p>Kurs bearbeiten (✎) → ganz unten <strong>„Kurs exportieren &amp; löschen“</strong>: Zuerst wird eine CSV-Datei mit allen Daten erstellt, danach wird der Kurs nach Bestätigung endgültig gelöscht.</p>`)}
    </main>`;
  }

  function viewSettings() {
    const s = data().settings;
    const opt = (vals, cur, unit) => vals.map((v) => `<option value="${v}" ${Number(cur) === v ? 'selected' : ''}>${v === 0 ? 'nie' : v + ' ' + unit}</option>`).join('');
    return bar('Einstellungen', { back: 'courses' }) + `<main class="narrow">
      <section class="panel">
        <h2>Sicherheit</h2>
        <label>Automatisch sperren nach<select data-change="lockMin">${opt([1, 2, 5, 10, 15, 30], s.lockMin, 'Minuten')}</select></label>
        <form data-form="changepw">
          <h3>Passwort ändern</h3>
          <label>Aktuelles Passwort<input type="password" name="old" autocomplete="current-password" required></label>
          <label>Neues Passwort (mind. ${MIN_PW} Zeichen)<input type="password" name="pw" autocomplete="new-password" minlength="${MIN_PW}" required></label>
          <label>Neues Passwort wiederholen<input type="password" name="pw2" autocomplete="new-password" minlength="${MIN_PW}" required></label>
          <button type="submit">Passwort ändern</button>
        </form>
      </section>
      <section class="panel">
        <h2>Backup</h2>
        <p>Das Backup ist eine <strong>verschlüsselte</strong> Datei – mit dem aktuellen Passwort geschützt. Bitte regelmäßig sichern, z. B. auf einem USB-Stick oder dem Dienstrechner.</p>
        <p class="muted">Letztes Backup: ${s.lastBackup ? fmtDate(todayStr(new Date(s.lastBackup))) : 'noch keines'}</p>
        <div class="row">
          <button class="primary" data-act="backup-export">⤓ Backup speichern</button>
          <label class="btn secondary">Backup einspielen<input type="file" accept=".json,application/json" data-change="import-file" hidden></label>
        </div>
        <label>Erinnerung an Backup nach<select data-change="backupDays">${opt([0, 3, 7, 14, 30], s.backupDays, 'Tagen')}</select></label>
      </section>
      <section class="panel" id="prevPanel" hidden>
        <h2>Sicherheitskopie vor Update</h2>
        <p id="prevInfo" class="muted"></p>
        <p class="muted">Nur für den Notfall: Falls nach einem Update etwas nicht stimmt, diese Datei speichern und über „Backup einspielen“ zurückholen. Sie ist mit dem Passwort verschlüsselt, das zu diesem Zeitpunkt galt.</p>
        <div class="row">
          <button data-act="prev-export">⤓ Sicherheitskopie speichern</button>
          <button data-act="prev-delete">Sicherheitskopie löschen</button>
        </div>
      </section>
      <section class="panel">
        <h2>Speicher</h2>
        <p id="storageInfo" class="muted">Prüfe …</p>
        ${isIOS ? `<p class="muted">Installiert als Home-Bildschirm-App: <strong>${isStandalone() ? 'ja ✓' : 'nein – bitte installieren!'}</strong></p>` : ''}
      </section>
      <section class="panel danger-zone">
        <h2>Alle Daten löschen</h2>
        <p>Löscht alle Kurse, Bewertungen und das Passwort endgültig von diesem Gerät.</p>
        <button class="danger" data-act="wipe">Alles löschen</button>
      </section>
      <p class="muted center">Version ${VERSION} (Datenformat ${DATA_V}) · Daten verschlüsselt mit AES-256-GCM · keine Übertragung an Server<br>
        Open Source unter der GNU GPL v3 · © 2026 ThorCoding21 · <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">Quelltext auf GitHub</a></p>
    </main>`;
  }
  async function fillStorageInfo() {
    const el = $('#storageInfo');
    if (!el) return;
    let txt = '';
    try {
      const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
      if (persisted === true) txt += 'Dauerhafte Speicherung: aktiv ✓. ';
      else if (persisted === false) txt += 'Dauerhafte Speicherung: vom Browser nicht garantiert – regelmäßige Backups sind wichtig. ';
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        txt += `Belegt: ca. ${Math.max(1, Math.round((e.usage || 0) / 1024))} KB.`;
      }
    } catch { /* ignorieren */ }
    el.textContent = txt || 'Keine Angaben verfügbar.';
    try { prevCopy = await idbGet(PREV); } catch { prevCopy = null; }
    const panel = $('#prevPanel');
    if (panel && prevCopy) {
      panel.hidden = false;
      $('#prevInfo').textContent = `Datenstand vor der Umstellung am ${fmtDateTime(nowStr(new Date(prevCopy.at)))} (Datenformat ${prevCopy.fromV} → ${prevCopy.toV}).`;
    }
  }

  // ---------------------------------------------------------------- Anmelden / Sperren
  async function unlock(newSession) {
    session = newSession;
    lastActivity = Date.now();
    ui.view = 'courses';
    ui.date = null; ui.seatEdit = false; ui.seatSel = null;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* ignorieren */ }
    render();
  }
  function lock() {
    if (!session) return;
    session = null;
    lastEnvelope = null;
    ui.draft = null; ui.highlight = null;
    closeModal();
    render();
  }

  async function restoreFromFile(file, { keepPassword }) {
    let env;
    try { env = JSON.parse(await readFile(file)); } catch { toast('Die Datei ist kein gültiges Backup.', { type: 'err' }); return; }
    if (!env || env.app !== 'muendliche-noten') { toast('Die Datei ist kein Backup dieser App.', { type: 'err' }); return; }
    const pw = await askPassword('Backup entschlüsseln', `Backup vom ${env.saved ? fmtDateTime(nowStr(new Date(env.saved))) : '?'} – bitte das Passwort eingeben, mit dem das Backup erstellt wurde.`);
    if (pw == null) return;
    showBusy('Entschlüssele …');
    let res;
    try { res = await decryptEnvelope(env, pw); } catch (e) {
      hideBusy();
      toast(e.message === 'password' ? 'Falsches Passwort für dieses Backup.'
        : e.message === 'newer' ? 'Dieses Backup stammt von einer neueren App-Version. Bitte zuerst die App aktualisieren.'
        : 'Backup konnte nicht gelesen werden.', { type: 'err', ms: 6000 });
      return;
    }
    hideBusy();
    const n = res.data.courses.length;
    const ok = await confirmDialog({
      title: 'Backup einspielen?',
      text: `Das Backup enthält ${n} Kurs(e). <strong>Alle aktuellen Daten auf diesem Gerät werden ersetzt.</strong>${keepPassword ? ' Das aktuelle Passwort bleibt gültig.' : ' Ab jetzt gilt das Passwort des Backups.'}`,
      ok: 'Ersetzen', danger: true,
    });
    if (!ok) return;
    if (keepPassword && session) {
      session.data = res.data;
      await save();
      ui.view = 'courses';
      render();
    } else {
      await idbSet(VAULT, env);
      lastEnvelope = env;
      await unlock(res);
      if (res.fromV < DATA_V) await save();
    }
    toast('Backup eingespielt.');
  }

  function showBusy(msg) {
    let el = $('#busy');
    if (!el) { el = document.createElement('div'); el.id = 'busy'; document.body.appendChild(el); }
    el.innerHTML = `<div class="busy-box"><span class="spinner"></span>${esc(msg)}</div>`;
  }
  function hideBusy() { const el = $('#busy'); if (el) el.remove(); }

  // ---------------------------------------------------------------- Formulare
  const forms = {
    async setup(f) {
      const pw = f.pw.value; const pw2 = f.pw2.value;
      if (pw.length < MIN_PW) return toast(`Das Passwort muss mindestens ${MIN_PW} Zeichen haben.`, { type: 'err' });
      if (pw !== pw2) return toast('Die Passwörter stimmen nicht überein.', { type: 'err' });
      showBusy('Verschlüsselung wird eingerichtet …');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(pw, salt, ITER);
      session = { key, salt, iter: ITER, data: emptyData() };
      await save();
      hideBusy();
      await unlock(session);
      toast('Eingerichtet. Legen Sie jetzt Ihren ersten Kurs an.');
    },
    async login(f) {
      const btn = f.querySelector('button[type=submit]');
      btn.disabled = true;
      showBusy('Entschlüssele …');
      try {
        const env = await idbGet(VAULT);
        const res = await decryptEnvelope(env, f.pw.value);
        lastEnvelope = env;
        if (res.fromV < DATA_V) {
          // Datenformat wird umgestellt: vorher den alten, verschlüsselten Stand aufbewahren
          await idbSet(PREV, { fromV: res.fromV, toV: DATA_V, app: VERSION, at: new Date().toISOString(), env });
        }
        hideBusy();
        await unlock(res);
        if (res.fromV < DATA_V) { await save(); toast('Daten wurden für die neue Version umgestellt. Eine Sicherheitskopie des alten Stands liegt unter Einstellungen.', { ms: 6000 }); }
      } catch (e) {
        hideBusy();
        btn.disabled = false;
        f.pw.value = '';
        f.pw.focus();
        toast(e.message === 'password' ? 'Falsches Passwort.'
          : e.message === 'newer' ? 'Diese Daten stammen von einer neueren App-Version. Bitte die App aktualisieren (Seite neu laden, mit Internet). Es wurde nichts verändert.'
          : 'Daten konnten nicht gelesen werden.', { type: 'err', ms: e.message === 'newer' ? 9000 : 3500 });
      }
    },
    async changepw(f) {
      if (f.pw.value.length < MIN_PW) return toast(`Das neue Passwort muss mindestens ${MIN_PW} Zeichen haben.`, { type: 'err' });
      if (f.pw.value !== f.pw2.value) return toast('Die neuen Passwörter stimmen nicht überein.', { type: 'err' });
      showBusy('Prüfe …');
      try {
        await saveChain;
        await decryptEnvelope(await idbGet(VAULT), f.old.value);
      } catch { hideBusy(); return toast('Das aktuelle Passwort ist falsch.', { type: 'err' }); }
      const salt = crypto.getRandomValues(new Uint8Array(16));
      session.key = await deriveKey(f.pw.value, salt, ITER);
      session.salt = salt; session.iter = ITER;
      await save();
      hideBusy();
      f.reset();
      toast('Passwort geändert. Bitte ein neues Backup speichern – alte Backups nutzen weiter das alte Passwort.', { ms: 6000 });
    },
    confirm(f) {
      const st = modalState;
      if (st.requireText && f.confirm.value.trim().toUpperCase() !== st.requireText) {
        toast(`Bitte „${st.requireText}“ eingeben.`, { type: 'err' });
        return;
      }
      closeModal(true);
    },
    askpw(f) { closeModal(f.pw.value); },
  };

  // ---------------------------------------------------------------- Aktionen
  function parseNames(text) {
    return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      .filter((l, i) => !(i === 0 && /name/i.test(l) && /[;\t]/.test(l)))
      .map((l) => {
        const parts = l.split(/[;\t]/).map((p) => p.trim().replace(/^"|"$/g, '').trim()).filter(Boolean);
        return parts.length >= 2 ? `${parts[0]}, ${parts[1]}` : (parts[0] || '');
      })
      .filter(Boolean);
  }
  function addDraftNames() {
    const d = ui.draft;
    const names = parseNames(d._names || '');
    const have = new Set(d.students.map((s) => s.name.toLowerCase()));
    let added = 0;
    for (const n of names) {
      if (have.has(n.toLowerCase())) continue;
      d.students.push({ id: uid(), name: n.slice(0, 80) });
      have.add(n.toLowerCase()); added++;
    }
    d._names = '';
    return { added, skipped: names.length - added };
  }

  async function commitDraft() {
    const d = ui.draft;
    if ((d._names || '').trim()) addDraftNames();
    const name = d.name.trim();
    if (!name) return toast('Bitte einen Kursnamen eingeben.', { type: 'err' });
    const cats = d.categories.map((k) => ({ id: k.id, name: String(k.name).trim(), weight: Math.max(0, Number(k.weight) || 0) }));
    if (!cats.length) return toast('Bitte mindestens eine Kategorie anlegen.', { type: 'err' });
    if (cats.some((k) => !k.name)) return toast('Bitte alle Kategorien benennen.', { type: 'err' });
    if (!cats.some((k) => k.weight > 0)) return toast('Mindestens eine Kategorie braucht eine Gewichtung über 0 %.', { type: 'err' });
    if (d.scale === 'symbol' && SYMBOLS.some((s) => !Number.isFinite(Number(d.symbolMap[s])))) return toast('Bitte für jedes Symbol einen Zahlenwert eintragen.', { type: 'err' });
    const students = d.students.map((s) => ({ id: s.id, name: String(s.name).trim() })).filter((s) => s.name);

    let c = course(d.id);
    if (c) {
      const removedS = new Set(c.students.filter((s) => !students.some((x) => x.id === s.id)).map((s) => s.id));
      const removedK = new Set(c.categories.filter((k) => !cats.some((x) => x.id === k.id)).map((k) => k.id));
      const lost = c.entries.filter((e) => removedS.has(e.sid) || removedK.has(e.cat)).length;
      if (lost || removedS.size) {
        const ok = await confirmDialog({
          title: 'Änderungen speichern?',
          text: `${removedS.size ? `${removedS.size} Schüler werden entfernt. ` : ''}${removedK.size ? `${removedK.size} Kategorie(n) werden entfernt. ` : ''}${lost ? `<strong>${lost} Bewertung(en) werden dabei gelöscht.</strong>` : ''}`,
          ok: 'Speichern', danger: lost > 0,
        });
        if (!ok) return;
      }
    } else {
      c = { id: d.id, entries: [], att: {}, hands: {}, seats: {}, rows: 5, cols: 6, layout: 'tiles', frontBottom: false };
      data().courses.push(c);
    }
    Object.assign(c, {
      name, subject: d.subject.trim(), term: d.term.trim(), scale: d.scale, tendency: !!d.tendency,
      symbolMap: Object.fromEntries(SYMBOLS.map((s) => [s, Number(d.symbolMap[s])])),
      categories: cats, h2Start: d.h2Start || '', students, days: [...(d.days || [])].sort(),
    });
    const sids = new Set(students.map((s) => s.id));
    const kids = new Set(cats.map((k) => k.id));
    c.entries = c.entries.filter((e) => sids.has(e.sid) && (isNote(e) || kids.has(e.cat)));
    for (const [day, m] of Object.entries(c.att)) {
      for (const sid of Object.keys(m)) if (!sids.has(sid)) delete m[sid];
      if (!Object.keys(m).length) delete c.att[day];
    }
    for (const [day, m] of Object.entries(c.hands)) {
      for (const sid of Object.keys(m)) if (!sids.has(sid)) delete m[sid];
      if (!Object.keys(m).length) delete c.hands[day];
    }
    for (const sid of Object.keys(c.seats)) if (!sids.has(sid)) delete c.seats[sid];
    await save();
    ui.draft = null;
    ui.courseId = c.id;
    ui.view = 'course';
    render();
    toast('Kurs gespeichert.');
  }

  async function backupExport() {
    // Bewusst ohne vorheriges await: iOS erlaubt das Teilen nur direkt nach dem Antippen.
    const env = lastEnvelope;
    if (!env) return toast('Bitte einen Moment warten und erneut versuchen.', { type: 'err' });
    const ok = await deliverFile(`muendliche-noten-backup-${todayStr()}.json`, JSON.stringify(env), 'application/json');
    if (ok) {
      data().settings.lastBackup = Date.now();
      await save();
      ui.keepScroll = true;
      render();
      if (ui.view === 'settings') fillStorageInfo();
      toast('Backup erstellt (verschlüsselt).');
    }
  }

  function setDate(d) {
    ui.date = d === todayStr() ? null : d;
    ui.highlight = null;
    ui.keepScroll = true;
    render();
  }
  async function setGrid(k, v) {
    const c = course();
    c[k] = Math.min(12, Math.max(1, parseInt(v, 10) || 1));
    for (const [sid, p] of Object.entries(c.seats)) if (p[0] >= c.rows || p[1] >= c.cols) delete c.seats[sid];
    ui.keepScroll = true; render();
    await save();
  }
  async function changeHand(sid, delta) {
    const c = course();
    const day = curDate();
    if ((c.att[day] || {})[sid]) return toast('Als fehlend markiert.');
    const m = c.hands[day] || (c.hands[day] = {});
    const v = Math.max(0, (m[sid] || 0) + delta);
    if (v) m[sid] = v; else delete m[sid];
    if (!Object.keys(m).length) delete c.hands[day];
    await save();
  }

  const PICK_MODES = { random: 'rein zufällig', hands: 'wenig Meldungen bevorzugt', rated: 'wenig bewertet bevorzugt' };
  const pickMode = () => (PICK_MODES[data().settings.pickMode] ? data().settings.pickMode : 'random');
  // Gewichtung: Wer sich selten meldet bzw. selten bewertet wurde, wird wahrscheinlicher gezogen –
  // es bleibt aber Zufall, damit die Auswahl für die Klasse nicht vorhersehbar ist.
  function pickWeights(c, pool, mode) {
    if (mode === 'hands') {
      const ca = courseHandAvg(c) ?? 0;
      return pool.map((s) => { const a = handStats(c, s.id).avg; return 1 / (0.5 + (a == null ? ca : a)); });
    }
    if (mode === 'rated') {
      const counts = pool.map((s) => stats(c, s.id, curPeriod(c)).count);
      const min = Math.min(...counts);
      return counts.map((n) => 1 / (1 + n - min));
    }
    return pool.map(() => 1);
  }
  function pickRandom() {
    const c = course();
    const day = curDate();
    const att = c.att[day] || {};
    const present = c.students.filter((s) => !att[s.id]);
    const ratedToday = new Set(c.entries.filter((e) => isRating(e) && e.d.startsWith(day)).map((e) => e.sid));
    let pool = ui.onlyUnrated ? present.filter((s) => !ratedToday.has(s.id)) : present;
    if (!pool.length) pool = present;
    if (pool.length > 1) pool = pool.filter((s) => s.id !== ui.lastPick);
    if (!pool.length) return;
    const mode = pickMode();
    const w = pickWeights(c, pool, mode);
    const sum = w.reduce((a, b) => a + b, 0);
    let r = (crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * sum;
    let i = 0;
    while (i < pool.length - 1 && r >= w[i]) { r -= w[i]; i++; }
    const s = pool[i];
    let why = '';
    if (mode === 'hands') { const hs = handStats(c, s.id); why = hs.avg == null ? 'noch keine Meldungen gezählt' : `Ø ${nf.format(hs.avg)} Meldungen je Stunde`; }
    if (mode === 'rated') { const n = stats(c, s.id, curPeriod(c)).count; why = `bisher ${n} Bewertung${n === 1 ? '' : 'en'}`; }
    ui.lastPick = s.id; ui.highlight = s.id;
    ui.keepScroll = true;
    render();
    openModal(`
      <div class="pick">
        <p class="muted">Dran ist …</p>
        <p class="pick-name">${esc(s.name)}</p>
        <p class="muted">${esc(PICK_MODES[mode])}${why ? ` · ${why}` : ''}</p>
        <div class="row center">
          <button data-act="random">🎲 Nochmal</button>
          <button class="primary" data-act="pick-rate" data-id="${s.id}">Bewerten</button>
        </div>
      </div>`, { type: 'pick' });
  }

  const actions = {
    'modal-close': () => closeModal(modalState && modalState.type === 'confirm' ? false : null),
    lock,
    help() {
      if (ui.view !== 'help') ui.helpBack = session ? ui.view : 'courses';
      ui.view = 'help'; closeModal(); render(); window.scrollTo(0, 0);
    },
    nav(el) {
      ui.view = el.dataset.view;
      if (ui.view !== 'edit') ui.draft = null;
      ui.highlight = null; ui.seatEdit = false; ui.seatSel = null;
      render();
      if (ui.view === 'settings') fillStorageInfo();
      window.scrollTo(0, 0);
    },
    'open-course'(el) { ui.courseId = el.dataset.id; ui.view = 'course'; ui.date = null; ui.highlight = null; ui.seatEdit = false; ui.seatSel = null; render(); window.scrollTo(0, 0); },
    'cal-open'(el) {
      ui.courseId = el.dataset.id; ui.view = 'course';
      ui.date = el.dataset.date === todayStr() ? null : el.dataset.date;
      ui.highlight = null; ui.seatEdit = false; ui.seatSel = null;
      render(); window.scrollTo(0, 0);
    },
    'cal-nav'(el) {
      const delta = Number(el.dataset.delta);
      if (!delta) { ui.calMonth = null; render(); return; }
      const [y, m] = (ui.calMonth || todayStr().slice(0, 7)).split('-').map(Number);
      const d = new Date(y, m - 1 + delta, 1);
      ui.calMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
      render();
    },
    day(el) {
      const c = course();
      const dir = Number(el.dataset.delta);
      let d = curDate();
      for (let i = 0; i < 14; i++) {
        d = addDays(d, dir);
        if (!c.days || !c.days.length || c.days.includes(parseDate(d).getDay())) break;
      }
      setDate(d);
    },
    'day-today'() { setDate(todayStr()); },
    async layout(el) { const c = course(); c.layout = el.dataset.layout; ui.seatEdit = false; ui.seatSel = null; ui.keepScroll = true; render(); await save(); },
    'seat-edit'() { ui.seatEdit = !ui.seatEdit; ui.seatSel = null; ui.keepScroll = true; render(); },
    async 'seat-stu'(el) {
      const c = course();
      const id = el.dataset.id;
      if (!ui.seatSel) ui.seatSel = id;
      else if (ui.seatSel === id) ui.seatSel = null;
      else {
        const a = c.seats[ui.seatSel];
        const b = c.seats[id];
        if (!a && !b) ui.seatSel = id; // beide ohne Platz: neue Auswahl
        else {
          if (b) c.seats[ui.seatSel] = b; else delete c.seats[ui.seatSel];
          if (a) c.seats[id] = a; else delete c.seats[id];
          ui.seatSel = null;
          await save();
        }
      }
      ui.keepScroll = true; render();
    },
    async 'seat-cell'(el) {
      if (!ui.seatSel) return toast('Bitte zuerst einen Schüler antippen.');
      course().seats[ui.seatSel] = [Number(el.dataset.r), Number(el.dataset.c)];
      ui.seatSel = null;
      ui.keepScroll = true; render();
      await save();
    },
    async 'seat-unplace'() { delete course().seats[ui.seatSel]; ui.seatSel = null; ui.keepScroll = true; render(); await save(); },
    async 'seat-auto'() {
      const c = course();
      const taken = new Set();
      for (const s of sortedStudents(c)) {
        const p = c.seats[s.id];
        const key = p && p[0] + ':' + p[1];
        if (p && p[0] < c.rows && p[1] < c.cols && !taken.has(key)) taken.add(key); else delete c.seats[s.id];
      }
      const free = [];
      for (let r = 0; r < c.rows; r++) for (let k = 0; k < c.cols; k++) if (!taken.has(r + ':' + k)) free.push([r, k]);
      const un = sortedStudents(c).filter((s) => !c.seats[s.id]);
      un.forEach((s, i) => { if (free[i]) c.seats[s.id] = free[i]; });
      if (un.length > free.length) toast(`${un.length - free.length} Schüler haben keinen Platz – bitte Reihen oder Plätze erhöhen.`, { type: 'err' });
      ui.seatSel = null; ui.keepScroll = true; render();
      await save();
    },
    async 'seat-clear'() {
      const ok = await confirmDialog({ title: 'Alle Plätze leeren?', text: 'Alle Schüler werden vom Sitzplan genommen. Bewertungen bleiben erhalten.', ok: 'Leeren' });
      if (!ok) return;
      course().seats = {}; ui.seatSel = null; ui.keepScroll = true; render();
      await save();
    },
    async hand(el) { await changeHand(el.dataset.id, Number(el.dataset.d)); ui.keepScroll = true; render(); },
    async 'hand-modal'(el) { await changeHand(modalState.sid, Number(el.dataset.d)); ui.keepScroll = true; render(); refreshRating(); },
    'open-overview'(el) { ui.courseId = el.dataset.id; ui.view = 'overview'; ui.period = 'all'; render(); window.scrollTo(0, 0); },
    'open-student'(el) { ui.studentId = el.dataset.id; ui.view = 'student'; render(); window.scrollTo(0, 0); },
    'new-course'() { ui.draft = { ...newCourse(), _names: '' }; ui.view = 'edit'; render(); window.scrollTo(0, 0); },
    'edit-course'(el) {
      const c = course(el.dataset.id);
      ui.courseId = c.id;
      const d = clone({ ...c, entries: undefined, att: undefined, hands: undefined, seats: undefined });
      d._names = '';
      ui.draft = d; ui.view = 'edit'; render(); window.scrollTo(0, 0);
    },
    'cat-add'() { ui.draft.categories.push({ id: uid(), name: '', weight: 0 }); ui.keepScroll = true; render(); },
    'cat-del'(el) {
      if (ui.draft.categories.length <= 1) return toast('Mindestens eine Kategorie ist nötig.', { type: 'err' });
      ui.draft.categories = ui.draft.categories.filter((k) => k.id !== el.dataset.id);
      ui.keepScroll = true; render();
    },
    'stu-add'() {
      const r = addDraftNames();
      ui.keepScroll = true; render();
      toast(`${r.added} Name(n) übernommen${r.skipped ? `, ${r.skipped} doppelt übersprungen` : ''}. Zum Übernehmen „Speichern“ tippen.`);
    },
    'stu-del'(el) { ui.draft.students = ui.draft.students.filter((s) => s.id !== el.dataset.id); ui.keepScroll = true; render(); },
    'course-save': commitDraft,
    async 'course-close'() {
      const c = course(ui.draft.id);
      const ok = await confirmDialog({
        title: `Kurs „${c.name}“ abschließen`,
        text: 'Zuerst wird eine CSV-Datei mit allen Daten erstellt. Danach wird der Kurs <strong>endgültig gelöscht</strong>. Das kann nicht rückgängig gemacht werden.',
        ok: 'Exportieren & löschen', danger: true, requireText: 'LÖSCHEN',
      });
      if (!ok) return;
      const rows = [
        ...overviewRows(c, 'all'), [],
        ...(c.h2Start ? [...overviewRows(c, 'h1'), [], ...overviewRows(c, 'h2'), []] : []),
        ['Alle Einträge'], ...entryRows(c), [],
        ['Fehlzeiten'], ...attendanceRows(c), [],
        ['Meldungen'], ...handRows(c),
      ];
      const delivered = await deliverFile(`Abschluss_${safeName(c.name)}_${todayStr()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
      if (!delivered) return toast('Export abgebrochen – der Kurs wurde nicht gelöscht.', { type: 'err' });
      const ok2 = await confirmDialog({ title: 'Export gespeichert?', text: 'Wurde die CSV-Datei erfolgreich gespeichert? Erst dann wird der Kurs gelöscht.', ok: 'Ja, jetzt löschen', danger: true });
      if (!ok2) return;
      data().courses = data().courses.filter((x) => x.id !== c.id);
      await save();
      ui.draft = null; ui.view = 'courses'; render();
      toast('Kurs gelöscht.');
    },
    mode(el) { ui.mode = el.dataset.mode; ui.keepScroll = true; render(); },
    'toggle-unrated'(el) { ui.onlyUnrated = el.checked; ui.keepScroll = true; render(); },
    random() { closeModal(); pickRandom(); },
    'pick-rate'(el) { closeModal(); openRating(el.dataset.id); },
    async tile(el) {
      const sid = el.dataset.id;
      const c = course();
      if (ui.mode === 'att') {
        const today = curDate();
        const m = c.att[today] || (c.att[today] = {});
        const next = { undefined: 'e', e: 'u', u: undefined }[m[sid]];
        if (next) m[sid] = next; else delete m[sid];
        if (!Object.keys(m).length) delete c.att[today];
        ui.keepScroll = true; render();
        await save();
        return;
      }
      if (ui.mode === 'hands') return toast('Als fehlend markiert – Meldungen werden nicht gezählt.');
      ui.highlight = sid;
      openRating(sid);
    },
    'rate-student'() { openRating(ui.studentId); },
    note(el) { ui.highlight = el.dataset.id; openRating(el.dataset.id); },
    async 'att-modal'(el) {
      const c = course();
      const day = curDate();
      const sid = modalState.sid;
      const m = c.att[day] || (c.att[day] = {});
      if (el.dataset.v) m[sid] = el.dataset.v; else delete m[sid];
      if (!Object.keys(m).length) delete c.att[day];
      await save();
      ui.keepScroll = true; render(); refreshRating();
    },
    pick(el) {
      const k = el.dataset.cat;
      modalState.sel[k] = modalState.sel[k] === el.dataset.l ? undefined : el.dataset.l;
      el.parentElement.querySelectorAll('.sv').forEach((b) => b.classList.toggle('on', b === el && modalState.sel[k] !== undefined));
    },
    async 'save-rating'() {
      const c = course();
      const st = modalState;
      const note = ($('#rateNote')?.value || '').trim();
      const opts = scaleOptions(c);
      const absent = (c.att[curDate()] || {})[st.sid];
      const picks = absent ? [] : Object.entries(st.sel).filter(([, l]) => l !== undefined);
      if (!picks.length && !note) {
        // Anwesenheit und Meldungen werden schon beim Antippen gespeichert – hier nur bestätigen und schließen
        const h = (c.hands[curDate()] || {})[st.sid] || 0;
        closeModal();
        ui.highlight = null; ui.keepScroll = true; render();
        return toast(`${studentName(c, st.sid)}: ${absent ? (absent === 'e' ? 'fehlt entschuldigt' : 'fehlt unentschuldigt') : `anwesend · ✋ ${h} Meldung${h === 1 ? '' : 'en'}`} – gespeichert`);
      }
      const d = stamp();
      const created = picks.length
        ? picks.map(([cat, l]) => ({ id: uid(), sid: st.sid, cat, l, v: (opts.find((o) => o.l === l) || {}).v, d, n: note }))
        : [{ id: uid(), sid: st.sid, cat: null, l: '', v: null, d, n: note }];
      c.entries.push(...created);
      await save();
      closeModal();
      ui.highlight = null;
      ui.keepScroll = true;
      render();
      const ids = new Set(created.map((e) => e.id));
      toast(`${studentName(c, st.sid)}: ${picks.length ? created.map((e) => `${catName(c, e.cat)} ${e.l}`).join(', ') : 'Notiz gespeichert'}`, {
        undo: async () => { c.entries = c.entries.filter((e) => !ids.has(e.id)); await save(); ui.keepScroll = true; render(); toast('Rückgängig gemacht.'); },
      });
    },
    async 'del-entry'(el) {
      const c = course();
      const e = c.entries.find((x) => x.id === el.dataset.id);
      if (!e) return;
      const inModal = !!el.closest('#modal');
      if (!inModal) {
        const ok = await confirmDialog({ title: 'Eintrag löschen?', text: `${esc(fmtDateTime(e.d))} · ${entryHTML(c, e)}`, ok: 'Löschen', danger: true });
        if (!ok) return;
      }
      c.entries = c.entries.filter((x) => x.id !== e.id);
      await save();
      ui.keepScroll = true;
      render();
      if (inModal) refreshRating();
      toast('Eintrag gelöscht.', { undo: async () => { c.entries.push(e); await save(); ui.keepScroll = true; render(); refreshRating(); } });
    },
    'export-overview'() {
      const c = course(); const p = curPeriod(c);
      deliverFile(`Uebersicht_${safeName(c.name)}_${periodFile(p)}_${todayStr()}.csv`, toCSV(overviewRows(c, p)), 'text/csv;charset=utf-8');
    },
    'export-overview-pdf'() {
      const c = course(); const p = curPeriod(c);
      deliverFile(`Uebersicht_${safeName(c.name)}_${periodFile(p)}_${todayStr()}.pdf`, overviewPDF(c, p), 'application/pdf');
    },
    'export-entries'() {
      const c = course(); const p = curPeriod(c);
      deliverFile(`Eintraege_${safeName(c.name)}_${periodFile(p)}_${todayStr()}.csv`, toCSV(entriesSections(c, p)), 'text/csv;charset=utf-8');
    },
    'export-entries-pdf'() {
      const c = course(); const p = curPeriod(c);
      deliverFile(`Eintraege_${safeName(c.name)}_${periodFile(p)}_${todayStr()}.pdf`, entriesPDF(c, p), 'application/pdf');
    },
    'export-student'() {
      const c = course(); const p = curPeriod(c);
      const s = c.students.find((x) => x.id === ui.studentId);
      deliverFile(`Auskunft_${safeName(s.name)}_${safeName(c.name)}_${periodFile(p)}.csv`, toCSV(studentCSVRows(c, s, p)), 'text/csv;charset=utf-8');
    },
    'export-student-pdf'() {
      const c = course(); const p = curPeriod(c);
      const s = c.students.find((x) => x.id === ui.studentId);
      deliverFile(`Auskunft_${safeName(s.name)}_${safeName(c.name)}_${periodFile(p)}.pdf`, studentPDF(c, s, p), 'application/pdf');
    },
    'backup-export': backupExport,
    async wipe() {
      const ok = await confirmDialog({ title: 'Alle Daten löschen?', text: 'Alle Kurse, Bewertungen und das Passwort werden <strong>endgültig</strong> von diesem Gerät gelöscht. Nur ein vorhandenes Backup kann sie wiederherstellen.', ok: 'Alles löschen', danger: true, requireText: 'LÖSCHEN' });
      if (!ok) return;
      await saveChain;
      await idbDel(VAULT);
      await idbDel(PREV);
      prevCopy = null;
      session = null;
      render();
      toast('Alle Daten wurden gelöscht.');
    },
    async 'prev-export'() {
      const p = prevCopy; // ohne vorheriges await (iOS-Teilen)
      if (!p) return;
      await deliverFile(`muendliche-noten-vor-update-${p.at.slice(0, 10)}.json`, JSON.stringify(p.env), 'application/json');
    },
    async 'prev-delete'() {
      const ok = await confirmDialog({ title: 'Sicherheitskopie löschen?', text: 'Die Kopie des Datenstands vor dem Update wird gelöscht. Ihre aktuellen Daten bleiben unverändert.', ok: 'Löschen', danger: true });
      if (!ok) return;
      await idbDel(PREV);
      prevCopy = null;
      const panel = $('#prevPanel'); if (panel) panel.hidden = true;
      toast('Sicherheitskopie gelöscht.');
    },
    'update-app'() {
      if (waitingWorker) waitingWorker.postMessage('skipWaiting');
    },
  };

  const changes = {
    period(el) { ui.period = el.value; render(); },
    async pickMode(el) { data().settings.pickMode = el.value; await save(); toast(`Zufallsauswahl: ${PICK_MODES[el.value]}`); },
    date(el) { if (/^\d{4}-\d{2}-\d{2}$/.test(el.value)) setDate(el.value); },
    async rows(el) { await setGrid('rows', el.value); },
    async cols(el) { await setGrid('cols', el.value); },
    async frontBottom(el) { course().frontBottom = el.checked; ui.keepScroll = true; render(); await save(); },
    async lockMin(el) { data().settings.lockMin = Number(el.value); await save(); toast('Gespeichert.'); },
    async backupDays(el) { data().settings.backupDays = Number(el.value); await save(); toast('Gespeichert.'); },
    async 'restore-file'(el) { const f = el.files[0]; el.value = ''; if (f) await restoreFromFile(f, { keepPassword: false }); },
    async 'import-file'(el) { const f = el.files[0]; el.value = ''; if (f) await restoreFromFile(f, { keepPassword: true }); },
    async 'students-file'(el) {
      const f = el.files[0]; el.value = '';
      if (!f) return;
      const text = await readFile(f);
      ui.draft._names = ((ui.draft._names || '') + '\n' + text).trim();
      const r = addDraftNames();
      ui.keepScroll = true; render();
      toast(`${r.added} Name(n) aus der Datei übernommen${r.skipped ? `, ${r.skipped} doppelt übersprungen` : ''}. Zum Übernehmen „Speichern“ tippen.`, { ms: 5000 });
    },
  };

  // ---------------------------------------------------------------- Ereignisse
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.act];
    if (!fn) return;
    if (el.tagName !== 'INPUT') ev.preventDefault();
    Promise.resolve(fn(el, ev)).catch((err) => { console.error(err); hideBusy(); toast('Fehler: ' + err.message, { type: 'err' }); });
  });
  document.addEventListener('submit', (ev) => {
    const f = ev.target.closest('[data-form]');
    if (!f) return;
    ev.preventDefault();
    Promise.resolve(forms[f.dataset.form](f)).catch((err) => { console.error(err); hideBusy(); toast('Fehler: ' + err.message, { type: 'err' }); });
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset.change && changes[el.dataset.change]) {
      Promise.resolve(changes[el.dataset.change](el)).catch((err) => { console.error(err); toast('Fehler: ' + err.message, { type: 'err' }); });
      return;
    }
    if (ui.draft && (el.dataset.bind === 'scale' || el.dataset.bind === 'tendency')) {
      ui.draft[el.dataset.bind] = el.type === 'checkbox' ? el.checked : el.value;
      ui.keepScroll = true; render();
    }
  });
  document.addEventListener('input', (ev) => {
    const el = ev.target;
    const d = ui.draft;
    if (!d) return;
    if (el.dataset.bind) d[el.dataset.bind] = el.type === 'checkbox' ? el.checked : el.value;
    else if (el.dataset.catf) {
      const k = d.categories.find((x) => x.id === el.closest('[data-cat]').dataset.cat);
      if (k) k[el.dataset.catf] = el.dataset.catf === 'weight' ? Number(el.value) : el.value;
      const w = $('#wsum');
      if (w) w.textContent = wsumText(d.categories.reduce((a, x) => a + (Number(x.weight) || 0), 0));
    } else if (el.dataset.sym) d.symbolMap[el.dataset.sym] = el.value;
    else if (el.dataset.day) {
      const w = Number(el.dataset.day);
      d.days = el.checked ? [...new Set([...(d.days || []), w])] : (d.days || []).filter((x) => x !== w);
    } else if (el.dataset.stu) { const s = d.students.find((x) => x.id === el.dataset.stu); if (s) s.name = el.value; }
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && modalState) closeModal(modalState.type === 'confirm' ? false : null); });

  // Automatische Sperre
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((t) => document.addEventListener(t, () => { lastActivity = Date.now(); }, { passive: true }));
  const lockLimit = () => (session ? session.data.settings.lockMin * 60000 : Infinity);
  setInterval(() => { if (session && Date.now() - lastActivity > lockLimit()) lock(); }, 10000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (session && hiddenAt && Date.now() - hiddenAt > lockLimit()) lock();
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted && session && Date.now() - lastActivity > lockLimit()) lock(); });

  // Service Worker (Offline-Betrieb und Updates)
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      const track = (w) => {
        if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorker = w;
            if (session) { ui.keepScroll = true; render(); }
          }
        });
      };
      if (reg.waiting && navigator.serviceWorker.controller) waitingWorker = reg.waiting;
      reg.addEventListener('updatefound', () => track(reg.installing));
    }).catch((e) => console.warn('Service Worker nicht registriert:', e));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
  }

  render();
})();
