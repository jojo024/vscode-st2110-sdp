'use strict';
// Validator tests: each case mutates a valid SDP and lists the rule codes it must produce.
// Run: npm test
const fs = require('fs');
const path = require('path');
const { validate } = require('../src/validator');

const VIDEO = `v=0
o=- 123456 1 IN IP4 192.168.1.10
s=Test
t=0 0
a=group:DUP primary secondary
m=video 20000 RTP/AVP 96
c=IN IP4 239.1.1.1/32
a=source-filter: incl IN IP4 239.1.1.1 192.168.1.10
a=rtpmap:96 raw/90000
a=fmtp:96 sampling=YCbCr-4:2:2; width=1920; height=1080; exactframerate=25; interlace; depth=10; TCS=SDR; colorimetry=BT709; PM=2110GPM; SSN=ST2110-20:2017; TP=2110TPN;
a=ts-refclk:ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127
a=mediaclk:direct=0
a=mid:primary
m=video 20000 RTP/AVP 96
c=IN IP4 239.2.1.1/32
a=source-filter: incl IN IP4 239.2.1.1 192.168.2.10
a=rtpmap:96 raw/90000
a=fmtp:96 sampling=YCbCr-4:2:2; width=1920; height=1080; exactframerate=25; interlace; depth=10; TCS=SDR; colorimetry=BT709; PM=2110GPM; SSN=ST2110-20:2017; TP=2110TPN;
a=ts-refclk:ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127
a=mediaclk:direct=0
a=mid:secondary
`;
const AUDIO = fs.readFileSync(path.join(__dirname, '../samples/audio-2110-30.sdp'), 'utf8');
const ANC = fs.readFileSync(path.join(__dirname, '../samples/anc-2110-40.sdp'), 'utf8');
const JXS = fs.readFileSync(path.join(__dirname, '../samples/jpegxs-2110-22.sdp'), 'utf8');
const sub = (base, from, to) => { if (!base.includes(from)) throw new Error(`test setup: "${from}" not in base`); return base.split(from).join(to); };
const sub1 = (base, from, to) => { if (!base.includes(from)) throw new Error(`test setup: "${from}" not in base`); return base.replace(from, to); };

const cases = [
  // [name, sdp, expected codes, optional: expected fix text for first matching code]
  ['valid video passes', VIDEO, []],
  ['valid audio passes', AUDIO, []],
  ['valid ANC passes', ANC, []],
  ['valid JPEG XS passes', JXS, []],
  ['CRLF line endings accepted', VIDEO.replace(/\n/g, '\r\n'), []],
  // RFC 8866 structure
  ['blank line inside', sub1(VIDEO, 't=0 0\n', 't=0 0\n\n'), ['SDP001']],
  ['leading whitespace', sub1(VIDEO, 'a=mediaclk:direct=0', '  a=mediaclk:direct=0'), ['SDP002']],
  ['space around =', sub1(VIDEO, 's=Test', 's = Test'), ['SDP002']],
  ['unknown type', sub1(VIDEO, 't=0 0\n', 't=0 0\nx=foo\n'), ['SDP004']],
  ['t= in media section', sub1(VIDEO, 'a=mid:primary', 'a=mid:primary\nt=0 0'), ['SDP003']],
  ['out of order c before s', sub1(VIDEO, 's=Test\n', 'c=IN IP4 239.9.9.9/32\ns=Test\n'), ['SDP005']],
  ['a before c in media', sub1(VIDEO, 'c=IN IP4 239.1.1.1/32\na=source-filter: incl IN IP4 239.1.1.1 192.168.1.10', 'a=source-filter: incl IN IP4 239.1.1.1 192.168.1.10\nc=IN IP4 239.1.1.1/32'), ['SDP005']],
  ['two s= lines', sub1(VIDEO, 's=Test\n', 's=Test\ns=Again\n'), ['SDP006']],
  ['first line not v=0', sub1(VIDEO, 'v=0', 'v=1'), ['SDP007']],
  ['missing t=', sub1(VIDEO, 't=0 0\n', ''), ['SDP008']],
  ['bad origin', sub1(VIDEO, 'o=- 123456 1 IN IP4 192.168.1.10', 'o=- abc 1 IN IP4 192.168.1.10'), ['SDP010']],
  ['multicast origin', sub1(VIDEO, 'o=- 123456 1 IN IP4 192.168.1.10', 'o=- 123456 1 IN IP4 239.0.0.1'), ['SDP011']],
  ['bad t=', sub1(VIDEO, 't=0 0', 't=now'), ['SDP012']],
  ['multicast without TTL', sub1(VIDEO, 'c=IN IP4 239.1.1.1/32', 'c=IN IP4 239.1.1.1'), ['SDP023'], '/32'],
  ['TTL too large', sub1(VIDEO, 'c=IN IP4 239.1.1.1/32', 'c=IN IP4 239.1.1.1/300'), ['SDP024']],
  ['octet above 255', sub1(VIDEO, 'c=IN IP4 239.1.1.1/32', 'c=IN IP4 239.1.1.256/32'), ['SDP022']],
  ['IP4 with IPv6 address', sub1(VIDEO, 'c=IN IP4 239.1.1.1/32', 'c=IN IP4 ff3e::1'), ['SDP021']],
  ['link-local multicast', sub(VIDEO, '239.1.1.1', '224.0.0.50'), ['SDP025']],
  ['no c= anywhere', sub1(VIDEO, 'c=IN IP4 239.1.1.1/32\n', ''), ['SDP042']],
  ['port too large', sub1(VIDEO, 'm=video 20000', 'm=video 70000'), ['SDP041']],
  ['rtpmap pt not on m=', sub1(VIDEO, 'a=rtpmap:96 raw/90000', 'a=rtpmap:97 raw/90000'), ['SDP045', 'SDP050']],
  ['duplicate fmtp param', sub1(VIDEO, 'depth=10;', 'depth=10; depth=10;'), ['FMTP01']],
  // ST 2110-10
  ['SRTP', sub1(VIDEO, 'm=video 20000 RTP/AVP 96', 'm=video 20000 RTP/SAVP 96'), ['ST10-01']],
  ['static payload type', sub(sub(VIDEO, 'RTP/AVP 96', 'RTP/AVP 34'), ':96 ', ':34 '), ['ST10-02', 'ST10-02']],
  ['raw in m=audio', sub1(VIDEO, 'm=video 20000 RTP/AVP 96\nc=IN IP4 239.1.1.1', 'm=audio 20000 RTP/AVP 96\nc=IN IP4 239.1.1.1'), ['ST10-03', 'DUP07'], 'video'],
  ['wrong video clock', sub1(VIDEO, 'raw/90000', 'raw/48000'), ['ST10-05', 'DUP07'], '90000'],
  ['missing ts-refclk', sub1(VIDEO, 'a=ts-refclk:ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127\n', ''), ['ST10-11']],
  ['missing mediaclk', sub1(VIDEO, 'a=mediaclk:direct=0\n', ''), ['ST10-13']],
  ['bare traceable', sub1(ANC, 'ptp=IEEE1588-2008:traceable', 'ptp=traceable'), ['ST10-14'], 'IEEE1588-2008:traceable'],
  ['unknown PTP version', sub1(VIDEO, 'IEEE1588-2008:00', 'IEEE1588-2009:00'), ['ST10-15'], 'IEEE1588-2008'],
  ['MAC instead of EUI-64', sub1(VIDEO, '00-1D-C1-FF-FE-12-34-56:127', '00-1D-C1-12-34-56:127'), ['ST10-18']],
  ['trailing colon', sub1(VIDEO, '12-34-56:127', '12-34-56:'), ['ST10-19'], ''],
  ['domain out of range', sub1(VIDEO, '12-34-56:127', '12-34-56:200'), ['ST10-20']],
  ['domain leading zero', sub1(VIDEO, '12-34-56:127', '12-34-56:007'), ['ST10-20'], '7'],
  ['GMID without domain', sub1(VIDEO, '12-34-56:127', '12-34-56'), ['ST10-26'], ':127'],
  ['bad localmac', sub1(JXS, 'localmac=CA-FE-01-CA-FE-02', 'localmac=CAFE01CAFE02'), ['ST10-21']],
  ['ntp refclk', sub1(VIDEO, 'ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127', 'ntp=/traceable/'), ['ST10-22']],
  ['mediaclk offset with PTP', sub1(VIDEO, 'a=mediaclk:direct=0', 'a=mediaclk:direct=963214'), ['ST10-23'], '0'],
  ['mediaclk sender', sub1(VIDEO, 'a=mediaclk:direct=0', 'a=mediaclk:sender'), ['ST10-24']],
  ['SSM without source-filter', sub(sub1(VIDEO, 'a=source-filter: incl IN IP4 239.1.1.1 192.168.1.10\n', ''), '239.1.1.1', '232.1.1.1'), ['ST10-30']],
  ['multicast without source-filter', sub1(VIDEO, 'a=source-filter: incl IN IP4 239.1.1.1 192.168.1.10\n', ''), ['ST10-31']],
  ['MAXUDP out of range', sub1(VIDEO, 'TP=2110TPN;', 'TP=2110TPN; MAXUDP=9000;'), ['ST10-32', 'DUP07']],
  ['mixed essences allowed', `${AUDIO}m=video 5006 RTP/AVP 100\nc=IN IP4 239.100.9.11/32\na=source-filter: incl IN IP4 239.100.9.11 192.168.10.21\na=rtpmap:100 smpte291/90000\na=ts-refclk:ptp=IEEE1588-2008:traceable\na=mediaclk:direct=0\n`, []],
  ['ANC before audio', `${ANC}${AUDIO.slice(AUDIO.indexOf('m='))}`, ['ST10-35']],
  ['audio before video', `${AUDIO}${VIDEO.slice(VIDEO.indexOf('m='))}`, ['ST10-35', 'ST10-35']],
  // source-filter
  ['source-filter syntax', sub1(VIDEO, 'a=source-filter: incl IN IP4 239.1.1.1 192.168.1.10', 'a=source-filter: include 239.1.1.1'), ['SF01']],
  ['source-filter dest mismatch', sub1(VIDEO, 'incl IN IP4 239.1.1.1 192', 'incl IN IP4 239.1.1.9 192'), ['SF02'], '239.1.1.1'],
  ['source 0.0.0.0', sub1(VIDEO, '239.1.1.1 192.168.1.10', '239.1.1.1 0.0.0.0'), ['SF03']],
  ['multicast source', sub1(VIDEO, '239.1.1.1 192.168.1.10', '239.1.1.1 239.5.5.5'), ['SF04']],
  ['no space after colon', sub1(VIDEO, 'a=source-filter: incl IN IP4 239.1.1.1', 'a=source-filter:incl IN IP4 239.1.1.1'), ['SF05'], ' '],
  // ST 2110-20 / -21
  ['missing fmtp', sub1(VIDEO, /a=fmtp:96 .*\n/.exec(VIDEO)[0], ''), ['ST20-01', 'DUP07']],
  ['typo in key', sub1(VIDEO, 'exactframerate=25', 'exactframrate=25'), ['ST20-02', 'DUP07'], 'exactframerate'],
  ['wrong case key', sub1(VIDEO, 'width=1920', 'Width=1920'), ['ST20-02', 'DUP07'], 'width'],
  ['vendor parameter hint', sub1(VIDEO, 'TP=2110TPN;', 'TP=2110TPN; vendor-flavour=7;'), ['ST20-03', 'DUP07']],
  ['interlace with value', sub1(VIDEO, ' interlace;', ' interlace=1;'), ['ST20-04', 'DUP07'], 'interlace'],
  ['param without value', sub1(VIDEO, 'depth=10', 'depth'), ['ST20-05', 'DUP07']],
  ['bad colorimetry', sub1(VIDEO, 'colorimetry=BT709', 'colorimetry=BT.709'), ['ST20-06', 'DUP07'], 'BT709'],
  ['bad sampling', sub1(VIDEO, 'sampling=YCbCr-4:2:2', 'sampling=YCbCr-422'), ['ST20-06', 'DUP07'], 'YCbCr-4:2:2'],
  ['bad depth', sub1(VIDEO, 'depth=10', 'depth=11'), ['ST20-06', 'DUP07']],
  ['width out of range', sub1(VIDEO, 'width=1920', 'width=40000'), ['ST20-07', 'DUP07']],
  ['bad frame rate', sub1(VIDEO, 'exactframerate=25', 'exactframerate=29.97'), ['ST20-08', 'DUP07']],
  ['integer as ratio', sub1(VIDEO, 'exactframerate=25', 'exactframerate=50/2'), ['ST20-09', 'DUP07'], '25'],
  ['unreduced ratio', sub1(VIDEO, 'exactframerate=25', 'exactframerate=60000/2002'), ['ST20-10', 'DUP07'], '30000/1001'],
  ['swapped ratio', sub1(VIDEO, 'exactframerate=25', 'exactframerate=1001/30000'), ['ST20-11', 'DUP07']],
  ['bad PAR', sub1(VIDEO, 'TP=2110TPN;', 'TP=2110TPN; PAR=24:22;'), ['ST20-12', 'DUP07'], '12:11'],
  ['missing required', sub1(VIDEO, ' colorimetry=BT709; PM=2110GPM;', ''), ['ST20-13', 'DUP07']],
  ['segmented without interlace', sub(VIDEO, ' interlace;', ' segmented;'), ['ST20-14', 'ST20-14']],
  ['BT2100 without RANGE', sub(VIDEO, 'colorimetry=BT709', 'colorimetry=BT2100'), ['ST20-15', 'ST20-15']],
  ['BT2100 FULLPROTECT', sub(VIDEO, 'colorimetry=BT709', 'colorimetry=BT2100; RANGE=FULLPROTECT'), ['ST20-16', 'ST20-16']],
  ['odd width 4:2:2', sub(VIDEO, 'width=1920', 'width=1921'), ['ST20-17', 'ST20-17']],
  ['odd interlaced height', sub(VIDEO, 'height=1080', 'height=1081'), ['ST20-18', 'ST20-18']],
  ['ALPHA needs SSN 2022', sub(VIDEO, 'colorimetry=BT709', 'colorimetry=ALPHA'), ['ST20-19', 'ST20-19'], 'ST2110-20:2022'],
  ['SSN 2022 without 2022 features', sub(VIDEO, 'SSN=ST2110-20:2017', 'SSN=ST2110-20:2022'), ['ST20-20', 'ST20-20'], 'ST2110-20:2017'],
  ['missing TP', sub(VIDEO, ' TP=2110TPN;', ''), ['ST21-03', 'ST21-03']],
  ['bad TP', sub(VIDEO, 'TP=2110TPN', 'TP=2110TPX'), ['ST20-06', 'ST20-06']],
  ['negative TROFF', sub1(VIDEO, 'TP=2110TPN;', 'TP=2110TPN; TROFF=-5;'), ['ST21-01', 'DUP07']],
  // ST 2022-7
  ['unknown mid in group', sub1(VIDEO, 'a=group:DUP primary secondary', 'a=group:DUP primary tertiary'), ['DUP05']],
  ['duplicate mid', sub1(VIDEO, 'a=mid:secondary', 'a=mid:primary'), ['DUP02', 'DUP05']],
  ['two mids in one stream', sub1(VIDEO, 'a=mid:primary', 'a=mid:primary\na=mid:other'), ['DUP01']],
  ['group with one mid', sub1(VIDEO, 'a=group:DUP primary secondary', 'a=group:DUP primary'), ['DUP04']],
  ['group at media level', sub1(VIDEO, 'a=mid:primary', 'a=mid:primary\na=group:DUP primary secondary'), ['SDP031']],
  ['legs differ', sub1(VIDEO, 'height=1080; exactframerate=25; interlace; depth=10; TCS=SDR; colorimetry=BT709; PM=2110GPM; SSN=ST2110-20:2017; TP=2110TPN;\na=ts-refclk:ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127\na=mediaclk:direct=0\na=mid:secondary',
    'height=720; exactframerate=25; interlace; depth=10; TCS=SDR; colorimetry=BT709; PM=2110GPM; SSN=ST2110-20:2017; TP=2110TPN;\na=ts-refclk:ptp=IEEE1588-2008:00-1D-C1-FF-FE-12-34-56:127\na=mediaclk:direct=0\na=mid:secondary'), ['DUP07']],
  ['same destination, not DUP', sub(sub1(VIDEO, 'a=group:DUP primary secondary\n', ''), '239.2.1.1', '239.1.1.1'), ['SDP060']],
  // ST 2110-30 / -31
  ['bad audio rate', sub1(AUDIO, 'L24/48000/8', 'L24/32000/8'), ['ST30-01']],
  ['L24 at 44.1k', sub1(AUDIO, 'L24/48000/8', 'L24/44100/8'), ['ST30-02']],
  ['missing channel count', sub1(sub1(AUDIO, 'L24/48000/8', 'L24/48000'), 'a=fmtp:97 channel-order=SMPTE2110.(51,ST)\n', ''), ['ST30-03']],
  ['missing ptime', sub1(AUDIO, 'a=ptime:1\n', ''), ['ST30-05']],
  ['fractional samples', sub1(AUDIO, 'a=ptime:1', 'a=ptime:0.3'), ['ST30-06']],
  ['unusual ptime', sub1(AUDIO, 'a=ptime:1', 'a=ptime:2'), ['ST30-07', 'ST30-08']],
  ['packet too large', sub1(sub1(AUDIO, 'L24/48000/8', 'L24/48000/16'), 'SMPTE2110.(51,ST)', 'SMPTE2110.(U16)'), ['ST30-08']],
  ['bad channel symbol', sub1(AUDIO, 'SMPTE2110.(51,ST)', 'SMPTE2110.(51,STEREO)'), ['ST30-10']],
  ['channel count mismatch', sub1(AUDIO, 'SMPTE2110.(51,ST)', 'SMPTE2110.(51)'), ['ST30-11']],
  ['AM824 odd channels', sub1(sub1(sub1(AUDIO, 'L24/48000/8', 'AM824/48000/3'), 'SMPTE2110.(51,ST)', 'SMPTE2110.(U03)'), 'a=ptime:1', 'a=ptime:0.12'), ['ST31-01']],
  ['AM824 valid', sub1(sub1(AUDIO, 'L24/48000/8', 'AM824/48000/6'), 'SMPTE2110.(51,ST)', 'SMPTE2110.(AES3,AES3,AES3)'), []],
  ['AM824 ptime 0.125', sub1(sub1(sub1(AUDIO, 'L24/48000/8', 'AM824/48000/8'), 'SMPTE2110.(51,ST)', 'SMPTE2110.(AES3,AES3,AES3,AES3)'), 'a=ptime:1', 'a=ptime:0.125'), ['ST31-02']],
  ['AES3 outside AM824', sub1(AUDIO, 'SMPTE2110.(51,ST)', 'SMPTE2110.(51,AES3)'), ['ST30-10']],
  // ST 2110-40
  ['bad DID_SDID', sub1(ANC, '{0x41,0x01}', '{41,01}'), ['ST40-01']],
  ['bad VPID', sub1(ANC, 'VPID_Code=133', 'VPID_Code=300'), ['ST40-02']],
  ['bad ANC SSN', sub1(ANC, 'SSN=ST2110-40:2023', 'SSN=ST2110-40:2020'), ['ST40-03']],
  ['bad TM', sub1(ANC, 'TM=CTM', 'TM=XTM'), ['ST40-04']],
  ['TM with 2018 SSN', sub1(ANC, 'SSN=ST2110-40:2023', 'SSN=ST2110-40:2018'), ['ST40-05']],
  ['2023 SSN without frame rate', sub1(ANC, '; exactframerate=30000/1001', ''), ['ST40-06']],
  // ST 2110-22
  ['JXS missing b=AS', sub1(JXS, 'b=AS:116000\n', ''), ['ST22-04']],
  ['JXS b=TIAS only', sub1(JXS, 'b=AS:116000', 'b=TIAS:116000000'), ['ST22-04']],
  ['JXS missing packetmode', sub1(JXS, 'packetmode=0; ', ''), ['ST22-02']],
  ['JXS bad profile', sub1(JXS, 'profile=High444.12', 'profile=high444.12'), ['ST22-05'], 'High444.12'],
  ['JXS bad packetmode', sub1(JXS, 'packetmode=0', 'packetmode=2'), ['ST22-05']],
  ['JXS no frame rate', sub1(JXS, ' exactframerate=60000/1001;', ''), ['ST22-03']],
];

let failed = 0;
for (const [name, sdp, expected, fixText] of cases) {
  const diags = validate(sdp);
  const got = diags.filter((d) => d.severity !== 'hint' || expected.includes(d.code)).map((d) => d.code);
  const ok = JSON.stringify([...got].sort()) === JSON.stringify([...expected].sort());
  let fixOk = true;
  if (ok && fixText !== undefined) {
    const d = diags.find((x) => x.code === expected[0]);
    fixOk = !!(d && d.fix && d.fix.text === fixText);
  }
  if (!ok || !fixOk) {
    failed++;
    console.error(`FAIL ${name}\n  expected ${JSON.stringify(expected)}${fixText !== undefined ? ` with fix ${JSON.stringify(fixText)}` : ''}\n  got      ${JSON.stringify(got)}`);
    for (const d of diags) console.error(`    ${d.line + 1}:${d.start + 1} ${d.code} ${d.message}${d.fix ? ` [fix: ${JSON.stringify(d.fix.text)}]` : ''}`);
  }
}
// Ranges must stay within their line.
for (const [name, sdp] of cases) {
  const lines = sdp.split(/\r?\n/);
  for (const d of validate(sdp)) {
    if (d.line >= lines.length || d.start < 0 || d.start > lines[d.line].length || d.end > lines[d.line].length + 1) {
      failed++; console.error(`FAIL ${name}: range out of bounds for ${d.code} at ${d.line}:${d.start}-${d.end}`);
    }
  }
}
console.log(failed ? `${failed} validator failure(s)` : `All ${cases.length} validator cases passed`);
process.exit(failed ? 1 : 0);
