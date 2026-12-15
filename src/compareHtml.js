'use strict';
// HTML for the SDP comparison webview. Pure JavaScript so it can be rendered and checked outside VS Code.

const { splitDiff } = require('./compare');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function streamName(s) {
  return s ? `${s.type}${s.mid ? ` (${s.mid})` : ''}` : '';
}

function streamTitle(stream, i) {
  const { a, b } = stream;
  if (!a) return `Stream ${b.index} · ${streamName(b)}`;
  if (!b) return `Stream ${a.index} · ${streamName(a)}`;
  const na = streamName(a), nb = streamName(b);
  const nums = a.index === b.index ? `Stream ${a.index}` : `Stream ${a.index} ↔ ${b.index}`;
  return `${nums} · ${na === nb ? na : `${na} ↔ ${nb}`}`;
}

function valueCell(side, value, other, line, status) {
  if (value === undefined) return '<td class="val none">—</td>';
  let inner = esc(value) || '<span class="empty">(empty)</span>';
  if (status === 'changed') {
    const d = splitDiff(side === 'a' ? value : other, side === 'a' ? other : value);
    const mid = side === 'a' ? d.a : d.b;
    inner = `${esc(d.prefix)}<mark>${esc(mid) || ' '}</mark>${esc(d.suffix)}`;
  }
  const cls = `val ${status === 'changed' ? 'chg' : status === 'removed' ? 'del' : status === 'added' ? 'ins' : ''}`;
  return `<td class="${cls}" data-side="${side}" data-line="${line}" title="Go to line ${line + 1}">${inner}</td>`;
}

function table(rows) {
  const body = rows.map((r) => `<tr class="${r.status}"><th>${esc(r.label)}</th>${valueCell('a', r.a, r.b, r.lineA, r.status)}${valueCell('b', r.b, r.a, r.lineB, r.status)}</tr>`).join('');
  return `<table><colgroup><col class="field"><col><col></colgroup><tbody>${body}</tbody></table>`;
}

function section(title, rows, extra) {
  const n = rows.filter((r) => r.status !== 'same').length;
  const badge = extra || (n ? `<span class="badge">${n} difference${n === 1 ? '' : 's'}</span>` : '<span class="badge ok">identical</span>');
  return `<section class="${n ? 'diff' : 'nodiff'}"><h2>${esc(title)} ${badge}</h2>${table(rows)}<p class="same-note">No differences.</p></section>`;
}

function summary(result, nameA, nameB) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const paired = [result.session, ...result.streams.filter((s) => s.a && s.b)].flatMap((s) => s.rows);
  const count = (status) => paired.filter((r) => r.status === status).length;
  const onlyA = result.streams.filter((s) => !s.b).length, onlyB = result.streams.filter((s) => !s.a).length;
  const parts = [];
  if (count('changed')) parts.push(`<span>${plural(count('changed'), 'field')} changed</span>`);
  if (count('removed')) parts.push(`<span>${plural(count('removed'), 'field')} only in ${esc(nameA)}</span>`);
  if (count('added')) parts.push(`<span>${plural(count('added'), 'field')} only in ${esc(nameB)}</span>`);
  if (onlyA) parts.push(`<span>${plural(onlyA, 'stream')} only in ${esc(nameA)}</span>`);
  if (onlyB) parts.push(`<span>${plural(onlyB, 'stream')} only in ${esc(nameB)}</span>`);
  return parts.length
    ? parts.join('<span class="sep">·</span>')
    : '<span class="s-ok">No differences: both files describe the same session and streams.</span>';
}

/**
 * opts: { nameA, nameB, pathA, pathB, nonce, cspSource }
 */
function renderHtml(result, opts) {
  const { nameA, nameB, pathA = nameA, pathB = nameB, nonce, cspSource } = opts;
  const sections = [section('Session', result.session.rows)];
  result.streams.forEach((s, i) => {
    let extra;
    if (!s.a) extra = `<span class="badge ins">only in ${esc(nameB)}</span>`;
    else if (!s.b) extra = `<span class="badge del">only in ${esc(nameA)}</span>`;
    sections.push(section(streamTitle(s, i), s.rows, extra));
  });
  const anyDiff = result.counts.changed + result.counts.added + result.counts.removed > 0;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Compare SDP</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 20px 24px; }
  header { position: sticky; top: 0; z-index: 1; background: var(--vscode-editor-background); padding: 14px 0 10px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); }
  .files { display: grid; grid-template-columns: 14rem 1fr 1fr; gap: 0 12px; align-items: baseline; }
  .file { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
  .file:hover { text-decoration: underline; }
  .file small { display: block; font-weight: normal; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-top: 10px; }
  .summary { flex: 1 1 auto; }
  .sep { margin: 0 .5em; color: var(--vscode-descriptionForeground); }
  .s-ok { color: var(--vscode-testing-iconPassed, #73c991); }
  button { font: inherit; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); padding: 3px 10px; border-radius: 2px; cursor: pointer; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; user-select: none; }
  h2 { font-size: 1.05em; font-weight: 600; margin: 22px 0 6px; display: flex; align-items: center; gap: 8px; }
  .badge { font-size: .85em; font-weight: normal; padding: 0 7px; border-radius: 9px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .badge.ok { background: transparent; color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); }
  .badge.ins { background: var(--vscode-diffEditor-insertedTextBackground, rgba(155,185,85,.25)); color: var(--vscode-foreground); }
  .badge.del { background: var(--vscode-diffEditor-removedTextBackground, rgba(255,0,0,.2)); color: var(--vscode-foreground); }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
  col.field { width: 14rem; }
  th, td { text-align: left; vertical-align: top; padding: 2px 8px; border-bottom: 1px solid var(--vscode-editorGroup-border, rgba(128,128,128,.15)); overflow-wrap: anywhere; }
  th { font-weight: normal; color: var(--vscode-descriptionForeground); }
  td.val[data-line] { cursor: pointer; }
  td.val[data-line]:hover { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  td.none { color: var(--vscode-disabledForeground, var(--vscode-descriptionForeground)); }
  tr.same td { opacity: .75; }
  tr:not(.same) th { color: var(--vscode-foreground); }
  tr.changed th::before, tr.added th::before, tr.removed th::before { content: ''; display: inline-block; width: 3px; height: 1em; margin: 0 6px -2px -8px; background: var(--vscode-editorWarning-foreground, #cca700); }
  tr.added th::before { background: var(--vscode-gitDecoration-addedResourceForeground, #81b88b); }
  tr.removed th::before { background: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39); }
  td.del, td.chg[data-side="a"] mark { background: var(--vscode-diffEditor-removedTextBackground, rgba(255,0,0,.2)); }
  td.ins, td.chg[data-side="b"] mark { background: var(--vscode-diffEditor-insertedTextBackground, rgba(155,185,85,.25)); }
  mark { color: inherit; border-radius: 2px; padding: 0 1px; }
  .empty { color: var(--vscode-descriptionForeground); font-style: italic; }
  .same-note { display: none; margin: 0; color: var(--vscode-descriptionForeground); }
  body.only-diff tr.same { display: none; }
  body.only-diff section.nodiff table { display: none; }
  body.only-diff section.nodiff .same-note { display: block; }
</style>
</head>
<body class="${anyDiff ? 'only-diff' : ''}">
<header>
  <div class="files">
    <span></span>
    <span class="file" data-open="a" title="${esc(pathA)}">${esc(nameA)}<small>${esc(pathA)}</small></span>
    <span class="file" data-open="b" title="${esc(pathB)}">${esc(nameB)}<small>${esc(pathB)}</small></span>
  </div>
  <div class="toolbar">
    <span class="summary">${summary(result, nameA, nameB)}</span>
    <label><input type="checkbox" id="only"${anyDiff ? ' checked' : ''}> Only differences</label>
    <button id="swap" title="Swap left and right">Swap</button>
    <button id="text" title="Open VS Code's line-by-line text diff">Text diff</button>
  </div>
</header>
${sections.join('\n')}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const only = document.getElementById('only');
  const state = vscode.getState();
  if (state && typeof state.only === 'boolean') only.checked = state.only;
  const apply = () => document.body.classList.toggle('only-diff', only.checked);
  apply();
  only.addEventListener('change', () => { apply(); vscode.setState({ only: only.checked }); });
  document.getElementById('swap').addEventListener('click', () => vscode.postMessage({ type: 'swap' }));
  document.getElementById('text').addEventListener('click', () => vscode.postMessage({ type: 'textDiff' }));
  document.addEventListener('click', (e) => {
    const cell = e.target.closest('td[data-line]');
    if (cell) return vscode.postMessage({ type: 'reveal', side: cell.dataset.side, line: Number(cell.dataset.line) });
    const file = e.target.closest('[data-open]');
    if (file) vscode.postMessage({ type: 'reveal', side: file.dataset.open, line: 0 });
  });
</script>
</body>
</html>`;
}

module.exports = { renderHtml };
