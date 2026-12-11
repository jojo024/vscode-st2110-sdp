# SMPTE ST 2110 SDP for VS Code

Syntax highlighting, folding and an outline for **SDP** files (RFC 4566 / RFC 8866) as used in
**SMPTE ST 2110** broadcast IP and **ST 2022-7** redundant (DUP) streams.

![An ST 2110 SDP highlighted in the Dark+ theme](preview-dark.png)

## Features

### Validation

Problems show up as you type, with squiggles and entries in the **Problems** panel. Each one cites the
clause it comes from (RFC 8866, RFC 7273, RFC 4570, RFC 7104, ST 2110-10/-20/-21/-22/-30/-31/-40)
and shows a rule code. Many have a **quick fix** (`Ctrl+.` / `Cmd+.`), for example:

- `exactframrate=25` → *Did you mean "exactframerate"?*
- `colorimetry=BT.709` → *Did you mean "BT709"?*
- `exactframerate=60000/2002` → *Change to 30000/1001*
- `c=IN IP4 239.1.1.1` → *Add TTL /32*
- `ptp=traceable` → *Use IEEE1588-2008:traceable*
- `a=rtpmap:97 2042-raw` → *Change to "raw/90000"* (the fmtp describes ST 2110-20 video)
- missing `a=ts-refclk` → *Add "a=ts-refclk:…"*, copied from another stream of the same sender
- video, audio and ANC in one file → *Split into one SDP file per essence*

Messages explain why something is a problem and what to change, e.g. that `b=AS:300000` is less than
the 1.24 Gbit/s a 1080i29.97 4:2:2 10-bit picture needs. Where another line is involved (the first use
of a duplicated `a=mid`, the stream that set the file's essence) the problem links to it.

What is checked:

| Area | Examples |
|---|---|
| **SDP structure** (`SDP…`) | `<type>=<value>` syntax, field order `v o s i u e p c b t r z k a` / `m i c b k a`, required `v o s t`, blank lines, IPv4 multicast TTL, invalid addresses, payload types missing from `m=` or without `rtpmap`, two streams sharing one multicast destination |
| **ST 2110-10** (`ST10-…`) | encoding names in `rtpmap` (`raw`, `jxsv`, `L16`, `L24`, `AM824`, `smpte291`), one essence per file, `ts-refclk` and `mediaclk:direct=0` present per stream, PTP version, grandmaster EUI-64 (8 octets, not a 6-octet MAC), domain 0–127, `localmac`, no SRTP, dynamic payload types, correct RTP clock (90 kHz video/ANC), source-filter required for SSM (232/8), MAXUDP, one essence per SDP file |
| **ST 2110-20 / -21** (`ST20-…`, `ST21-…`) | required `sampling depth width height exactframerate colorimetry PM SSN`, allowed values, typo suggestions for parameter names and values, frame-rate ratios (`50/2`, `60000/2002`), PAR, `interlace`/`segmented` flags, BT2100 + RANGE, chroma-subsampled widths/heights, SSN edition vs. 2022-only features, TP/TROFF/CMAX |
| **ST 2110-22 / JPEG XS** (`ST22-…`) | `b=AS` bit rate, required `width height TP packetmode`, profile/level/sublevel lists, frame rate |
| **ST 2110-30 / -31 audio** (`ST30-…`, `ST31-…`) | L16/L24/AM824 sample rates and conformance, `ptime` present and giving whole samples per packet, **packet size vs. the 1460-byte UDP limit** (channels × samples × bytes), `channel-order` syntax and **channel count matching `rtpmap`** |
| **ST 2110-40 ANC** (`ST40-…`) | `DID_SDID={0xNN,0xNN}`, `VPID_Code`, SSN/TM/exactframerate per edition, parameters that do not belong to ANC (`width`, `height`) |
| **ST 2022-7** (`DUP…`) | `group:DUP` references existing, unique `mid`s; **both legs carry identical formats** (any differing fmtp/rtpmap/ptime value is flagged) |
| **Source filters** (`SF…`) | RFC 4570 syntax, destination matches the stream's `c=` address, `0.0.0.0` / multicast used as the source |

### Several essences in one file

An ST 2110 SDP file describes one sender: one essence plus its ST 2022-7 copies. Some devices export
video, audio and ANC together in one file, each reusing `a=mid:primary` / `a=mid:secondary`. Run
**ST 2110 SDP: Split into one SDP file per essence** (Command Palette, or the quick fix on the warning)
to get one file per essence, each with its own `a=group:DUP` line. The new files open unsaved, named
after the original (`sender-video.sdp`, `sender-audio.sdp`, …).

To silence a rule, use the quick fix **Ignore rule … in settings**, or list its code in
`st2110Sdp.validation.ignore`. Set `st2110Sdp.validation.enabled` to `false` to turn validation off.

The rules are based on the published RFCs and on AMWA's open-source
[sdpoker](https://github.com/AMWA-TV/sdpoker) ST 2110 checker. They are not a substitute for the
SMPTE documents, so if a rule disagrees with your edition of a standard, ignore it and
[open an issue](https://github.com/jojo024/vscode-st2110-sdp/issues).

### Hover help

Hover over a line letter, an attribute name (`ts-refclk`, `mediaclk`, …), an fmtp parameter or its value
for an explanation and the list of allowed values. Hovering `channel-order=SMPTE2110.(51,ST)`
breaks down each channel group.

### Highlighting

- **Every SDP line type** (`v o s i u e p c b t r z k m a`). Lines that are not valid SDP are shown in red.
- **Addresses**: multicast and unicast IPv4, IPv6 and hostnames, with TTL and address count (`/128`).
- **`a=fmtp`**: each `key=value;` pair, ST 2110 enum values (`YCbCr-4:2:2`, `BT709`, `2110GPM`, `ST2110-20:2017`, …),
  numbers, ratios (`30000/1001`) and hex (`{0x41,0x01}`). Known ST 2110 keys get their own scope.
- **`a=rtpmap`, `a=ts-refclk`** (PTP version, grandmaster ID, domain), **`a=mediaclk`, `a=source-filter`,
  `a=group:DUP`, `a=mid`**.

### Folding and outline

Fold the session header and each `m=` block. The Outline view and breadcrumbs list each stream, e.g.
`video (primary) — RTP/AVP · raw/90000 · 1920x1080i25 · 239.10.1.1:20007`.

Files ending in `.sdp` are picked up automatically, and so is any file whose first line is `v=0`.

### Word wrap

Long lines such as `a=fmtp` wrap at the window edge, with the continuation indented, so the whole line
stays visible. To turn it off for SDP files, add this to your settings:

```jsonc
"[sdp]": { "editor.wordWrap": "off" }
```

`Alt+Z` (`Option+Z` on Mac) toggles wrapping for the current editor.

## Install

From the **VS Code Marketplace**: search for `ST 2110 SDP` in the Extensions view, or run:

```bash
code --install-extension jojo024.st2110-sdp
```

Or download [`st2110-sdp-0.3.0.vsix`](https://github.com/jojo024/vscode-st2110-sdp/raw/main/dist/st2110-sdp-0.3.0.vsix), then:

```bash
code --install-extension st2110-sdp-0.3.0.vsix
```

Or, in VS Code: Extensions view → `…` → **Install from VSIX…**

## Develop

```bash
npm install
npm run build:grammar   # regenerate syntaxes/sdp.tmLanguage.json from scripts/build-grammar.js
npm test                # grammar scopes (vscode-textmate) + 128 validator cases
npm run package         # build the .vsix
```

To try changes live, open this folder in VS Code and press **F5**. That opens an Extension
Development Host; open `samples/*.sdp` there. **Developer: Inspect Editor Tokens and Scopes**
shows the scope of the token under the cursor.

### Custom colors

All scopes end in `.sdp`, so you can recolor anything in `settings.json`:

```jsonc
"editor.tokenColorCustomizations": {
  "textMateRules": [
    { "scope": "variable.other.constant.ip-address.ipv4.multicast.sdp", "settings": { "foreground": "#4EC9B0" } },
    { "scope": "variable.parameter.sdp", "settings": { "foreground": "#F44747", "fontStyle": "italic" } }
  ]
}
```

The second rule colors unknown fmtp keys red.

### Releasing a new version

1. Bump `version` in `package.json`, add an entry to `CHANGELOG.md`, and run `npm test`.
2. Run `npm run package` and upload the `.vsix` with **Update** at
   https://marketplace.visualstudio.com/manage/publishers/jojo024.
