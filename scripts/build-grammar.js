// Source of truth for syntaxes/sdp.tmLanguage.json. Edit here, then run: npm run build:grammar
const r = String.raw;
const T = (n) => ({ 1: { name: `keyword.other.type.${n}.sdp` }, 2: { name: 'keyword.operator.assignment.sdp' } });
const line = (letter, name, patterns, contentName) => ({
  name: `meta.line.${name}.sdp`, begin: r`^(${letter})(=)`, end: '$', beginCaptures: T(name), patterns, ...(contentName ? { contentName } : {}),
});

const knownFmtpKeys = [
  // ST 2110-20 / -22 / RFC 9134 video
  'sampling', 'depth', 'width', 'height', 'exactframerate', 'colorimetry', 'PM', 'SSN', 'TCS', 'RANGE', 'MAXUDP', 'PAR',
  'packetmode', 'transmode', 'profile', 'level', 'sublevel',
  // ST 2110-21 traffic shaping, ST 2110-10:2022 timestamps
  'TP', 'TROFF', 'CMAX', 'TSMODE', 'TSDELAY',
  // ST 2110-30 / -31 audio
  'channel-order',
  // ST 2110-40 / -41 ancillary & fast metadata
  'DID_SDID', 'VPID_Code', 'TM', 'DIT',
];
const knownFlags = ['interlace', 'segmented'];
const enums = [
  r`C?L?YCbCr-4:4:4`, r`CLYCbCr-4:2:[20]`, r`YCbCr-4:2:[20]`, r`ICtCp-4:(?:4:4|2:2|2:0)`, 'RGB', 'XYZ', 'KEY',
  'BT601', 'BT709', 'BT2020', 'BT2100', r`ST2065-[13]`, 'UNSPECIFIED', 'ALPHA',
  'SDR', 'PQ', 'HLG', 'LINEAR', 'BT2100LINPQ', 'BT2100LINHLG', r`ST428-1`, 'DENSITY', 'ST2115LOGS3',
  'NARROW', 'FULLPROTECT', 'FULL',
  '2110GPM', '2110BPM', '2110TPNL', '2110TPN', '2110TPW',
  r`ST2110-\d+:\d{4}`, 'CTM', 'FTM',
];
const B = r`(?<![\w.:-])`, E = r`(?![\w.:-])`;

const grammar = {
  $schema: 'https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json',
  name: 'SDP (ST 2110)',
  scopeName: 'source.sdp',
  patterns: [
    { include: '#version' }, { include: '#origin' }, { include: '#session-name' }, { include: '#information' },
    { include: '#uri' }, { include: '#email' }, { include: '#phone' }, { include: '#connection' },
    { include: '#bandwidth' }, { include: '#timing' }, { include: '#key' }, { include: '#media' },
    { include: '#attribute' }, { include: '#unknown-type' }, { include: '#invalid-line' },
  ],
  repository: {
    version: line('v', 'version', [{ match: r`\G\d+`, name: 'constant.numeric.version.sdp' }]),
    origin: line('o', 'origin', [
      { match: r`\G(\S+)\s+(\d+)\s+(\d+)`, captures: {
        1: { name: 'variable.other.username.sdp' },
        2: { name: 'constant.numeric.session-id.sdp' },
        3: { name: 'constant.numeric.session-version.sdp' } } },
      { include: '#nettype' }, { include: '#address' },
    ]),
    'session-name': line('s', 'session-name', [], 'string.unquoted.session-name.sdp'),
    information: line('i', 'information', [], 'string.unquoted.information.sdp'),
    uri: line('u', 'uri', [], 'markup.underline.link.sdp'),
    email: line('e', 'email', [], 'string.unquoted.email.sdp'),
    phone: line('p', 'phone', [], 'string.unquoted.phone.sdp'),
    key: line('k', 'key', [], 'string.unquoted.key.sdp'),
    connection: line('c', 'connection', [
      { include: '#nettype' }, { include: '#address' },
      { match: r`(/)(\d+)(?:(/)(\d+))?`, captures: {
        1: { name: 'punctuation.separator.sdp' }, 2: { name: 'constant.numeric.ttl.sdp' },
        3: { name: 'punctuation.separator.sdp' }, 4: { name: 'constant.numeric.address-count.sdp' } } },
    ]),
    bandwidth: line('b', 'bandwidth', [
      { match: r`\G([\w-]+)(:)(\d+)`, captures: {
        1: { name: 'support.constant.bwtype.sdp' }, 2: { name: 'punctuation.separator.sdp' }, 3: { name: 'constant.numeric.bandwidth.sdp' } } },
    ]),
    timing: {
      name: 'meta.line.timing.sdp', begin: r`^([trz])(=)`, end: '$', beginCaptures: T('timing'),
      patterns: [{ match: r`-?\b\d+[dhms]?\b`, name: 'constant.numeric.time.sdp' }],
    },
    media: line('m', 'media', [
      { match: r`\G([\w-]+)\s+(\d+)(?:(/)(\d+))?\s+(\S+)`, captures: {
        1: { name: 'entity.name.type.media.sdp' },
        2: { name: 'constant.numeric.port.sdp' },
        3: { name: 'punctuation.separator.sdp' },
        4: { name: 'constant.numeric.port-count.sdp' },
        5: { name: 'support.type.protocol.sdp' } } },
      { match: r`\b\d+\b`, name: 'constant.numeric.payload-type.sdp' },
      { match: r`\S+`, name: 'string.unquoted.format.sdp' },
    ]),
    attribute: line('a', 'attribute', [
      { include: '#attr-rtpmap' }, { include: '#attr-fmtp' }, { include: '#attr-ts-refclk' },
      { include: '#attr-mediaclk' }, { include: '#attr-source-filter' }, { include: '#attr-group' },
      { include: '#attr-mid' }, { include: '#attr-direction' }, { include: '#attr-numeric' }, { include: '#attr-generic' },
    ]),

    'attr-rtpmap': {
      match: r`\G(rtpmap)(:)(\d+)\s+([^/\s]+)(?:(/)(\d+))?(?:(/)(\d+))?`,
      captures: {
        1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' },
        3: { name: 'constant.numeric.payload-type.sdp' }, 4: { name: 'support.type.encoding.sdp' },
        5: { name: 'punctuation.separator.sdp' }, 6: { name: 'constant.numeric.clock-rate.sdp' },
        7: { name: 'punctuation.separator.sdp' }, 8: { name: 'constant.numeric.channels.sdp' } },
    },
    'attr-fmtp': {
      begin: r`\G(fmtp)(:)(\d+)`, end: '(?=$)',
      beginCaptures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' }, 3: { name: 'constant.numeric.payload-type.sdp' } },
      patterns: [{ include: '#fmtp-parameter' }, { include: '#fmtp-flag' }, { match: ';', name: 'punctuation.terminator.parameter.sdp' }],
    },
    'fmtp-parameter': {
      name: 'meta.parameter.sdp',
      begin: r`(?:\b(${knownFmtpKeys.join('|')})|([A-Za-z][\w.-]*))\s*(=)`, end: r`(;)|(?=\s*$)`,
      beginCaptures: { 1: { name: 'support.type.property-name.st2110.sdp' }, 2: { name: 'variable.parameter.sdp' }, 3: { name: 'keyword.operator.assignment.sdp' } },
      endCaptures: { 1: { name: 'punctuation.terminator.parameter.sdp' } },
      patterns: [{ include: '#fmtp-value' }],
    },
    'fmtp-flag': {
      match: r`(?:\b(${knownFlags.join('|')})|([A-Za-z][\w.-]*))\s*(?:(;)|(?=\s*$))`,
      captures: { 1: { name: 'support.type.property-name.flag.st2110.sdp' }, 2: { name: 'variable.parameter.flag.sdp' }, 3: { name: 'punctuation.terminator.parameter.sdp' } },
    },
    'fmtp-value': {
      patterns: [
        { match: r`(SMPTE2110)(\.)(\()([^)]*)(\))`, captures: {
          1: { name: 'constant.language.st2110.sdp' }, 2: { name: 'punctuation.separator.sdp' },
          3: { name: 'punctuation.section.group.begin.sdp' },
          4: { patterns: [{ match: ',', name: 'punctuation.separator.sdp' }, { match: r`[^,\s]+`, name: 'constant.language.channel-group.sdp' }] },
          5: { name: 'punctuation.section.group.end.sdp' } } },
        { match: r`${B}(?:${enums.join('|')})${E}`, name: 'constant.language.st2110.sdp' },
        { match: r`\b0[xX][0-9A-Fa-f]+\b`, name: 'constant.numeric.hex.sdp' },
        { match: r`${B}(\d+)([/:])(\d+)${E}`, captures: { 1: { name: 'constant.numeric.sdp' }, 2: { name: 'keyword.operator.ratio.sdp' }, 3: { name: 'constant.numeric.sdp' } } },
        { match: r`${B}\d+(?:\.\d+)?${E}`, name: 'constant.numeric.sdp' },
        { match: r`[{}]`, name: 'punctuation.section.braces.sdp' },
        { match: ',', name: 'punctuation.separator.sdp' },
        { match: r`[^\s;{},]+`, name: 'string.unquoted.value.sdp' },
      ],
    },
    'attr-ts-refclk': {
      begin: r`\G(ts-refclk)(:)`, end: '(?=$)',
      beginCaptures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' } },
      patterns: [
        { match: r`\b(ptp)(=)(IEEE1588-(?:2002|2008|2019)|IEEE802\.1AS-(?:2011|2020)|[\w.-]+)`, captures: {
          1: { name: 'support.type.property-name.clock-source.sdp' }, 2: { name: 'keyword.operator.assignment.sdp' }, 3: { name: 'constant.language.ptp-version.sdp' } } },
        { match: r`\b(localmac|ntp|gps|gal|glonass|local|private)\b(=)?`, captures: {
          1: { name: 'support.type.property-name.clock-source.sdp' }, 2: { name: 'keyword.operator.assignment.sdp' } } },
        { match: r`\btraceable\b`, name: 'constant.language.traceable.sdp' },
        { match: r`\b[0-9A-Fa-f]{2}(?:-[0-9A-Fa-f]{2}){5,7}\b`, name: 'variable.other.constant.clock-identity.sdp' },
        { match: r`(?<=:)\d+(?=\s*$)`, name: 'constant.numeric.ptp-domain.sdp' },
        { include: '#address' },
        { match: ':', name: 'punctuation.separator.sdp' },
      ],
    },
    'attr-mediaclk': {
      begin: r`\G(mediaclk)(:)`, end: '(?=$)',
      beginCaptures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' } },
      patterns: [
        { match: r`\b(direct|sender|IEEE1722|rate|id)\b`, name: 'support.type.property-name.mediaclk.sdp' },
        { match: '=', name: 'keyword.operator.assignment.sdp' },
        { match: r`\b\d+\b`, name: 'constant.numeric.sdp' },
        { match: '/', name: 'keyword.operator.ratio.sdp' },
      ],
    },
    'attr-source-filter': {
      begin: r`\G(source-filter)(:)`, end: '(?=$)',
      beginCaptures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' } },
      patterns: [
        { match: r`\b(incl|excl)\b`, name: 'storage.modifier.filter-mode.sdp' },
        { include: '#nettype' },
        { match: r`(?<=\s)\*(?=\s)`, name: 'keyword.operator.wildcard.sdp' },
        { include: '#address' },
      ],
    },
    'attr-group': {
      begin: r`\G(group)(:)(\S+)`, end: '(?=$)',
      beginCaptures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' }, 3: { name: 'constant.language.group-semantics.sdp' } },
      patterns: [{ match: r`\S+`, name: 'variable.other.mid.sdp' }],
    },
    'attr-mid': {
      match: r`\G(mid)(:)(.*)$`,
      captures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' }, 3: { name: 'variable.other.mid.sdp' } },
    },
    'attr-direction': {
      match: r`\G(recvonly|sendonly|sendrecv|inactive)(?=\s*$)`,
      name: 'storage.modifier.direction.sdp',
    },
    'attr-numeric': {
      match: r`\G([\w.-]+)(:)(\d+(?:\.\d+)?)(?=\s*$)`,
      captures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' }, 3: { name: 'constant.numeric.sdp' } },
    },
    'attr-generic': {
      match: r`\G([\w.-]+)(?:(:)(.*))?$`,
      captures: { 1: { name: 'entity.name.function.attribute.sdp' }, 2: { name: 'punctuation.separator.key-value.sdp' }, 3: { name: 'string.unquoted.value.sdp' } },
    },

    nettype: {
      patterns: [
        { match: r`\bIN\b`, name: 'storage.type.nettype.sdp' },
        { match: r`\bIP[46]\b`, name: 'storage.type.addrtype.sdp' },
      ],
    },
    address: {
      patterns: [
        { match: r`\b(?:22[4-9]|23\d)(?:\.\d{1,3}){3}\b`, name: 'variable.other.constant.ip-address.ipv4.multicast.sdp' },
        { match: r`\b\d{1,3}(?:\.\d{1,3}){3}\b`, name: 'variable.other.constant.ip-address.ipv4.sdp' },
        { match: r`(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])`, name: 'variable.other.constant.ip-address.ipv6.sdp' },
        { match: r`\b[A-Za-z][\w-]*(?:\.[\w-]+)+\b`, name: 'variable.other.constant.hostname.sdp' },
      ],
    },
    'unknown-type': {
      match: r`^([A-Za-z])(=)(.*)$`,
      captures: { 1: { name: 'invalid.illegal.unknown-type.sdp' }, 2: { name: 'keyword.operator.assignment.sdp' }, 3: { name: 'string.unquoted.sdp' } },
    },
    'invalid-line': { match: r`^(?!\s*$).+$`, name: 'invalid.illegal.line.sdp' },
  },
};
require("fs").writeFileSync(require("path").join(__dirname, "../syntaxes/sdp.tmLanguage.json"), JSON.stringify(grammar, null, 2) + '\n');
