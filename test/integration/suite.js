'use strict';
// Runs inside a real VS Code window with the network stubbed.
const assert = require('node:assert/strict');
const vscode = require('vscode');

exports.run = async () => {
  const ext = vscode.extensions.getExtension('litmiq.litmiq-mcp-security');
  assert.ok(ext, 'extension is installed');
  const api = await ext.activate();
  api.client.fetch = async (u) => ({ ok: true, json: async () => (u.includes('tools-packages')
    ? { npm: { '@playwright/mcp': 'microsoft/playwright-mcp' }, pypi: {} }
    : { full_name: 'microsoft/playwright-mcp', grade: 'B', score: 81, scorecard_url: 'https://litmiq.com/score/microsoft/playwright-mcp/' }) });
  const [uri] = await vscode.workspace.findFiles('**/mcp.json');
  await vscode.window.showTextDocument(uri);
  await vscode.commands.executeCommand('litmiq.refresh');
  const codes = vscode.languages.getDiagnostics(uri).map((d) => d.code.value).sort();
  assert.deepEqual(codes, ['broad-filesystem-root', 'insecure-http', 'plaintext-secret', 'unpinned-package']);
  const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri);
  const titles = lenses.map((l) => l.command.title);
  assert.ok(titles.some((t) => t.includes('Litmiq grade B (81/100)')), titles.join(' | '));
  assert.ok(titles.some((t) => t.includes('remote server')), titles.join(' | '));
  await vscode.workspace.getConfiguration('litmiq').update('diagnostics', false, vscode.ConfigurationTarget.Global);
  await api.checkUri(uri);
  assert.equal(vscode.languages.getDiagnostics(uri).length, 0);
  await vscode.workspace.getConfiguration('litmiq').update('diagnostics', undefined, vscode.ConfigurationTarget.Global);
  console.log('integration test passed: ' + titles.join(' | '));
};
