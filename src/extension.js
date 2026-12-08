'use strict';
const vscode = require('vscode');

/**
 * Splits an SDP document into its session section and one section per m= line.
 * Trailing blank lines are not counted as part of a section.
 */
function parseSections(document) {
  const sections = [];
  let current = null;
  for (let i = 0; i < document.lineCount; i++) {
    const text = document.lineAt(i).text;
    if (i === 0 || text.startsWith('m=')) {
      current = { start: i, end: i, lines: [] };
      sections.push(current);
    }
    current.lines.push(text);
    if (text.trim() !== '') current.end = i;
  }
  return sections;
}

function attr(lines, name) {
  const prefix = `a=${name}:`;
  const line = lines.find((l) => l.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : undefined;
}

function describeMedia(section) {
  const [, media = '?', port = '?', proto = ''] = /^m=(\S+)\s+(\S+)\s+(\S+)/.exec(section.lines[0]) || [];
  const conn = section.lines.find((l) => l.startsWith('c='));
  const addr = conn ? (conn.split(/\s+/)[2] || '').split('/')[0] : undefined;
  const rtpmap = attr(section.lines, 'rtpmap');
  const fmtp = attr(section.lines, 'fmtp') || '';
  const param = (k) => (new RegExp(`(?:^|[;\\s])${k}=([^;\\s]+)`).exec(fmtp) || [])[1];

  const details = [];
  if (rtpmap) details.push(rtpmap.replace(/^\d+\s+/, ''));
  const w = param('width'), h = param('height'), fr = param('exactframerate');
  if (w && h) details.push(`${w}x${h}${/(^|[;\s])interlace\b/.test(fmtp) ? 'i' : 'p'}${fr || ''}`);
  if (addr) details.push(`${addr}:${port}`);

  const mid = attr(section.lines, 'mid');
  return {
    name: `${media}${mid ? ` (${mid})` : ''}`,
    detail: [proto, ...details].filter(Boolean).join(' · '),
    kind: media === 'audio' ? vscode.SymbolKind.Event : media === 'video' ? vscode.SymbolKind.Class : vscode.SymbolKind.Struct,
  };
}

function activate(context) {
  const selector = { language: 'sdp' };

  context.subscriptions.push(
    vscode.languages.registerFoldingRangeProvider(selector, {
      provideFoldingRanges(document) {
        return parseSections(document)
          .filter((s) => s.end > s.start)
          .map((s) => new vscode.FoldingRange(s.start, s.end, vscode.FoldingRangeKind.Region));
      },
    }),

    vscode.languages.registerDocumentSymbolProvider(selector, {
      provideDocumentSymbols(document) {
        return parseSections(document).map((s, idx) => {
          const range = new vscode.Range(s.start, 0, s.end, document.lineAt(s.end).text.length);
          const selection = document.lineAt(s.start).range;
          if (idx === 0 && !s.lines[0].startsWith('m=')) {
            const name = (s.lines.find((l) => l.startsWith('s=')) || 's=Session').slice(2).trim() || 'Session';
            const group = attr(s.lines, 'group');
            return new vscode.DocumentSymbol(name, group ? `group:${group}` : 'session', vscode.SymbolKind.Module, range, selection);
          }
          const d = describeMedia(s);
          return new vscode.DocumentSymbol(d.name, d.detail, d.kind, range, selection);
        });
      },
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
