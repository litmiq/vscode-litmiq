'use strict';
// Pure logic: finds MCP servers in a config file, resolves packages and flags risky local settings.
// No VS Code imports and no network access, so it can be unit tested on its own.
const { parseTree, findNodeAtLocation, getNodeValue } = require('jsonc-parser');

const NAMES = new Set(['mcp.json', '.mcp.json', 'claude_desktop_config.json', 'mcp_config.json', 'cline_mcp_settings.json', 'mcp_settings.json']);
const ROOT_KEYS = [['mcpServers'], ['servers'], ['mcp', 'servers'], ['context_servers']];

function isMcpConfig(filePath) {
  const p = String(filePath).replace(/\\/g, '/');
  if (NAMES.has(p.split('/').pop())) return true;
  return /(^|\/)\.(gemini|claude)\/settings\.json$/.test(p);
}

const range = (n) => ({ offset: n.offset, length: n.length });
const str = (n) => (n && n.type === 'string' ? n.value : undefined);

function pairs(objNode) {
  if (!objNode || objNode.type !== 'object') return [];
  return objNode.children
    .filter((p) => p.children && p.children.length === 2)
    .map((p) => ({ key: p.children[0].value, keyNode: p.children[0], valueNode: p.children[1] }));
}

function parseConfig(text) {
  const root = parseTree(text, [], { allowTrailingComma: true });
  if (!root) return [];
  const servers = [];
  for (const path of ROOT_KEYS) {
    for (const { key, keyNode, valueNode } of pairs(findNodeAtLocation(root, path))) {
      if (valueNode.type !== 'object') continue;
      const get = (k) => findNodeAtLocation(valueNode, [k]);
      const urlNode = get('url') || get('httpUrl') || get('serverUrl');
      const cmdNode = get('command');
      if (!str(urlNode) && !str(cmdNode)) continue;
      const argsNode = get('args');
      servers.push({
        name: key,
        range: range(keyNode),
        command: str(cmdNode),
        commandRange: cmdNode && range(cmdNode),
        args: argsNode && argsNode.type === 'array'
          ? argsNode.children.filter((c) => c.type === 'string').map((c) => ({ value: c.value, range: range(c) })) : [],
        env: pairs(get('env')).map((e) => ({ key: e.key, value: String(getNodeValue(e.valueNode)), range: range(e.valueNode) })),
        headers: pairs(get('headers') || get('http_headers')).map((e) => ({ key: e.key, value: String(getNodeValue(e.valueNode)), range: range(e.valueNode) })),
        url: str(urlNode),
        urlRange: urlNode && range(urlNode),
        hasOAuth: Boolean(get('oauth') || get('auth') || get('authProviderType')),
        disabled: Boolean(get('disabled') && getNodeValue(get('disabled')) === true),
      });
    }
  }
  return servers;
}

const EXACT = /^v?\d+\.\d+(\.\d+)?([-+.a-zA-Z0-9]*)$/;
const VALUE_FLAGS = {
  npm: new Set(['--registry', '--cache', '--userconfig', '--prefix', '-w', '--workspace', '-c', '--call']),
  pypi: new Set(['--with', '--python', '-p', '--index', '--index-url', '--default-index', '--extra-index-url', '--with-editable', '--env-file', '--directory', '--project']),
  docker: new Set(['-e', '--env', '-v', '--volume', '--mount', '-p', '--publish', '--name', '--network', '--net', '-w', '--workdir', '-u', '--user', '--env-file', '--entrypoint', '-l', '--label', '--platform', '--memory', '-m', '--cpus', '--add-host', '--cap-add', '--cap-drop', '--security-opt', '--pull', '-h', '--hostname', '--tmpfs', '--shm-size', '--gpus', '--restart', '--ulimit', '--device', '--dns', '--log-driver', '--log-opt', '--pids-limit']),
};

const bare = (cmd) => String(cmd || '').replace(/\\/g, '/').split('/').pop().replace(/\.(cmd|exe|ps1)$/i, '').toLowerCase();

function githubRepo(spec) {
  const m = /^(?:git\+)?(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[/:]([\w-]+)\/([\w.-]+?)(?:\.git)?(?:[@#]([^#]+))?(?:#.*)?$/i.exec(spec) || /^github:([\w-]+)\/([\w.-]+?)(?:#(.+))?$/i.exec(spec);
  return m ? { repo: m[1] + '/' + m[2], ref: m[3] } : null;
}

function splitNpm(spec) {
  const at = spec.indexOf('@', 1);
  return at === -1 ? { name: spec } : { name: spec.slice(0, at), version: spec.slice(at + 1) };
}
function splitPypi(spec) {
  const m = /^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?(?:\s*(==|@|>=|<=|~=|>|<|!=)\s*(.+))?$/.exec(spec);
  if (!m) return { name: spec };
  return { name: m[1], version: m[3] ? (m[2] === '==' || m[2] === '@' ? m[3] : m[2] + m[3]) : undefined };
}
function splitDocker(ref) {
  const digest = ref.indexOf('@sha256:');
  if (digest !== -1) return { name: ref.slice(0, digest).replace(/:[^/]*$/, ''), version: ref.slice(digest + 1), pinned: true };
  const m = /^(.*?)(?::([^/:]+))?$/.exec(ref);
  return { name: m[1], version: m[2], pinned: Boolean(m[2]) && m[2] !== 'latest' };
}

// What the server entry starts: { ecosystem, name, version, pinned, repo, range } or null.
function resolvePackage(server) {
  let args = server.args.slice();
  let cmd = bare(server.command);
  if (cmd === 'cmd' && args[0] && /^\/c$/i.test(args[0].value) && args[1]) { cmd = bare(args[1].value); args = args.slice(2); }
  const first = args[0] && args[0].value;
  let eco;
  if (cmd === 'npx' || cmd === 'bunx') eco = 'npm';
  else if ((cmd === 'pnpm' || cmd === 'yarn') && first === 'dlx') { eco = 'npm'; args.shift(); }
  else if (cmd === 'npm' && (first === 'exec' || first === 'x')) { eco = 'npm'; args.shift(); }
  else if (cmd === 'bun' && first === 'x') { eco = 'npm'; args.shift(); }
  else if (cmd === 'uvx') eco = 'pypi';
  else if (cmd === 'uv' && first === 'tool' && args[1] && args[1].value === 'run') { eco = 'pypi'; args = args.slice(2); }
  else if (cmd === 'pipx' && first === 'run') { eco = 'pypi'; args.shift(); }
  else if ((cmd === 'docker' || cmd === 'podman') && first === 'run') { eco = 'docker'; args.shift(); }
  else return null;

  let found;
  for (let i = 0; i < args.length && !found; i++) {
    const a = args[i].value;
    const eq = /^(--package|--from|--spec)=(.+)$/.exec(a);
    if (eq && eco !== 'docker') found = { value: eq[2], range: args[i].range };
    else if (((eco === 'npm' && (a === '--package' || a === '-p')) || (eco === 'pypi' && (a === '--from' || a === '--spec'))) && args[i + 1]) found = args[i + 1];
    else if (a === '--') continue;
    else if (a.startsWith('-')) { if (VALUE_FLAGS[eco].has(a)) i++; }
    else found = args[i];
  }
  if (!found || /^[./~]|^[A-Za-z]:\\|\$\{/.test(found.value)) return null; // local path or variable
  const gh = githubRepo(found.value);
  if (gh) return { ecosystem: 'github', name: gh.repo, version: gh.ref, pinned: /^[0-9a-f]{40}$/i.test(gh.ref || ''), repo: gh.repo, range: found.range };
  if (/^[a-z+]+:\/\//i.test(found.value)) return null;
  if (eco === 'docker') return { ecosystem: eco, ...splitDocker(found.value), range: found.range };
  const s = eco === 'npm' ? splitNpm(found.value) : splitPypi(found.value);
  return { ecosystem: eco, ...s, pinned: EXACT.test(s.version || ''), range: found.range };
}

// Package name to GitHub repository, using the public Litmiq package map. Nothing is sent anywhere.
function lookupRepo(pkg, map) {
  if (!pkg) return null;
  if (pkg.repo) return pkg.repo;
  if (!map) return null;
  if (pkg.ecosystem === 'npm') return own(map.npm, pkg.name.toLowerCase()) || own(map.npm, pkg.name);
  if (pkg.ecosystem === 'pypi') return own(map.pypi, pkg.name.toLowerCase().replace(/[-_.]+/g, '-')) || own(map.pypi, pkg.name.toLowerCase());
  return null;
}
const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) && typeof o[k] === 'string' ? o[k] : null);

const TOKEN = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{25,}|[rs]k_live_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})/;
const SECRET_KEY = /(^|[_-])(token|secret|password|passwd|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|pat|credentials?)($|[_-])/i;
const REFERENCE = /\$\{[^}]+\}|^\$[A-Za-z_]\w*$|^%[^%]+%$|^\{env:[^}]+\}$|^op:\/\//;
const PLACEHOLDER = /^<.*>$|^(your|my|insert|replace|changeme|example|xxx+|todo|placeholder)([-_ ]|$)|^\*+$|^\.\.\.$|[-_ ]here$/i;

function literalSecret(key, value) {
  if (!value || REFERENCE.test(value)) return false;
  if (TOKEN.test(value)) return true;
  return SECRET_KEY.test(key) && value.length >= 8 && !PLACEHOLDER.test(value) && !/^(true|false|\d+)$/i.test(value) && !/[\\/].*\.(json|pem|key|txt|ya?ml)$/i.test(value);
}

const BROAD = [/^\/$/, /^~\/?$/, /^\$HOME\/?$/, /^\$\{(userHome|env:HOME|HOME|env:USERPROFILE)\}\/?$/, /^%USERPROFILE%\\?$/i, /^\/(Users|home)(\/[^/]+)?\/?$/, /^\/root\/?$/, /^[A-Za-z]:[\\/]*$/, /^[A-Za-z]:[\\/]+Users([\\/]+[^\\/]+)?[\\/]*$/i];
const isBroad = (p) => BROAD.some((r) => r.test(p));

function mountSource(v) {
  const m = /(?:^|,)(?:src|source)=([^,]+)/.exec(v);
  if (m) return m[1];
  const win = /^([A-Za-z]:[\\/][^:]*):/.exec(v);
  return win ? win[1] : v.split(':')[0];
}

const LOCAL_HOST = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0|host\.docker\.internal)$/i;
const parseUrl = (u) => { try { return new URL(u); } catch { return null; } };

function localFindings(server) {
  const out = [];
  const add = (code, severity, message, r) => out.push({ code, severity, message, range: r || server.range, server: server.name });

  for (const e of server.env) if (literalSecret(e.key, e.value)) add('plaintext-secret', 'error', e.key + ' looks like a secret stored in plain text. Use an input prompt or an environment variable reference, and rotate the value if this file was shared.', e.range);
  let auth = server.hasOAuth;
  for (const h of server.headers) {
    if (/^(authorization|x-api-key|api-key|x-auth-token|cookie)$/i.test(h.key) || SECRET_KEY.test(h.key)) {
      auth = true;
      const v = h.value.replace(/^(bearer|basic|token)\s+/i, '');
      if (literalSecret('token', v)) add('plaintext-secret', 'error', 'The ' + h.key + ' header holds a secret in plain text. Reference an input or environment variable instead.', h.range);
    } else if (literalSecret(h.key, h.value)) add('plaintext-secret', 'error', 'The ' + h.key + ' header looks like it holds a secret in plain text.', h.range);
  }
  server.args.forEach((a, i) => {
    const prev = i > 0 ? server.args[i - 1].value : '';
    const kv = /^(?:-{1,2})?([\w-]+)=(.*)$/s.exec(a.value);
    const flagged = kv ? literalSecret(kv[1], kv[2]) : (literalSecret('', a.value) || (/^--[\w-]+$/.test(prev) && !a.value.startsWith('-') && literalSecret(prev.slice(2), a.value)));
    if (flagged) add('plaintext-secret', 'error', 'This argument looks like a secret stored in plain text. Command arguments are also visible in the process list.', a.range);
  });

  const pkg = resolvePackage(server);
  if (pkg && !pkg.pinned) {
    const how = pkg.version ? '"' + pkg.version + '" is not an exact version' : 'no version is set';
    const fix = pkg.ecosystem === 'docker' ? 'Pin a tag, or better an image digest (@sha256:...).' : pkg.ecosystem === 'github' ? 'Pin a full commit SHA.' : 'Pin an exact version so the code you reviewed is the code that runs.';
    add('unpinned-package', 'warning', pkg.name + ': ' + how + ', so the code can change between two starts. ' + fix, pkg.range);
  }

  const docker = pkg && pkg.ecosystem === 'docker';
  server.args.forEach((a, i) => {
    const prev = i > 0 ? server.args[i - 1].value : '';
    let p = a.value;
    const eq = /^--?[\w-]+=(.+)$/s.exec(p);
    if (docker && (/^(-v|--volume|--mount)$/.test(prev) || /^(--volume|--mount)=/.test(p))) {
      p = mountSource(eq && !/^(-v|--volume|--mount)$/.test(prev) ? eq[1] : p);
      if (/docker\.sock$/.test(p)) return add('docker-socket', 'error', 'This mounts the Docker socket, which gives the server control of the host.', a.range);
    } else if (docker) return;
    else if (eq) p = eq[1];
    if (isBroad(p)) add('broad-filesystem-root', 'warning', '"' + p + '" gives this server a very broad part of the disk. Point it at the one project folder it needs.', a.range);
  });

  const remotes = server.url ? [{ value: server.url, range: server.urlRange }] : server.args.filter((a) => pkg && /^mcp-remote$/.test(pkg.name) && /^https?:\/\//i.test(a.value));
  const headerArg = server.args.some((a) => /^--header/.test(a.value));
  for (const r of remotes) {
    const u = parseUrl(r.value);
    if (!u) continue;
    for (const [k, v] of u.searchParams) if (literalSecret(k, v) || (/^(key|token|auth)$/i.test(k) && literalSecret('token', v))) add('plaintext-secret', 'error', 'The URL carries a secret in its query string, where logs and proxies can record it.', r.range);
    if (LOCAL_HOST.test(u.hostname)) continue;
    const hasAuth = auth || headerArg || Boolean(u.username);
    if (u.protocol === 'http:') add('insecure-http', 'error', 'This remote server uses plain HTTP' + (hasAuth ? ', so its credentials travel unencrypted.' : ' and has no authentication configured.') + ' Use an https:// address.', r.range);
    else if (!hasAuth) add('remote-without-auth', 'information', 'No authentication is configured here for this remote server. That is fine for public, read-only servers and for servers that ask you to sign in with OAuth. Check which one this is.', r.range);
  }
  return out;
}

const ORDER = ['A+', 'A', 'B', 'C', 'D', 'F'];
const worstGrade = (grades) => grades.filter((g) => ORDER.includes(g)).sort((a, b) => ORDER.indexOf(b) - ORDER.indexOf(a))[0];

module.exports = { isMcpConfig, parseConfig, resolvePackage, lookupRepo, localFindings, worstGrade, githubRepo };
