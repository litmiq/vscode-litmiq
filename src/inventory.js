'use strict';
/* Enrolls this computer in a company's Litmiq inventory. Nothing is sent before the person has seen the exact report and agreed. inventory-core.js is the same file
 * the litmiq command line tool uses: it reads the MCP parts of the AI app configs and removes secrets, arguments and paths on this computer. */
const C = require('./inventory-core');
const HOST = 'https://app.litmiq.com', DOCS = 'https://github.com/litmiq/mcp-security-scanner/blob/main/INVENTORY.md#what-is-sent', SECRET = 'litmiq.inventoryToken', DAY = 864e5;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/, TOKEN = /^lqi_[a-f0-9]{40}$/;

async function call(host, token, body, f) {
  let r; try { r = await (f || fetch)(host + '/api/inventory/collect', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'User-Agent': 'litmiq-vscode', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); } catch { throw new Error('Litmiq could not be reached. Nothing was sent.'); }
  const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.message || 'Litmiq answered with an error (' + r.status + ').'); e.status = r.status; throw e; } return j;
}
const count = (n) => n + ' MCP server' + (n === 1 ? '' : 's');

/* ui: { input(opts), confirm(message, detail, ...buttons), preview(text), info(message, ...buttons), error(message), openDocs() }; secrets: vscode SecretStorage */
function create({ ui, secrets, version, env = process.env, fetcher }) {
  const host = () => env.LITMIQ_INVENTORY_URL && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.LITMIQ_INVENTORY_URL) ? env.LITMIQ_INVENTORY_URL : HOST;
  const report = (st, email) => C.report(C.collect({ env, projects: [] }).servers, C.identity(st), { collector: 'vscode ' + version, managed: false, email, label: st.label || null });
  async function send(st, token, email, rep) {
    const id = C.identity(st), r = await call(host(), token, { op: 'report', key: id.key, report: rep }, fetcher);
    delete st.unenrolled; Object.assign(st, { enrolled: true, host: host(), email, sent_at: new Date().toISOString(), last: rep }); C.writeState(st, env); return r;
  }
  return {
    async enroll() {
      const st = C.readState(env);
      const token = ((await ui.input({ title: 'Litmiq inventory (1 of 2)', prompt: 'Paste the enrollment token from your security team', placeHolder: 'lqi_...', password: true, validate: (v) => (TOKEN.test(v.trim()) ? null : 'A Litmiq enrollment token starts with lqi_ and has 44 characters.') })) || '').trim();
      if (!token) return false;
      let org; try { org = await call(host(), token, { op: 'check' }, fetcher); } catch (e) { ui.error(e.message); return false; }
      const mail = await ui.input({ title: 'Litmiq inventory (2 of 2)', prompt: 'Add your work email so your security team knows whose computer this is. Leave it empty to stay unnamed.', placeHolder: 'you@company.com (optional)', value: st.email || '', validate: (v) => (!v.trim() || EMAIL.test(v.trim()) ? null : 'This email address does not look right.') });
      if (mail === undefined) return false;
      const email = mail.trim() || null, rep = report(st, email);
      await ui.preview(JSON.stringify(rep, null, 2));
      const detail = 'The open document is everything that will be sent: ' + count(rep.servers.length) + ' from your AI apps, without keys, values, arguments or paths. ' + org.org + ' keeps it for ' + org.retention_days + ' days after the last report.' + (org.contact ? ' Questions: ' + org.contact + '.' : '') + ' You can leave at any time with "Leave My Company\'s Inventory".';
      const a = await ui.confirm('Send this report to ' + org.org + '?', detail, 'Send Once', 'Send Now and Every Day');
      if (!a) { ui.info('Nothing was sent.'); return false; }
      try { const r = await send(st, token, email, rep), daily = a === 'Send Now and Every Day'; st.org = org.org; st.editor_daily = daily; C.writeState(st, env); if (daily) await secrets.store(SECRET, token); else await secrets.delete(SECRET); ui.info('Sent ' + count(r.servers) + ' to ' + org.org + '.' + (daily ? ' The list is sent again once a day while this editor is open.' : '')); return true; } catch (e) { ui.error(e.message); return false; }
    },
    async showLast() { const st = C.readState(env); if (!st.last) return ui.info('Nothing has been sent from this computer.'); await ui.preview(JSON.stringify(st.last, null, 2)); },
    async leave() {
      const st = C.readState(env); if (!st.install_id || !st.enrolled) return ui.info('This computer is not enrolled.');
      if (!(await ui.confirm('Leave the inventory of ' + (st.org || 'your company') + '?', 'Everything this computer sent is deleted from the workspace, and nothing more is sent.', 'Leave and Delete'))) return false;
      const id = C.identity(st); try { await call(st.host || HOST, null, { op: 'unenroll', machine: id.machine, key: id.key }, fetcher); } catch (e) { if (e.status !== 404) { ui.error(e.message + ' Your data was not deleted yet. Please try again.'); return false; } }
      await secrets.delete(SECRET); C.writeState({ unenrolled: true, ...(st.schedule && st.schedule !== 'off' ? { schedule: st.schedule } : {}) }, env); ui.info('Done. The data from this computer was deleted.' + (st.schedule && st.schedule !== 'off' ? ' Run "litmiq inventory --schedule off" to remove the schedule too.' : '')); return true;
    },
    /* once a day, only when the person chose it */
    async daily(now = Date.now()) {
      const st = C.readState(env); if (!st.enrolled || !st.editor_daily || now - Date.parse(st.sent_at || 0) < DAY) return false;
      const token = await secrets.get(SECRET); if (!token) return false;
      try { await send(st, token, st.email || null, report(st, st.email || null)); return true; } catch (e) { if (e.status === 401 || e.status === 402) { st.editor_daily = false; C.writeState(st, env); await secrets.delete(SECRET); } return false; }
    },
    docs: DOCS,
  };
}

function register(context, vscode) {
  const w = vscode.window, inv = create({ secrets: context.secrets, version: context.extension.packageJSON.version, ui: {
    input: (o) => w.showInputBox({ title: o.title, prompt: o.prompt, placeHolder: o.placeHolder, password: !!o.password, value: o.value, ignoreFocusOut: true, validateInput: o.validate }),
    confirm: (m, detail, ...b) => w.showInformationMessage(m, { modal: true, detail }, ...b),
    preview: async (text) => { await w.showTextDocument(await vscode.workspace.openTextDocument({ language: 'json', content: text }), { preview: true }); },
    info: (m) => { w.showInformationMessage(m); }, error: (m) => { w.showErrorMessage('Litmiq: ' + m); } } });
  context.subscriptions.push(vscode.commands.registerCommand('litmiq.enrollInventory', () => inv.enroll()), vscode.commands.registerCommand('litmiq.showInventoryReport', () => inv.showLast()), vscode.commands.registerCommand('litmiq.leaveInventory', () => inv.leave()));
  const t = [setTimeout(() => inv.daily(), 60000), setInterval(() => inv.daily(), 6 * 36e5)]; context.subscriptions.push({ dispose() { clearTimeout(t[0]); clearInterval(t[1]); } });
}
module.exports = { create, register };
