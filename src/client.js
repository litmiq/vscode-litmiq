'use strict';
// The only network access in this extension. Two requests, both to litmiq.com:
//   GET /data/tools-packages.json     public package-to-repository map, sends no details about your config
//   GET /api/scan?repo=owner/repo     the grade of one public GitHub repository
const BASE = 'https://litmiq.com';
const TTL = 60 * 60 * 1000;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

class LitmiqClient {
  constructor({ fetchImpl = globalThis.fetch, version = '0.0.0', now = Date.now } = {}) {
    this.fetch = fetchImpl;
    this.now = now;
    this.headers = { Accept: 'application/json', 'User-Agent': 'litmiq-vscode/' + version };
    this.cache = new Map();
  }
  clear() { this.cache.clear(); }

  // Caches successes for an hour and failures for a minute, and shares requests already in flight.
  memo(key, load) {
    const hit = this.cache.get(key);
    if (hit && hit.until > this.now()) return hit.promise;
    const entry = { until: this.now() + TTL };
    entry.promise = load().catch((e) => { entry.until = this.now() + 60 * 1000; throw e; });
    this.cache.set(key, entry);
    return entry.promise;
  }
  async json(path, timeout) {
    const r = await this.fetch(BASE + path, { headers: this.headers, signal: AbortSignal.timeout(timeout) });
    if (!r.ok) {
      const err = new Error(r.status === 404 ? 'Repository not found or not public' : r.status === 429 ? 'Litmiq is busy, try again in a few minutes' : 'Litmiq returned ' + r.status);
      err.status = r.status;
      throw err;
    }
    return r.json();
  }
  packages() { return this.memo('packages', () => this.json('/data/tools-packages.json', 15000)); }
  grade(repo) {
    if (!REPO.test(repo)) return Promise.reject(new Error('Not a GitHub repository name'));
    return this.memo('repo:' + repo.toLowerCase(), async () => {
      const c = await this.json('/api/scan?repo=' + encodeURIComponent(repo), 45000);
      const url = String(c.scorecard_url || '');
      return { repo: c.full_name || repo, grade: c.grade, score: c.score, severity: c.severity_counts || {}, scannedAt: c.scanned_at,
        url: url.startsWith(BASE + '/') ? url : BASE + '/?repo=' + encodeURIComponent(repo) };
    });
  }
}
module.exports = { LitmiqClient, BASE };
