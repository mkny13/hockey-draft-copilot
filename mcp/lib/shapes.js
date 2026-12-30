// Structural "shape" of an upstream response, used to detect upstream drift.
// Node built-ins only. CSV shape = header list. JSON shape = { path: types } with
// arrays collapsed to `[]` (items merged) and leaf types as a sorted "a|b" string.
const { parseCsv } = require('./csv');

// CSV header list -> names of the columns with a non-empty value in at least one row.
const filledColumns = new WeakMap();

function typeName(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function walk(v, p, acc) {
  const t = typeName(v);
  if (p) (acc[p] || (acc[p] = new Set())).add(t);
  if (t === 'array') for (const item of v) walk(item, p + '[]', acc);
  else if (t === 'object') for (const k of Object.keys(v)) walk(v[k], p ? `${p}.${k}` : k, acc);
}

function shapeOf(body, kind) {
  if (kind === 'csv') {
    const header = String(body).replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
    const clean = (c) => c.trim().replace(/^"|"$/g, '');
    const columns = [...new Set(header.split(',').map(clean).filter(Boolean))];
    const filled = new Set();
    for (const row of parseCsv(body)) {
      for (const [k, v] of Object.entries(row)) if (v.trim() !== '') filled.add(clean(k));
    }
    filledColumns.set(columns, filled);
    return columns;
  }
  const acc = {};
  walk(typeof body === 'string' ? JSON.parse(body) : body, '', acc);
  const out = {};
  for (const k of Object.keys(acc).sort()) out[k] = [...acc[k]].sort().join('|');
  return out;
}

// Types ignoring null (a null in one row says nothing about the field's type).
const core = (s) => s.split('|').filter((x) => x !== 'null');

// Only `missing` and `typeChanged` count as drift; `added` is informational.
function compareShapes(fixtureShape, liveShape) {
  if (Array.isArray(fixtureShape) || Array.isArray(liveShape)) {
    const f = new Set(fixtureShape), l = new Set(liveShape);
    const had = filledColumns.get(fixtureShape), has = filledColumns.get(liveShape);
    const emptied = had && has ? fixtureShape.filter((c) => l.has(c) && had.has(c) && !has.has(c)) : [];
    return {
      missing: fixtureShape.filter((c) => !l.has(c)),
      added: liveShape.filter((c) => !f.has(c)),
      typeChanged: emptied.map((c) => ({ path: c, fixture: 'values', live: 'empty' })),
    };
  }
  const missing = [], added = [], typeChanged = [];
  for (const k of Object.keys(fixtureShape)) {
    if (!(k in liveShape)) { missing.push(k); continue; }
    const ft = core(fixtureShape[k]), lt = core(liveShape[k]);
    // No live type left means the field had values and is now null in every row.
    if (ft.length && !ft.every((t) => lt.includes(t))) typeChanged.push({ path: k, fixture: fixtureShape[k], live: liveShape[k] });
  }
  for (const k of Object.keys(liveShape)) if (!(k in fixtureShape)) added.push(k);
  return { missing, added, typeChanged };
}

module.exports = { shapeOf, compareShapes };
