'use strict';

// Web addresses that do not exist (v0.88). A field report: a header file that is not there was
// asked for 32 times as nvhost.h?c=1 … ?c=32, and a folder that is not there with offset 0 to 9.
// Every spelling looked like a new call, and every "404" like new information, so no guard saw a
// loop. Here a path that is missing stays missing, and guessing is named. Pure: no DOM.

(() => {
const ROW = 3; // that many misses in a row are guesses
function parts(url) {
  try {
    const u = new URL(String(url || '').trim());
    // A file on GitHub has two addresses: the page of it and the raw text.
    let p = u.pathname.replace(/\/+$/, '').replace(/\.git$/, ''), h = u.hostname.replace(/^www\./, '').toLowerCase();
    if (h === 'github.com') { const m = /^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+)$/.exec(p); if (m) { h = 'raw.githubusercontent.com'; p = `/${m[1]}/${m[2]}`; } }
    return { path: `${h}${p}`, query: u.search, u };
  } catch { return null; }
}
const gone = (message) => /\bHTTP (?:404|410)\b/.test(String(message || ''));
// `watch`: an object kept for the task. One look-up that failed (its message) or worked (null).
function note(watch, url, message) {
  const p = parts(url);
  if (!p) return;
  if (!gone(message)) { if (!message) watch.row = 0; return; }
  watch.row = (watch.row || 0) + 1;
  ((watch.missing ||= {})[p.path] ||= []).push(p.query);
}
// Why this address is not asked for again, or ''. Another query of the same path may be another
// page (view.php?id=2), so a few of them still run.
function refusal(watch, url) {
  const p = parts(url), had = p && watch.missing?.[p.path];
  // A file has no pages; view.php?id=7 may be there although two others are not.
  const enough = had && (had.includes('') || (/\.(?:h|hpp|c|cc|cpp|md|txt|json|ya?ml|toml|js|ts|py|rs|go|sh|xml|css|patch|lock)$/i.test(p.path) ? had.length >= 2 : had.length >= 5));
  if (!had || (!enough && !had.includes(p.query))) return '';
  return `Not fetched: ${p.path} does not exist (404). An offset, "?x=1" or another spelling of it does not change that. ${next(p)}`;
}
function next(p) {
  const up = p.u.hostname === 'raw.githubusercontent.com' || /(^|\.)github\.com$/.test(p.u.hostname)
    ? p.path.split('/').slice(1, 3).join('/') : '';
  return up ? `Open https://github.com/${up} and follow a link that is really there, or find the name with web_search.` : 'Open the site\'s start page or the folder above and follow a link that is really there, or use web_search.';
}
const hint = (watch, url) => ((watch.row || 0) >= ROW ? `\n${watch.row} addresses in a row do not exist: you are guessing them. ${next(parts(url))} If the files are on this PC or in a Docker image already, look there instead.` : '');

const WebMissExports = { ROW, note, refusal, hint, gone };
if (typeof module !== 'undefined' && module.exports) module.exports = WebMissExports;
else window.WebMiss = WebMissExports;
})();
