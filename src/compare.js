'use strict';
// Field-by-field comparison of two SDP files. Pure JavaScript (no VS Code dependency).
//
// compare(textA, textB) -> {
//   session: { rows },
//   streams: [{ a, b, matchedBy, rows }],   a/b = { index, type, mid, line } or null when only one side has it
//   counts: { changed, added, removed, same },
// }
// row = { key, label, a, b, lineA, lineB, status }   status: 'same' | 'changed' | 'added' (right only) | 'removed' (left only)
//
// Streams are paired by a=mid first, then in order by media type, then in order. Within a stream,
// rtpmap/fmtp are compared by format position rather than payload type number, and fmtp is split
// into its parameters so their order does not matter.

const { parse, parseParams } = require('./validator');

const FLAG = '(set)';

/** Returns a function that gives each key a unique suffix on repeats: "x", "x#2", "x#3". */
function keyer() {
  const seen = new Map();
  return (key, label) => {
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    return n === 1 ? { key, label } : { key: `${key}#${n}`, label: `${label} (${n})` };
  };
}

function originEntries(l, add) {
  const f = l.value.trim().split(/\s+/);
  if (f.length !== 6) return add('o', 'o= origin', l.value, l.n);
  add('o.user', 'o= username', f[0], l.n);
  add('o.id', 'o= session id', f[1], l.n);
  add('o.version', 'o= session version', f[2], l.n);
  add('o.address', 'o= address', `${f[3]} ${f[4]} ${f[5]}`, l.n);
}

function connectionEntries(l, add) {
  const m = /^IN (IP4|IP6) ([^\s/]+)(?:\/(\d+))?(?:\/(\d+))?$/.exec(l.value.trim());
  if (!m) return add('c', 'c= connection', l.value, l.n);
  add('c.address', 'c= address', m[1] === 'IP4' ? m[2] : `${m[1]} ${m[2]}`, l.n);
  // An IPv4 multicast address has /ttl[/count]; IPv6 only has /count.
  if (m[1] === 'IP4') {
    if (m[3] !== undefined) add('c.ttl', 'c= TTL', m[3], l.n);
    if (m[4] !== undefined) add('c.count', 'c= address count', m[4], l.n);
  } else if (m[3] !== undefined) {
    add('c.count', 'c= address count', m[3], l.n);
  }
}

const LINE_LABELS = { v: 'v= version', s: 's= session name', i: 'i= information', u: 'u= URI', e: 'e= email', p: 'p= phone', t: 't= timing', r: 'r= repeat', z: 'z= time zones', k: 'k= key' };

/** Flattens a session or media section into ordered entries { key, label, value, line }. */
function entries(section, fmts) {
  const out = [];
  const uniq = keyer();
  const add = (key, label, value, line) => { out.push({ ...uniq(key, label), value, line }); };
  const fmtLabel = (pt) => {
    const i = fmts ? fmts.indexOf(pt) : -1;
    return { slot: i >= 0 ? String(i) : `pt${pt}`, suffix: fmts && fmts.length > 1 ? ` [${i >= 0 ? `format ${i + 1}` : `PT ${pt}`}]` : '' };
  };

  for (const l of section.lines) {
    if (l.text.trim() === '') continue;
    if (!l.type) { add('?', 'unparsed line', l.text, l.n); continue; }
    const value = l.value.trim();
    switch (l.type) {
      case 'o': originEntries(l, add); break;
      case 'c': connectionEntries(l, add); break;
      case 'b': {
        const m = /^([A-Za-z0-9-]+):(.*)$/.exec(value);
        if (m) add(`b.${m[1]}`, `b=${m[1]}`, m[2].trim(), l.n); else add('b', 'b= bandwidth', value, l.n);
        break;
      }
      case 'm': {
        const f = value.split(/\s+/);
        add('m.media', 'm= media', f[0] || '', l.n);
        add('m.port', 'm= port', f[1] || '', l.n);
        add('m.proto', 'm= protocol', f[2] || '', l.n);
        add('m.fmt', 'm= payload types', f.slice(3).join(' '), l.n);
        break;
      }
      case 'a': {
        const m = /^([^:\s]+)(?::(.*))?$/.exec(value);
        if (!m) { add('a', 'a=', value, l.n); break; }
        const [, name, rest] = m;
        const pm = rest !== undefined && (name === 'rtpmap' || name === 'fmtp') ? /^(\d+)\s+(.*)$/.exec(rest.trim()) : null;
        if (pm && name === 'rtpmap') {
          const { slot, suffix } = fmtLabel(pm[1]);
          add(`rtpmap@${slot}`, `a=rtpmap${suffix}`, pm[2].trim(), l.n);
        } else if (pm && name === 'fmtp') {
          const { slot, suffix } = fmtLabel(pm[1]);
          const params = parseParams(pm[2], 0);
          if (!params.length) add(`fmtp@${slot}`, `a=fmtp${suffix}`, '', l.n);
          for (const p of params) add(`fmtp@${slot}.${p.key}`, `fmtp${suffix} ${p.key}`, p.value === undefined ? FLAG : p.value, l.n);
        } else {
          add(`a.${name}`, `a=${name}`, rest === undefined ? FLAG : rest.trim(), l.n);
        }
        break;
      }
      default:
        add(l.type, LINE_LABELS[l.type] || `${l.type}=`, value, l.n);
    }
  }
  return out;
}

/** Ordered union of two entry lists: left order, with right-only entries placed after their right-hand predecessor. */
function diffEntries(left, right) {
  const rows = left.map((e) => ({ key: e.key, label: e.label, a: e.value, lineA: e.line }));
  const index = new Map(rows.map((r, i) => [r.key, i]));
  let anchor = -1;
  for (const e of right) {
    if (index.has(e.key)) {
      const r = rows[index.get(e.key)];
      r.b = e.value; r.lineB = e.line;
      anchor = index.get(e.key);
    } else {
      rows.splice(anchor + 1, 0, { key: e.key, label: e.label, b: e.value, lineB: e.line });
      anchor++;
      index.clear();
      rows.forEach((r, i) => index.set(r.key, i));
    }
  }
  for (const r of rows) {
    r.status = r.a === undefined ? 'added' : r.b === undefined ? 'removed' : r.a === r.b ? 'same' : 'changed';
  }
  return rows;
}

function describe(md) {
  const mid = md.attrs.find((a) => a.name === 'mid');
  const f = (md.mLine.value || '').trim().split(/\s+/);
  return { index: md.index, type: f[0] || '?', mid: mid && mid.value ? mid.value.trim() : undefined, line: md.mLine.n, fmts: f.slice(3) };
}

/** Pairs streams: same a=mid, then same media type in order, then whatever is left in order. */
function pairStreams(A, B) {
  const pairs = [];
  const freeA = new Set(A), freeB = new Set(B);
  const take = (a, b, by) => { pairs.push({ a, b, matchedBy: by }); freeA.delete(a); freeB.delete(b); };
  for (const a of A) {
    const b = a.mid !== undefined && B.find((x) => freeB.has(x) && x.mid === a.mid);
    if (b) take(a, b, 'mid');
  }
  for (const a of A) {
    if (!freeA.has(a)) continue;
    const b = B.find((x) => freeB.has(x) && x.type === a.type);
    if (b) take(a, b, 'order');
  }
  for (const a of A) {
    if (!freeA.has(a)) continue;
    const b = B.find((x) => freeB.has(x));
    if (b) take(a, b, 'order');
  }
  for (const a of freeA) pairs.push({ a, b: null, matchedBy: null });
  for (const b of freeB) pairs.push({ a: null, b, matchedBy: null });
  // Keep the left file's stream order; right-only streams go last, in their own order.
  const pos = (p) => (p.a ? p.a.index : 1000 + p.b.index);
  return pairs.sort((x, y) => pos(x) - pos(y));
}

function compare(textA, textB) {
  const pa = parse(textA), pb = parse(textB);
  const session = { rows: diffEntries(entries(pa.session), entries(pb.session)) };
  const mediaA = pa.media.map((md) => ({ md, ...describe(md) }));
  const mediaB = pb.media.map((md) => ({ md, ...describe(md) }));
  const streams = pairStreams(mediaA, mediaB).map(({ a, b, matchedBy }) => ({
    a: a && { index: a.index, type: a.type, mid: a.mid, line: a.line },
    b: b && { index: b.index, type: b.type, mid: b.mid, line: b.line },
    matchedBy,
    rows: diffEntries(a ? entries(a.md, a.fmts) : [], b ? entries(b.md, b.fmts) : []),
  }));
  const counts = { same: 0, changed: 0, added: 0, removed: 0 };
  for (const r of [...session.rows, ...streams.flatMap((s) => s.rows)]) counts[r.status]++;
  return { session, streams, counts };
}

/**
 * Splits two differing strings into a shared prefix, the differing middles and a shared suffix,
 * widened to whole words so "1920" vs "1280" highlights the whole number, not "920" vs "280".
 */
function splitDiff(a, b) {
  const word = /[A-Za-z0-9]/;
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  while (p > 0 && word.test(a[p - 1]) && (word.test(a[p] || '') || word.test(b[p] || ''))) p--;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  while (s > 0 && word.test(a[a.length - s]) && (word.test(a[a.length - s - 1] || '') || word.test(b[b.length - s - 1] || ''))) s--;
  return { prefix: a.slice(0, p), a: a.slice(p, a.length - s), b: b.slice(p, b.length - s), suffix: a.slice(a.length - s) };
}

module.exports = { compare, splitDiff, FLAG };
