'use strict';
// Reference data for SDP (RFC 8866) and SMPTE ST 2110 SDP signalling.
// Used by the validator (allowed values, required parameters) and by hovers (docs).

const enumOf = (pairs) => Object.fromEntries(pairs);

/** fmtp parameters of ST 2110-20 uncompressed video (encoding name "raw"). */
const VIDEO_PARAMS = {
  sampling: {
    required: true,
    doc: 'Colour sampling structure of the video (ST 2110-20 §7.4.1).',
    values: enumOf([
      ['YCbCr-4:4:4', 'Y′Cb′Cr′ 4:4:4'], ['YCbCr-4:2:2', 'Y′Cb′Cr′ 4:2:2'], ['YCbCr-4:2:0', 'Y′Cb′Cr′ 4:2:0'],
      ['CLYCbCr-4:4:4', 'Constant-luminance YCbCr 4:4:4'], ['CLYCbCr-4:2:2', 'Constant-luminance YCbCr 4:2:2'], ['CLYCbCr-4:2:0', 'Constant-luminance YCbCr 4:2:0'],
      ['ICtCp-4:4:4', 'ICtCp 4:4:4 (BT.2100)'], ['ICtCp-4:2:2', 'ICtCp 4:2:2 (BT.2100)'], ['ICtCp-4:2:0', 'ICtCp 4:2:0 (BT.2100)'],
      ['RGB', 'R′G′B′ 4:4:4'], ['XYZ', 'CIE XYZ (ST 428-1)'], ['KEY', 'Key (alpha) signal'],
    ]),
  },
  depth: {
    required: true,
    doc: 'Bits per sample (ST 2110-20 §7.4.2). `16f` = 16-bit floating point.',
    values: enumOf([['8', '8 bit'], ['10', '10 bit'], ['12', '12 bit'], ['16', '16 bit integer'], ['16f', '16 bit floating point']]),
  },
  width: { required: true, doc: 'Active picture width in pixels, integer 1–32767 (ST 2110-20 §7.2).', int: [1, 32767] },
  height: {
    required: true,
    doc: 'Active picture height in lines, integer 1–32767 (ST 2110-20 §7.2). For interlaced video this is the frame height.',
    int: [1, 32767],
  },
  exactframerate: {
    required: true,
    doc: 'Frame rate (ST 2110-20 §7.2): an integer (`25`, `50`) or, for non-integer rates only, the smallest ratio (`30000/1001`, `60000/1001`). For interlaced video this is the frame rate, not the field rate.',
  },
  colorimetry: {
    required: true,
    doc: 'Colorimetry of the video (ST 2110-20 §7.5).',
    values: enumOf([
      ['BT601', 'ITU-R BT.601'], ['BT709', 'ITU-R BT.709'], ['BT2020', 'ITU-R BT.2020'], ['BT2100', 'ITU-R BT.2100 (signal RANGE too)'],
      ['ST2065-1', 'SMPTE ST 2065-1 (ACES)'], ['ST2065-3', 'SMPTE ST 2065-3 (ADX)'], ['UNSPECIFIED', 'Unspecified'],
      ['XYZ', 'CIE XYZ (ISO 11664-1)'], ['ALPHA', 'Alpha/key channel (ST 2110-20:2022)'],
    ]),
  },
  PM: {
    required: true,
    doc: 'Packing mode (ST 2110-20 §6.3).',
    values: enumOf([['2110GPM', 'General Packing Mode'], ['2110BPM', 'Block Packing Mode']]),
  },
  SSN: {
    required: true,
    doc: 'SMPTE Standard Number. `ST2110-20:2017` unless the stream uses features new in the 2022 edition (`colorimetry=ALPHA` or `TCS=ST2115LOGS3`), which need `ST2110-20:2022`.',
    values: enumOf([['ST2110-20:2017', 'ST 2110-20:2017'], ['ST2110-20:2022', 'ST 2110-20:2022']]),
  },
  TCS: {
    doc: 'Transfer Characteristic System (ST 2110-20 §7.6). Default when absent: `SDR`.',
    values: enumOf([
      ['SDR', 'Standard dynamic range (BT.709/BT.2020 OETF)'], ['PQ', 'Perceptual Quantizer (BT.2100)'], ['HLG', 'Hybrid Log-Gamma (BT.2100)'],
      ['LINEAR', 'Linear'], ['BT2100LINPQ', 'BT.2100 linear, PQ reference'], ['BT2100LINHLG', 'BT.2100 linear, HLG reference'],
      ['ST2065-1', 'ACES (ST 2065-1)'], ['ST428-1', 'SMPTE ST 428-1 (D-Cinema)'], ['DENSITY', 'Printing density (ST 2065-3)'],
      ['ST2115LOGS3', 'S-Log3 (ST 2115, ST 2110-20:2022)'], ['UNSPECIFIED', 'Unspecified'],
    ]),
  },
  RANGE: {
    doc: 'Signal range (ST 2110-20 §7.3). Default when absent: `NARROW`. With `colorimetry=BT2100` only `NARROW` or `FULL` are allowed.',
    values: enumOf([['NARROW', 'Narrow (“legal”) range'], ['FULLPROTECT', 'Full range excluding protected codes'], ['FULL', 'Full range']]),
  },
  MAXUDP: { doc: 'Maximum UDP payload size in bytes, 20–8960 (ST 2110-10 §6.4 / §8.4). `1460` = standard UDP size limit (default), `8960` = extended (jumbo frames).' },
  PAR: { doc: 'Pixel aspect ratio as `w:h` with the smallest integers, e.g. `12:11` (ST 2110-20 §7.3). Default when absent: `1:1`.' },
  interlace: { flag: true, doc: 'Name-only flag: the video is interlaced (or PsF together with `segmented`). ST 2110-20 §7.3.' },
  segmented: { flag: true, doc: 'Name-only flag: progressive segmented frame (PsF). Only valid together with `interlace`. ST 2110-20 §7.3.' },
  TP: {
    doc: 'Sender traffic-shaping type (ST 2110-21 §8.1). Required for ST 2110-21 senders.',
    values: enumOf([['2110TPN', 'Narrow sender (gapped)'], ['2110TPNL', 'Narrow linear sender'], ['2110TPW', 'Wide sender']]),
  },
  TROFF: { doc: 'TR_OFFSET in microseconds (ST 2110-21 §8.2): offset of the first packet of a frame from the frame boundary. Non-negative.' },
  CMAX: { doc: 'Maximum packet burst (C_MAX) the sender emits (ST 2110-21 §8.2). Positive integer.' },
  TSMODE: { doc: 'RTP timestamp mode (ST 2110-10:2022 §8.7): `SAMP` sampling time, `NEW` new timestamp, `PRES` preserved.', values: enumOf([['SAMP', 'Sampling instant'], ['NEW', 'Newly generated'], ['PRES', 'Preserved from source']]) },
  TSDELAY: { doc: 'Timestamp delay in microseconds (ST 2110-10:2022 §8.7), non-negative integer.' },
};

/** Channel-order grouping symbols of ST 2110-30 §6.2.2 and how many channels each occupies. */
const CHANNEL_GROUPS = {
  M: [1, 'Mono'], DM: [2, 'Dual mono'], ST: [2, 'Standard stereo (L, R)'], LtRt: [2, 'Matrix stereo (Lt, Rt)'],
  51: [6, '5.1 surround (L, R, C, LFE, Ls, Rs)'], AES3: [2, 'AES3 pair (ST 2110-31 only)'], 71: [8, '7.1 surround'], 222: [24, '22.2 surround'], SGRP: [4, 'SDI audio group (4 channels)'],
};
const channelGroup = (sym) => CHANNEL_GROUPS[sym] || (/^U(\d\d)$/.test(sym) && +sym.slice(1) >= 1 && +sym.slice(1) <= 64
  ? [+sym.slice(1), `Undefined group of ${+sym.slice(1)} channel(s)`] : undefined);

/** ST 2110-22 / RFC 9134 JPEG XS value lists. */
const JXSV = {
  profile: ['HighBayer', 'MainBayer', 'LightBayer', 'High4444.12', 'Main4444.12', 'High444.12', 'Main444.12', 'Light444.12',
    'Main422.10', 'Light422.10', 'Light-Subline422.10', 'MLS.12', 'High420.12', 'Main420.12'],
  level: ['1k-1', 'Bayer2k-1', '2k-1', 'Bayer4k-1', '4k-1', 'Bayer8k-1', '4k-2', 'Bayer8k-2', '4k-3', 'Bayer8k-3', '8k-1',
    'Bayer16k-1', '8k-2', 'Bayer16k-2', '8k-3', 'Bayer16k-3', '10k-1', 'Bayer20k-1'],
  sublevel: ['Full', 'Sublev12bpp', 'Sublev9bpp', 'Sublev6bpp', 'Sublev4bpp', 'Sublev3bpp', 'Sublev2bpp'],
  sampling: [...Object.keys(VIDEO_PARAMS.sampling.values), 'UNSPECIFIED'],
  colorimetry: ['BT601-5', 'BT709-2', 'SMPTE240M', 'BT601', 'BT709', 'BT2020', 'BT2100', 'ST2065-1', 'ST2065-3', 'XYZ', 'UNSPECIFIED'],
  TCS: ['SDR', 'PQ', 'HLG', 'UNSPECIFIED'],
  SSN: ['ST2110-22:2019', 'ST2110-22:2022'],
};

const OTHER_PARAMS = {
  'channel-order': { doc: 'Audio channel order (ST 2110-30 §6.2.2), e.g. `SMPTE2110.(51,ST)` = 5.1 followed by stereo. Symbols: `M` mono, `DM` dual mono, `ST` stereo, `LtRt` matrix stereo, `51`, `71`, `222` surround, `SGRP` SDI group, `U01`–`U64` undefined.' },
  DID_SDID: { doc: 'ANC data identifier carried by the stream, `{0xDID,0xSDID}` (ST 2110-40). May be repeated for several data types.' },
  VPID_Code: { doc: 'Video payload identifier (SMPTE ST 352 byte 1) of the associated video (ST 2110-40).' },
  TM: { doc: 'ANC transmission mode (ST 2110-40:2023 §7): `CTM` codestream transmission mode, `LLTM` low-latency transmission mode. Requires `SSN=ST2110-40:2023`.' },
  packetmode: { doc: 'JPEG XS packetization mode (RFC 9134): `0` codestream, `1` slice. Required for `jxsv`.' },
  transmode: { doc: 'JPEG XS transmission mode (RFC 9134): `0` out-of-order allowed, `1` sequential.' },
  profile: { doc: 'JPEG XS profile (ISO/IEC 21122-2), e.g. `High444.12`.' },
  level: { doc: 'JPEG XS level (ISO/IEC 21122-2), e.g. `1k-1`.' },
  sublevel: { doc: 'JPEG XS sublevel (ISO/IEC 21122-2), e.g. `Sublev3bpp`.' },
};

/** Media formats recognised from a=rtpmap encoding names. */
const ENCODINGS = {
  raw: { kind: 'video', std: 'ST 2110-20', clock: 90000 },
  jxsv: { kind: 'video', std: 'ST 2110-22 (JPEG XS)', clock: 90000 },
  smpte291: { kind: 'anc', std: 'ST 2110-40', clock: 90000 },
  L16: { kind: 'audio', std: 'ST 2110-30', bytes: 2 },
  L24: { kind: 'audio', std: 'ST 2110-30', bytes: 3 },
  AM824: { kind: 'audio', std: 'ST 2110-31', bytes: 4 },
};
const AUDIO_RATES = ['44100', '48000', '96000'];

const LINE_TYPES = {
  v: ['Protocol version', '`v=0`. Must be the first line.'],
  o: ['Origin', '`o=<username> <sess-id> <sess-version> IN <IP4|IP6> <unicast-address>`'],
  s: ['Session name', '`s=<session name>`. Exactly one.'],
  i: ['Information', '`i=<session or media title>`'],
  u: ['URI', '`u=<uri>`'],
  e: ['Email', '`e=<email address>`'],
  p: ['Phone', '`p=<phone number>`'],
  c: ['Connection data', '`c=IN <IP4|IP6> <address>[/<ttl>][/<count>]`. IPv4 multicast needs a TTL.'],
  b: ['Bandwidth', '`b=<bwtype>:<bandwidth in kbit/s>`, e.g. `b=AS:2500000`'],
  t: ['Timing', '`t=<start> <stop>`; `t=0 0` = permanent session.'],
  r: ['Repeat times', '`r=<interval> <duration> <offsets>`'],
  z: ['Time zones', '`z=<adjustment time> <offset> ...`'],
  k: ['Encryption key', '`k=<method>[:<key>]` (obsolete)'],
  a: ['Attribute', '`a=<attribute>[:<value>]`'],
  m: ['Media description', '`m=<media> <port>[/<count>] <proto> <fmt> ...` — starts a new media section.'],
};

const ATTRIBUTES = {
  rtpmap: '`a=rtpmap:<payload type> <encoding>/<clock rate>[/<channels>]` — maps an RTP payload type to a format. ST 2110: `raw/90000` video, `L24/48000/<ch>` audio, `smpte291/90000` ANC, `jxsv/90000` JPEG XS.',
  fmtp: '`a=fmtp:<payload type> <param>=<value>; ...` — format parameters for the payload type.',
  'ts-refclk': 'Reference clock the RTP timestamps are derived from (RFC 7273, ST 2110-10 §8.2). ST 2110 uses `ptp=IEEE1588-2008:<grandmaster EUI-64>:<domain>`, `ptp=IEEE1588-2008:traceable`, or `localmac=<MAC>`.',
  mediaclk: 'Relationship of the media clock to the reference clock (RFC 7273, ST 2110-10 §8.1). ST 2110 uses `direct=0`.',
  'source-filter': '`a=source-filter: incl IN IP4 <destination> <source> ...` — source-specific multicast filter (RFC 4570).',
  group: '`a=group:DUP <mid> <mid>` — session-level grouping; `DUP` marks ST 2022-7 redundant copies of the same stream (RFC 7104).',
  mid: '`a=mid:<id>` — media stream identification, referenced by `a=group` (RFC 5888).',
  framecount: 'Samples per packet. Not part of ST 2110-30, AES67 or RFC 8866 (some RAVENNA devices add it); ST 2110 receivers take the packet size from `a=ptime` and ignore this.',
  ptime: 'Packet time in milliseconds. Required for ST 2110-30 audio: `1` (1 ms, levels A/B) or `0.125` (125 µs, level C).',
  maxptime: 'Maximum packet time in milliseconds (RFC 8866).',
  recvonly: 'Direction: receive only.', sendonly: 'Direction: send only.', sendrecv: 'Direction: send and receive.', inactive: 'Direction: inactive.',
};

module.exports = { JXSV, VIDEO_PARAMS, OTHER_PARAMS, CHANNEL_GROUPS, channelGroup, ENCODINGS, AUDIO_RATES, LINE_TYPES, ATTRIBUTES };
