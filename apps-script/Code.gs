/**
 * Broke Meter — Google Apps Script web app (bound to the expense sheet).
 *
 *   doGet   READ  : Transactions A–O, Income (all), Splits A–K. Needs API_TOKEN.
 *   doPost  WRITE : Splits only. Existing rows: columns B, E, F, G, I, K. New split rows: appended (add_split).
 *                   Needs WRITE_TOKEN + WRITES_ENABLED="true".
 *   notifyTick    : time-driven (every 15 min) ping to <APP_URL>/api/notify/check. Never touches the sheet.
 *
 * Ownership: Transactions and Income are read-only here. In Splits the script edits B/E/F/G/I/K of existing
 * rows and appends new split rows (owner decision 2026-11-16, Splitwise-style splits). It never inserts,
 * clears or sorts; it only deletes a row it appended itself in the same request when that row failed its
 * read-back (rollback). D/H/J (direction, link, paid by) and A/C of existing rows are never edited.
 *
 * Pure functions (no SpreadsheetApp/PropertiesService) are marked PURE and are unit tested in Node
 * through apps-script/codegs.test.ts, which loads this file with `vm`.
 * Top-level constants use `var` on purpose so the Node `vm` harness can see them.
 */

var TZ = 'Asia/Kolkata';
var COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
var COL_INDEX = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, I: 9, J: 10, K: 11 };
var EDITABLE_COLS = { B: true, E: true, F: true, G: true, I: true, K: true };
var AMOUNT_COLS = { E: true, F: true, G: true };
var LOWER_COLS = { D: true, K: true };
var REQUIRED_EXPECTED = ['B', 'D', 'E', 'F', 'G', 'K'];
var ACTIONS = { set_name: true, merge_names: true, set_paid: true, add_split: true, edit_split: true, remove_from_split: true };
var DESC_MAX = 120;
var NOTE_MAX = 200;
var D_OWED = 'owes me';
var D_IOWE = 'i owe';
var K_REMOVED = 'removed';
var MAX_ROWS_PER_ACTION = 50;
var NAME_MAX = 60;
var CONTROL_CHARS = new RegExp('[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029]');
var LOCK_WAIT_MS = 10000;
var IDEM_TTL_S = 21600; // 6 h
var IDEM_BACKUP_CAP = 60; // P2: finished write keys also kept in Script Properties (the cache can be evicted early)
var IDEM_BACKUP_TTL_MS = 24 * 3600 * 1000;
var MIRROR_TTL_MS = 24 * 3600 * 1000;
var MIRROR_CAP = 200;
var AUDIT_CAP = 50;
var PROP_MAX_CHARS = 8500; // Script Property values are limited to ~9 KB each
var LOWERING_F_WARNING =
  'Instinct may already have mirrored the earlier payment to Income. This changes only the Splits row; fix Income/Transactions by hand if needed.';

/* ============================================================== PURE helpers */

/** PURE. Tolerant amount → integer paise. Strips ₹, INR, Rs, commas, spaces. Blank = 0. Unparseable = NaN. */
function toPaise(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return isFinite(v) ? decimalToPaise_(String(v)) : NaN;
  if (typeof v !== 'string') return NaN;
  var s = v.replace(/₹|INR|Rs\.?|,|\s/gi, '');
  if (s === '') return 0;
  return decimalToPaise_(s);
}

/** PURE. Exact decimal-string → paise, rounding half away from zero (avoids 1.005*100 float errors). */
function decimalToPaise_(s) {
  if (/e/i.test(s)) {
    var n = Number(s);
    return isFinite(n) ? Math.round(n * 100) : NaN;
  }
  var m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === '' && !m[3])) return NaN;
  var frac = (m[3] || '') + '000';
  var p = (m[2] === '' ? 0 : parseInt(m[2], 10)) * 100 + parseInt(frac.slice(0, 2), 10);
  if (parseInt(frac.charAt(2), 10) >= 5) p += 1;
  return p === 0 ? 0 : m[1] === '-' ? -p : p;
}

/** PURE. Paise → rupees as a JS number (written to the sheet). */
function fromPaise(p) {
  return p / 100;
}

/** PURE. */
function normText(v) {
  return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim();
}

/** PURE. */
function normLower(v) {
  return normText(v).toLowerCase();
}

/** PURE. Name key: trim, collapse spaces, lowercase, strip diacritics. */
function nameKey(v) {
  return normLower(v).normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** PURE. D = "i owe" (case-insensitive, trimmed) marks an "i owe" row; anything else is owed-to-me. */
function isIOwe(d) {
  return normLower(d) === 'i owe';
}

/** PURE. Status from settled amount F' and share E (paise). */
function statusFor(fP, eP) {
  if (fP <= 0) return 'pending';
  if (fP >= eP) return 'paid';
  return 'partially paid';
}

/** PURE. W1 name validation. Returns {ok, name, cellValue} or {ok:false, error}. */
function sanitizeName(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'name_not_text' };
  var s = raw.replace(/\s+/g, ' ').trim();
  if (CONTROL_CHARS.test(s)) return { ok: false, error: 'name_control_chars' };
  var len = Array.from(s).length;
  if (len === 0) return { ok: false, error: 'name_blank' };
  if (len > NAME_MAX) return { ok: false, error: 'name_too_long' };
  return { ok: true, name: s, cellValue: /^[=+\-@]/.test(s) ? "'" + s : s };
}

/** PURE. Free text (description / note): collapse spaces, no control chars, 0/1..max chars, formula-escaped. */
function sanitizeText(raw, max, optional, label) {
  if (raw === undefined || raw === null) raw = '';
  if (typeof raw !== 'string') return { ok: false, error: label + '_not_text' };
  var s = raw.replace(/\s+/g, ' ').trim();
  if (CONTROL_CHARS.test(s)) return { ok: false, error: label + '_control_chars' };
  var len = Array.from(s).length;
  if (len === 0 && !optional) return { ok: false, error: label + '_blank' };
  if (len > max) return { ok: false, error: label + '_too_long' };
  return { ok: true, text: s, cellValue: /^[=+\-@]/.test(s) ? "'" + s : s };
}

/** PURE. Each appended row must look like a fresh, unpaid split row. */
function validateAppends(appends) {
  for (var i = 0; i < appends.length; i++) {
    var v = appends[i] && appends[i].values;
    if (!v || v.length !== 11) return 'bad_append';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v[0]))) return 'append_date';
    if (v[3] !== D_OWED && v[3] !== D_IOWE) return 'append_direction';
    var e = toPaise(v[4]);
    if (!(e > 0)) return 'append_share';
    if (toPaise(v[5]) !== 0) return 'append_settled';
    if (toPaise(v[6]) !== e) return 'append_balance';
    if (v[10] !== 'pending') return 'append_status';
  }
  return null;
}

/** PURE. Sum of shares (E, paise) of live rows linked to a Transactions row, with optional overrides {row: eP}. */
function billSharesP(ctx, txnRow, overrides) {
  var t = 0;
  for (var rk in ctx.rows) {
    var v = ctx.rows[rk].v;
    if (isBlankRow(v) || String(v[7]) !== String(txnRow) || normLower(v[10]) === K_REMOVED) continue;
    t += overrides && Object.prototype.hasOwnProperty.call(overrides, rk) ? overrides[rk] : toPaise(v[4]);
  }
  return t;
}

/** PURE. Value to put back into a cell when restoring: text that looks like a formula is escaped. */
function restoreValue(v) {
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
}

/** PURE. Normalised comparison of one Splits cell (used for `expected` checks and read-back). */
function sameCell(col, a, b) {
  if (AMOUNT_COLS[col]) {
    var pa = toPaise(a), pb = toPaise(b);
    if (isNaN(pa) || isNaN(pb)) return normText(a) === normText(b);
    return pa === pb;
  }
  if (LOWER_COLS[col]) return normLower(a) === normLower(b);
  return normText(a) === normText(b);
}

/** PURE. Is a row entirely blank? */
function isBlankRow(v) {
  for (var i = 0; i < v.length; i++) if (normText(v[i]) !== '') return false;
  return true;
}

/** PURE. Row values → {A..K} object. */
function rowObject(v) {
  var o = {};
  for (var i = 0; i < COLS.length; i++) o[COLS[i]] = v[i] === undefined ? '' : v[i];
  return o;
}

/** PURE. Constant-time string compare. */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) return false;
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i % a.length) || 0) ^ (b.charCodeAt(i % b.length) || 0);
  }
  return diff === 0;
}

/**
 * PURE. W3 — the ownership gate. Every planned cell must be Splits!B/F/G/K on an existing data row.
 * existingRows: object {rowNumber: true}. Returns null if allowed, else an error string.
 */
function validatePlanCells(cells, existingRows) {
  if (!cells || !cells.length) return 'empty_plan';
  for (var i = 0; i < cells.length; i++) {
    var c = cells[i];
    if (!c || c.sheet !== 'Splits') return 'forbidden_sheet';
    if (!EDITABLE_COLS[c.col]) return 'forbidden_column';
    if (typeof c.row !== 'number' || c.row % 1 !== 0 || c.row < 2) return 'forbidden_row';
    if (!existingRows[c.row]) return 'forbidden_row';
  }
  return null;
}

/**
 * PURE. Check the client's `expected` snapshot against the current row (W4).
 * Returns the list of mismatching columns ([] = identical).
 */
function expectedMismatches(expected, currentValues) {
  var cur = rowObject(currentValues);
  var bad = [];
  for (var i = 0; i < COLS.length; i++) {
    var col = COLS[i];
    if (Object.prototype.hasOwnProperty.call(expected, col) && !sameCell(col, expected[col], cur[col])) bad.push(col);
  }
  return bad;
}

function fail_(code, error, extra) {
  var r = { ok: false, code: code, error: error };
  if (extra) for (var k in extra) r[k] = extra[k];
  return r;
}

/**
 * PURE. The write planner. Turns a request into a cell-level plan, or rejects it.
 *   req: {action, payload, expected:[{row, A?..K?}]}   (B,D,E,F,G,K required in each expected entry)
 *   ctx: {rows: {rowNumber: {v:[11 values as read], f:{B,F,G,K booleans: is formula}}}}
 * Returns {ok:true, plan} or {ok:false, code, error, ...}. Codes: 400 bad request, 409 conflict, 422 rule.
 * plan: {action, cells:[{sheet,row,col,before,after,write}], verify:[{row,col,expectPaise}], warnings, rows:[{row,direction,mirror}]}
 */
function planAction(req, ctx) {
  if (!req || typeof req !== 'object') return fail_(400, 'bad_request');
  if (!ACTIONS[req.action]) return fail_(400, 'unknown_action');
  var exp = req.action === 'add_split' ? [] : req.expected;
  if (!Array.isArray(exp) || (exp.length === 0 && req.action !== 'add_split')) return fail_(400, 'expected_missing');
  if (exp.length > MAX_ROWS_PER_ACTION) return fail_(422, 'too_many_rows');
  if (req.action === 'set_paid' && exp.length !== 1) return fail_(400, 'set_paid_one_row');
  var payload = req.payload || {};

  // Identity / staleness checks for every row (W4).
  var seen = {}, conflicts = [];
  for (var i = 0; i < exp.length; i++) {
    var e = exp[i];
    if (!e || typeof e.row !== 'number' || e.row % 1 !== 0 || e.row < 2) return fail_(400, 'bad_row');
    if (seen[e.row]) return fail_(400, 'duplicate_row');
    seen[e.row] = true;
    for (var r = 0; r < REQUIRED_EXPECTED.length; r++) {
      if (!Object.prototype.hasOwnProperty.call(e, REQUIRED_EXPECTED[r])) return fail_(400, 'expected_incomplete');
    }
    var cur = ctx.rows[e.row];
    if (!cur || isBlankRow(cur.v)) {
      conflicts.push({ row: e.row, missing: true });
      continue;
    }
    var bad = expectedMismatches(e, cur.v);
    if (bad.length) conflicts.push({ row: e.row, columns: bad, v: cur.v });
  }
  if (conflicts.length) return fail_(409, 'conflict', { conflicts: conflicts });

  var cells = [], verify = [], warnings = [], rowsInfo = [], appends = [];

  if (req.action === 'set_name' || req.action === 'merge_names') {
    var n = sanitizeName(payload.name);
    if (!n.ok) return fail_(422, n.error);
    for (var j = 0; j < exp.length; j++) {
      var row = exp[j].row, c = ctx.rows[row];
      if (c.f && c.f.B) return fail_(422, 'formula_cell', { row: row, col: 'B' });
      if (req.action === 'merge_names' && normText(c.v[1]) === '') return fail_(422, 'merge_needs_named_rows', { row: row });
      rowsInfo.push({ row: row, direction: isIOwe(c.v[3]) ? 'i_owe' : 'owed_to_me', mirror: false });
      if (normText(c.v[1]) === n.name) continue; // already exactly this name
      cells.push({ sheet: 'Splits', row: row, col: 'B', before: c.v[1], after: n.name, write: n.cellValue });
    }
    if (!cells.length) return fail_(422, 'no_change');
  } else if (req.action === 'add_split') {
    var bad1 = planAddSplit_(payload, ctx, appends, rowsInfo);
    if (bad1) return bad1;
  } else if (req.action === 'edit_split') {
    var bad2 = planEditSplit_(payload, exp, ctx, cells, verify, rowsInfo);
    if (bad2) return bad2;
  } else if (req.action === 'remove_from_split') {
    var bad3 = planRemove_(exp, ctx, cells, verify, rowsInfo);
    if (bad3) return bad3;
  } else {
    // set_paid (W2): absolute settled amount F'.
    var row2 = exp[0].row, cr = ctx.rows[row2], v = cr.v;
    if (typeof payload.paid !== 'number' && typeof payload.paid !== 'string') return fail_(400, 'paid_missing');
    if (typeof payload.paid === 'string' && normText(payload.paid) === '') return fail_(400, 'paid_missing');
    var fNew = toPaise(payload.paid);
    if (isNaN(fNew)) return fail_(400, 'paid_not_a_number');
    var eP = toPaise(v[4]), fOld = toPaise(v[5]);
    if (isNaN(eP) || eP <= 0) return fail_(422, 'row_share_invalid');
    if (isNaN(fOld)) return fail_(422, 'row_settled_invalid');
    if (fNew < 0) return fail_(422, 'paid_negative');
    if (fNew > eP) return fail_(422, 'paid_exceeds_share');
    if (fNew === fOld) return fail_(422, 'no_change');
    if (cr.f && cr.f.F) return fail_(422, 'formula_cell', { row: row2, col: 'F' });
    if (cr.f && cr.f.K) return fail_(422, 'formula_cell', { row: row2, col: 'K' });
    var iOwe = isIOwe(v[3]);
    var gNew = eP - fNew, kNew = statusFor(fNew, eP);
    cells.push({ sheet: 'Splits', row: row2, col: 'F', before: v[5], after: fromPaise(fNew), write: fromPaise(fNew) });
    if (cr.f && cr.f.G) {
      verify.push({ row: row2, col: 'G', expectPaise: gNew });
    } else if (toPaise(v[6]) !== gNew || normText(v[6]) === '') {
      cells.push({ sheet: 'Splits', row: row2, col: 'G', before: v[6], after: fromPaise(gNew), write: fromPaise(gNew) });
    }
    if (normLower(v[10]) !== kNew) {
      cells.push({ sheet: 'Splits', row: row2, col: 'K', before: v[10], after: kNew, write: kNew });
    }
    if (fNew < fOld) warnings.push({ code: 'lowering_f', message: LOWERING_F_WARNING });
    rowsInfo.push({ row: row2, direction: iOwe ? 'i_owe' : 'owed_to_me', mirror: !iOwe, F: fromPaise(fNew) });
  }

  var existing = {};
  for (var rk in ctx.rows) if (!isBlankRow(ctx.rows[rk].v)) existing[rk] = true;
  if (cells.length || !appends.length) {
    var gate = validatePlanCells(cells, existing);
    if (gate) return fail_(422, gate);
  }
  var gate2 = validateAppends(appends);
  if (gate2) return fail_(422, gate2);

  return { ok: true, plan: { action: req.action, cells: cells, verify: verify, warnings: warnings, rows: rowsInfo, appends: appends } };
}

/**
 * PURE. add_split: new rows, one per person (owed to me) or one row for my share (i owe).
 * payload {date:'YYYY-MM-DD', description, direction:'owed_to_me'|'i_owe', paidBy, txnRow?, people:[{name, share, note?}]}
 */
function planAddSplit_(p, ctx, appends, rowsInfo) {
  if (!p || typeof p !== 'object') return fail_(400, 'bad_request');
  if (typeof p.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return fail_(400, 'bad_date');
  if (p.direction !== 'owed_to_me' && p.direction !== 'i_owe') return fail_(400, 'bad_direction');
  var desc = sanitizeText(p.description, DESC_MAX, false, 'description');
  if (!desc.ok) return fail_(422, desc.error);
  var payer = sanitizeName(p.paidBy);
  if (!payer.ok) return fail_(422, 'paid_by_' + payer.error);
  var people = p.people;
  if (!Array.isArray(people) || people.length === 0) return fail_(400, 'people_missing');
  if (people.length > MAX_ROWS_PER_ACTION) return fail_(422, 'too_many_rows');
  if (p.direction === 'i_owe' && people.length !== 1) return fail_(422, 'i_owe_one_row');
  var txnRow = '';
  if (p.txnRow !== undefined && p.txnRow !== null && p.txnRow !== '') {
    if (typeof p.txnRow !== 'number' || p.txnRow % 1 !== 0 || p.txnRow < 2) return fail_(400, 'bad_txn_row');
    if (!ctx.txns || !Object.prototype.hasOwnProperty.call(ctx.txns, p.txnRow)) return fail_(422, 'txn_missing');
    txnRow = p.txnRow;
  }
  var addP = 0;
  for (var i = 0; i < people.length; i++) {
    var x = people[i] || {};
    var n = sanitizeName(x.name);
    if (!n.ok) return fail_(422, n.error, { person: i });
    var sP = typeof x.share === 'number' || typeof x.share === 'string' ? toPaise(x.share) : NaN;
    if (isNaN(sP) || sP <= 0) return fail_(422, 'share_invalid', { person: i });
    var note = sanitizeText(x.note, NOTE_MAX, true, 'note');
    if (!note.ok) return fail_(422, note.error, { person: i });
    addP += sP;
    var d = p.direction === 'i_owe' ? D_IOWE : D_OWED;
    appends.push({
      values: [p.date, n.name, desc.text, d, fromPaise(sP), 0, fromPaise(sP), txnRow, note.text, payer.name, 'pending'],
      write: [p.date, n.cellValue, desc.cellValue, d, fromPaise(sP), 0, fromPaise(sP), txnRow, note.cellValue, payer.cellValue, 'pending'],
    });
    rowsInfo.push({ row: null, direction: p.direction === 'i_owe' ? 'i_owe' : 'owed_to_me', mirror: false });
  }
  if (txnRow !== '' && billSharesP(ctx, txnRow) + addP > ctx.txns[txnRow]) return fail_(422, 'shares_exceed_bill');
  return null;
}

/** PURE. edit_split: payload {changes:[{row, share?, note?}]} — exactly one change per expected row. */
function planEditSplit_(p, exp, ctx, cells, verify, rowsInfo) {
  var changes = p && Array.isArray(p.changes) ? p.changes : null;
  if (!changes || changes.length !== exp.length) return fail_(400, 'changes_missing');
  var byRow = {}, overrides = {}, links = {};
  for (var i = 0; i < changes.length; i++) if (changes[i]) byRow[changes[i].row] = changes[i];
  for (var j = 0; j < exp.length; j++) {
    var row = exp[j].row, c = ctx.rows[row], v = c.v, ch = byRow[row];
    if (!ch) return fail_(400, 'changes_missing');
    if (normLower(v[10]) === K_REMOVED) return fail_(422, 'row_removed', { row: row });
    var eOld = toPaise(v[4]), f = toPaise(v[5]);
    if (isNaN(eOld) || isNaN(f)) return fail_(422, 'row_share_invalid', { row: row });
    var eNew = ch.share === undefined ? eOld : toPaise(ch.share);
    if (isNaN(eNew) || eNew <= 0) return fail_(422, 'share_invalid', { row: row });
    if (eNew < f) return fail_(422, 'share_below_paid', { row: row });
    if (eNew !== eOld) {
      if (c.f && c.f.E) return fail_(422, 'formula_cell', { row: row, col: 'E' });
      cells.push({ sheet: 'Splits', row: row, col: 'E', before: v[4], after: fromPaise(eNew), write: fromPaise(eNew) });
      var g = eNew - f;
      if (c.f && c.f.G) verify.push({ row: row, col: 'G', expectPaise: g });
      else if (toPaise(v[6]) !== g) cells.push({ sheet: 'Splits', row: row, col: 'G', before: v[6], after: fromPaise(g), write: fromPaise(g) });
      var k = statusFor(f, eNew);
      if (normLower(v[10]) !== k) {
        if (c.f && c.f.K) return fail_(422, 'formula_cell', { row: row, col: 'K' });
        cells.push({ sheet: 'Splits', row: row, col: 'K', before: v[10], after: k, write: k });
      }
      overrides[row] = eNew;
      if (normText(v[7]) !== '') links[normText(v[7])] = true;
    }
    if (ch.note !== undefined) {
      var note = sanitizeText(ch.note, NOTE_MAX, true, 'note');
      if (!note.ok) return fail_(422, note.error, { row: row });
      if (normText(v[8]) !== note.text) {
        if (c.f && c.f.I) return fail_(422, 'formula_cell', { row: row, col: 'I' });
        cells.push({ sheet: 'Splits', row: row, col: 'I', before: v[8], after: note.text, write: note.cellValue });
      }
    }
    rowsInfo.push({ row: row, direction: isIOwe(v[3]) ? 'i_owe' : 'owed_to_me', mirror: false });
  }
  for (var t in links) {
    if (ctx.txns && Object.prototype.hasOwnProperty.call(ctx.txns, t) && billSharesP(ctx, t, overrides) > ctx.txns[t]) return fail_(422, 'shares_exceed_bill');
  }
  if (!cells.length && !verify.length) return fail_(422, 'no_change');
  return null;
}

/** PURE. remove_from_split: only unpaid rows; E,G → 0, K → "removed", note keeps the old share. Row stays. */
function planRemove_(exp, ctx, cells, verify, rowsInfo) {
  for (var j = 0; j < exp.length; j++) {
    var row = exp[j].row, c = ctx.rows[row], v = c.v;
    if (normLower(v[10]) === K_REMOVED) return fail_(422, 'no_change', { row: row });
    if (toPaise(v[5]) !== 0) return fail_(422, 'has_payments', { row: row });
    if (c.f && (c.f.E || c.f.K || c.f.I)) return fail_(422, 'formula_cell', { row: row });
    var old = normText(v[8]);
    var note = sanitizeText(('removed from split (share was ' + normText(v[4]) + ')' + (old ? ' · ' + old : '')).slice(0, NOTE_MAX), NOTE_MAX, true, 'note');
    cells.push({ sheet: 'Splits', row: row, col: 'E', before: v[4], after: 0, write: 0 });
    if (c.f && c.f.G) verify.push({ row: row, col: 'G', expectPaise: 0 });
    else cells.push({ sheet: 'Splits', row: row, col: 'G', before: v[6], after: 0, write: 0 });
    cells.push({ sheet: 'Splits', row: row, col: 'K', before: v[10], after: K_REMOVED, write: K_REMOVED });
    cells.push({ sheet: 'Splits', row: row, col: 'I', before: v[8], after: note.text, write: note.cellValue });
    rowsInfo.push({ row: row, direction: isIOwe(v[3]) ? 'i_owe' : 'owed_to_me', mirror: false });
  }
  return null;
}

/** PURE. Read-back comparison (W9). actual(row, col) returns the cell's current value. Returns mismatches. */
function readBackMismatches(plan, actual) {
  var bad = [];
  plan.cells.forEach(function (c) {
    var got = actual(c.row, c.col);
    if (!sameCell(c.col, got, c.after)) bad.push({ row: c.row, col: c.col, want: c.after, got: got });
  });
  plan.verify.forEach(function (x) {
    var g = toPaise(actual(x.row, x.col));
    if (isNaN(g) || Math.abs(g - x.expectPaise) > 1) bad.push({ row: x.row, col: x.col, want: fromPaise(x.expectPaise), got: actual(x.row, x.col) });
  });
  return bad;
}

/** PURE. Add an entry to a list, drop entries older than ttl, cap length, and keep JSON under maxChars. */
function pushCapped(list, entry, opts) {
  var now = opts.now;
  var out = (Array.isArray(list) ? list : []).filter(function (x) {
    return !opts.ttlMs || (x && typeof x.at === 'number' && now - x.at < opts.ttlMs);
  });
  if (entry) out.push(entry);
  while (out.length > opts.cap) out.shift();
  while (out.length && JSON.stringify(out).length > opts.maxChars) out.shift();
  return out;
}

/** PURE. Public view of a plan (drops the internal `write` field). */
function publicPlan(plan) {
  return {
    action: plan.action,
    cells: plan.cells.map(function (c) {
      return { row: c.row, col: c.col, before: cellOut(c.before), after: c.after };
    }),
    verify: plan.verify.map(function (x) {
      return { row: x.row, col: x.col, expect: fromPaise(x.expectPaise) };
    }),
    warnings: plan.warnings,
    rows: plan.rows,
    appends: (plan.appends || []).map(function (a) { return { values: a.values }; }),
  };
}

/** Cell → JSON-safe value: Dates become YYYY-MM-DD in IST, strings trimmed. (Uses Utilities only for Dates.) */
function cellOut(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  }
  if (typeof v === 'string') return v.trim();
  return v;
}

/* ============================================================== Web app: READ */

function doGet(e) {
  return json_(handleGet_(e));
}

function handleGet_(e) {
  var props = PropertiesService.getScriptProperties();
  var token = e && e.parameter ? e.parameter.token : '';
  if (!safeEqual(String(token || ''), props.getProperty('API_TOKEN') || '')) return { error: 'unauthorized' };
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var out = {
      ok: true,
      fetchedAt: new Date().toISOString(),
      writesEnabled: props.getProperty('WRITES_ENABLED') === 'true',
      transactions: [],
      income: { header: [], rows: [] },
      splits: [],
      pendingMirror: [],
    };

    var tx = ss.getSheetByName('Transactions');
    if (tx) out.transactions = readBlock_(tx, 15, false);
    else out.transactionsMissing = true;

    var inc = ss.getSheetByName('Income');
    if (inc) {
      var all = inc.getDataRange().getValues();
      if (all.length) out.income.header = all[0].map(cellOut);
      for (var i = 1; i < all.length; i++) {
        if (!isBlankRow(all[i])) out.income.rows.push({ row: i + 1, v: all[i].map(cellOut) });
      }
    } else out.incomeMissing = true;

    var sp = ss.getSheetByName('Splits');
    if (sp) out.splits = readBlock_(sp, 11, true);
    else out.splitsMissing = true;

    // Balances (optional tab kept by Instinct): Account | Type | Balance | As of | Source | Last 4. Read-only.
    var bal = ss.getSheetByName('Balances');
    if (bal) {
      var b = bal.getDataRange().getValues();
      out.balances = { header: b.length ? b[0].map(cellOut) : [], rows: [] };
      for (var j = 1; j < b.length && j <= 60; j++) {
        if (!isBlankRow(b[j])) out.balances.rows.push({ row: j + 1, v: b[j].map(cellOut) });
      }
    }

    // Activity (Splitwise-style history): the app's own write log, newest first.
    out.activity = readJsonProp_(props, 'AUDIT').slice().reverse();
    out.pendingMirror = pushCapped(readJsonProp_(props, 'PENDING_MIRROR'), null, {
      now: Date.now(), ttlMs: MIRROR_TTL_MS, cap: MIRROR_CAP, maxChars: Infinity,
    }).map(function (m) {
      return { row: m.row, at: new Date(m.at).toISOString(), F: m.F };
    });
    return out;
  } catch (err) {
    console.error('doGet failed: ' + (err && err.message));
    return { ok: false, error: 'read_failed' };
  }
}

/** Reads rows 2..last of the first `width` columns, skipping blank rows. Splits also gets formula flags. */
function readBlock_(sheet, width, withFormulas) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var range = sheet.getRange(2, 1, last - 1, width);
  var values = range.getValues();
  var formulas = withFormulas ? range.getFormulas() : null;
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    if (isBlankRow(values[i])) continue;
    var r = { row: i + 2, v: values[i].map(cellOut) };
    if (withFormulas) {
      r.f = { B: !!formulas[i][1], E: !!formulas[i][4], F: !!formulas[i][5], G: !!formulas[i][6], I: !!formulas[i][8], K: !!formulas[i][10] };
    }
    rows.push(r);
  }
  return rows;
}

/* ============================================================== Web app: WRITE */

function doPost(e) {
  return json_(handlePost_(e));
}

function handlePost_(e) {
  var body;
  try {
    body = JSON.parse(e && e.postData ? e.postData.contents : '');
  } catch (err) {
    return fail_(400, 'bad_json');
  }
  if (!body || typeof body !== 'object') return fail_(400, 'bad_json');

  var props = PropertiesService.getScriptProperties();
  // W12: writes use WRITE_TOKEN only.
  if (!safeEqual(String(body.token || ''), props.getProperty('WRITE_TOKEN') || '')) return fail_(401, 'unauthorized');
  // W0: off unless explicitly enabled.
  if (props.getProperty('WRITES_ENABLED') !== 'true') return fail_(403, 'writes_disabled', { message: 'Writes are off' });

  var dryRun = body.dryRun !== false; // anything but an explicit false is a preview
  var key = body.idempotencyKey;
  if (!dryRun && (typeof key !== 'string' || !/^[A-Za-z0-9-]{8,100}$/.test(key))) return fail_(400, 'idempotency_key_missing');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return fail_(503, 'busy', { message: 'The sheet is busy, try again in a moment.' });
  try {
    var cache = CacheService.getScriptCache();
    if (!dryRun) {
      var cached = cache.get('idem:' + key); // W6
      if (cached) {
        var replay = JSON.parse(cached);
        replay.replayed = true;
        return replay;
      }
      // Backup (audit P2): CacheService may drop entries before 6 h. A key recorded here was already
      // applied, so never apply it twice; the app refreshes to show the saved result.
      var done = readJsonProp_(props, 'IDEM_DONE');
      for (var i = 0; i < done.length; i++) {
        if (done[i] && done[i].k === key) return fail_(409, 'already_applied', { message: 'That change was already saved. Refresh to see it.' });
      }
      if (props.getProperty('WRITES_ENABLED') !== 'true') return fail_(403, 'writes_disabled', { message: 'Writes are off' });
    }

    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Splits');
    if (!sheet) return fail_(422, 'splits_missing');

    var ctx = loadSplitsContext_(sheet);
    ctx.txns = loadTxnAmounts_(SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Transactions'));
    var res = planAction(body, ctx);
    if (!res.ok) {
      if (res.code === 409) res.message = 'This row changed. Refresh and review again.';
      if (!dryRun) audit_(props, { action: body.action, key: key, rows: rowsOf_(body), result: res.error });
      return res;
    }
    if (dryRun) return { ok: true, dryRun: true, plan: publicPlan(res.plan) };

    var applied = applyPlan_(sheet, res.plan, props);
    audit_(props, {
      action: body.action, key: key, rows: rowsOf_(body),
      changes: res.plan.cells.map(function (c) { return [c.row, c.col, cellOut(c.before), c.after]; }),
      added: (res.plan.appends || []).map(function (a) { return [a.values[1], a.values[2], a.values[4]]; }),
      result: applied.ok ? 'applied' : applied.error,
    });
    if (!applied.ok) return applied;

    // W5: only owed-to-me F changes are tracked for Instinct's mirror.
    var now = Date.now();
    var mirrorRows = res.plan.rows.filter(function (r) { return r.mirror; });
    if (mirrorRows.length) {
      var list = readJsonProp_(props, 'PENDING_MIRROR');
      mirrorRows.forEach(function (r) {
        list = pushCapped(list, { row: r.row, at: now, F: r.F }, { now: now, ttlMs: MIRROR_TTL_MS, cap: MIRROR_CAP, maxChars: PROP_MAX_CHARS });
      });
      props.setProperty('PENDING_MIRROR', JSON.stringify(list));
    }

    var result = { ok: true, applied: true, plan: publicPlan(res.plan), rows: applied.rows };
    try {
      props.setProperty('IDEM_DONE', JSON.stringify(pushCapped(readJsonProp_(props, 'IDEM_DONE'), { k: key, at: now }, { now: now, ttlMs: IDEM_BACKUP_TTL_MS, cap: IDEM_BACKUP_CAP, maxChars: PROP_MAX_CHARS })));
    } catch (err) {
      console.warn('idempotency backup write failed');
    }
    try {
      cache.put('idem:' + key, JSON.stringify(result), IDEM_TTL_S);
    } catch (err) {
      console.warn('idempotency cache put failed');
    }
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** Snapshot of all Splits data rows with formula flags (read inside the lock). */
function loadSplitsContext_(sheet) {
  var rows = {};
  var last = sheet.getLastRow();
  if (last >= 2) {
    var range = sheet.getRange(2, 1, last - 1, 11);
    var values = range.getValues(), formulas = range.getFormulas();
    for (var i = 0; i < values.length; i++) {
      rows[i + 2] = {
        v: values[i].map(cellOut),
        f: { B: !!formulas[i][1], E: !!formulas[i][4], F: !!formulas[i][5], G: !!formulas[i][6], I: !!formulas[i][8], K: !!formulas[i][10] },
      };
    }
  }
  return { rows: rows };
}

/** Transactions row → amount (paise), read-only; used to stop splits adding up to more than the bill. */
function loadTxnAmounts_(tx) {
  var out = {};
  if (!tx) return out;
  var last = tx.getLastRow();
  if (last < 2) return out;
  var vals = tx.getRange(2, 2, last - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    var p = toPaise(vals[i][0]);
    if (!isNaN(p) && p > 0) out[i + 2] = p;
  }
  return out;
}

/** W8 + W9 + W11: surgical write, read-back, rollback on any problem, self-disable on failure. */
function applyPlan_(sheet, plan, props) {
  var existing = {};
  plan.cells.forEach(function (c) { existing[c.row] = true; });
  var appends = plan.appends || [];
  if (plan.cells.length || !appends.length) {
    var gate = validatePlanCells(plan.cells, existing); // defence in depth (W3)
    if (gate) return fail_(422, gate);
  }
  var gate2 = validateAppends(appends);
  if (gate2) return fail_(422, gate2);

  // W8: never overwrite a formula cell; capture raw previous values for rollback.
  var previous = [];
  for (var i = 0; i < plan.cells.length; i++) {
    var c = plan.cells[i], rg = sheet.getRange(c.row, COL_INDEX[c.col]);
    if (rg.getFormula()) return fail_(422, 'formula_cell', { row: c.row, col: c.col });
    previous.push({ c: c, value: rg.getValue() });
  }

  var touched = [], appended = [];
  var rowMismatch = function (r, values) {
    var got = sheet.getRange(r, 1, 1, 11).getValues()[0].map(cellOut);
    for (var i = 0; i < 11; i++) if (!sameCell(COLS[i], got[i], values[i])) return { col: COLS[i], got: got[i], want: values[i] };
    return null;
  };
  var isOurAppend = function (r, values) {
    var got = sheet.getRange(r, 1, 1, 11).getValues()[0].map(cellOut);
    var idCols = [0, 1, 2, 3, 9];
    for (var i = 0; i < idCols.length; i++) if (!sameCell(COLS[idCols[i]], got[idCols[i]], values[idCols[i]])) return false;
    return true;
  };
  try {
    previous.forEach(function (p) {
      touched.push(p);
      sheet.getRange(p.c.row, COL_INDEX[p.c.col]).setValue(p.c.write);
    });
    appends.forEach(function (a) {
      sheet.appendRow(a.write);
      appended.push({ row: sheet.getLastRow(), a: a });
    });
    SpreadsheetApp.flush();
    var bad = readBackMismatches(plan, function (row, col) {
      return sheet.getRange(row, COL_INDEX[col]).getValue();
    });
    appended.forEach(function (x) {
      var m = rowMismatch(x.row, x.a.values);
      if (m) bad.push({ row: x.row, col: m.col, want: m.want, got: m.got });
    });
    if (bad.length) throw { readback: bad };
  } catch (err) {
    var rolledBack = true;
    try {
      touched.forEach(function (p) {
        sheet.getRange(p.c.row, COL_INDEX[p.c.col]).setValue(restoreValue(p.value));
      });
      // Undo appends newest first. A row is deleted only if it is provably ours: its identity columns
      // (A date, B name, C description, D direction, J paid by) equal what this request wrote. A row someone
      // else appended at the same moment never matches all five and is left alone.
      for (var k = appended.length - 1; k >= 0; k--) {
        if (isOurAppend(appended[k].row, appended[k].a.values)) sheet.deleteRow(appended[k].row);
        else rolledBack = false;
      }
      SpreadsheetApp.flush();
    } catch (err2) {
      rolledBack = false;
    }
    props.setProperty('WRITES_ENABLED', 'false'); // W11 safety stop
    console.error('write failed; writes paused. rolledBack=' + rolledBack + ' ' + (err && err.readback ? 'readback mismatch' : 'error: ' + String(err && err.name))); // no cell values in logs (P2)
    return fail_(500, err && err.readback ? 'readback_failed' : 'write_failed', {
      rolledBack: rolledBack, writesPaused: true, message: 'Writes paused, check the log',
    });
  }

  appended.forEach(function (x) { existing[x.row] = true; });
  var rowNums = Object.keys(existing).map(Number);
  return {
    ok: true,
    rows: rowNums.map(function (r) {
      return { row: r, v: sheet.getRange(r, 1, 1, 11).getValues()[0].map(cellOut) };
    }),
  };
}

/* ============================================================== Notifications */

/** Time-driven trigger (every 15 min). Pings the app; reads/writes nothing in the sheet. */
function notifyTick() {
  try {
    var props = PropertiesService.getScriptProperties();
    var appUrl = (props.getProperty('APP_URL') || '').replace(/\/+$/, '');
    var secret = props.getProperty('NOTIFY_SECRET');
    if (!appUrl || !secret) {
      console.warn('notifyTick: APP_URL or NOTIFY_SECRET not set');
      return;
    }
    var res = UrlFetchApp.fetch(appUrl + '/api/notify/check', {
      method: 'post',
      contentType: 'application/json',
      payload: '{}',
      headers: { 'x-notify-secret': secret },
      muteHttpExceptions: true,
      followRedirects: true,
    });
    console.log('notifyTick: HTTP ' + res.getResponseCode());
  } catch (err) {
    console.warn('notifyTick failed: ' + (err && err.message));
  }
}

/** Run once by hand: (re)creates the single 15-minute notifyTick trigger. Touches triggers only, never the sheet. */
function installNotifyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'notifyTick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('notifyTick').timeBased().everyMinutes(15).create();
  console.log('notifyTick trigger installed (every 15 minutes)');
}

/** Run by hand to print the audit ring buffer (W10) to the execution log. */
function showAudit() {
  var list = readJsonProp_(PropertiesService.getScriptProperties(), 'AUDIT');
  list.forEach(function (x) { console.log(JSON.stringify(x)); });
  console.log(list.length + ' audit entries');
}

/* ============================================================== Internals */

function audit_(props, entry) {
  entry.t = new Date().toISOString();
  // Execution logs keep no names, amounts or cell values (audit P2); the full entry stays in the AUDIT property.
  console.log('AUDIT ' + entry.action + ' rows=' + (entry.rows || []).length + ' cells=' + (entry.changes || []).length + ' added=' + (entry.added || []).length + ' result=' + entry.result);
  try {
    var list = pushCapped(readJsonProp_(props, 'AUDIT'), entry, { now: Date.now(), cap: AUDIT_CAP, maxChars: PROP_MAX_CHARS });
    props.setProperty('AUDIT', JSON.stringify(list));
  } catch (err) {
    console.warn('audit buffer write failed');
  }
}

function rowsOf_(body) {
  return Array.isArray(body.expected) ? body.expected.map(function (x) { return x && x.row; }) : [];
}

function readJsonProp_(props, name) {
  try {
    var v = JSON.parse(props.getProperty(name) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (err) {
    return [];
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================== First-time setup (new users) */

var SETUP_HEADERS = {
  Transactions: ['Date', 'Amount (INR)', 'Merchant', 'Category', 'Payment method', 'Source email', 'Notes', 'Split (Y/N)', 'Split with', 'My share', 'Recoverable', 'Recovered', 'Recovery status', 'Raw merchant', 'Attribution'],
  Income: ['Date', 'Amount (INR)', 'Type', 'From', 'Notes', 'matched recovery (Transactions row)'],
  Splits: ['Date', 'Person', 'Description', 'Direction', 'Share', 'Settled', 'Balance', 'Transactions row', 'Note', 'Paid by', 'Status'],
};

/** PURE: a random hex token (crypto-strength from Utilities in Apps Script; injectable for tests). */
function newToken_(randomBytes) {
  var b = randomBytes(24);
  var s = '';
  for (var i = 0; i < b.length; i++) s += ('0' + ((b[i] + 256) % 256).toString(16)).slice(-2);
  return s;
}

/**
 * Run once from the Apps Script editor (Run → setupBrokeMeter) in a NEW sheet:
 *  - adds the Transactions / Income / Splits tabs with headers if they don't exist (never touches existing tabs or data);
 *  - creates the read key (API_TOKEN) and a write key (WRITE_TOKEN) if missing; writes stay OFF;
 *  - shows the read key to paste into Broke Meter → Your data → Google Sheet.
 */
function setupBrokeMeter() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SETUP_HEADERS).forEach(function (name) {
    if (ss.getSheetByName(name)) return;
    var sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, SETUP_HEADERS[name].length).setValues([SETUP_HEADERS[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  var props = PropertiesService.getScriptProperties();
  var rnd = function (n) {
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + new Date().getTime()).slice(0, n);
  };
  if (!props.getProperty('API_TOKEN')) props.setProperty('API_TOKEN', newToken_(rnd));
  if (!props.getProperty('WRITE_TOKEN')) props.setProperty('WRITE_TOKEN', newToken_(rnd));
  if (!props.getProperty('WRITES_ENABLED')) props.setProperty('WRITES_ENABLED', 'false');
  var key = props.getProperty('API_TOKEN');
  try {
    SpreadsheetApp.getUi().alert('Broke Meter is set up', 'Your read key (copy it into Broke Meter → Your data):\n\n' + key + '\n\nNext: Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → Deploy, then copy the Web app URL.', SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (e) {
    // Run from the editor without a UI: show the key once. It's a secret, so it is never logged otherwise.
    console.log('Broke Meter read key: ' + key);
  }
  return key;
}
