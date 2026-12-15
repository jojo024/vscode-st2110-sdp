'use strict';
const vscode = require('vscode');
const { validate, parseParams } = require('./validator');
const spec = require('./spec');
const compareView = require('./compareView');

const SOURCE = 'ST 2110 SDP';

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

// ------------------------------------------------------------------ validation

const SEVERITY = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

function settings() {
  const c = vscode.workspace.getConfiguration('st2110Sdp.validation');
  return { enabled: c.get('enabled', true), ignore: new Set(c.get('ignore', [])) };
}

function issuesFor(document) {
  const cfg = settings();
  if (!cfg.enabled) return [];
  return validate(document.getText()).filter((d) => !cfg.ignore.has(d.code));
}

function refresh(document, collection) {
  if (document.languageId !== 'sdp') return;
  collection.set(document.uri, issuesFor(document).map((d) => {
    const diag = new vscode.Diagnostic(new vscode.Range(d.line, d.start, d.line, d.end), d.message, SEVERITY[d.severity]);
    diag.code = d.code;
    diag.source = SOURCE;
    return diag;
  }));
}

const codeActionProvider = {
  provideCodeActions(document, range, context) {
    const ours = context.diagnostics.filter((d) => d.source === SOURCE);
    if (!ours.length) return [];
    const actions = [];
    const issues = issuesFor(document);
    for (const diag of ours) {
      const issue = issues.find((i) => i.code === diag.code && i.line === diag.range.start.line && i.start === diag.range.start.character);
      if (issue && issue.fix) {
        const action = new vscode.CodeAction(issue.fix.title, vscode.CodeActionKind.QuickFix);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, new vscode.Range(issue.line, issue.fix.start, issue.line, issue.fix.end), issue.fix.text);
        action.diagnostics = [diag];
        action.isPreferred = true;
        actions.push(action);
      }
    }
    for (const code of new Set(ours.map((d) => d.code))) {
      const action = new vscode.CodeAction(`Ignore rule ${code} in settings`, vscode.CodeActionKind.QuickFix);
      action.command = { command: 'st2110Sdp.ignoreRule', title: action.title, arguments: [code] };
      action.diagnostics = ours.filter((d) => d.code === code);
      actions.push(action);
    }
    return actions;
  },
};

// ------------------------------------------------------------------ hover

function enumTable(values, current) {
  return Object.entries(values).map(([k, v]) => `- \`${k}\`${k === current ? ' ◀' : ''} — ${v}`).join('\n');
}

function hoverFor(line, ch) {
  // Line type letter
  if (ch <= 1 && /^[a-z]=/.test(line)) {
    const t = spec.LINE_TYPES[line[0]];
    return t && { text: `**${line[0]}=** ${t[0]}\n\n${t[1]}`, start: 0, end: 1 };
  }
  if (!line.startsWith('a=')) return undefined;
  const am = /^a=([^:\s]+)/.exec(line);
  if (!am) return undefined;
  const nameEnd = 2 + am[1].length;
  if (ch >= 2 && ch < nameEnd) {
    const doc = spec.ATTRIBUTES[am[1]];
    return doc && { text: `**a=${am[1]}**\n\n${doc}`, start: 2, end: nameEnd };
  }
  if (am[1] === 'rtpmap') {
    const r = /^a=rtpmap:\d+ ([^/\s]+)/.exec(line);
    if (r) {
      const s = line.indexOf(r[1], nameEnd);
      const enc = spec.ENCODINGS[r[1]];
      if (enc && ch >= s && ch < s + r[1].length) {
        const kinds = { video: 'video', audio: 'audio', anc: 'ancillary data' };
        return { text: `**${r[1]}** — ${enc.std} ${kinds[enc.kind]}${enc.clock ? `, RTP clock ${enc.clock} Hz` : ''}`, start: s, end: s + r[1].length };
      }
    }
  }
  if (am[1] === 'fmtp') {
    const f = /^a=fmtp:\d+ +/.exec(line);
    if (!f) return undefined;
    for (const p of parseParams(line.slice(f[0].length), f[0].length)) {
      const end = p.valEnd !== undefined ? p.valEnd : p.keyEnd;
      if (ch < p.keyStart || ch >= end) continue;
      const def = spec.VIDEO_PARAMS[p.key] || spec.OTHER_PARAMS[p.key];
      if (!def) return undefined;
      let text = `**${p.key}**\n\n${def.doc}`;
      if (p.key === 'channel-order' && p.value) {
        const m = /^SMPTE2110\.\(([^)]*)\)$/.exec(p.value);
        if (m) {
          const rows = m[1].split(',').map((sym) => { const g = spec.channelGroup(sym); return `- \`${sym}\` — ${g ? `${g[1]} (${g[0]} ch)` : 'unknown'}`; });
          text += `\n\n${rows.join('\n')}`;
        }
      } else if (def.values) {
        text += `\n\n${enumTable(def.values, p.value)}`;
      }
      return { text, start: p.keyStart, end };
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ activate

function activate(context) {
  const selector = { language: 'sdp' };
  const collection = vscode.languages.createDiagnosticCollection('st2110-sdp');
  const timers = new Map();
  const schedule = (document) => {
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); refresh(document, collection); }, 250));
  };
  const refreshAll = () => vscode.workspace.textDocuments.forEach((d) => refresh(d, collection));

  context.subscriptions.push(
    collection,
    vscode.workspace.onDidOpenTextDocument((d) => refresh(d, collection)),
    vscode.workspace.onDidChangeTextDocument((e) => schedule(e.document)),
    vscode.workspace.onDidCloseTextDocument((d) => collection.delete(d.uri)),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('st2110Sdp')) refreshAll(); }),

    vscode.commands.registerCommand('st2110Sdp.ignoreRule', async (code) => {
      const c = vscode.workspace.getConfiguration('st2110Sdp.validation');
      const list = new Set(c.get('ignore', []));
      list.add(code);
      await c.update('ignore', [...list], vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`SDP rule ${code} is now ignored. Remove it from "st2110Sdp.validation.ignore" in settings to re-enable it.`);
    }),

    vscode.languages.registerCodeActionsProvider(selector, codeActionProvider, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),

    vscode.languages.registerHoverProvider(selector, {
      provideHover(document, position) {
        const h = hoverFor(document.lineAt(position.line).text, position.character);
        if (!h) return undefined;
        return new vscode.Hover(new vscode.MarkdownString(h.text), new vscode.Range(position.line, h.start, position.line, h.end));
      },
    }),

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
  compareView.register(context);
  refreshAll();
}

function deactivate() {}

module.exports = { activate, deactivate, hoverFor };
