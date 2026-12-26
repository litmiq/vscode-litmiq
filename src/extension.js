'use strict';
const vscode = require('vscode');
const os = require('os');
const path = require('path');
const core = require('./core');
const { LitmiqClient } = require('./client');

const SEVERITY = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, information: vscode.DiagnosticSeverity.Information };
const GLOB = '**/{mcp.json,.mcp.json,claude_desktop_config.json,mcp_config.json,cline_mcp_settings.json,mcp_settings.json,.gemini/settings.json,.claude/settings.json}';
const DOCS = 'https://litmiq.com/integrations/';
const DOC_ANCHOR = 'https://github.com/litmiq/vscode-litmiq#what-it-flags';

function activate(context) {
  require('./inventory').register(context, vscode);
  const client = new LitmiqClient({ version: context.extension.packageJSON.version });
  const diagnostics = vscode.languages.createDiagnosticCollection('litmiq');
  const status = vscode.window.createStatusBarItem('litmiq.status', vscode.StatusBarAlignment.Right, 90);
  status.name = 'Litmiq MCP Security';
  status.command = 'litmiq.showSummary';
  const lensChanged = new vscode.EventEmitter();
  const files = new Map(); // uri string -> { uri, rows, findings }
  const setting = (k) => vscode.workspace.getConfiguration('litmiq').get(k);

  async function gradeFor(server) {
    const pkg = core.resolvePackage(server);
    if (!setting('gradeLookups')) return { state: 'off', pkg };
    if (!pkg) return { state: server.url ? 'remote' : 'local', pkg };
    try {
      let repo = pkg.repo;
      if (!repo) repo = core.lookupRepo(pkg, await client.packages());
      if (!repo) return { state: 'unknown', pkg };
      return { state: 'graded', pkg, card: await client.grade(repo) };
    } catch (e) { return { state: 'error', pkg, message: e.message }; }
  }

  async function check(doc) {
    if (!core.isMcpConfig(doc.uri.fsPath)) return;
    const key = doc.uri.toString();
    const version = doc.version;
    const servers = core.parseConfig(doc.getText()).filter((s) => !s.disabled);
    const toRange = (r) => new vscode.Range(doc.positionAt(r.offset), doc.positionAt(r.offset + r.length));
    const findings = servers.flatMap(core.localFindings).map((f) => ({ ...f, range: toRange(f.range) }));
    if (setting('diagnostics')) {
      diagnostics.set(doc.uri, findings.map((f) => {
        const d = new vscode.Diagnostic(f.range, f.message, SEVERITY[f.severity]);
        d.source = 'Litmiq';
        d.code = { value: f.code, target: vscode.Uri.parse(DOC_ANCHOR) };
        return d;
      }));
    } else diagnostics.delete(doc.uri);
    const old = files.get(key);
    const rows = servers.map((s) => ({ server: s.name, range: toRange(s.range), result: { state: 'loading' }, issues: findings.filter((f) => f.server === s.name).length }));
    if (old) for (const r of rows) { const o = old.rows.find((x) => x.server === r.server); if (o) r.result = o.result; }
    const entry = { uri: doc.uri, rows, findings };
    files.set(key, entry);
    refreshUi();
    await Promise.all(servers.map(async (s, i) => { rows[i].result = await gradeFor(s); }));
    if (files.get(key) === entry && (doc.isClosed || doc.version === version)) refreshUi();
  }

  const title = (r) => {
    const x = r.result;
    if (x.state === 'graded') return '$(shield) Litmiq grade ' + x.card.grade + ' (' + x.card.score + '/100)  ' + x.card.repo;
    if (x.state === 'loading') return '$(sync~spin) Litmiq: checking';
    if (x.state === 'unknown') return '$(shield) Litmiq: ' + x.pkg.name + ' is not in the Security Index';
    if (x.state === 'remote') return '$(cloud) Litmiq: remote server, no repository to grade';
    if (x.state === 'error') return '$(warning) Litmiq: ' + x.message;
    if (x.state === 'off') return '$(shield) Litmiq: grade lookups are off';
    return '$(shield) Litmiq: local command, no public package to grade';
  };

  function refreshUi() {
    lensChanged.fire();
    const all = [...files.values()];
    const rows = all.flatMap((f) => f.rows);
    if (!rows.length) return status.hide();
    const issues = all.reduce((n, f) => n + f.findings.filter((x) => x.severity !== 'information').length, 0);
    const worst = core.worstGrade(rows.filter((r) => r.result.state === 'graded').map((r) => r.result.card.grade));
    status.text = '$(shield) MCP' + (worst ? ' ' + worst : '') + (issues ? ' $(warning) ' + issues : '');
    status.tooltip = 'Litmiq: ' + rows.length + ' MCP server' + (rows.length === 1 ? '' : 's') + (worst ? ', lowest grade ' + worst : '') + ', ' + issues + ' local issue' + (issues === 1 ? '' : 's') + '. Select for details.';
    status.backgroundColor = worst === 'F' || all.some((f) => f.findings.some((x) => x.severity === 'error')) ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    status.show();
  }

  async function checkUri(uri) {
    try { await check(await vscode.workspace.openTextDocument(uri)); } catch { forget(uri); }
  }
  function forget(uri) { files.delete(uri.toString()); diagnostics.delete(uri); refreshUi(); }
  async function checkWorkspace() {
    const found = await vscode.workspace.findFiles(GLOB, '**/{node_modules,.git,dist,build}/**', 50);
    const open = vscode.workspace.textDocuments.filter((d) => core.isMcpConfig(d.uri.fsPath)).map((d) => d.uri);
    const uris = new Map([...found, ...open].map((u) => [u.toString(), u]));
    await Promise.all([...uris.values()].map(checkUri));
  }

  const timers = new Map();
  function later(doc) {
    if (!core.isMcpConfig(doc.uri.fsPath)) return;
    const k = doc.uri.toString();
    clearTimeout(timers.get(k));
    timers.set(k, setTimeout(() => { timers.delete(k); check(doc).catch(() => {}); }, 600));
  }

  const open = (url) => vscode.env.openExternal(vscode.Uri.parse(url));
  const watcher = vscode.workspace.createFileSystemWatcher(GLOB);
  context.subscriptions.push(
    diagnostics, status, lensChanged, watcher,
    { dispose: () => timers.forEach(clearTimeout) },
    watcher.onDidCreate(checkUri), watcher.onDidChange(checkUri), watcher.onDidDelete(forget),
    vscode.workspace.onDidOpenTextDocument((d) => { if (core.isMcpConfig(d.uri.fsPath)) check(d).catch(() => {}); }),
    vscode.workspace.onDidChangeTextDocument((e) => later(e.document)),
    vscode.workspace.onDidCloseTextDocument((d) => { if (!vscode.workspace.getWorkspaceFolder(d.uri)) forget(d.uri); }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('litmiq')) checkWorkspace(); }),
    vscode.languages.registerCodeLensProvider([{ language: 'json' }, { language: 'jsonc' }], {
      onDidChangeCodeLenses: lensChanged.event,
      provideCodeLenses(doc) {
        const f = files.get(doc.uri.toString());
        if (!f || !setting('codeLens')) return [];
        return f.rows.map((r) => new vscode.CodeLens(r.range, r.result.state === 'graded'
          ? { title: title(r), tooltip: 'Open the Litmiq scorecard. The grade covers the whole repository.', command: 'litmiq.openScorecard', arguments: [r.result.card.url] }
          : { title: title(r), command: 'litmiq.showSummary' }));
      },
    }),
    vscode.commands.registerCommand('litmiq.refresh', async () => { client.clear(); await checkWorkspace(); }),
    vscode.commands.registerCommand('litmiq.openScorecard', (url) => open(typeof url === 'string' && url.startsWith('https://litmiq.com/') ? url : 'https://litmiq.com/directory/')),
    vscode.commands.registerCommand('litmiq.showSummary', async () => {
      const items = [...files.values()].flatMap((f) => f.rows.map((r) => ({
        label: r.server, description: title(r).replace(/\$\([^)]*\)\s*/g, ''),
        detail: vscode.workspace.asRelativePath(f.uri) + (r.issues ? ', ' + r.issues + ' note' + (r.issues === 1 ? '' : 's') + ' in this file' : ''), f, r,
      })));
      items.push({ label: '$(file) Open an MCP config on this computer', pick: true }, { label: '$(question) Litmiq docs', docs: true });
      const it = await vscode.window.showQuickPick(items, { title: 'Litmiq MCP Security', placeHolder: 'Select a server to go to its entry' });
      if (!it) return;
      if (it.docs) return open(DOCS);
      if (it.pick) return vscode.commands.executeCommand('litmiq.openUserConfig');
      const ed = await vscode.window.showTextDocument(it.f.uri);
      ed.selection = new vscode.Selection(it.r.range.start, it.r.range.start);
      ed.revealRange(it.r.range, vscode.TextEditorRevealType.InCenter);
    }),
    vscode.commands.registerCommand('litmiq.openUserConfig', async () => {
      const home = os.homedir();
      const appData = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : process.platform === 'win32' ? (process.env.APPDATA || path.join(home, 'AppData', 'Roaming')) : path.join(home, '.config');
      const known = [['Cursor', path.join(home, '.cursor', 'mcp.json')], ['VS Code', path.join(appData, 'Code', 'User', 'mcp.json')], ['Claude Desktop', path.join(appData, 'Claude', 'claude_desktop_config.json')], ['Windsurf', path.join(home, '.codeium', 'windsurf', 'mcp_config.json')], ['Gemini CLI', path.join(home, '.gemini', 'settings.json')]];
      const there = [];
      for (const [label, p] of known) { try { await vscode.workspace.fs.stat(vscode.Uri.file(p)); there.push({ label, description: p }); } catch { /* not installed */ } }
      if (!there.length) return void vscode.window.showInformationMessage('Litmiq did not find an MCP config in the usual places on this computer.');
      const it = await vscode.window.showQuickPick(there, { title: 'Open an MCP config' });
      if (it) await vscode.window.showTextDocument(vscode.Uri.file(it.description));
    }),
  );
  checkWorkspace().catch(() => {});
  return { files, checkUri, client }; // used by the integration test
}
module.exports = { activate, deactivate() {} };
