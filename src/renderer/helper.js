'use strict';

// The helper model (v0.76): a small second model on a graphics card the everyday model leaves
// free. "light" subtasks run on it while "mid" ones run on the everyday model, on one PC.
//
// Two Ollama facts shape this:
//  - it runs one copy per model file, so the helper must be another model;
//  - when a second model is loaded, Ollama first unloads the others unless it expects the new one
//    (file + context + buffers) to take no more than 80% of the free memory of its card. So the
//    helper gets a context window of its own that fits, and is turned on only after a test in
//    which both models stayed loaded.
// Window and load settings are saved with that test and sent exactly so each time: others would
// make Ollama load the helper again. Pure: no DOM, no network.

(() => {
const ST = typeof module !== 'undefined' && module.exports ? require('./speedtune.js') : window.SpeedTune;
const SHARE = 0.8; // Ollama's own limit
const MIN_CTX = 8192; // less cannot hold an agent's instructions and tools
const BUFFERS = 0.6 * 1024 ** 3; // what Ollama adds for the batch buffers, about

// What Ollama expects the context to take per token (PredictServerVRAM: always full precision).
function kvPerToken(info) {
  const arch = info?.['general.architecture'];
  const get = (k) => info?.[`${arch}.${k}`];
  const list = (v) => (Array.isArray(v) ? v : [v]).map(Number).filter((x) => x > 0);
  const heads = Math.max(0, ...list(get('attention.head_count')));
  const kv = list(get('attention.head_count_kv'));
  const dim = heads ? Math.floor(Number(get('embedding_length')) / heads) : 0;
  const per = 4 * Number(get('block_count')) * (kv.length ? Math.min(...kv) : 1) * dim;
  return Number.isFinite(per) && per > 0 ? per : 0;
}

// The windows to try, largest first; empty when the model is too big for the card. Without the
// card's size or the model's facts the test itself has to tell.
function windows({ fileSize, info, cardGB, want }) {
  const top = Math.max(MIN_CTX, Number(want) || 32768);
  const per = kvPerToken(info);
  let first = top;
  if (cardGB > 0 && fileSize > 0) {
    const room = cardGB * 1024 ** 3 * SHARE - fileSize - BUFFERS;
    if (room <= 0) return [];
    if (per) first = Math.min(top, Math.floor(room / per / 1024) * 1024);
    if (first < MIN_CTX) return [];
  }
  return [first, 16384, MIN_CTX].filter((x, i, a) => x <= first && a.indexOf(x) === i);
}

// Did the test show both models loaded, the helper wholly on its card?
function verdict({ result, everyday, wasLoaded, everydayCard, sameModel }) {
  if (result.error) return { ok: false, retry: !result.fatal, text: `it did not run: ${ST.errorText(result.error)}` };
  if (result.size > 0 && result.sizeVram < result.size * 0.95) return { ok: false, retry: true, text: 'it does not fit that card: part of it would run on the CPU' };
  if (wasLoaded && !(result.loaded || []).some((m) => sameModel(m, everyday))) {
    return { ok: false, retry: true, text: `Ollama unloaded ${everyday} to make room. ${everydayCard == null ? `${everyday} uses all cards: tune it for speed (the wand button), choose a result with one card only, and test again` : 'Pick a smaller helper model'}` };
  }
  return { ok: true };
}

// Why a helper that is on does not run now: the test held for the everyday model, card and window
// it was made with. Another one could be unloaded for the helper, which is what the test rules out.
function paused(settings) {
  const h = settings?.helper;
  if (!h?.on || h.off) return '';
  const now = settings.model;
  if (ST.tuneKey('x', now) === ST.tuneKey('x', h.model)) return `${now} is your everyday model now`;
  const was = h.everyday;
  if (!was || ST.tuneKey('x', now) !== ST.tuneKey('x', was.model)) return `tested with ${was?.model || 'another model'} as your everyday model; test it again with ${now}`;
  if (!was.shared) return ''; // that model is not on the helper's computer
  if (Number(settings.contextLength) > Number(was.numCtx)) return 'your context window is larger than in the test; test it again';
  if ((ST.optionsFor(settings.speedTune, h.baseUrl, now, settings.contextLength).main_gpu ?? null) !== (was.card ?? null)) return `${now} uses other graphics cards now; test it again`;
  return '';
}

// The saved helper, when it is on and its computer still has the address it was tested at.
function active(settings, nodes) {
  const h = settings?.helper;
  if (!h?.model || !h.on || h.off || !(h.numCtx > 0) || paused(settings)) return null;
  const node = (nodes || []).find((n) => n.id === h.nodeId);
  return node && node.enabled && !node.kind && ST.tuneKey(node.baseUrl, h.model) === ST.tuneKey(h.baseUrl, h.model) ? { ...h, node } : null;
}

// The load settings for a request made for the helper, or null when it is off or was changed
// meanwhile: then the request must not go out.
function optionsFor(helper, baseUrl, model, numCtx) {
  if (!helper?.on || helper.off || Number(numCtx) !== Number(helper.numCtx)) return null;
  const key = ST.tuneKey(helper.baseUrl, helper.model);
  return key && key === ST.tuneKey(baseUrl, model) ? ST.cleanOptions(helper.options) : null;
}

function describe(h, settings) {
  if (!h?.model) return 'off';
  const card = h.cardName || (h.options?.main_gpu != null ? `card #${h.options.main_gpu}` : 'its card');
  if (h.off) return `turned off: ${h.model} no longer loaded on ${card}`;
  const why = settings ? paused(settings) : '';
  return !h.on ? 'off' : why ? `paused (${why})` : `${h.model} on ${card}`;
}

const HelperExports = { MIN_CTX, kvPerToken, windows, verdict, paused, active, optionsFor, describe };
if (typeof module !== 'undefined' && module.exports) module.exports = HelperExports;
if (typeof window !== 'undefined') window.Helper = HelperExports;
})();
