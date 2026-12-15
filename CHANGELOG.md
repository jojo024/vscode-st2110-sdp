# Changelog

## 0.3.0

- **Compare SDP Files**: a side-by-side, field-by-field comparison of two SDP files. Streams are paired by
  `a=mid` (then by media type and order), `a=fmtp` parameters are compared one by one regardless of order,
  and changed parts of values are highlighted. Start it from two files selected in the Explorer, the diff
  icon in an SDP editor's title bar, or the Command Palette. Click a value to jump to its line.

## 0.2.1

- Long lines (such as `a=fmtp`) now wrap at the window edge in SDP files, with the wrapped part indented.
  Turn it off with `"[sdp]": { "editor.wordWrap": "off" }` in your settings.

## 0.2.0

- **Validation** against RFC 8866 and SMPTE ST 2110-10/-20/-21/-22/-30/-31/-40 and ST 2022-7. More than
  100 rules, each with a code, a spec reference and quick fixes where the correction is clear (typos in
  parameter names and values, frame-rate ratios, missing TTL, PTP syntax, …).
- Checks that ST 2022-7 legs carry identical formats, that audio packets fit the 1460-byte UDP limit, and
  that `channel-order` matches the `rtpmap` channel count.
- **Hover help** for line types, attributes, fmtp parameters and their allowed values.
- Settings: `st2110Sdp.validation.enabled`, `st2110Sdp.validation.ignore`.

## 0.1.0

- Syntax highlighting for SDP with ST 2110 / ST 2022-7 extensions, folding per media section, outline.
