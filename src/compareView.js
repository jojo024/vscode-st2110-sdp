'use strict';
// "Compare SDP Files" command: a side-by-side, field-by-field comparison of two SDP files in a webview.
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const { compare } = require('./compare');
const { renderHtml } = require('./compareHtml');

const panels = new Map(); // "uriA|uriB" -> Comparison

const isSdp = (uri) => /\.sdp$/i.test(uri.path);
const baseName = (uri) => path.posix.basename(uri.path);
const displayPath = (uri) => (uri.scheme === 'file' ? vscode.workspace.asRelativePath(uri, true) : uri.toString());

class Comparison {
  constructor(left, right) {
    this.left = left;
    this.right = right;
    this.panel = vscode.window.createWebviewPanel('st2110Sdp.compare', '', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [],
    });
    this.panel.iconPath = new vscode.ThemeIcon('diff');
    this.timer = undefined;
    this.disposables = [
      this.panel.onDidDispose(() => this.dispose()),
      this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m)),
      vscode.workspace.onDidChangeTextDocument((e) => { if (this.involves(e.document.uri)) this.schedule(); }),
      vscode.workspace.onDidSaveTextDocument((d) => { if (this.involves(d.uri)) this.schedule(); }),
    ];
    panels.set(this.key, this);
  }

  get key() { return `${this.left.toString()}|${this.right.toString()}`; }

  involves(uri) { return uri.toString() === this.left.toString() || uri.toString() === this.right.toString(); }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render(), 300);
  }

  async render() {
    let docA, docB;
    try {
      [docA, docB] = await Promise.all([vscode.workspace.openTextDocument(this.left), vscode.workspace.openTextDocument(this.right)]);
    } catch (err) {
      vscode.window.showErrorMessage(`Could not open SDP file: ${err.message || err}`);
      return;
    }
    let nameA = baseName(this.left), nameB = baseName(this.right);
    if (nameA === nameB) {
      // Same file name in two folders: tell them apart by their parent folder.
      nameA = path.posix.join(path.posix.basename(path.posix.dirname(this.left.path)), nameA);
      nameB = path.posix.join(path.posix.basename(path.posix.dirname(this.right.path)), nameB);
    }
    this.panel.title = `${baseName(this.left)} ↔ ${baseName(this.right)}`;
    this.panel.webview.html = renderHtml(compare(docA.getText(), docB.getText()), {
      nameA,
      nameB,
      pathA: displayPath(this.left),
      pathB: displayPath(this.right),
      nonce: crypto.randomBytes(16).toString('base64'),
      cspSource: this.panel.webview.cspSource,
    });
  }

  async onMessage(m) {
    if (m.type === 'reveal') {
      const uri = m.side === 'a' ? this.left : this.right;
      const doc = await vscode.workspace.openTextDocument(uri);
      const line = Math.min(Math.max(0, m.line | 0), doc.lineCount - 1);
      const range = doc.lineAt(line).range;
      await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(range.start, range.start), preserveFocus: false });
    } else if (m.type === 'swap') {
      panels.delete(this.key);
      [this.left, this.right] = [this.right, this.left];
      const existing = panels.get(this.key);
      if (existing) { this.panel.dispose(); existing.panel.reveal(); return; }
      panels.set(this.key, this);
      this.render();
    } else if (m.type === 'textDiff') {
      vscode.commands.executeCommand('vscode.diff', this.left, this.right, `${baseName(this.left)} ↔ ${baseName(this.right)}`);
    }
  }

  dispose() {
    clearTimeout(this.timer);
    if (panels.get(this.key) === this) panels.delete(this.key);
    this.disposables.forEach((d) => d.dispose());
  }
}

async function openComparison(left, right) {
  const existing = panels.get(`${left.toString()}|${right.toString()}`);
  if (existing) { existing.panel.reveal(); return existing; }
  const c = new Comparison(left, right);
  await c.render();
  return c;
}

/** Asks for the other file: open SDP editors, SDP files in the workspace, or a file picker. */
async function pickFile(exclude, placeHolder) {
  const ex = exclude ? exclude.toString() : undefined;
  const seen = new Set(ex ? [ex] : []);
  const items = [];
  const push = (uri, kind) => {
    const k = uri.toString();
    if (seen.has(k)) return;
    seen.add(k);
    items.push({ label: `$(file) ${baseName(uri)}`, description: displayPath(uri), detail: kind, uri });
  };
  for (const d of vscode.workspace.textDocuments) if (d.languageId === 'sdp' && !d.isClosed) push(d.uri, 'Open in editor');
  try {
    const files = await vscode.workspace.findFiles('**/*.sdp', '**/node_modules/**', 500);
    files.sort((a, b) => a.path.localeCompare(b.path)).forEach((u) => push(u, undefined));
  } catch { /* no workspace */ }
  const browse = { label: '$(folder-opened) Browse…', alwaysShow: true };
  const picked = await vscode.window.showQuickPick([...items, browse], { placeHolder, matchOnDescription: true });
  if (!picked) return undefined;
  if (picked !== browse) return picked.uri;
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Compare',
    filters: { 'SDP files': ['sdp'], 'All files': ['*'] },
  });
  return uris && uris[0];
}

/**
 * Command handler. VS Code passes (uri, selectedUris) from the Explorer and (uri) from an editor title menu.
 * Two files selected in the Explorer are compared directly; otherwise the clicked or active file is the left side.
 */
async function compareCommand(uri, selected) {
  if (Array.isArray(selected) && selected.length === 2) {
    return openComparison(selected[0], selected[1]);
  }
  let left = uri instanceof vscode.Uri ? uri : undefined;
  if (!left) {
    const ed = vscode.window.activeTextEditor;
    if (ed && (ed.document.languageId === 'sdp' || isSdp(ed.document.uri))) left = ed.document.uri;
  }
  if (!left) left = await pickFile(undefined, 'First SDP file to compare');
  if (!left) return undefined;
  const right = await pickFile(left, `Compare ${baseName(left)} with…`);
  if (!right) return undefined;
  return openComparison(left, right);
}

function register(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('st2110Sdp.compare', compareCommand),
    { dispose: () => [...panels.values()].forEach((p) => p.panel.dispose()) },
  );
}

module.exports = { register };
