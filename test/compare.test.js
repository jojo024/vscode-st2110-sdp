'use strict';
// Tests for the field-by-field SDP comparison. Run: npm test
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { compare, splitDiff } = require('../src/compare');
const { renderHtml } = require('../src/compareHtml');

const read = (f) => fs.readFileSync(path.join(__dirname, '../samples', f), 'utf8');
const VIDEO = read('video-2022-7.sdp');
const AUDIO = read('audio-2110-30.sdp');
const ANC = read('anc-2110-40.sdp');
const sub = (base, from, to) => { if (!base.includes(from)) throw new Error(`test setup: "${from}" not in base`); return base.split(from).join(to); };
const diffs = (r) => [r.session, ...r.streams].flatMap((s) => s.rows).filter((x) => x.status !== 'same')
  .map((x) => `${x.status} ${x.label}: ${x.a ?? '-'} -> ${x.b ?? '-'}`);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}\n  ${e.message.split('\n').join('\n  ')}`); }
}

test('identical files have no differences', () => {
  for (const s of [VIDEO, AUDIO, ANC]) {
    const r = compare(s, s);
    assert.deepStrictEqual(diffs(r), []);
    assert.strictEqual(r.counts.changed + r.counts.added + r.counts.removed, 0);
  }
});

test('fmtp parameter order, spacing and payload type number do not matter', () => {
  const b = sub(sub(VIDEO, 'sampling=YCbCr-4:2:2; width=1920; height=1080;', 'height=1080;width=1920;   sampling=YCbCr-4:2:2;'), ' 96', ' 98');
  const fixed = sub(b, 'rtpmap:96', 'rtpmap:98');
  assert.deepStrictEqual(diffs(compare(VIDEO, sub(fixed, 'fmtp:96', 'fmtp:98'))), [
    'changed m= payload types: 96 -> 98',
    'changed m= payload types: 96 -> 98',
  ]);
});

test('CRLF line endings and trailing blank lines are ignored', () => {
  assert.deepStrictEqual(diffs(compare(VIDEO, VIDEO.replace(/\n/g, '\r\n') + '\r\n\r\n')), []);
});

test('changed, added and removed fmtp parameters', () => {
  const b = sub(sub(VIDEO, 'width=1920; height=1080', 'width=1280; height=720'), 'exactframerate=25; interlace;', 'exactframerate=50; RANGE=FULL;');
  const d = diffs(compare(VIDEO, b));
  for (const want of [
    'changed fmtp width: 1920 -> 1280',
    'changed fmtp height: 1080 -> 720',
    'changed fmtp exactframerate: 25 -> 50',
    'removed fmtp interlace: (set) -> -',
    'added fmtp RANGE: - -> FULL',
  ]) assert.ok(d.includes(want), `missing "${want}" in\n${d.join('\n')}`);
  assert.strictEqual(d.length, 10); // the five above, on both legs
});

test('connection address, TTL and origin fields are compared separately', () => {
  const b = sub(sub(VIDEO, '239.20.1.1/128', '239.20.1.2/64'), 'o=- 1234567890 0', 'o=- 1234567890 7');
  assert.deepStrictEqual(diffs(compare(VIDEO, b)), [
    'changed o= session version: 0 -> 7',
    'changed c= address: 239.20.1.1 -> 239.20.1.2',
    'changed c= TTL: 128 -> 64',
  ]);
});

test('streams are paired by mid even when reordered', () => {
  const lines = VIDEO.trimEnd().split('\n');
  const start2 = lines.findIndex((l, i) => i > 7 && l.startsWith('m='));
  const swapped = [...lines.slice(0, 7), ...lines.slice(start2), ...lines.slice(7, start2)].join('\n');
  const r = compare(VIDEO, swapped);
  assert.deepStrictEqual(diffs(r), []);
  assert.deepStrictEqual(r.streams.map((s) => [s.a.mid, s.b.mid, s.matchedBy]), [['primary', 'primary', 'mid'], ['secondary', 'secondary', 'mid']]);
  assert.strictEqual(r.streams[0].rows[0].lineB, 15);
});

test('streams without mid pair by media type, extra streams show as one-sided', () => {
  const both = `${VIDEO.trimEnd()}\n${AUDIO.slice(AUDIO.indexOf('m=audio'))}`;
  const r = compare(VIDEO, both);
  assert.strictEqual(r.streams.length, 3);
  assert.strictEqual(r.streams[2].a, null);
  assert.strictEqual(r.streams[2].b.type, 'audio');
  assert.ok(r.streams[2].rows.every((x) => x.status === 'added'));
  const r2 = compare(both, VIDEO);
  assert.strictEqual(r2.streams[2].b, null);
  assert.ok(r2.streams[2].rows.every((x) => x.status === 'removed'));
});

test('repeated fmtp keys (DID_SDID) are compared one by one', () => {
  const d = diffs(compare(ANC, sub(ANC, 'DID_SDID={0x45,0x01}', 'DID_SDID={0x60,0x60}')));
  assert.deepStrictEqual(d, ['changed fmtp DID_SDID (2): {0x45,0x01} -> {0x60,0x60}']);
});

test('audio channel count and ptime', () => {
  const d = diffs(compare(AUDIO, sub(sub(AUDIO, 'L24/48000/8', 'L24/48000/2'), 'a=ptime:1', 'a=ptime:0.125')));
  assert.deepStrictEqual(d, ['changed a=rtpmap: L24/48000/8 -> L24/48000/2', 'changed a=ptime: 1 -> 0.125']);
});

test('splitDiff highlights whole words', () => {
  assert.deepStrictEqual(splitDiff('1920', '1280'), { prefix: '', a: '1920', b: '1280', suffix: '' });
  assert.deepStrictEqual(splitDiff('239.10.1.1', '239.20.1.1'), { prefix: '239.', a: '10', b: '20', suffix: '.1.1' });
  assert.deepStrictEqual(splitDiff('L24/48000/8', 'L24/48000/2'), { prefix: 'L24/48000/', a: '8', b: '2', suffix: '' });
  assert.deepStrictEqual(splitDiff('a', 'ab'), { prefix: '', a: 'a', b: 'ab', suffix: '' });
});

test('HTML escapes values and has a CSP', () => {
  const html = renderHtml(compare(VIDEO, sub(VIDEO, 's=Monitoring_sdp', 's=<script>x</script>')), { nameA: 'a.sdp', nameB: 'b.sdp', nonce: 'N', cspSource: 'vscode-resource:' });
  assert.ok(!html.includes('<script>x'));
  assert.ok(html.includes('&lt;script&gt;x'));
  assert.ok(html.includes("script-src 'nonce-N'"));
});

console.log(`compare: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
