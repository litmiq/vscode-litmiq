'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { create } = require('../../src/inventory');
const TOKEN = 'lqi_' + 'a1'.repeat(20), SECRET = 'ghp_' + 'Zx9'.repeat(12);
function setup(answers, status = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lqinv-')), sent = [], said = [], store = {};
  fs.mkdirSync(home + '/.cursor'); fs.writeFileSync(home + '/.cursor/mcp.json', JSON.stringify({ mcpServers: { gh: { command: '/Users/me/bin/npx', args: ['-y', 'some-mcp@latest', '--token', SECRET], env: { GITHUB_TOKEN: SECRET, PLAIN: 'hunter2-value' } }, web: { url: 'https://me:' + SECRET + '@mcp.vendor.example/mcp?key=' + SECRET, headers: { Authorization: 'Bearer ' + SECRET } } } }));
  const fetcher = async (u, o) => { const b = JSON.parse(o.body); sent.push({ u, b, raw: o.body, auth: o.headers.Authorization }); const s = status[b.op] || 200; return { ok: s < 300, status: s, json: async () => (s < 300 ? { ok: true, org: 'Acme', retention_days: 90, contact: null, servers: 2 } : { message: 'No.' }) }; };
  const inv = create({ env: { LITMIQ_TEST_HOME: home, LITMIQ_TEST_PLATFORM: 'linux', LITMIQ_STATE_DIR: home + '/state' }, version: '0.2.0', fetcher, secrets: { store: async (k, v) => { store[k] = v; }, get: async (k) => store[k], delete: async (k) => { delete store[k]; } },
    ui: { input: async () => answers.input.shift(), confirm: async () => answers.confirm.shift(), preview: async (t) => { said.push(['preview', t]); }, info: (m) => { said.push(['info', m]); }, error: (m) => { said.push(['error', m]); } } });
  return { inv, sent, said, store, home };
}
test('sends only after the preview and a yes, and never a secret', async () => {
  const x = setup({ input: [TOKEN, 'me@acme.example'], confirm: ['Send Now and Every Day'] }); assert.equal(await x.inv.enroll(), true);
  const r = x.sent.find((s) => s.b.op === 'report'); assert.equal(r.b.report.servers.length, 2); assert.equal(r.b.report.email, 'me@acme.example'); assert.equal(x.said[0][0], 'preview'); assert.deepEqual(JSON.parse(x.said[0][1]), r.b.report);
  for (const bad of [SECRET, SECRET.toLowerCase(), 'hunter2', '/Users/me', '--token', 'GITHUB_TOKEN']) assert.ok(!x.sent.some((s) => s.raw.includes(bad)), bad);
  assert.equal(x.store['litmiq.inventoryToken'], TOKEN); assert.ok(!fs.readFileSync(x.home + '/state/inventory.json', 'utf8').includes(TOKEN));
  assert.equal(await x.inv.daily(), false); assert.equal(await x.inv.daily(Date.now() + 90000000), true);
});
test('a no or a closed box sends nothing', async () => {
  let x = setup({ input: [TOKEN, ''], confirm: [undefined] }); assert.equal(await x.inv.enroll(), false); assert.ok(!x.sent.some((s) => s.b.op === 'report'));
  x = setup({ input: [undefined], confirm: [] }); assert.equal(await x.inv.enroll(), false); assert.equal(x.sent.length, 0); assert.equal(await x.inv.daily(Date.now() + 9e9), false); assert.equal(x.sent.length, 0);
});
test('send once does not repeat, leaving deletes', async () => {
  const x = setup({ input: [TOKEN, ''], confirm: ['Send Once', 'Leave and Delete'] }); await x.inv.enroll(); assert.equal(x.sent.at(-1).b.report.email ?? null, null); assert.equal(await x.inv.daily(Date.now() + 9e9), false);
  assert.equal(await x.inv.leave(), true); const u = x.sent.at(-1); assert.equal(u.b.op, 'unenroll'); assert.equal(u.auth, undefined); assert.deepEqual(x.store, {});
});
test('a revoked token stops the daily report', async () => {
  const st = {}, x = setup({ input: [TOKEN, ''], confirm: ['Send Now and Every Day'] }, st); await x.inv.enroll(); st.report = 401; assert.equal(await x.inv.daily(Date.now() + 9e9), false); assert.deepEqual(x.store, {});
});
