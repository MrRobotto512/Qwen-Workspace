'use strict';

// The newest QWS Monitor for the Switch, handed over by QWS itself (v0.83): the .nro of the
// release this QWS is, so the two always fit. Fetched from GitHub once, checked against the
// checksum GitHub names for it, and kept in the app's folder.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'MrRobotto512/Qwen-Workspace';
const NAME = 'qws-monitor.nro';
const MAX = 64 * 1024 * 1024;
const CHUNK = 512 * 1024;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// `api`: where GitHub's API is, another place in tests.
function createStore({ dir, version, api = 'https://api.github.com', fetcher = fetch }) {
  let loaded = null; // { version, data, sha256 }
  let loading = null;
  let failure = ''; // of a download that ended between two questions: told once
  async function load() {
    const file = path.join(dir, `${version}.nro`);
    const note = `${file}.sha256`;
    try {
      const data = fs.readFileSync(file);
      if (sha256(data) === fs.readFileSync(note, 'utf8').trim()) return (loaded = { version, data, sha256: sha256(data) });
    } catch { /* not here yet */ }
    const r = await fetcher(`${api}/repos/${REPO}/releases/tags/v${version}`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'qwen-workspace' }, signal: AbortSignal.timeout(15_000) });
    if (r.status === 404) return { error: `There is no release of version ${version} yet.` };
    if (!r.ok) return { error: `GitHub answered ${r.status}. Try again later.` };
    const asset = ((await r.json()).assets || []).find((a) => a.name === NAME);
    const want = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest || '')?.[1];
    if (!asset || !want || !(asset.size > 0 && asset.size <= MAX)) return { error: `The release ${version} has no app for the Switch.` };
    const d = await fetcher(asset.browser_download_url, { headers: { 'User-Agent': 'qwen-workspace' }, signal: AbortSignal.timeout(180_000) });
    if (!d.ok) return { error: `The download failed (${d.status}).` };
    const data = Buffer.from(await d.arrayBuffer());
    if (data.length !== asset.size || sha256(data) !== want || data.subarray(16, 20).toString('latin1') !== 'NRO0') return { error: 'The download does not match its checksum, so it was thrown away.' };
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true }); // older ones
    fs.writeFileSync(file, data);
    fs.writeFileSync(note, want);
    return (loaded = { version, data, sha256: want });
  }
  return {
    // What a device is told: { version, size, sha256 }, { wait: true } while it is fetched, or { error }.
    async offer() {
      if (loaded) return { version, size: loaded.data.length, sha256: loaded.sha256 };
      if (failure) { const error = failure; failure = ''; return { error }; }
      let heard = false;
      loading ||= load().catch((e) => ({ error: `The download failed (${e.cause?.code || e.message}).` })).then((r) => { loading = null; if (r.error) failure = r.error; return r; });
      const r = await Promise.race([loading, new Promise((ok) => setTimeout(() => ok({ wait: true }), 4000))]);
      if (r.error) { heard = true; failure = ''; }
      return heard ? { error: r.error } : r.wait ? { wait: true } : { version, size: r.data.length, sha256: r.sha256 };
    },
    chunk(at) { return loaded && Number.isInteger(at) && at >= 0 && at < loaded.data.length ? loaded.data.subarray(at, at + CHUNK) : null; }
  };
}
module.exports = { createStore, NAME, CHUNK };
