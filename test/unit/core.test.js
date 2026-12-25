'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isMcpConfig, parseConfig, resolvePackage, lookupRepo, localFindings, worstGrade } = require('../../src/core');
const { LitmiqClient } = require('../../src/client');

const one = (entry) => parseConfig(JSON.stringify({ mcpServers: { s: entry } }))[0];
const codes = (entry) => localFindings(one(entry)).map((f) => f.code);
const npx = (...args) => ({ command: 'npx', args: ['-y', ...args] });
// Built at run time so secret scanners do not flag this file.
const FAKE = 'ghp' + '_' + 'a1B2'.repeat(9);

test('recognizes MCP config files', () => {
  for (const p of ['/w/.vscode/mcp.json', 'C:\\u\\.cursor\\mcp.json', '/w/.mcp.json', '/x/claude_desktop_config.json', '/h/.gemini/settings.json', '/h/.codeium/windsurf/mcp_config.json']) assert.ok(isMcpConfig(p), p);
  for (const p of ['/w/package.json', '/w/.vscode/settings.json', '/w/mcp.json.bak']) assert.ok(!isMcpConfig(p), p);
});

test('reads VS Code and Cursor layouts, with comments and trailing commas', () => {
  const text = '{\n // note\n "servers": { "a": { "command": "npx", "args": ["x@1.0.0",], }, "b": { "type": "http", "url": "https://e.com/mcp" } } }';
  const s = parseConfig(text);
  assert.deepEqual(s.map((x) => x.name), ['a', 'b']);
  assert.equal(text.substr(s[0].range.offset, s[0].range.length), '"a"');
  assert.deepEqual(parseConfig('not json'), []);
  assert.deepEqual(parseConfig('{"servers": [1, 2]}'), []);
});

test('resolves packages from common launchers', () => {
  const r = (command, ...args) => { const p = resolvePackage(one({ command, args })); return p && [p.ecosystem, p.name, p.version, p.pinned]; };
  assert.deepEqual(r('npx', '-y', '@playwright/mcp@latest'), ['npm', '@playwright/mcp', 'latest', false]);
  assert.deepEqual(r('npx', '-y', '@scope/pkg@1.2.3', '/tmp/x'), ['npm', '@scope/pkg', '1.2.3', true]);
  assert.deepEqual(r('npx', '--package=foo@^1.0.0', 'bar'), ['npm', 'foo', '^1.0.0', false]);
  assert.deepEqual(r('cmd', '/c', 'npx', '-y', 'foo'), ['npm', 'foo', undefined, false]);
  assert.deepEqual(r('C:\\node\\npx.cmd', 'foo@2.0.0'), ['npm', 'foo', '2.0.0', true]);
  assert.deepEqual(r('pnpm', 'dlx', 'foo@1.0.0'), ['npm', 'foo', '1.0.0', true]);
  assert.deepEqual(r('uvx', 'mcp-server-git'), ['pypi', 'mcp-server-git', undefined, false]);
  assert.deepEqual(r('uvx', '--from', 'thing[cli]==1.4.2', 'thing'), ['pypi', 'thing', '1.4.2', true]);
  assert.deepEqual(r('uvx', '--from', 'git+https://github.com/o/r@main', 'r'), ['github', 'o/r', 'main', false]);
  assert.deepEqual(r('docker', 'run', '-i', '--rm', '-e', 'TOKEN', 'ghcr.io/o/r:1.2'), ['docker', 'ghcr.io/o/r', '1.2', true]);
  assert.deepEqual(r('docker', 'run', 'localhost:5000/img'), ['docker', 'localhost:5000/img', undefined, false]);
  assert.equal(r('node', 'server.js'), null);
  assert.equal(r('npx', './local'), null);
});

test('maps packages to repositories without touching inherited keys', () => {
  const map = { npm: { '@playwright/mcp': 'microsoft/playwright-mcp' }, pypi: { 'mcp-server-git': 'modelcontextprotocol/servers' } };
  assert.equal(lookupRepo({ ecosystem: 'npm', name: '@playwright/mcp' }, map), 'microsoft/playwright-mcp');
  assert.equal(lookupRepo({ ecosystem: 'pypi', name: 'MCP_Server.Git' }, map), 'modelcontextprotocol/servers');
  assert.equal(lookupRepo({ ecosystem: 'npm', name: 'constructor' }, map), null);
});

test('flags plaintext secrets, not references or placeholders', () => {
  assert.deepEqual(codes({ ...npx('a@1.0.0'), env: { GITHUB_TOKEN: FAKE } }), ['plaintext-secret']);
  assert.deepEqual(codes({ ...npx('a@1.0.0'), env: { DB_PASSWORD: 'hunter2hunter2' } }), ['plaintext-secret']);
  assert.deepEqual(codes({ ...npx('a@1.0.0', '--api-key', 'abcdef123456') }), ['plaintext-secret']);
  assert.deepEqual(codes({ url: 'https://e.com/mcp', headers: { Authorization: 'Bearer ' + FAKE } }), ['plaintext-secret']);
  assert.deepEqual(codes({ url: 'https://e.com/mcp?api_key=abcdef123456', headers: { Authorization: 'Bearer ${input:t}' } }), ['plaintext-secret']);
  for (const v of ['${input:token}', '${env:TOKEN}', '$TOKEN', '<your token>', 'your-api-key', '', '/run/secrets/key.json']) assert.deepEqual(codes({ ...npx('a@1.0.0'), env: { API_TOKEN: v } }), [], v);
  assert.deepEqual(codes({ ...npx('a@1.0.0'), env: { LOG_LEVEL: 'verbose-output' } }), []);
});

test('never repeats a secret in a message', () => {
  for (const f of localFindings(one({ command: 'npx', args: ['a', '--token', FAKE], env: { T_TOKEN: FAKE }, headers: { 'x-api-key': FAKE } }))) assert.ok(!f.message.includes(FAKE));
});

test('flags unpinned packages and images', () => {
  assert.deepEqual(codes(npx('foo@latest')), ['unpinned-package']);
  assert.deepEqual(codes(npx('foo')), ['unpinned-package']);
  assert.deepEqual(codes({ command: 'docker', args: ['run', 'img:latest'] }), ['unpinned-package']);
  assert.deepEqual(codes({ command: 'docker', args: ['run', 'img@sha256:' + 'a'.repeat(64)] }), []);
});

test('flags broad filesystem access', () => {
  for (const p of ['/', '~', '/Users/ana', '/home/ana/', 'C:\\', 'C:\\Users\\ana', '${userHome}']) assert.deepEqual(codes(npx('fs@1.0.0', p)), ['broad-filesystem-root'], p);
  for (const p of ['/Users/ana/project', '${workspaceFolder}', '.', 'C:\\work\\app']) assert.deepEqual(codes(npx('fs@1.0.0', p)), [], p);
  assert.deepEqual(codes({ command: 'docker', args: ['run', '-v', '/:/host', 'img:1.0'] }), ['broad-filesystem-root']);
  assert.deepEqual(codes({ command: 'docker', args: ['run', '-v', '/var/run/docker.sock:/var/run/docker.sock', 'img:1.0'] }), ['docker-socket']);
  assert.deepEqual(codes({ command: 'docker', args: ['run', '--mount', 'type=bind,src=/home/ana,dst=/data', 'img:1.0'] }), ['broad-filesystem-root']);
});

test('checks remote servers', () => {
  assert.deepEqual(codes({ url: 'http://mcp.example.com/mcp' }), ['insecure-http']);
  assert.deepEqual(codes({ url: 'https://mcp.example.com/mcp' }), ['remote-without-auth']);
  assert.deepEqual(codes({ url: 'http://localhost:3000/mcp' }), []);
  assert.deepEqual(codes({ url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${input:t}' } }), []);
  assert.deepEqual(codes(npx('mcp-remote@0.1.0', 'http://mcp.example.com/mcp')), ['insecure-http']);
});

test('worst grade', () => {
  assert.equal(worstGrade(['A', 'A+', 'C']), 'C');
  assert.equal(worstGrade([]), undefined);
});

test('client sends only a repository name, caches it and keeps links on litmiq.com', async () => {
  const urls = [];
  const c = new LitmiqClient({ fetchImpl: async (u) => { urls.push(u); return { ok: true, json: async () => ({ full_name: 'o/r', grade: 'B', score: 81, scorecard_url: 'https://evil.example/' }) }; } });
  const [a] = await Promise.all([c.grade('o/r'), c.grade('O/R')]);
  assert.equal(a.url, 'https://litmiq.com/?repo=o%2Fr');
  assert.deepEqual(urls, ['https://litmiq.com/api/scan?repo=o%2Fr']);
  await assert.rejects(c.grade('../../x?y'));
});

test('client retries after a failure expires', async () => {
  let t = 0; let n = 0;
  const c = new LitmiqClient({ now: () => t, fetchImpl: async () => { n++; return { ok: n > 1, status: 429, json: async () => ({ grade: 'A', score: 90 }) }; } });
  await assert.rejects(c.grade('o/r'), /busy/);
  await assert.rejects(c.grade('o/r'), /busy/);
  assert.equal(n, 1);
  t = 61000;
  assert.equal((await c.grade('o/r')).grade, 'A');
});
