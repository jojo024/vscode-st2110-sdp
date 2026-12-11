'use strict';
// SDP validator for RFC 8866 structure and SMPTE ST 2110 / ST 2022-7 signalling.
// Pure JavaScript (no VS Code dependency) so it can be unit tested and reused.
//
// validate(text) -> [{ line, start, end, severity, code, message, fix?, related? }]
//   line/start/end are 0-based (end exclusive); severity is 'error' | 'warning' | 'info' | 'hint';
//   fix = { title, start, end, text } replaces [start, end) on the same line, or
//   fix = { title, edits: [{ line, start, endLine?, end, text }] } for edits on several lines;
//   fix.preferred === false marks a fix that is a reasonable guess rather than the certain correction;
//   related = [{ line, start, end, message }] points at other lines that explain the problem.

const { VIDEO_PARAMS, JXSV, ENCODINGS, AUDIO_RATES, channelGroup } = require('./spec');

const SESSION_RANK = { v: 0, o: 1, s: 2, i: 3, u: 4, e: 5, p: 6, c: 7, b: 8, t: 9, r: 9, z: 10, k: 11, a: 12 };
const MEDIA_RANK = { m: 0, i: 1, c: 2, b: 3, k: 4, a: 5 };
const SESSION_ONCE = new Set(['v', 'o', 's', 'i', 'u', 'z', 'k']);
const MEDIA_ONCE = new Set(['i', 'k']);
const SESSION_ORDER_TEXT = 'v o s i u e p c b t r z k a';
const MEDIA_ORDER_TEXT = 'm i c b k a';
// RTP payload + header must fit the ST 2110-10 standard UDP size limit.
const UDP_LIMIT = 1460;
const RTP_HEADER = 12;

// ---------------------------------------------------------------- helpers

function parseIPv4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return { octets: o, valid: o.every((x) => x <= 255), multicast: o[0] >= 224 && o[0] <= 239 };
}
const isIPv6 = (s) => /^[0-9A-Fa-f:.]+$/.test(s) && s.includes(':');
const isMulticast = (s) => { const v4 = parseIPv4(s); return v4 ? v4.multicast : /^ff/i.test(s); };
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

/** Closest candidate for a likely typo: case/punctuation-insensitive match, else edit distance <= 2. */
function suggest(value, candidates) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = candidates.find((c) => norm(c) === norm(value));
  if (exact) return exact;
  let best, bestD = Infinity;
  for (const c of candidates) {
    const dist = levenshtein(value.toLowerCase(), c.toLowerCase());
    if (dist < bestD) { best = c; bestD = dist; }
  }
  return bestD <= Math.min(2, Math.floor(value.length / 3)) ? best : undefined;
}

/** Edit that deletes line n (with its line break). */
function deleteLineEdit(lines, n) {
  if (n + 1 < lines.length || n === 0) return { line: n, start: 0, endLine: n + 1, end: 0, text: '' };
  return { line: n - 1, start: lines[n - 1].text.length, endLine: n, end: lines[n].text.length, text: '' };
}
/** Edit that inserts a new line before line n. */
const insertBeforeEdit = (n, text) => ({ line: n, start: 0, end: 0, text: `${text}\n` });
/** Edit that inserts a new line after line l. */
const insertAfterEdit = (l, text) => ({ line: l.n, start: l.text.length, end: l.text.length, text: `\n${text}` });

/** Edit that removes one fmtp parameter, its ";" and the following space. */
function removeParamEdit(lineText, n, p) {
  let start = p.keyStart, end = p.valEnd !== undefined ? p.valEnd : p.keyEnd;
  if (lineText[end] === ';') end++;
  else while (start > 0 && /[;\s]/.test(lineText[start - 1])) start--; // last parameter: drop the separator before it
  while (lineText[end] === ' ') end++;
  return { line: n, start, end, text: '' };
}

/**
 * Works out which ST 2110 format an rtpmap encoding name stands for.
 * Exact names are used as they are; otherwise a case-only difference, a name containing "raw",
 * or tell-tale fmtp parameters give a guess so the rest of the stream can still be checked.
 */
function resolveEncoding(name, fmtpKeys) {
  if (!name) return undefined;
  if (ENCODINGS[name]) return { name, how: 'exact' };
  const ci = Object.keys(ENCODINGS).find((k) => k.toLowerCase() === name.toLowerCase());
  if (ci) return { name: ci, how: 'case' };
  const keys = new Set(fmtpKeys.map((k) => k.toLowerCase()));
  if (keys.has('packetmode') || keys.has('profile')) return { name: 'jxsv', how: 'guess', why: 'the fmtp parameters (packetmode, profile, …) describe JPEG XS' };
  if (keys.has('sampling') && (keys.has('width') || keys.has('depth'))) return { name: 'raw', how: 'guess', why: 'the fmtp parameters (sampling, depth, width, …) describe uncompressed ST 2110-20 video' };
  if (/raw/i.test(name)) return { name: 'raw', how: 'guess', why: 'the name contains "raw"' };
  if (keys.has('did_sdid') || keys.has('vpid_code')) return { name: 'smpte291', how: 'guess', why: 'the fmtp parameters (DID_SDID, VPID_Code) describe ST 2110-40 ancillary data' };
  return undefined;
}

const ESSENCE_LABEL = { raw: 'video', jxsv: 'jpeg-xs', smpte291: 'anc', L16: 'audio', L24: 'audio', AM824: 'aes3' };
const ESSENCE_TEXT = { raw: 'ST 2110-20 video', jxsv: 'ST 2110-22 JPEG XS video', smpte291: 'ST 2110-40 ANC', L16: 'ST 2110-30 audio', L24: 'ST 2110-30 audio', AM824: 'ST 2110-31 AES3 audio' };

/** Which essence a parsed media section carries: { key, label, text }. Works on the output of parse(). */
function mediaEssence(md) {
  const [type = '?', , , pt] = (md.mLine.value || '').split(/\s+/);
  const rtp = md.attrs.find((a) => a.name === 'rtpmap' && (a.value || '').split(/\s+/)[0] === pt);
  const fmtp = md.attrs.find((a) => a.name === 'fmtp' && (a.value || '').split(/\s+/)[0] === pt);
  const encName = rtp ? ((rtp.value || '').split(/\s+/)[1] || '').split('/')[0] : '';
  const keys = fmtp ? parseParams((fmtp.value || '').replace(/^\d+\s*/, ''), 0).map((p) => p.key) : [];
  const res = resolveEncoding(encName, keys);
  const enc = res ? res.name : encName.toLowerCase();
  return {
    key: `${type}|${enc}`,
    label: (res && ESSENCE_LABEL[res.name]) || type,
    text: (res && ESSENCE_TEXT[res.name]) || `${type}${encName ? ` ${encName}` : ''}`,
  };
}

/** Splits "k=v; flag; k2=v2;" into params with column positions (offset = column of text[0]). */
function parseParams(text, offset) {
  const params = [];
  let pos = 0;
  for (const piece of text.split(';')) {
    const lead = piece.length - piece.trimStart().length;
    const body = piece.trim();
    if (body) {
      const start = offset + pos + lead;
      const eq = body.indexOf('=');
      if (eq < 0) {
        params.push({ key: body, value: undefined, keyStart: start, keyEnd: start + body.length });
      } else {
        const key = body.slice(0, eq).trimEnd();
        const rawVal = body.slice(eq + 1);
        const vLead = rawVal.length - rawVal.trimStart().length;
        const value = rawVal.trim();
        const valStart = start + eq + 1 + vLead;
        params.push({ key, value, keyStart: start, keyEnd: start + key.length, valStart, valEnd: valStart + value.length });
      }
    }
    pos += piece.length + 1;
  }
  return params;
}

// ---------------------------------------------------------------- parse

function parse(text) {
  const raw = text.split(/\r?\n/);
  while (raw.length && raw[raw.length - 1].trim() === '') raw.pop(); // trailing blank lines are harmless
  const lines = raw.map((t, n) => {
    const m = /^([a-z])=(.*)$/.exec(t);
    if (m) return { n, text: t, type: m[1], value: m[2] };
    // Tolerate stray whitespace so one malformed line does not cascade into "missing ..." errors.
    const loose = /^\s*([a-z])\s*=\s*(.*)$/.exec(t);
    return { n, text: t, type: loose ? loose[1] : null, value: loose ? loose[2] : null, malformed: true };
  });
  const session = { lines: [], attrs: [], c: [] };
  const media = [];
  let cur = session;
  for (const l of lines) {
    if (l.type === 'm') {
      cur = { mLine: l, lines: [], attrs: [], c: [], rtpmap: {}, fmtp: {}, index: media.length + 1 };
      media.push(cur);
    }
    cur.lines.push(l);
    if (l.type === 'c') cur.c.push(l);
    if (l.type === 'a') {
      const m = /^([^:\s]+)(?::(.*))?$/.exec(l.value);
      if (m) {
        const attr = { name: m[1], value: m[2], line: l, valueStart: l.text.indexOf(m[1]) + m[1].length + 1 };
        cur.attrs.push(attr);
      }
    }
  }
  return { lines, session, media };
}

// ---------------------------------------------------------------- validate

function validate(text) {
  const diags = [];
  const add = (line, start, end, severity, code, message, fix, related) => {
    diags.push({ line, start, end: Math.max(end, start + 1), severity, code, message, ...(fix ? { fix } : {}), ...(related ? { related } : {}) });
  };
  const wholeLine = (l, severity, code, message, fix, related) => add(l.n, 0, l.text.length, severity, code, message, fix, related);

  const { lines, session, media } = parse(text);
  if (!lines.length) return diags;
  for (const md of media) md.docLines = lines;

  // ---- RFC 8866 §5: line syntax, field order, required fields
  let inMedia = false, lastRank = -1, lastType = null;
  let seen = new Set();
  for (const l of lines) {
    if (l.text.trim() === '') {
      wholeLine(l, 'warning', 'SDP001', 'Blank line inside an SDP file (RFC 8866 §5). Some receivers stop parsing here.');
      continue;
    }
    if (l.malformed) {
      wholeLine(l, 'error', 'SDP002', !l.type
        ? 'Every SDP line must have the form <type>=<value> with a single lowercase type letter (RFC 8866 §5).'
        : /^\s/.test(l.text) ? 'SDP lines must not start with whitespace (RFC 8866 §5).' : 'No whitespace is allowed around "=" (RFC 8866 §5).');
      if (!l.type) continue;
    }
    if (l.type === 'm') { inMedia = true; lastRank = 0; lastType = 'm'; seen = new Set(['m']); continue; }
    const ranks = inMedia ? MEDIA_RANK : SESSION_RANK;
    const rank = ranks[l.type];
    if (rank === undefined) {
      if (SESSION_RANK[l.type] !== undefined) {
        add(l.n, 0, 1, 'error', 'SDP003', `"${l.type}=" is only allowed in the session section, before the first "m=" line (RFC 8866 §5).`);
      } else {
        add(l.n, 0, 1, 'error', 'SDP004', `Unknown SDP line type "${l.type}=" (RFC 8866 §5).`);
      }
      continue;
    }
    if (rank < lastRank) {
      add(l.n, 0, 1, 'error', 'SDP005', `"${l.type}=" must come before "${lastType}=". Field order is ${inMedia ? MEDIA_ORDER_TEXT : SESSION_ORDER_TEXT} (RFC 8866 §5).`);
    } else {
      lastRank = rank; lastType = l.type;
    }
    if ((inMedia ? MEDIA_ONCE : SESSION_ONCE).has(l.type) && seen.has(l.type)) {
      add(l.n, 0, 1, 'error', 'SDP006', `Only one "${l.type}=" line is allowed ${inMedia ? 'per media section' : 'in the session section'} (RFC 8866 §5).`);
    }
    seen.add(l.type);
  }

  const first = lines.find((l) => l.text.trim() !== '');
  if (first && !(first.type === 'v' && first.value === '0')) {
    wholeLine(first, 'error', 'SDP007', 'The first line must be "v=0" (RFC 8866 §5.1).');
  }
  for (const t of ['v', 'o', 's', 't']) {
    if (!session.lines.some((l) => l.type === t)) {
      add(0, 0, lines[0].text.length, 'error', 'SDP008', `Missing required "${t}=" line in the session section (RFC 8866 §5).`);
    }
  }

  // ---- o=
  for (const l of session.lines.filter((x) => x.type === 'o')) {
    const m = /^(\S+) (\d+) (\d+) IN (IP4|IP6) (\S+)$/.exec(l.value);
    if (!m) {
      wholeLine(l, 'error', 'SDP010', 'Origin must be "o=<username> <sess-id> <sess-version> IN <IP4|IP6> <unicast-address>", single spaces (RFC 8866 §5.2).');
    } else if (isMulticast(m[5])) {
      const s = l.text.lastIndexOf(m[5]);
      add(l.n, s, s + m[5].length, 'warning', 'SDP011', 'The origin address should be the unicast address of the sender, not a multicast address (RFC 8866 §5.2).');
    }
  }

  // ---- t= and b=
  for (const l of lines) {
    if (l.type === 't' && !/^\d+ \d+$/.test(l.value)) {
      wholeLine(l, 'error', 'SDP012', 'Timing must be "t=<start> <stop>" (NTP seconds); ST 2110 uses "t=0 0" (RFC 8866 §5.9).');
    }
    if (l.type === 's' && l.value === '') {
      wholeLine(l, 'error', 'SDP014', 'The session name must not be empty (RFC 8866 §5.3). Give the sender a name, or write "s= " (a single space) if it has none.',
        { title: 'Use "s= " (no name)', start: 2, end: 2, text: ' ' });
    }
    if ('iuep'.includes(l.type) && l.value !== null && l.value.trim() === '' && !l.malformed) {
      const what = { i: 'information', u: 'URI', e: 'email', p: 'phone' }[l.type];
      wholeLine(l, 'error', 'SDP014', `"${l.type}=" (${what}) has no value; an empty "${l.type}=" line is not valid SDP (RFC 8866 §5). Some parsers reject the whole file. Fill it in or delete the line.`,
        { title: `Delete the empty "${l.type}=" line`, edits: [deleteLineEdit(lines, l.n)] });
    }
    if (l.type === 'b' && !/^[A-Za-z0-9-]+:\d+$/.test(l.value)) {
      wholeLine(l, 'error', 'SDP013', 'Bandwidth must be "b=<type>:<kbit/s>", e.g. "b=AS:200000" (RFC 8866 §5.8).');
    }
  }

  // ---- c= (session and media level)
  const parseC = (l) => {
    const m = /^IN (IP4|IP6) ([^\s/]+)(?:\/(\d+))?(?:\/(\d+))?$/.exec(l.value);
    if (!m) {
      wholeLine(l, 'error', 'SDP020', 'Connection data must be "c=IN <IP4|IP6> <address>[/<ttl>][/<count>]" (RFC 8866 §5.7).');
      return null;
    }
    const [, addrType, addr, ttl] = m;
    const s = 2 + l.value.indexOf(addr);
    const v4 = parseIPv4(addr);
    if (addrType === 'IP4') {
      if (!v4) add(l.n, s, s + addr.length, 'error', 'SDP021', `"${addr}" is not an IPv4 address but the address type is IP4.`);
      else if (!v4.valid) add(l.n, s, s + addr.length, 'error', 'SDP022', `"${addr}" is not a valid IPv4 address (octet above 255).`);
      else if (v4.multicast) {
        if (ttl === undefined) {
          add(l.n, s, s + addr.length, 'error', 'SDP023', 'An IPv4 multicast address needs a TTL, e.g. "/32" (RFC 8866 §5.7).',
            { title: 'Add TTL /32', start: s + addr.length, end: s + addr.length, text: '/32' });
        } else if (+ttl > 255) {
          const ts = s + addr.length + 1;
          add(l.n, ts, ts + ttl.length, 'error', 'SDP024', 'Multicast TTL must be 0–255 (RFC 8866 §5.7).');
        }
        if (v4.octets[0] === 224 && v4.octets[1] === 0 && v4.octets[2] === 0) {
          add(l.n, s, s + addr.length, 'warning', 'SDP025', '224.0.0.0/24 is link-local control traffic and is never routed; media streams should not use it.');
        }
      } else if (ttl !== undefined) {
        add(l.n, s + addr.length, s + addr.length + 1 + ttl.length, 'warning', 'SDP026', 'A TTL is only meaningful for multicast addresses; unicast connection data should not have one (RFC 8866 §5.7).');
      }
    } else if (!isIPv6(addr)) {
      add(l.n, s, s + addr.length, 'error', 'SDP021', `"${addr}" is not an IPv6 address but the address type is IP6.`);
    }
    const valid = addrType === 'IP4' ? !!(v4 && v4.valid) : isIPv6(addr);
    return { addr, line: l, addrStart: s, valid };
  };
  const sessionC = session.c.map(parseC).find(Boolean);

  // ---- session attributes
  const mids = new Map(); // mid -> media
  for (const a of session.attrs) {
    if (a.name === 'mid') wholeLine(a.line, 'error', 'SDP030', '"a=mid" identifies a media section and belongs after an "m=" line (RFC 5888).');
  }

  // ---- media sections
  for (const md of media) {
    const ml = md.mLine;
    const mm = /^(\S+) (\d+)(?:\/(\d+))? (\S+)((?: \S+)+)$/.exec(ml.value);
    if (!mm) {
      wholeLine(ml, 'error', 'SDP040', 'Media line must be "m=<media> <port> <proto> <fmt> ...", single spaces (RFC 8866 §5.14).');
      continue;
    }
    md.type = mm[1]; md.port = +mm[2]; md.proto = mm[4];
    md.fmts = mm[5].trim().split(' ');
    const portStart = 2 + mm[1].length + 1;
    if (md.port > 65535) add(ml.n, portStart, portStart + mm[2].length, 'error', 'SDP041', 'Port must be 0–65535.');
    const protoStart = portStart + mm[2].length + (mm[3] ? mm[3].length + 1 : 0) + 1;
    if (md.proto === 'RTP/SAVP') {
      add(ml.n, protoStart, protoStart + md.proto.length, 'error', 'ST10-01', 'ST 2110 streams use plain RTP/AVP; SRTP (RTP/SAVP) is not allowed (ST 2110-10 §6.2).');
    }
    const fmtCol = (pt) => { const i = ml.text.indexOf(` ${pt}`, protoStart + md.proto.length); return i < 0 ? 0 : i + 1; };

    // c=
    const mediaC = md.c.map(parseC).find(Boolean);
    md.conn = mediaC || sessionC;
    if (!md.c.length && !session.c.length) {
      wholeLine(ml, 'error', 'SDP042', 'No "c=" connection line for this media section and none at session level (RFC 8866 §5.7).');
    }

    // attributes
    const counts = {};
    for (const a of md.attrs) {
      counts[a.name] = (counts[a.name] || 0) + 1;
      const v = a.value || '';
      if (a.name === 'group') {
        wholeLine(a.line, 'error', 'SDP031', '"a=group" is a session-level attribute; move it above the first "m=" line (RFC 5888).');
      } else if (a.name === 'rtpmap') {
        let r = /^(\d+) ([^/\s]+)\/(\d+)(?:\/(\d+))?$/.exec(v);
        let problem;
        if (!r) {
          // Keep enough of a broken rtpmap to say exactly what is wrong and to go on checking the stream.
          r = /^(\d+) +([^/\s]+)(?:\/(\d*))?(?:\/(\d*))?$/.exec(v);
          if (!r) { wholeLine(a.line, 'error', 'SDP043', 'rtpmap must be "a=rtpmap:<pt> <encoding>/<clock rate>[/<channels>]", e.g. "a=rtpmap:96 raw/90000" (RFC 8866 §6.6).'); continue; }
          problem = r[3] ? 'syntax' : 'clock';
        }
        const pt = r[1];
        const encStart = a.line.text.indexOf(r[2], a.valueStart + pt.length);
        const tokenEnd = a.line.text.length;
        if (md.rtpmap[pt]) wholeLine(a.line, 'error', 'SDP044', `Duplicate rtpmap for payload type ${pt}.`);
        else md.rtpmap[pt] = { encoding: r[2], clock: r[3] || undefined, channels: r[4] || undefined, attr: a, encStart, tokenEnd, problem };
        if (!md.fmts.includes(pt)) {
          add(a.line.n, a.valueStart, a.valueStart + pt.length, 'error', 'SDP045', `Payload type ${pt} is not listed on the "m=" line (${md.fmts.join(' ')}).`);
        }
      } else if (a.name === 'fmtp') {
        const f = /^(\d+)(?: +(.*))?$/.exec(v);
        if (!f) { wholeLine(a.line, 'error', 'SDP046', 'fmtp must be "a=fmtp:<pt> <parameters>" (RFC 8866 §6.15).'); continue; }
        const pt = f[1];
        const paramsCol = a.valueStart + (f[2] === undefined ? v.length : v.length - f[2].length);
        if (md.fmtp[pt]) wholeLine(a.line, 'error', 'SDP047', `Duplicate fmtp for payload type ${pt}.`);
        else md.fmtp[pt] = { params: parseParams(f[2] || '', paramsCol), attr: a };
        if (!md.fmts.includes(pt)) {
          add(a.line.n, a.valueStart, a.valueStart + pt.length, 'error', 'SDP045', `Payload type ${pt} is not listed on the "m=" line (${md.fmts.join(' ')}).`);
        }
      } else if (a.name === 'mid') {
        if (counts.mid > 1) wholeLine(a.line, 'error', 'DUP01', 'A media section can only have one "a=mid" (RFC 5888).');
        else if (mids.has(v)) md.dupMid = { attr: a, first: mids.get(v) }; // reported in checkDuplication
        else { mids.set(v, md); md.mid = v; }
      } else if (a.name === 'ptime' || a.name === 'maxptime') {
        if (!/^\d+(\.\d+)?$/.test(v)) add(a.line.n, a.valueStart, a.line.text.length, 'error', 'SDP048', `"${a.name}" must be a number of milliseconds, e.g. 1 or 0.125.`);
      }
    }
    for (const name of ['rtpmap', 'ptime', 'mediaclk', 'ts-refclk', 'source-filter']) {
      if (counts[name] > 1 && name !== 'rtpmap') {
        const dup = md.attrs.filter((a) => a.name === name)[1];
        wholeLine(dup.line, 'warning', 'SDP049', `"a=${name}" appears more than once in this media section.`);
      }
    }

    // payload types
    if (/RTP\//.test(md.proto)) {
      for (const f of md.fmts) {
        if (!/^\d+$/.test(f) || +f > 127) { const c = fmtCol(f); add(ml.n, c, c + f.length, 'error', 'SDP051', `"${f}" is not an RTP payload type (0–127) (RFC 8866 §5.14).`); }
      }
    }
    if (md.fmts.length > 1) {
      const c = fmtCol(md.fmts[1]);
      add(ml.n, c, ml.text.length, 'info', 'ST10-06', 'An ST 2110 media description normally has exactly one payload type.');
    }
    for (const pt of md.fmts) {
      if (/^\d+$/.test(pt) && +pt >= 96 && +pt <= 127 && !md.rtpmap[pt]) {
        const c = fmtCol(pt);
        add(ml.n, c, c + pt.length, 'error', 'SDP050', `Dynamic payload type ${pt} has no "a=rtpmap:${pt} ..." line (RFC 8866 §6.6).`);
      }
    }

    const pt = md.fmts[0];
    const fmtp = md.fmtp[pt];
    for (const [p, r] of Object.entries(md.rtpmap)) {
      const f = md.fmtp[p];
      r.resolved = resolveEncoding(r.encoding, f ? f.params.map((x) => x.key) : []);
      checkRtpmapName(r, wholeLine, add);
    }
    const written = md.rtpmap[pt];
    const enc = written && written.resolved && ENCODINGS[written.resolved.name];
    if (!enc) continue; // not an ST 2110 payload: only the generic RFC checks apply
    if (enc.kind === 'audio' && !written.clock) continue; // no sample rate to check against
    // Check the rest of the stream as the format the rtpmap was meant to name.
    const rtpmap = { ...written, encoding: written.resolved.name, clock: written.clock || String(enc.clock) };
    md.enc = enc;
    md.encoding = rtpmap.encoding;
    const ra = rtpmap.attr;
    const clockStart = written.encStart + written.encoding.length + 1;

    if (!(+pt >= 96 && +pt <= 127)) {
      const c = fmtCol(pt);
      add(ml.n, c, c + pt.length, 'warning', 'ST10-02', `${enc.std} uses a dynamic payload type (96–127); ${pt} is a static one.`);
    }
    const expectedMedia = enc.kind === 'audio' ? 'audio' : 'video';
    if (md.type !== expectedMedia) {
      add(ml.n, 2, 2 + md.type.length, 'error', 'ST10-03', `"${rtpmap.encoding}" (${enc.std}) must be carried in an "m=${expectedMedia}" section.`,
        { title: `Change to m=${expectedMedia}`, start: 2, end: 2 + md.type.length, text: expectedMedia });
    }
    if (md.proto !== 'RTP/AVP' && md.proto !== 'RTP/SAVP') {
      add(ml.n, protoStart, protoStart + md.proto.length, 'error', 'ST10-04', 'ST 2110 streams use the "RTP/AVP" protocol (ST 2110-10 §6.2).');
    }
    if (enc.clock && written.clock && rtpmap.clock !== String(enc.clock)) {
      add(ra.line.n, clockStart, clockStart + rtpmap.clock.length, 'error', 'ST10-05', `"${rtpmap.encoding}" must use a ${enc.clock} Hz RTP clock (${enc.std}).`,
        { title: `Set clock rate to ${enc.clock}`, start: clockStart, end: clockStart + rtpmap.clock.length, text: String(enc.clock) });
    }

    checkClocks(md, session, media, wholeLine, add);
    checkSourceFilter(md, add);

    if (rtpmap.encoding === 'raw') checkVideo(md, fmtp, wholeLine, add);
    else if (enc.kind === 'audio') checkAudio(md, rtpmap, fmtp, clockStart, wholeLine, add);
    else if (rtpmap.encoding === 'smpte291') checkAnc(fmtp, add);
    else if (rtpmap.encoding === 'jxsv') checkJpegXs(md, fmtp, wholeLine, add);
    if (fmtp && enc.kind === 'anc') checkAncSsn(fmtp, wholeLine, add);
    if (fmtp && rtpmap.encoding !== 'raw') checkCommonParams(fmtp, add);
    if (fmtp) {
      const seenKeys = new Map();
      for (const p of fmtp.params) {
        if (p.key === 'DID_SDID') continue; // legitimately repeated
        const k = p.key.toLowerCase();
        if (seenKeys.has(k)) add(fmtp.attr.line.n, p.keyStart, p.keyEnd, 'error', 'FMTP01', `Parameter "${p.key}" appears more than once (RFC 6838 §4.3).`);
        seenKeys.set(k, p);
      }
    }
  }

  checkDuplication(session, media, mids, wholeLine, add);
  checkDestinations(media, add);
  checkSingleEssence(media, wholeLine);

  diags.sort((a, b) => a.line - b.line || a.start - b.start);
  return diags;
}

// ---------------------------------------------------------------- rtpmap encoding names

const ENCODING_LIST = 'raw (ST 2110-20), jxsv (ST 2110-22), L16 / L24 (ST 2110-30), AM824 (ST 2110-31), smpte291 (ST 2110-40)';

function checkRtpmapName(r, wholeLine, add) {
  const n = r.attr.line.n;
  const res = r.resolved;
  const enc = res && ENCODINGS[res.name];
  const vc2 = /2042|vc-?2/i.test(r.encoding)
    ? ' (ST 2042 is VC-2 compression. If the sender really sends VC-2, its RTP format is RFC 8450 "vc2/90000", which is not part of ST 2110.)' : '';
  const clockMissing = r.problem === 'clock';
  // The corrected "<encoding>/<clock>[/<channels>]" token, when we know enough to write it.
  const fixed = enc && (enc.clock || r.clock)
    ? `${res.name}/${r.clock || enc.clock}${r.channels ? `/${r.channels}` : ''}` : undefined;
  const fix = (title) => fixed && { title, start: r.encStart, end: r.tokenEnd, text: fixed };

  if (!res) {
    if (clockMissing) {
      add(n, r.encStart, r.tokenEnd, 'error', 'SDP043', `The clock rate is missing: rtpmap must be "a=rtpmap:<pt> <encoding>/<clock rate>[/<channels>]" (RFC 8866 §6.6).`);
    } else if (r.problem) {
      wholeLine(r.attr.line, 'error', 'SDP043', 'rtpmap must be "a=rtpmap:<pt> <encoding>/<clock rate>[/<channels>]" with single spaces (RFC 8866 §6.6).');
    }
    add(n, r.encStart, r.encStart + r.encoding.length, 'info', 'ST10-08',
      `"${r.encoding}" is not an ST 2110 encoding name, so only the generic SDP checks apply to this stream. ST 2110 uses ${ENCODING_LIST}.${vc2}`);
    return;
  }
  if (res.how === 'guess') {
    add(n, r.encStart, r.tokenEnd, 'error', 'ST10-07',
      `"${r.encoding}" is not an ST 2110 encoding name${clockMissing ? ' and the clock rate is missing' : ''}. ${res.why[0].toUpperCase()}${res.why.slice(1)}, `
      + `which is written "${fixed}".${vc2} The other checks on this stream assume ${fixed}.`,
      fix(`Change to "${fixed}"`));
    return;
  }
  if (res.how === 'case') {
    add(n, r.encStart, clockMissing ? r.tokenEnd : r.encStart + r.encoding.length, clockMissing ? 'error' : 'warning', 'ST10-07',
      `Write the encoding name as "${res.name}"${clockMissing ? ' and add the clock rate' : ''}. Names are case-insensitive in RFC 4855, but many ST 2110 receivers compare them exactly.`,
      clockMissing ? fix(`Change to "${fixed}"`) : { title: `Change to "${res.name}"`, start: r.encStart, end: r.encStart + r.encoding.length, text: res.name });
    return;
  }
  if (clockMissing) {
    add(n, r.encStart, r.tokenEnd, 'error', 'SDP043',
      enc.clock ? `The clock rate is missing: ${enc.std} needs "${fixed}" (RFC 8866 §6.6).`
        : `The sample rate and channel count are missing, e.g. "${res.name}/48000/2" (RFC 8866 §6.6, ST 2110-30 §6.1).`,
      fix(`Change to "${fixed}"`));
  } else if (r.problem) {
    wholeLine(r.attr.line, 'error', 'SDP043', 'rtpmap must be "a=rtpmap:<pt> <encoding>/<clock rate>[/<channels>]" with single spaces (RFC 8866 §6.6).');
  }
}

// ---------------------------------------------------------------- ST 2110-10 clocks

/** Edit that adds an attribute line to a media section: before the attributes that normally follow it, else at the end. */
function addAttrEdit(md, text, before) {
  const next = md.attrs.find((a) => before.includes(a.name));
  if (next) return insertBeforeEdit(next.line.n, text);
  const last = [...md.lines].reverse().find((l) => l.text.trim() !== '');
  return insertAfterEdit(last, text);
}

function checkClocks(md, session, media, wholeLine, add) {
  const find = (attrs, name) => attrs.filter((a) => a.name === name);
  const refclks = find(md.attrs, 'ts-refclk');
  const mediaclks = find(md.attrs, 'mediaclk');
  if (!refclks.length) {
    const sessionClk = find(session.attrs, 'ts-refclk')[0];
    // A PTP clock used by another stream of the same sender is the most likely right answer.
    const sibling = media.map((m) => ({ m, a: m.attrs.find((a) => a.name === 'ts-refclk' && (a.value || '').startsWith('ptp=')) })).find((x) => x.a);
    const copy = sessionClk || (sibling && sibling.a);
    const line = copy ? `a=ts-refclk:${copy.value}` : 'a=ts-refclk:ptp=IEEE1588-2008:traceable';
    const fix = {
      title: copy ? `Add "${line}" (${sessionClk ? 'from the session level' : `as on stream ${sibling.m.index}`})` : `Add "${line}" (then put in the real clock)`,
      edits: [addAttrEdit(md, line, ['mediaclk', 'mid'])],
      preferred: !!sessionClk,
    };
    if (sessionClk) {
      wholeLine(md.mLine, 'warning', 'ST10-10', 'ST 2110-10 §8.2 requires "a=ts-refclk" at media level; it is only given at session level.', fix);
    } else {
      wholeLine(md.mLine, 'error', 'ST10-11', 'Missing "a=ts-refclk" (reference clock), required by ST 2110-10 §8.2. Use the PTP grandmaster the sender is locked to, '
        + '"ptp=IEEE1588-2008:<GM-ID>:<domain>" (e.g. "ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127"), "ptp=IEEE1588-2008:traceable" if it is locked to a traceable PTP source, '
        + 'or "localmac=<MAC of the sending NIC>" if it is free-running.', fix);
    }
  }
  if (!mediaclks.length) {
    const fix = { title: 'Add "a=mediaclk:direct=0"', edits: [addAttrEdit(md, 'a=mediaclk:direct=0', ['ts-refclk', 'mid'])] };
    if (find(session.attrs, 'mediaclk').length) {
      wholeLine(md.mLine, 'warning', 'ST10-12', 'ST 2110-10 §8.1 requires "a=mediaclk" at media level; it is only given at session level.', fix);
    } else {
      wholeLine(md.mLine, 'error', 'ST10-13', 'Missing "a=mediaclk:direct=0", required by ST 2110-10 §8.1: the RTP clock counts from the PTP epoch with no offset.', fix);
    }
  }

  let usesPtp = false;
  for (const a of [...refclks, ...find(session.attrs, 'ts-refclk')]) {
    const v = a.value || '';
    const n = a.line.n, s = a.valueStart, end = a.line.text.length;
    if (v.startsWith('ptp=')) {
      usesPtp = true;
      const rest = v.slice(4), rs = s + 4;
      if (rest === 'traceable') {
        add(n, rs, end, 'error', 'ST10-14', 'Write "ptp=IEEE1588-2008:traceable"; a bare "ptp=traceable" is not valid RFC 7273 syntax (corrected in later editions of ST 2110-10).',
          { title: 'Use IEEE1588-2008:traceable', start: rs, end, text: 'IEEE1588-2008:traceable' });
        continue;
      }
      const m = /^(IEEE1588-2002|IEEE1588-2008|IEEE1588-2019|IEEE802\.1AS-2011)(?::(.*))?$/.exec(rest);
      if (!m) {
        const ver = rest.split(':')[0];
        add(n, rs, rs + ver.length, 'error', 'ST10-15', `Unknown PTP version "${ver}". ST 2110-10 uses "IEEE1588-2008".`,
          ver && suggest(ver, ['IEEE1588-2008']) ? { title: 'Use IEEE1588-2008', start: rs, end: rs + ver.length, text: 'IEEE1588-2008' } : undefined);
        continue;
      }
      if (m[1] !== 'IEEE1588-2008') {
        add(n, rs, rs + m[1].length, 'warning', 'ST10-16', `ST 2110-10 specifies PTP version "IEEE1588-2008" (SMPTE ST 2059-2); "${m[1]}" may not be understood by receivers.`);
      }
      const gs = rs + m[1].length + 1;
      if (m[2] === undefined) {
        add(n, rs, end, 'warning', 'ST10-17', 'Give the grandmaster identity and domain ("IEEE1588-2008:<GM-ID>:<domain>") or "IEEE1588-2008:traceable" (ST 2110-10 §8.2).');
      } else if (m[2] === 'traceable') {
        // fine
      } else {
        const g = /^([0-9A-Fa-f]{2}(?:-[0-9A-Fa-f]{2})*)(?::(.*))?$/.exec(m[2]);
        const octets = g ? g[1].split('-').length : 0;
        if (!g || octets !== 8) {
          const len = g ? g[1].length : m[2].split(':')[0].length;
          add(n, gs, gs + len, 'error', 'ST10-18', octets === 6
            ? 'The PTP grandmaster identity is a 64-bit EUI-64 (8 octets, e.g. "00-1D-C1-FF-FE-12-34-56"), not a 6-octet MAC address (RFC 7273 §4.8).'
            : 'The PTP grandmaster identity must be 8 hex octets separated by "-", e.g. "00-1D-C1-FF-FE-12-34-56" (RFC 7273 §4.8).');
        } else if (g[2] === undefined && m[1] === 'IEEE1588-2008') {
          add(n, gs, gs + g[1].length, 'error', 'ST10-26', 'A PTP domain number must follow the grandmaster identity: "IEEE1588-2008:<GM-ID>:<domain>" (ST 2110-10 §8.2).',
            { title: 'Add domain :127 (ST 2059-2 default)', start: gs + g[1].length, end: gs + g[1].length, text: ':127' });
        } else if (g[2] !== undefined) {
          const ds = gs + g[1].length + 1;
          if (g[2] === '') {
            add(n, ds - 1, ds, 'error', 'ST10-19', 'Trailing ":" without a PTP domain number (RFC 7273 §4.8).', { title: 'Remove trailing ":"', start: ds - 1, end: ds, text: '' });
          } else if (!/^\d+$/.test(g[2]) && !g[2].startsWith('domain-name=')) {
            add(n, ds, ds + g[2].length, 'error', 'ST10-20', 'The PTP domain must be a number 0–127 (RFC 7273 §4.8).');
          } else if (/^0\d/.test(g[2])) {
            add(n, ds, ds + g[2].length, 'error', 'ST10-20', 'The PTP domain must not have leading zeros (RFC 7273 §4.8).',
              { title: `Change to ${+g[2]}`, start: ds, end: ds + g[2].length, text: String(+g[2]) });
          } else if (/^\d+$/.test(g[2]) && +g[2] > 127) {
            add(n, ds, ds + g[2].length, 'error', 'ST10-20', `PTP domain ${g[2]} is out of range; it must be 0–127 (RFC 7273 §4.8).`);
          }
        }
      }
    } else if (v.startsWith('localmac=')) {
      const mac = v.slice(9);
      if (!/^[0-9A-Fa-f]{2}(-[0-9A-Fa-f]{2}){5}$/.test(mac)) {
        add(n, s + 9, end, 'error', 'ST10-21', 'localmac must be a MAC address written as 6 hex octets separated by "-", e.g. "CA-FE-01-CA-FE-02" (RFC 7273 §4.9).');
      }
    } else {
      add(n, s, end, 'error', 'ST10-22', 'ST 2110-10 §8.2 allows only "ptp=..." or "localmac=..." reference clocks.');
    }
  }

  for (const a of mediaclks) {
    const v = a.value || '';
    const m = /^direct=(\d+)(?: rate=\d+\/\d+)?$/.exec(v);
    if (m) {
      if (usesPtp && m[1] !== '0') {
        const s = a.valueStart + 7;
        add(a.line.n, s, s + m[1].length, 'error', 'ST10-23', 'With a PTP reference clock the media clock offset must be 0: "a=mediaclk:direct=0" (ST 2110-10 §7.4).',
          { title: 'Set offset to 0', start: s, end: s + m[1].length, text: '0' });
      }
    } else if (v === 'sender' || v.startsWith('sender')) {
      add(a.line.n, a.valueStart, a.line.text.length, 'warning', 'ST10-24', 'ST 2110-10 §8.1 says the media clock should be "direct=0" (directly referenced to PTP).');
    } else {
      add(a.line.n, a.valueStart, a.line.text.length, 'error', 'ST10-25', 'mediaclk must be "direct=<offset>" (RFC 7273 §5); ST 2110 uses "direct=0".');
    }
  }
}

// ---------------------------------------------------------------- RFC 4570 source-filter

function checkSourceFilter(md, add) {
  const filters = md.attrs.filter((x) => x.name === 'source-filter');
  if (md.conn && md.conn.valid && !filters.length) {
    const v4 = parseIPv4(md.conn.addr);
    const l = md.conn.line, s = md.conn.addrStart, e = s + md.conn.addr.length;
    if ((v4 && v4.octets[0] === 232) || /^ff3/i.test(md.conn.addr)) {
      add(l.n, s, e, 'error', 'ST10-30', 'Source-specific multicast (232.0.0.0/8, FF3x::) needs an "a=source-filter: incl ..." line naming the sender (ST 2110-10:2022 §8.4).');
    } else if (v4 && v4.multicast) {
      add(l.n, s, e, 'info', 'ST10-31', 'Multicast streams should have an "a=source-filter: incl ..." line so receivers can join source-specifically (ST 2110-10:2022 §8.4).');
    }
  }
  for (const a of md.attrs.filter((x) => x.name === 'source-filter')) {
    const v = a.value || '';
    const m = /^( ?)(incl|excl) IN (IP4|IP6|\*) (\S+)((?: \S+)+)$/.exec(v);
    if (!m) {
      add(a.line.n, a.valueStart, a.line.text.length, 'error', 'SF01', 'source-filter must be "a=source-filter: incl IN IP4 <destination> <source> ..." (RFC 4570 §3).');
      continue;
    }
    if (!m[1]) {
      add(a.line.n, a.valueStart - 1, a.valueStart + m[2].length, 'warning', 'SF05', 'RFC 4570 requires a space after "source-filter:" ("a=source-filter: incl ..."). Some receivers reject it without.',
        { title: 'Insert space', start: a.valueStart, end: a.valueStart, text: ' ' });
    }
    const dest = m[4];
    const ds = a.valueStart + m[1].length + m[2].length + 4 + m[3].length + 1;
    if (md.conn && md.conn.valid && dest !== '*' && dest !== md.conn.addr) {
      add(a.line.n, ds, ds + dest.length, 'warning', 'SF02', `Filter destination ${dest} does not match this stream's connection address ${md.conn.addr}.`,
        { title: `Use ${md.conn.addr}`, start: ds, end: ds + dest.length, text: md.conn.addr });
    }
    let pos = ds + dest.length;
    for (const src of m[5].trim().split(' ')) {
      const ss = a.line.text.indexOf(src, pos);
      pos = ss + src.length;
      const v4 = parseIPv4(src);
      if (v4 && !v4.valid) add(a.line.n, ss, ss + src.length, 'error', 'SDP022', `"${src}" is not a valid IPv4 address (octet above 255).`);
      else if (src === '0.0.0.0') {
        add(a.line.n, ss, ss + src.length, 'info', 'SF03', 'Source 0.0.0.0 is not a real sender address. Receivers using source-specific multicast (IGMPv3) need the actual source IP here.');
      } else if (v4 && v4.multicast) {
        add(a.line.n, ss, ss + src.length, 'error', 'SF04', 'The source address of a source-filter must be the unicast address of the sender.');
      }
    }
  }
}

// ---------------------------------------------------------------- ST 2110-20 video

function checkVideo(md, fmtp, wholeLine, add) {
  if (!fmtp) {
    wholeLine(md.mLine, 'error', 'ST20-01', 'Missing "a=fmtp" line; ST 2110-20 video must describe its format (ST 2110-20 §7.1).');
    return;
  }
  const n = fmtp.attr.line.n;
  const params = {};
  const known = Object.keys(VIDEO_PARAMS);
  for (const p of fmtp.params) {
    const def = VIDEO_PARAMS[p.key];
    if (!def) {
      const s = suggest(p.key, known);
      if (s) {
        add(n, p.keyStart, p.keyEnd, 'warning', 'ST20-02', `Unknown parameter "${p.key}". Did you mean "${s}"?`,
          { title: `Change to "${s}"`, start: p.keyStart, end: p.keyEnd, text: s });
        if (!(s in params)) params[s] = { ...p, key: s };
      } else {
        add(n, p.keyStart, p.keyEnd, 'hint', 'ST20-03', `"${p.key}" is not an ST 2110-20 / -21 parameter (vendor extension?). Receivers ignore it.`);
      }
      continue;
    }
    if (!(p.key in params)) params[p.key] = p;
    if (def.flag) {
      if (p.value !== undefined) {
        add(n, p.keyStart, p.valEnd, 'error', 'ST20-04', `"${p.key}" is a name-only flag and takes no value (ST 2110-20 §7.3).`,
          { title: `Write "${p.key}" without a value`, start: p.keyStart, end: p.valEnd, text: p.key });
      }
      continue;
    }
    if (p.value === undefined || p.value === '') {
      add(n, p.keyStart, p.keyEnd, 'error', 'ST20-05', `"${p.key}" needs a value ("${p.key}=<value>").`);
      continue;
    }
    const vs = p.valStart, ve = p.valEnd, val = p.value;
    if (def.values && !(val in def.values)) {
      const s = suggest(val, Object.keys(def.values));
      add(n, vs, ve, 'error', 'ST20-06', `"${val}" is not a valid ${p.key}. Allowed: ${Object.keys(def.values).join(', ')}.` + (s ? ` Did you mean "${s}"?` : ''),
        s ? { title: `Change to "${s}"`, start: vs, end: ve, text: s } : undefined);
    }
    if (def.int) {
      if (!/^[1-9]\d*$/.test(val)) add(n, vs, ve, 'error', 'ST20-07', `${p.key} must be a positive integer (ST 2110-20 §7.2).`);
      else if (+val < def.int[0] || +val > def.int[1]) add(n, vs, ve, 'error', 'ST20-07', `${p.key} must be ${def.int[0]}–${def.int[1]} (ST 2110-20 §7.2).`);
    }
    if (p.key === 'exactframerate') checkFrameRate(n, p, add);
    if (p.key === 'PAR') {
      const m = /^([1-9]\d*):([1-9]\d*)$/.exec(val);
      if (!m) add(n, vs, ve, 'error', 'ST20-12', 'PAR must be "<width>:<height>" with integers, e.g. "12:11" (ST 2110-20 §7.3).');
      else {
        const g = gcd(+m[1], +m[2]);
        if (g > 1) {
          add(n, vs, ve, 'error', 'ST20-12', `PAR must use the smallest integers: "${m[1] / g}:${m[2] / g}" (ST 2110-20 §7.3).`,
            { title: `Change to ${m[1] / g}:${m[2] / g}`, start: vs, end: ve, text: `${m[1] / g}:${m[2] / g}` });
        }
      }
    }
    if (p.key === 'MAXUDP' && !(/^[1-9]\d*$/.test(val) && +val >= 20 && +val <= 8960)) {
      add(n, vs, ve, 'error', 'ST10-32', 'MAXUDP must be an integer 20–8960 (1460 = standard, 8960 = extended UDP size limit) (ST 2110-10 §8.4).');
    }
    if (p.key === 'TSDELAY' && !/^\d+$/.test(val)) add(n, vs, ve, 'error', 'ST10-33', 'TSDELAY must be a non-negative integer number of microseconds (ST 2110-10:2022 §8.7).');
    if (p.key === 'TROFF' && !/^\d+(\.\d+)?$/.test(val)) add(n, vs, ve, 'error', 'ST21-01', 'TROFF must be a non-negative number of microseconds (ST 2110-21 §8.2).');
    if (p.key === 'CMAX' && !/^[1-9]\d*$/.test(val)) add(n, vs, ve, 'error', 'ST21-02', 'CMAX must be a positive integer (ST 2110-21 §8.2).');
  }

  const fmtpName = { start: 2, end: 6 }; // "fmtp" on the a= line
  const missing = known.filter((k) => VIDEO_PARAMS[k].required && !(k in params));
  const needs2022 = ['colorimetry', 'TCS'].map((k) => params[k] && params[k].value).find((v) => v === 'ALPHA' || v === 'ST2115LOGS3');
  if (missing.length) {
    const lineText = fmtp.attr.line.text;
    // PM and SSN have a safe usual value; the others describe the picture and only the sender knows them.
    const defaults = { PM: '2110GPM', SSN: needs2022 ? 'ST2110-20:2022' : 'ST2110-20:2017' };
    const addable = missing.filter((k) => defaults[k]).map((k) => `${k}=${defaults[k]};`);
    const end = lineText.trimEnd().length;
    const sep = /;$/.test(lineText.trimEnd()) ? ' ' : '; ';
    add(n, fmtpName.start, fmtpName.end, 'error', 'ST20-13',
      `Missing required ST 2110-20 parameter${missing.length > 1 ? 's' : ''} (ST 2110-20 §7.2): ${missing.map((k) => MISSING_HELP[k] || k).join('; ')}.`,
      addable.length ? { title: `Add ${addable.join(' ')}`, start: end, end, text: `${sep}${addable.join(' ')}` } : undefined);
  }
  if (!('TP' in params)) {
    add(n, fmtpName.start, fmtpName.end, 'warning', 'ST21-03', 'Missing "TP" (sender type: 2110TPN, 2110TPNL or 2110TPW), required for ST 2110-21 senders (ST 2110-21 §8.1).');
  }
  const ssn = params.SSN && params.SSN.value;
  if (ssn === 'ST2110-20:2017' && needs2022) {
    add(n, params.SSN.valStart, params.SSN.valEnd, 'error', 'ST20-19', `"${needs2022}" was introduced in ST 2110-20:2022, so SSN must be "ST2110-20:2022".`,
      { title: 'Change to ST2110-20:2022', start: params.SSN.valStart, end: params.SSN.valEnd, text: 'ST2110-20:2022' });
  } else if (ssn === 'ST2110-20:2022' && !needs2022) {
    add(n, params.SSN.valStart, params.SSN.valEnd, 'warning', 'ST20-20', 'ST 2110-20:2022 asks senders to keep signalling "ST2110-20:2017" unless they use a 2022 feature (colorimetry=ALPHA or TCS=ST2115LOGS3), so older receivers accept the stream.',
      { title: 'Change to ST2110-20:2017', start: params.SSN.valStart, end: params.SSN.valEnd, text: 'ST2110-20:2017' });
  }
  if ('segmented' in params && !('interlace' in params)) {
    add(n, params.segmented.keyStart, params.segmented.keyEnd, 'error', 'ST20-14', '"segmented" (PsF) is only valid together with "interlace" (ST 2110-20 §7.3).');
  }
  const col = params.colorimetry && params.colorimetry.value;
  if (col === 'BT2100') {
    if (!params.RANGE) {
      add(n, params.colorimetry.valStart, params.colorimetry.valEnd, 'warning', 'ST20-15', 'With colorimetry=BT2100 the RANGE parameter should also be signalled (ST 2110-20 §7.5).');
    } else if (params.RANGE.value === 'FULLPROTECT') {
      add(n, params.RANGE.valStart, params.RANGE.valEnd, 'error', 'ST20-16', 'With colorimetry=BT2100 RANGE must be NARROW or FULL (ST 2110-20 §7.3).');
    }
  }
  const sampling = params.sampling && params.sampling.value;
  const w = params.width && +params.width.value, h = params.height && +params.height.value;
  if (sampling && /4:2:[20]$/.test(sampling) && w && w % 2) {
    add(n, params.width.valStart, params.width.valEnd, 'error', 'ST20-17', `${sampling} subsamples chroma horizontally, so width must be even.`);
  }
  if (sampling && /4:2:0$/.test(sampling) && h && h % 2) {
    add(n, params.height.valStart, params.height.valEnd, 'error', 'ST20-17', `${sampling} subsamples chroma vertically, so height must be even.`);
  }
  if ('interlace' in params && h && h % 2 && !('segmented' in params)) {
    add(n, params.height.valStart, params.height.valEnd, 'warning', 'ST20-18', 'Interlaced video normally has an even frame height (two equal fields).');
  }
  checkVideoBandwidth(md, params, add);
}

const MISSING_HELP = {
  sampling: 'sampling (colour sampling, e.g. YCbCr-4:2:2)',
  depth: 'depth (bits per sample, e.g. 10)',
  width: 'width (active pixels per line, e.g. 1920)',
  height: 'height (active lines per frame, e.g. 1080)',
  exactframerate: 'exactframerate (frames per second, e.g. 25 or 30000/1001)',
  colorimetry: 'colorimetry (e.g. BT709)',
  PM: 'PM (packing mode: 2110GPM, or 2110BPM if the sender uses block packing)',
  SSN: 'SSN (edition of ST 2110-20 the stream follows: ST2110-20:2017)',
};

/** Samples per pixel for each sampling structure. */
const SAMPLES_PER_PIXEL = { '4:4:4': 3, '4:2:2': 2, '4:2:0': 1.5 };

/** b=AS must leave room for the uncompressed picture: anything lower means the numbers do not describe the same stream. */
function checkVideoBandwidth(md, params, add) {
  const b = md.lines.find((l) => l.type === 'b' && /^AS:\d+$/.test(l.value));
  const get = (k) => params[k] && params[k].value;
  const sampling = get('sampling'), depth = get('depth'), w = +get('width'), h = +get('height');
  const fr = /^([1-9]\d*)(?:\/([1-9]\d*))?$/.exec(get('exactframerate') || '');
  if (!b || !sampling || !depth || !w || !h || !fr) return;
  const spp = sampling === 'KEY' ? 1 : ['RGB', 'XYZ'].includes(sampling) ? 3 : SAMPLES_PER_PIXEL[sampling.slice(-5)];
  const bits = parseInt(depth, 10);
  if (!spp || !bits) return;
  const fps = +fr[1] / (fr[2] ? +fr[2] : 1);
  const payloadKbps = (w * h * spp * bits * fps) / 1000;
  const declared = +b.value.slice(3);
  if (declared >= payloadKbps * 0.98) return;
  const suggested = Math.ceil((payloadKbps * 1.05) / 1000) * 1000; // about 5 % for RTP/UDP/IP headers
  const mbps = (k) => (k >= 1e6 ? `${(k / 1e6).toFixed(2)} Gbit/s` : `${Math.round(k / 1000)} Mbit/s`);
  const fpsText = Number.isInteger(fps) ? String(fps) : fps.toFixed(2);
  const s = 2 + 3; // after "b=AS:"
  add(b.n, s, b.text.length, 'warning', 'ST20-21',
    `b=AS:${declared} (${mbps(declared)}) is less than the uncompressed picture alone: ${w}×${h} ${sampling} ${bits}-bit at ${fpsText} fps is about ${mbps(payloadKbps)} before packet headers. `
    + 'Either the bandwidth is wrong (receivers and network controllers use it to reserve capacity), or the stream is compressed and is not ST 2110-20 "raw" video. '
    + `With about 5 % for RTP/UDP/IP headers, b=AS:${suggested} would fit.`,
    { title: `Change to b=AS:${suggested}`, start: s, end: b.text.length, text: String(suggested), preferred: false });
}

// ---------------------------------------------------------------- ST 2110-30 / -31 audio

function checkAudio(md, rtpmap, fmtp, clockStart, wholeLine, add) {
  const ra = rtpmap.attr;
  const n = ra.line.n;
  const enc = ENCODINGS[rtpmap.encoding];
  if (!AUDIO_RATES.includes(rtpmap.clock)) {
    add(n, clockStart, clockStart + rtpmap.clock.length, 'error', 'ST30-01', `Audio sample rate must be 44100, 48000 or 96000 Hz (ST 2110-30 §6.1, AES67 §7.1); got ${rtpmap.clock}.`);
  } else if (rtpmap.clock === '44100' && rtpmap.encoding !== 'L16') {
    add(n, clockStart, clockStart + rtpmap.clock.length, 'warning', 'ST30-02', `${rtpmap.encoding}/44100 is outside the ST 2110-30 conformance levels (AES67 §7.1 only covers L16 at 44.1 kHz).`);
  } else if (rtpmap.clock === '96000' && rtpmap.encoding === 'L16') {
    add(n, clockStart, clockStart + rtpmap.clock.length, 'warning', 'ST30-02', 'L16/96000 is outside the ST 2110-30 conformance levels (AES67 §7.1).');
  }
  const chStart = clockStart + rtpmap.clock.length + 1;
  if (rtpmap.channels === undefined) {
    add(n, clockStart, clockStart + rtpmap.clock.length, 'warning', 'ST30-03', `Channel count missing ("${rtpmap.encoding}/${rtpmap.clock}/<channels>"); it defaults to 1 (RFC 3551).`);
  } else if (+rtpmap.channels < 1 || +rtpmap.channels > 64) {
    add(n, chStart, chStart + rtpmap.channels.length, 'error', 'ST30-04', 'ST 2110-30 streams carry 1–64 channels.');
  }
  const channels = +(rtpmap.channels || 1);

  if (rtpmap.encoding === 'AM824' && rtpmap.channels !== undefined && +rtpmap.channels % 2) {
    add(n, chStart, chStart + rtpmap.channels.length, 'error', 'ST31-01', 'AM824 carries AES3 subframe pairs, so the channel count must be even (ST 2110-31 §6.1).');
  }
  const ptimeAttr = md.attrs.find((a) => a.name === 'ptime');
  if (ptimeAttr && rtpmap.encoding === 'AM824') {
    const allowed = rtpmap.clock === '44100' ? [1.09, 0.14, 0.09] : [1, 0.12, 0.08];
    if (!allowed.includes(+ptimeAttr.value)) {
      add(ptimeAttr.line.n, ptimeAttr.valueStart, ptimeAttr.line.text.length, 'error', 'ST31-02', `ST 2110-31 packet times at ${rtpmap.clock} Hz are ${allowed.join(', ')} ms (ST 2110-31 §6.1).`);
    }
  }
  if (!ptimeAttr) {
    wholeLine(md.mLine, 'error', 'ST30-05', 'Missing "a=ptime" (packet time), required by ST 2110-30 §6.2.1: "a=ptime:1" (1 ms) or "a=ptime:0.125" (125 µs).');
  } else if (/^\d+(\.\d+)?$/.test(ptimeAttr.value) && AUDIO_RATES.includes(rtpmap.clock)) {
    const ptime = +ptimeAttr.value;
    const rate = +rtpmap.clock;
    const exact = (ptime * rate) / 1000;
    // 1/3 ms ("0.333") is conventionally written rounded; allow a small tolerance.
    const samples = enc.bytes === 4 || Math.abs(exact - Math.round(exact)) < 0.05 * Math.max(1, exact / 16) ? Math.round(exact) : null;
    const ps = ptimeAttr.valueStart, pe = ptimeAttr.line.text.length;
    if (!samples) {
      add(ptimeAttr.line.n, ps, pe, 'warning', 'ST30-06', `ptime ${ptime} ms gives ${exact.toFixed(2)} samples per packet at ${rate} Hz; it should be a whole number. Typical values: 1 or 0.125.`);
    } else {
      if (rtpmap.encoding !== 'AM824' && ![1, 0.125, 0.25, 0.333, 4].includes(ptime)) {
        add(ptimeAttr.line.n, ps, pe, 'info', 'ST30-07', `ptime ${ptime} is not one of the ST 2110-30 / AES67 packet times (1 ms for levels A/B, 0.125 ms for level C).`);
      }
      const payload = samples * channels * enc.bytes;
      if (payload + RTP_HEADER > UDP_LIMIT) {
        add(ptimeAttr.line.n, ps, pe, 'error', 'ST30-08',
          `${samples} samples × ${channels} ch × ${enc.bytes} bytes = ${payload} bytes per packet, which exceeds the ST 2110-10 standard UDP size limit (${UDP_LIMIT} bytes incl. RTP header). Use a shorter ptime or fewer channels.`);
      }
    }
  }

  const fc = md.attrs.find((a) => a.name === 'framecount');
  if (fc) {
    const rate = +rtpmap.clock;
    const expected = ptimeAttr && /^\d+(\.\d+)?$/.test(ptimeAttr.value) && AUDIO_RATES.includes(rtpmap.clock)
      ? Math.round((+ptimeAttr.value * rate) / 1000) : undefined;
    const del = { title: 'Delete "a=framecount"', edits: [deleteLineEdit(md.docLines, fc.line.n)] };
    const what = 'a=framecount is not part of ST 2110-30, AES67 or RFC 8866 (some RAVENNA devices add it); ST 2110 receivers take the packet size from a=ptime';
    if (expected !== undefined && /^\d+$/.test(fc.value || '') && +fc.value !== expected) {
      add(fc.line.n, fc.valueStart, fc.line.text.length, 'warning', 'ST30-12',
        `a=framecount:${fc.value} does not match a=ptime:${ptimeAttr.value}, which gives ${expected} samples per packet at ${rate} Hz. ${what}, so correct or delete it.`, del);
    } else {
      add(fc.line.n, 0, fc.line.text.length, 'info', 'ST30-12', `${what}${expected !== undefined ? ` (${expected} samples per packet here)` : ''}. It does no harm, but it is not needed.`, del);
    }
  }

  if (fmtp) {
    const co = fmtp.params.find((p) => p.key === 'channel-order');
    if (co && co.value) {
      const m = /^SMPTE2110\.\(([^)]*)\)$/.exec(co.value);
      if (!m) {
        if (co.value.startsWith('SMPTE2110')) {
          add(fmtp.attr.line.n, co.valStart, co.valEnd, 'error', 'ST30-09', 'channel-order must look like "SMPTE2110.(51,ST)" (ST 2110-30 §6.2.2).');
        }
      } else {
        let total = 0, pos = co.valStart + 'SMPTE2110.('.length;
        for (const sym of m[1].split(',')) {
          const g = (sym !== 'AES3' || rtpmap.encoding === 'AM824') && channelGroup(sym);
          if (!g) {
            add(fmtp.attr.line.n, pos, pos + Math.max(sym.length, 1), 'error', 'ST30-10', `Unknown channel group "${sym}". Use M, DM, ST, LtRt, 51, 71, 222, SGRP, U01–U64${rtpmap.encoding === 'AM824' ? ' or AES3' : ''} (ST 2110-30 §6.2.2).`);
            total = NaN;
          } else total += g[0];
          pos += sym.length + 1;
        }
        if (!Number.isNaN(total) && rtpmap.channels !== undefined && total !== channels) {
          add(fmtp.attr.line.n, co.valStart, co.valEnd, 'error', 'ST30-11', `channel-order describes ${total} channel${total === 1 ? '' : 's'} but rtpmap declares ${channels}.`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------- ST 2110-40 ancillary data

const ANC_PARAMS = new Set(['DID_SDID', 'VPID_Code', 'SSN', 'TM', 'exactframerate', 'interlace', 'segmented', 'MAXUDP', 'TSMODE', 'TSDELAY', 'TP', 'TROFF']);

function checkAnc(fmtp, add) {
  if (!fmtp) return;
  const n = fmtp.attr.line.n;
  const lineText = fmtp.attr.line.text;
  for (const p of fmtp.params) {
    if (!ANC_PARAMS.has(p.key)) {
      const s = suggest(p.key, [...ANC_PARAMS]);
      if (s) {
        add(n, p.keyStart, p.keyEnd, 'warning', 'ST40-07', `Unknown parameter "${p.key}". Did you mean "${s}"?`, { title: `Change to "${s}"`, start: p.keyStart, end: p.keyEnd, text: s });
      } else {
        const picture = ['width', 'height', 'sampling', 'depth', 'colorimetry'].includes(p.key);
        add(n, p.keyStart, p.valEnd !== undefined ? p.valEnd : p.keyEnd, picture ? 'info' : 'hint', 'ST40-07',
          picture ? `"${p.key}" describes a picture, but this is an ANC data stream (smpte291): ST 2110-40 and RFC 8331 do not define it and receivers ignore it. Delete it.`
            : `"${p.key}" is not an ST 2110-40 / RFC 8331 parameter (vendor extension?). Receivers ignore it.`,
          picture ? { title: `Delete "${p.key}"`, edits: [removeParamEdit(lineText, n, p)] } : undefined);
      }
    }
    if (p.key === 'DID_SDID' && !/^\{0x[0-9A-Fa-f]{1,2},0x[0-9A-Fa-f]{1,2}\}$/.test(p.value || '')) {
      add(n, p.valStart || p.keyStart, p.valEnd || p.keyEnd, 'error', 'ST40-01', 'DID_SDID must be "{0xDID,0xSDID}", e.g. "{0x41,0x01}" (ST 2110-40).');
    }
    if (p.key === 'VPID_Code' && !(/^\d+$/.test(p.value || '') && +p.value <= 255)) {
      add(n, p.valStart || p.keyStart, p.valEnd || p.keyEnd, 'error', 'ST40-02', 'VPID_Code must be an integer 0–255 (byte 1 of the SMPTE ST 352 payload ID).');
    }
  }
}

// ---------------------------------------------------------------- ST 2022-7 duplication (RFC 7104)

function checkDuplication(session, media, mids, wholeLine, add) {
  const dups = media.filter((m) => m.dupMid);
  const crossEssence = dups.some((m) => mediaEssence(m).key !== mediaEssence(m.dupMid.first).key);
  const uniqueFix = crossEssence ? uniqueMidsFix(session, media) : undefined;
  const groupLine = session.attrs.find((a) => a.name === 'group' && /^DUP /.test(a.value || ''));
  for (const m of dups) {
    const { attr, first } = m.dupMid;
    const v = attr.value || '';
    const firstMid = first.attrs.find((a) => a.name === 'mid');
    const e1 = mediaEssence(first), e2 = mediaEssence(m);
    const related = [{ line: firstMid.line.n, start: firstMid.valueStart, end: firstMid.line.text.length, message: `"a=mid:${v}" is first used here, by stream ${first.index} (${e1.text}).` }];
    if (e1.key !== e2.key) {
      add(attr.line.n, attr.valueStart, attr.line.text.length, 'error', 'DUP02',
        `Media ID "${v}" is already used by stream ${first.index} (${e1.text}); this is stream ${m.index} (${e2.text}). `
        + `mids must be unique within a file (RFC 5888), so ${groupLine ? `"${groupLine.line.text}"` : 'a DUP group'} cannot tell which streams are ST 2022-7 copies of each other. `
        + 'This file bundles several essences that reuse the same mids. Either split it into one SDP file per essence (one sender per file, as ST 2110 and NMOS IS-05 expect), '
        + 'or give each essence its own mids and its own "a=group:DUP" line.', uniqueFix, related);
    } else {
      add(attr.line.n, attr.valueStart, attr.line.text.length, 'error', 'DUP02',
        `Media ID "${v}" is already used by stream ${first.index}; mids must be unique within a file (RFC 5888). Give this stream its own mid.`, undefined, related);
    }
  }

  const groupedTogether = new Set();
  for (const a of session.attrs.filter((x) => x.name === 'group')) {
    const v = a.value || '';
    const parts = v.split(' ').filter(Boolean);
    const [semantics, ...ids] = parts;
    if (!semantics) { wholeLine(a.line, 'error', 'DUP03', 'group needs semantics and media IDs, e.g. "a=group:DUP primary secondary" (RFC 5888).'); continue; }
    if (semantics !== 'DUP') continue;
    if (ids.length < 2) wholeLine(a.line, 'error', 'DUP04', 'A DUP group needs at least two media IDs (RFC 7104).');
    let pos = a.valueStart + semantics.length;
    const legs = [];
    for (const id of ids) {
      const s = a.line.text.indexOf(id, pos);
      pos = s + id.length;
      const md = mids.get(id);
      if (!md) add(a.line.n, s, s + id.length, 'error', 'DUP05', `No media section has "a=mid:${id}".`);
      else legs.push(md);
    }
    legs.forEach((x) => legs.forEach((y) => x !== y && groupedTogether.add(`${x.index}:${y.index}`)));

    // All legs of an ST 2022-7 group must carry identical streams.
    const [ref, ...others] = legs.filter((l) => l.fmts);
    for (const leg of others) compareLegs(ref, leg, add);
  }
  for (const md of media) {
    if (md.attrs.some((a) => a.name === 'mid') || !session.attrs.some((a) => a.name === 'group' && (a.value || '').startsWith('DUP'))) continue;
    if (media.length > 1) wholeLine(md.mLine, 'warning', 'DUP06', 'This stream has no "a=mid", so it cannot be part of the DUP group.');
  }
  media.groupedTogether = groupedTogether;
}

function compareLegs(ref, leg, add) {
  const label = (m) => (m.mid ? `"${m.mid}"` : `stream ${m.index}`);
  const diff = (line, start, end, what) => add(line, start, end, 'warning', 'DUP07',
    `ST 2022-7 legs must carry identical streams, but ${label(leg)} differs from ${label(ref)}: ${what}.`);
  if (ref.type !== leg.type) diff(leg.mLine.n, 2, 2 + leg.type.length, `media "${leg.type}" vs "${ref.type}"`);
  const r1 = ref.rtpmap[ref.fmts[0]], r2 = leg.rtpmap[leg.fmts[0]];
  if (r1 && r2) {
    const fmt = (r) => [r.encoding, r.clock, r.channels].filter(Boolean).join('/');
    if (fmt(r1) !== fmt(r2)) diff(r2.attr.line.n, r2.attr.valueStart, r2.attr.line.text.length, `rtpmap "${fmt(r2)}" vs "${fmt(r1)}"`);
  }
  const f1 = ref.fmtp[ref.fmts[0]], f2 = leg.fmtp[leg.fmts[0]];
  if (f1 && f2) {
    const map1 = new Map(f1.params.map((p) => [p.key, p.value]));
    const map2 = new Map(f2.params.map((p) => [p.key, p.value]));
    for (const p of f2.params) {
      if (map1.has(p.key) && map1.get(p.key) !== p.value) {
        diff(f2.attr.line.n, p.valStart || p.keyStart, p.valEnd || p.keyEnd, `${p.key}=${p.value ?? '(flag)'} vs ${p.key}=${map1.get(p.key) ?? '(flag)'}`);
      }
    }
    const onlyRef = [...map1.keys()].filter((k) => !map2.has(k));
    const onlyLeg = [...map2.keys()].filter((k) => !map1.has(k));
    if (onlyRef.length || onlyLeg.length) {
      const parts = [];
      if (onlyLeg.length) parts.push(`only ${label(leg)} has ${onlyLeg.join(', ')}`);
      if (onlyRef.length) parts.push(`only ${label(ref)} has ${onlyRef.join(', ')}`);
      diff(f2.attr.line.n, 2, 6, parts.join('; '));
    }
  } else if (!!f1 !== !!f2) {
    diff(leg.mLine.n, 0, leg.mLine.text.length, 'only one of them has an fmtp line');
  }
  const pt1 = ref.attrs.find((a) => a.name === 'ptime'), pt2 = leg.attrs.find((a) => a.name === 'ptime');
  if (pt1 && pt2 && pt1.value !== pt2.value) diff(pt2.line.n, pt2.valueStart, pt2.line.text.length, `ptime ${pt2.value} vs ${pt1.value}`);
}

// ---------------------------------------------------------------- destination clashes

function checkDestinations(media, add) {
  const seen = new Map();
  for (const md of media) {
    if (!md.conn || md.port === undefined || !isMulticast(md.conn.addr)) continue;
    const key = `${md.conn.addr}:${md.port}`;
    const prev = seen.get(key);
    if (prev && !(media.groupedTogether && media.groupedTogether.has(`${prev.index}:${md.index}`))) {
      const l = md.c.length ? md.conn.line : md.mLine;
      const s = md.c.length ? md.conn.addrStart : 0;
      add(l.n, s, s + (md.c.length ? md.conn.addr.length : l.text.length), 'warning', 'SDP060',
        `Stream ${md.index} uses the same destination ${key} as stream ${prev.index}; receivers cannot tell them apart.`);
    } else if (!prev) seen.set(key, md);
  }
}

// ---------------------------------------------------------------- shared parameter checks

function checkFrameRate(n, p, add) {
  const vs = p.valStart, ve = p.valEnd;
  const m = /^([1-9]\d*)(?:\/([1-9]\d*))?$/.exec(p.value || '');
  if (!m) {
    add(n, vs || p.keyStart, ve || p.keyEnd, 'error', 'ST20-08', 'exactframerate must be an integer ("50") or a ratio of integers ("60000/1001") (ST 2110-20 §7.2).');
    return;
  }
  if (!m[2]) return;
  const [num, den] = [+m[1], +m[2]];
  const g = gcd(num, den);
  if (num % den === 0) {
    add(n, vs, ve, 'error', 'ST20-09', `Integer frame rates must be written as an integer: "${num / den}" (ST 2110-20 §7.2).`,
      { title: `Change to ${num / den}`, start: vs, end: ve, text: String(num / den) });
  } else if (g !== 1) {
    add(n, vs, ve, 'error', 'ST20-10', `The ratio must use the smallest integers: "${num / g}/${den / g}" (ST 2110-20 §7.2).`,
      { title: `Change to ${num / g}/${den / g}`, start: vs, end: ve, text: `${num / g}/${den / g}` });
  }
  if (den > num) add(n, vs, ve, 'warning', 'ST20-11', 'Frame rate below 1 fps: are numerator and denominator swapped?');
}

function checkEnum(n, p, allowed, code, ref, add) {
  if (p.value === undefined || allowed.includes(p.value)) return;
  const s = suggest(p.value, allowed);
  add(n, p.valStart, p.valEnd, 'error', code, `"${p.value}" is not a valid ${p.key}. Allowed: ${allowed.join(', ')} (${ref}).` + (s ? ` Did you mean "${s}"?` : ''),
    s ? { title: `Change to "${s}"`, start: p.valStart, end: p.valEnd, text: s } : undefined);
}

/** MAXUDP / TSMODE / TSDELAY / TP / TROFF apply to every ST 2110 payload. */
function checkCommonParams(fmtp, add) {
  const n = fmtp.attr.line.n;
  for (const p of fmtp.params) {
    if (p.value === undefined) continue;
    if (p.key === 'MAXUDP' && !(/^[1-9]\d*$/.test(p.value) && +p.value >= 20 && +p.value <= 8960)) {
      add(n, p.valStart, p.valEnd, 'error', 'ST10-32', 'MAXUDP must be an integer 20–8960 (1460 = standard, 8960 = extended UDP size limit) (ST 2110-10 §8.4).');
    }
    if (p.key === 'TSMODE') checkEnum(n, p, ['SAMP', 'NEW', 'PRES'], 'ST10-33', 'ST 2110-10:2022 §8.7', add);
    if (p.key === 'TSDELAY' && !/^\d+$/.test(p.value)) add(n, p.valStart, p.valEnd, 'error', 'ST10-33', 'TSDELAY must be a non-negative integer number of microseconds (ST 2110-10:2022 §8.7).');
    if (p.key === 'TP') checkEnum(n, p, ['2110TPN', '2110TPNL', '2110TPW'], 'ST21-04', 'ST 2110-21 §8.1', add);
    if (p.key === 'TROFF' && !/^\d+(\.\d+)?$/.test(p.value)) add(n, p.valStart, p.valEnd, 'error', 'ST21-01', 'TROFF must be a non-negative number of microseconds (ST 2110-21 §8.2).');
  }
}

// ---------------------------------------------------------------- ST 2110-22 / RFC 9134 JPEG XS

function checkJpegXs(md, fmtp, wholeLine, add) {
  if (!fmtp) {
    wholeLine(md.mLine, 'error', 'ST22-01', 'Missing "a=fmtp" line; JPEG XS streams must signal format parameters (RFC 9134 §7.1).');
  } else {
    const n = fmtp.attr.line.n;
    const params = Object.fromEntries(fmtp.params.map((p) => [p.key, p]));
    const missing = ['width', 'height', 'TP', 'packetmode'].filter((k) => !params[k]);
    if (missing.length) add(n, 2, 6, 'error', 'ST22-02', `Missing required parameter${missing.length > 1 ? 's' : ''}: ${missing.join(', ')} (ST 2110-22 §7.2, RFC 9134 §7.1).`);
    for (const p of fmtp.params) {
      const ref = 'RFC 9134 §7.1';
      if (p.key === 'width' || p.key === 'height') {
        if (!/^[1-9]\d*$/.test(p.value || '') || +p.value > 32767) add(n, p.valStart || p.keyStart, p.valEnd || p.keyEnd, 'error', 'ST20-07', `${p.key} must be an integer 1–32767 (ST 2110-22 §7.2).`);
      } else if (p.key === 'packetmode' || p.key === 'transmode') checkEnum(n, p, ['0', '1'], 'ST22-05', ref, add);
      else if (p.key in JXSV) checkEnum(n, p, JXSV[p.key], 'ST22-05', p.key === 'SSN' ? 'ST 2110-22:2022 §7.2' : ref, add);
      else if (p.key === 'depth' && !/^[1-9]\d*$/.test(p.value || '')) add(n, p.valStart || p.keyStart, p.valEnd || p.keyEnd, 'error', 'ST22-05', `depth must be a positive integer (${ref}).`);
      else if (p.key === 'RANGE') checkEnum(n, p, params.colorimetry && params.colorimetry.value === 'BT2100' ? ['NARROW', 'FULL'] : ['NARROW', 'FULLPROTECT', 'FULL'], 'ST22-05', ref, add);
      else if ((p.key === 'interlace' || p.key === 'segmented') && p.value !== undefined) {
        add(n, p.keyStart, p.valEnd, 'error', 'ST20-04', `"${p.key}" is a name-only flag and takes no value (${ref}).`,
          { title: `Write "${p.key}" without a value`, start: p.keyStart, end: p.valEnd, text: p.key });
      } else if (p.key === 'exactframerate') checkFrameRate(n, p, add);
    }
    if (params.segmented && !params.interlace) add(n, params.segmented.keyStart, params.segmented.keyEnd, 'error', 'ST20-14', '"segmented" is only valid together with "interlace" (RFC 9134 §7.1).');
    const hasFramerateAttr = md.attrs.some((a) => a.name === 'framerate');
    if (!params.exactframerate && !hasFramerateAttr) add(n, 2, 6, 'error', 'ST22-03', 'Signal the frame rate with "exactframerate" in fmtp (or "a=framerate") (ST 2110-22 §7.4).');
    else if (params.exactframerate && hasFramerateAttr) add(n, params.exactframerate.keyStart, params.exactframerate.keyEnd, 'error', 'ST22-03', 'Use either "exactframerate" or "a=framerate", not both (ST 2110-22 §7.4).');
  }
  const b = md.lines.filter((l) => l.type === 'b');
  if (!b.length) wholeLine(md.mLine, 'error', 'ST22-04', 'Missing "b=AS:<kbit/s>": ST 2110-22 §7.3 requires the compressed bit rate to be signalled.');
  else if (!b.some((l) => /^AS:\d+$/.test(l.value))) wholeLine(b[0], 'error', 'ST22-04', 'ST 2110-22 §7.3 requires the bandwidth as "b=AS:<kbit/s>".');
}

// ---------------------------------------------------------------- ST 2110-40 editions

function checkAncSsn(fmtp, wholeLine, add) {
  const n = fmtp.attr.line.n;
  const params = Object.fromEntries(fmtp.params.map((p) => [p.key, p]));
  const { SSN, TM, exactframerate } = params;
  if (SSN) checkEnum(n, SSN, ['ST2110-40:2018', 'ST2110-40:2021', 'ST2110-40:2023'], 'ST40-03', 'ST 2110-40:2023 §7', add);
  if (TM) checkEnum(n, TM, ['CTM', 'LLTM'], 'ST40-04', 'ST 2110-40:2023 §7', add);
  if (TM && (!SSN || SSN.value === 'ST2110-40:2018')) {
    const at = SSN || TM;
    add(n, at.valStart || at.keyStart, at.valEnd || at.keyEnd, 'error', 'ST40-05', '"TM" was introduced in ST 2110-40:2023, so the stream must signal "SSN=ST2110-40:2023".');
  }
  if (SSN && SSN.value !== 'ST2110-40:2018') {
    if (!exactframerate) add(n, SSN.valStart, SSN.valEnd, 'error', 'ST40-06', `With ${SSN.value} the ANC stream must signal "exactframerate" (ST 2110-40:2023 §7).`);
    else checkFrameRate(n, exactframerate, add);
  }
  if (!SSN && exactframerate) {
    const lineText = fmtp.attr.line.text;
    const end = lineText.trimEnd().length;
    const sep = /;$/.test(lineText.trimEnd()) ? ' ' : '; ';
    add(n, exactframerate.keyStart, exactframerate.keyEnd, 'info', 'ST40-08',
      '"exactframerate" was added to ANC streams in ST 2110-40:2023, but no "SSN" says which edition this stream follows, and receivers then assume ST 2110-40:2018. Add "SSN=ST2110-40:2023".',
      { title: 'Add SSN=ST2110-40:2023', start: end, end, text: `${sep}SSN=ST2110-40:2023;` });
    checkFrameRate(n, exactframerate, add);
  }
}

// ---------------------------------------------------------------- one essence per SDP

/** Media sections grouped by essence, in order of first appearance, each with a unique short label. */
function essenceGroups(media) {
  const groups = new Map();
  for (const md of media) {
    const e = mediaEssence(md);
    if (!groups.has(e.key)) groups.set(e.key, { ...e, media: [] });
    groups.get(e.key).media.push(md);
  }
  const list = [...groups.values()];
  const count = {};
  for (const g of list) count[g.label] = (count[g.label] || 0) + 1;
  const seen = {};
  for (const g of list) if (count[g.label] > 1) { seen[g.label] = (seen[g.label] || 0) + 1; g.label = `${g.label}${seen[g.label]}`; }
  return list;
}

/** Fix for several essences that reuse the same mids: rename all but the first essence's mids and add a DUP group for each. */
function uniqueMidsFix(session, media) {
  const groups = essenceGroups(media);
  const midOf = (md) => { const a = md.attrs.find((x) => x.name === 'mid'); return a && a.value; };
  if (groups.some((g) => { const ids = g.media.map(midOf).filter(Boolean); return new Set(ids).size !== ids.length; })) return undefined;
  const taken = new Set(media.map(midOf).filter(Boolean));
  const edits = [];
  const renames = [];
  for (const g of groups.slice(1)) {
    const map = new Map();
    for (const md of g.media) {
      const a = md.attrs.find((x) => x.name === 'mid');
      if (!a || !a.value) continue;
      let id = `${g.label}-${a.value}`;
      for (let i = 2; taken.has(id); i++) id = `${g.label}-${a.value}${i}`;
      taken.add(id);
      map.set(a.value, id);
      edits.push({ line: a.line.n, start: a.valueStart, end: a.line.text.length, text: id });
    }
    renames.push(map);
  }
  if (!edits.length) return undefined;
  for (const a of session.attrs.filter((x) => x.name === 'group' && /^DUP /.test(x.value || ''))) {
    const ids = a.value.split(' ').slice(1).filter(Boolean);
    const added = renames.filter((map) => ids.every((id) => map.has(id))).map((map) => `a=group:DUP ${ids.map((id) => map.get(id)).join(' ')}`);
    if (added.length) edits.push(insertAfterEdit(a.line, added.join('\n')));
  }
  const example = edits[0].text;
  return { title: `Give each essence its own mids (e.g. "${example}") and a=group:DUP line`, edits, preferred: false };
}

function checkSingleEssence(media, wholeLine) {
  const groups = essenceGroups(media.filter((m) => m.fmts && m.rtpmap[m.fmts[0]])); // a stream without rtpmap has no known essence
  const ref = groups.find((g) => g.media.some((m) => m.enc));
  if (!ref || groups.length < 2) return;
  const refMd = ref.media[0];
  const summary = groups.map((g) => `${g.text} (stream${g.media.length > 1 ? 's' : ''} ${g.media.map((m) => m.index).join(', ')})`).join(', ');
  for (const g of groups) {
    if (g === ref) continue;
    for (const m of g.media) {
      wholeLine(m.mLine, 'warning', 'ST10-34',
        `Stream ${m.index} is ${g.text}, but stream ${refMd.index} is ${ref.text}. An ST 2110 SDP file describes one sender: one essence plus its ST 2022-7 copies, as NMOS IS-05 and most receivers expect. `
        + `This file has ${groups.length} essences: ${summary}. Use the quick fix "Split into one SDP file per essence".`,
        undefined, [{ line: refMd.mLine.n, start: 0, end: refMd.mLine.text.length, message: `Stream ${refMd.index}: ${ref.text}` }]);
    }
  }
}

/**
 * Splits an SDP with several essences into one SDP text per essence: the session section is copied into each,
 * with "a=group" lines narrowed to the mids that file still has. Returns [{ label, description, text }].
 */
function splitByEssence(text) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const { session, media } = parse(text);
  return essenceGroups(media).map((g) => {
    const mids = new Set(g.media.flatMap((md) => md.attrs.filter((a) => a.name === 'mid').map((a) => a.value)));
    const head = [];
    for (const l of session.lines) {
      const gm = l.type === 'a' && /^group:(\S+)((?: +\S+)*)\s*$/.exec(l.value || '');
      if (!gm) { head.push(l.text); continue; }
      const ids = gm[2].trim().split(/ +/).filter(Boolean);
      const keep = ids.filter((id) => mids.has(id));
      if (keep.length === ids.length) head.push(l.text);
      else if (keep.length >= 2) head.push(`a=group:${gm[1]} ${keep.join(' ')}`);
    }
    const body = g.media.flatMap((md) => md.lines.map((l) => l.text));
    return { label: g.label, description: g.text, text: [...head, ...body].join(eol) + eol };
  });
}

module.exports = { validate, parse, parseParams, suggest, splitByEssence };
