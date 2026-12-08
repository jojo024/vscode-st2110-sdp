'use strict';
// Tokenizes the sample files with the same engine VS Code uses and checks key scopes.
// Run: npm test            (add --dump to print every token)
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const root = path.join(__dirname, '..');
const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer;
const onigLib = oniguruma.loadWASM(wasm).then(() => ({
  createOnigScanner: (s) => new oniguruma.OnigScanner(s),
  createOnigString: (s) => new oniguruma.OnigString(s),
}));
const registry = new vsctm.Registry({
  onigLib,
  loadGrammar: async () => vsctm.parseRawGrammar(
    fs.readFileSync(path.join(root, 'syntaxes/sdp.tmLanguage.json'), 'utf8'), 'sdp.tmLanguage.json'),
});

function tokenize(grammar, text) {
  let stack = vsctm.INITIAL;
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const r = grammar.tokenizeLine(line, stack);
    for (const t of r.tokens) {
      out.push({ text: line.slice(t.startIndex, t.endIndex), scope: t.scopes[t.scopes.length - 1], line });
    }
    stack = r.ruleStack;
  }
  return out;
}

const expectations = [
  // [file, exact token text, expected innermost scope (prefix match)]
  ['video-2022-7.sdp', 'v', 'keyword.other.type.version'],
  ['video-2022-7.sdp', 'Monitoring_sdp', 'string.unquoted.session-name'],
  ['video-2022-7.sdp', '1234567890', 'constant.numeric.session-id'],
  ['video-2022-7.sdp', 'IN', 'storage.type.nettype'],
  ['video-2022-7.sdp', 'IP4', 'storage.type.addrtype'],
  ['video-2022-7.sdp', '0.0.0.0', 'variable.other.constant.ip-address.ipv4'],
  ['video-2022-7.sdp', 'recvonly', 'storage.modifier.direction'],
  ['video-2022-7.sdp', 'DUP', 'constant.language.group-semantics'],
  ['video-2022-7.sdp', 'secondary', 'variable.other.mid'],
  ['video-2022-7.sdp', 'video', 'entity.name.type.media'],
  ['video-2022-7.sdp', '20007', 'constant.numeric.port'],
  ['video-2022-7.sdp', 'RTP/AVP', 'support.type.protocol'],
  ['video-2022-7.sdp', '239.10.1.1', 'variable.other.constant.ip-address.ipv4.multicast'],
  ['video-2022-7.sdp', '128', 'constant.numeric.ttl'],
  ['video-2022-7.sdp', 'incl', 'storage.modifier.filter-mode'],
  ['video-2022-7.sdp', 'rtpmap', 'entity.name.function.attribute'],
  ['video-2022-7.sdp', 'raw', 'support.type.encoding'],
  ['video-2022-7.sdp', '90000', 'constant.numeric.clock-rate'],
  ['video-2022-7.sdp', 'sampling', 'support.type.property-name.st2110'],
  ['video-2022-7.sdp', 'YCbCr-4:2:2', 'constant.language.st2110'],
  ['video-2022-7.sdp', '1920', 'constant.numeric'],
  ['video-2022-7.sdp', 'interlace', 'support.type.property-name.flag.st2110'],
  ['video-2022-7.sdp', 'BT709', 'constant.language.st2110'],
  ['video-2022-7.sdp', '2110GPM', 'constant.language.st2110'],
  ['video-2022-7.sdp', 'ST2110-20:2017', 'constant.language.st2110'],
  ['video-2022-7.sdp', '2110TPN', 'constant.language.st2110'],
  ['video-2022-7.sdp', 'ptp', 'support.type.property-name.clock-source'],
  ['video-2022-7.sdp', 'IEEE1588-2008', 'constant.language.ptp-version'],
  ['video-2022-7.sdp', '00-1D-C1-FF-FE-12-34-56', 'variable.other.constant.clock-identity'],
  ['video-2022-7.sdp', '127', 'constant.numeric.ptp-domain'],
  ['video-2022-7.sdp', 'direct', 'support.type.property-name.mediaclk'],
  ['audio-anc.sdp', 'L24', 'support.type.encoding'],
  ['audio-anc.sdp', '8', 'constant.numeric.channels'],
  ['audio-anc.sdp', 'SMPTE2110', 'constant.language.st2110'],
  ['audio-anc.sdp', '51', 'constant.language.channel-group'],
  ['audio-anc.sdp', '0.125', 'constant.numeric'],
  ['audio-anc.sdp', '0x41', 'constant.numeric.hex'],
  ['audio-anc.sdp', '30000', 'constant.numeric'],
  ['audio-anc.sdp', 'traceable', 'constant.language.traceable'],
  ['audio-anc.sdp', 'localmac', 'support.type.property-name.clock-source'],
  ['audio-anc.sdp', 'High444.12', 'string.unquoted.value'],
  ['audio-anc.sdp', 'TP', 'support.type.property-name.st2110'],
];

(async () => {
  const grammar = await registry.loadGrammar('source.sdp');
  const files = {};
  for (const f of fs.readdirSync(path.join(root, 'samples'))) {
    files[f] = tokenize(grammar, fs.readFileSync(path.join(root, 'samples', f), 'utf8'));
  }

  if (process.argv.includes('--dump')) {
    for (const [f, toks] of Object.entries(files)) {
      console.log(`--- ${f}`);
      for (const t of toks) if (t.text.trim()) console.log(JSON.stringify(t.text).padEnd(40), t.scope);
    }
  }

  let failed = 0;
  for (const [file, text, scope] of expectations) {
    const tok = files[file].find((t) => t.text === text);
    try {
      assert(tok, `token ${JSON.stringify(text)} not found`);
      assert(tok.scope.startsWith(scope), `got ${tok.scope}`);
    } catch (e) {
      failed++;
      console.error(`FAIL ${file} ${JSON.stringify(text)} -> expected ${scope}: ${e.message}`);
    }
  }
  // Nothing in the samples should be flagged as invalid.
  for (const [f, toks] of Object.entries(files)) {
    for (const t of toks.filter((t) => t.scope.startsWith('invalid'))) {
      failed++;
      console.error(`FAIL ${f}: unexpected invalid token ${JSON.stringify(t.text)} in: ${t.line}`);
    }
  }
  // Bad input must be flagged.
  const bad = tokenize(grammar, 'x=foo\n  a=rtpmap:96 raw/90000\n# comment');
  for (const text of ['x', '  a=rtpmap:96 raw/90000', '# comment']) {
    if (!bad.some((t) => t.text === text && t.scope.startsWith('invalid.illegal'))) {
      failed++; console.error(`FAIL: ${JSON.stringify(text)} should be invalid.illegal`);
    }
  }
  console.log(failed ? `${failed} failure(s)` : `All ${expectations.length + 3} grammar checks passed`);
  process.exit(failed ? 1 : 0);
})();
