# Changelog

## 0.3.0

- **Clearer problem messages** that say what is wrong, why it matters, and how to fix it. Where another
  line explains the problem (e.g. the first use of a duplicated `a=mid`), the problem links to it.
- **Several essences in one file** (video, audio and ANC sharing `primary`/`secondary` mids): the problem
  now says so directly. Two quick fixes: **Split into one SDP file per essence** (also in the Command
  Palette), or give each essence its own mids and `a=group:DUP` line.
- **Broken `a=rtpmap`** such as `2042-raw` (no clock rate, unknown name): says exactly what is wrong,
  suggests `raw/90000` when the fmtp describes ST 2110-20 video, and keeps checking the rest of the stream.
- New checks: empty `i=`/`s=`/`u=`/`e=`/`p=` lines (SDP014), encoding names (ST10-07, ST10-08),
  `b=AS` below the uncompressed video rate (ST20-21), `a=framecount` (ST30-12), picture parameters
  and typos in ANC fmtp (ST40-07), ANC `exactframerate` without `SSN` (ST40-08).
- New quick fixes: add a missing `a=ts-refclk` (copied from another stream when it has a PTP clock) or
  `a=mediaclk:direct=0`, add missing `PM`/`SSN`, delete empty lines and unneeded attributes.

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
