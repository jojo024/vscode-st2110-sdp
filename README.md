# SMPTE ST 2110 SDP for VS Code

Syntax highlighting, folding and an outline for **SDP** files (RFC 4566 / RFC 8866) as used in
**SMPTE ST 2110** broadcast IP and **ST 2022-7** redundant (DUP) streams.

![An ST 2110 SDP highlighted in the Dark+ theme](preview-dark.png)

## Features

- **Every SDP line type**: `v o s i u e p c b t r z k m a`. Lines that aren't valid SDP
  (an unknown type letter, leading whitespace, `#` comments) are flagged in red.
- **Addresses**: multicast and unicast IPv4, IPv6 and hostnames, with TTL and address count (`/128`).
- **`a=fmtp`**: each `key=value;` pair is tokenized. Known ST 2110 keys get their own scope, so a typo
  like `exactframrate` stands out:
  - video (-20 / -22 / RFC 9134): `sampling depth width height exactframerate colorimetry PM SSN TCS RANGE MAXUDP PAR interlace segmented packetmode transmode profile level sublevel`
  - traffic shaping and timing (-21 / -10): `TP TROFF CMAX TSMODE TSDELAY`
  - audio (-30 / -31): `channel-order=SMPTE2110.(51,ST)`
  - ANC and fast metadata (-40 / -41): `DID_SDID={0x41,0x01} VPID_Code TM DIT`
  - enum values (`YCbCr-4:2:2`, `BT709`, `SDR`, `2110GPM`, `2110TPN`, `ST2110-20:2017`, …), numbers,
    ratios (`30000/1001`) and hex.
- **`a=rtpmap`**: payload type, encoding (`raw`, `L24`, `smpte291`, `jxsv`, `AM824`, …), clock rate and channels.
- **`a=ts-refclk`**: PTP version, grandmaster clock identity (`00-1D-C1-FF-FE-12-34-56`), domain,
  `traceable` and `localmac=`.
- **`a=mediaclk`, `a=source-filter`, `a=group:DUP`, `a=mid`, direction attributes**, plus generic attributes.
- **Folding** per section: the session section and each `m=` block.
- **Outline / breadcrumbs**: one entry per stream, e.g.
  `video (primary) — RTP/AVP · raw/90000 · 1920x1080i25 · 239.10.1.1:20007`.

Files ending in `.sdp` are picked up automatically, and so is any file whose first line is `v=0`.

## Install

From the **VS Code Marketplace**: search for `ST 2110 SDP` in the Extensions view, or run:

```bash
code --install-extension jojo024.st2110-sdp
```

Or download `st2110-sdp-0.1.0.vsix` from the [latest release](https://github.com/jojo024/vscode-st2110-sdp/releases/latest), then:

```bash
code --install-extension st2110-sdp-0.1.0.vsix
```

Or, in VS Code: Extensions view → `…` → **Install from VSIX…**

## Develop

```bash
npm install
npm run build:grammar   # regenerate syntaxes/sdp.tmLanguage.json from scripts/build-grammar.js
npm test                # tokenizes samples/ with vscode-textmate and checks scopes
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
