'use strict';

// "Tune for speed" (v0.68): find the load settings that make one model fastest on one Ollama
// server by measuring them there. Strata's guides and llama.cpp's (docs/moe-cache.md,
// docs/multi-gpu.md) agree that the best setup depends on the cards, the link between them and
// the model: a second card can add memory without adding speed. So nothing here is assumed to
// help. Each candidate is timed on the user's own PC and kept only when it is clearly faster.
//
// What Ollama lets a request set, and why it can matter:
//  - draft_num_predict: Qwen3.5+ models carry a small draft layer (MTP) that guesses tokens the
//    model then checks (same model, same checks). Ollama leaves it off unless a request asks.
//  - main_gpu: run on one card. Ollama picks the card with the most free memory, not the fastest.
//  - num_batch: how much of the prompt is read at once. Ollama falls back to 512 for a model that
//    does not fit the cards, where bigger batches move each expert to the card fewer times.
// They are load settings: every request for the model must carry the same ones, or Ollama loads
// the model again. `optionsFor` is therefore the one place that decides them.
// Pure: no DOM, no network.

(() => {
const KEYS = { draft_num_predict: [0, 16], main_gpu: [0, 15], num_batch: [32, 8192] };
const MIN_GAIN = 0.05; // a candidate must beat the best so far by this much; less is noise
const STEP_PROMPT = 1500; // a typical agent step: new prompt tokens to read (the rest is cached)
const STEP_ANSWER = 400; // ... and tokens to write
const MOE_CACHE_VERSION = '0.40.24'; // first Ollama whose llama.cpp has --moe-cache-fit
const MIN_ANSWER = 32; // an answer shorter than this says nothing about speed

// One key per server and model, however either was written.
function tuneKey(baseUrl, model) {
  const root = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '').replace('://127.0.0.1', '://localhost').toLowerCase();
  const m = String(model || '').trim();
  return root && m ? `${root}|${m.includes(':') ? m : `${m}:latest`}` : '';
}

// Only the known options, only whole numbers in range: this goes into requests from a file.
function cleanOptions(o) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(KEYS)) {
    const v = o?.[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi) out[k] = v;
  }
  return out;
}

// The tuning that applies to a request, or null: measured for this server and model, not turned
// off, and for a window at least this large (a bigger one needs memory that was never tried).
function entryFor(speedTune, baseUrl, model, numCtx) {
  const e = speedTune?.[tuneKey(baseUrl, model)];
  if (!e || e.off || !(Number(numCtx) > 0) || !(Number(e.numCtx) >= Number(numCtx))) return null;
  return Object.keys(cleanOptions(e.options)).length ? e : null;
}
// Does the tuning settle how the model fits the cards at this window? Not for a dense model that
// spilled when it was tuned: a smaller window that fits beats any load setting there.
const settlesFit = (speedTune, baseUrl, model, numCtx) => {
  const e = entryFor(speedTune, baseUrl, model, numCtx);
  return !!e && !(e.spilled && !e.moe);
};
const optionsFor = (speedTune, baseUrl, model, numCtx) => cleanOptions(entryFor(speedTune, baseUrl, model, numCtx)?.options);

// May the model carry its own draft layer? (Ollama's test: nextn_predict_layers in the file, or
// draft tensors in an older Qwen3.5/3.6 file. Those cannot be seen from here, so such a model is
// simply tried: without the layer the option does nothing and loses.)
function hasDraftLayer(info) {
  const arch = info?.['general.architecture'];
  return !!arch && (Number(info[`${arch}.nextn_predict_layers`]) > 0 || arch === 'qwen35' || arch === 'qwen35moe');
}

// ---------- comparing ----------
// Seconds for a typical agent step at these speeds: one figure for reading and writing together.
function stepSeconds(m) {
  if (!(m?.promptTps > 0) || !(m?.genTps > 0)) return Infinity;
  return STEP_PROMPT / m.promptTps + STEP_ANSWER / m.genTps;
}
const better = (a, b) => stepSeconds(a) < stepSeconds(b) * (1 - MIN_GAIN);

// The candidates, in rounds: each round changes one thing on top of the best so far. `facts`:
// { moe, draft, spilled, cards (null when unknown), sizeGB, largestCardGB }.
function rounds(facts = {}) {
  const out = [];
  if (facts.draft) out.push([{ draft_num_predict: 2 }, { draft_num_predict: 3 }, { draft_num_predict: 4 }]);
  // One card alone. Pointless with one card; a dense model bigger than a card would run on the CPU.
  const cards = facts.cards == null ? 2 : Math.min(4, facts.cards);
  const tooBig = !facts.moe && (facts.spilled || (facts.largestCardGB > 0 && facts.sizeGB > facts.largestCardGB));
  if (cards >= 2 && !tooBig) out.push(Array.from({ length: cards }, (_, i) => ({ main_gpu: i })));
  // Not above 2048: a typical step's new text (STEP_PROMPT) fits in one such batch already, and
  // bigger buffers take room on the cards from the model.
  out.push(facts.spilled || facts.moe ? [{ num_batch: 1024 }, { num_batch: 2048 }] : [{ num_batch: 2048 }]);
  return out;
}

// Which card is main_gpu 0, 1, ...? Ollama counts the fastest first and nvidia-smi goes by slot,
// so the number alone can name the wrong card. Each try reports the memory in use per card: the
// one that filled up while the model ran on card i, against its emptiest moment, is card i.
// -> { 0: 'RTX 4070' }, without the cards that stay unclear.
function nameCards(rows) {
  const seen = (rows || []).filter((r) => r.cards?.length);
  if (!seen.length) return {};
  const all = seen[0].cards;
  if (seen.some((r) => r.cards.length !== all.length)) return {};
  const least = all.map((_, j) => Math.min(...seen.map((r) => r.cards[j].usedMB)));
  const short = (j) => {
    const name = all[j].name.replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+/i, '');
    return all.filter((x) => x.name === all[j].name).length > 1 ? `${name} (card ${j + 1})` : name;
  };
  const found = {};
  for (const r of seen) {
    const i = r.options?.main_gpu;
    if (i == null || r.error) continue;
    const grown = r.cards.map((x, j) => ({ j, mb: x.usedMB - least[j] })).sort((a, b) => b.mb - a.mb);
    if (grown[0].mb > 500 && !(grown[1]?.mb > grown[0].mb / 2)) found[i] = grown[0].j;
  }
  const js = Object.values(found);
  return Object.fromEntries(Object.entries(found).filter(([, j]) => js.filter((x) => x === j).length === 1).map(([i, j]) => [i, short(j)]));
}

const sameOptions = (a, b) => {
  const [x, y] = [cleanOptions(a), cleanOptions(b)];
  return Object.keys(KEYS).every((k) => x[k] === y[k]);
};
// Every setting that was timed, once, as saved with the tuning: the user can pick another one.
// Ollama's own settings were timed twice when something won: the faster run counts.
function triesOf(rows) {
  const out = [];
  for (const r of rows || []) {
    const options = cleanOptions(r.options);
    const t = r.error ? { options, error: errorText(r.error) } : { options, promptTps: r.promptTps, genTps: r.genTps };
    const at = out.findIndex((x) => sameOptions(x.options, options));
    if (at < 0) out.push(t);
    else if (stepSeconds(t) < stepSeconds(out[at])) out[at] = t;
  }
  return out;
}
// Why one card, or what it costs: the same settings with the cards left to Ollama, when timed.
// (It spreads a model that does not fit one card, and may use a single card for one that does.)
function whyOneCard(tries, options, names) {
  const o = cleanOptions(options);
  if (o.main_gpu == null) return '';
  const { main_gpu: i, ...rest } = o;
  const one = (tries || []).find((t) => !t.error && sameOptions(t.options, o));
  const all = (tries || []).find((t) => !t.error && sameOptions(t.options, rest));
  const c = one && all ? compare(all, one) : null;
  if (!c) return '';
  return `${c.verdict === 'slower' ? `Why only ${names?.[i] ? `the ${names[i]}` : `card #${i}`}: with Ollama's own choice of cards` : 'With Ollama\'s own choice of cards'}, ${c.text}.`;
}

// `names`: nameCards()'s answer, where the cards could be told apart.
function describeOptions(o, names) {
  const c = cleanOptions(o);
  const parts = [];
  if (c.draft_num_predict) parts.push(`drafts ${c.draft_num_predict} tokens ahead`);
  if (c.main_gpu != null) parts.push(names?.[c.main_gpu] ? `${names[c.main_gpu]} only` : `one card only (#${c.main_gpu})`);
  if (c.num_batch) parts.push(`reads ${c.num_batch} tokens at a time`);
  return parts.length ? parts.join(' + ') : 'Ollama\'s own settings';
}

// Run the search. `measure(options, limitMs)` -> { promptTps, genTps, ... } or { error }, and
// { error, fatal: true } to give up. `onRow(row)` hears each result; `stopped()` ends it.
// The winner is checked against the default a second time at the end, since a card that warmed
// up or another program can make one run slower than the last.
// `keepCard`: the card the helper model leaves to this one: when all cards win, the winner is also
// timed on that card alone, so the user can weigh the two.
async function search({ keepCard = null, facts, first, measure, onRow = () => {}, stopped = () => false }) {
  let best = { options: {}, ...first };
  const rows = [best];
  const limitMs = Math.max(60_000, (Number(first.tookMs) || 0) * 3); // three times slower is a loss
  const note = (row) => { rows.push(row); onRow(row); };
  for (const round of rounds(facts)) {
    let top = best;
    for (const change of round) {
      if (stopped()) return { stopped: true, rows };
      const options = { ...best.options, ...change };
      const m = await measure(options, limitMs);
      if (stopped()) return { stopped: true, rows };
      if (m.fatal) return { error: m.error, rows };
      note({ options, ...m });
      if (!m.error && better(m, best) && stepSeconds(m) < stepSeconds(top)) top = { options, ...m };
    }
    best = top;
  }
  // One card won before the bigger batches were added: time Ollama's choice with them too, which is
  // both the fair comparison and a setting the user may prefer.
  if (best.options.main_gpu != null && best.options.num_batch) {
    if (stopped()) return { stopped: true, rows };
    const { main_gpu, ...options } = best.options;
    const m = await measure(options, limitMs);
    if (stopped()) return { stopped: true, rows };
    if (m.fatal) return { error: m.error, rows };
    note({ options, ...m });
    if (!m.error && better(m, best)) best = { options, ...m };
  }
  if (keepCard != null && best.options.main_gpu == null) {
    const options = { ...best.options, main_gpu: keepCard };
    if (!rows.some((r) => sameOptions(r.options, options))) {
      if (stopped()) return { stopped: true, rows };
      const m = await measure(options, limitMs);
      if (stopped()) return { stopped: true, rows };
      if (m.fatal) return { error: m.error, rows };
      note({ options, ...m });
    }
  }
  let base = first;
  if (Object.keys(best.options).length) {
    if (stopped()) return { stopped: true, rows };
    const again = await measure({}, limitMs);
    if (stopped()) return { stopped: true, rows };
    if (again.fatal) return { error: again.error, rows };
    note({ options: {}, again: true, ...again });
    if (!again.error && stepSeconds(again) < stepSeconds(base)) base = again;
    if (!better(best, base)) best = { options: {}, ...base };
  }
  return { best, base, rows, faster: stepSeconds(base) / stepSeconds(best) };
}

// Two results: which is better for a typical step, in words. Less than SAME apart is noise.
// `longReads`: when the better one writes faster but reads slower, a step with enough new text
// goes the other way; from about how many tokens.
const SAME = 0.03;
function compare(now, then) {
  const [a, b] = [stepSeconds(now), stepSeconds(then)];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const verdict = a < b * (1 - SAME) ? 'faster' : a > b * (1 + SAME) ? 'slower' : 'same';
  const text = verdict === 'same'
    ? `a typical agent step takes about the same (${a.toFixed(1)} s and ${b.toFixed(1)} s)`
    : `a typical agent step takes ${a.toFixed(1)} s instead of ${b.toFixed(1)} s (${Math.round(Math.abs(b / a - 1) * 100)}% ${verdict})`;
  let longReads = '';
  if (verdict === 'faster' && now.promptTps < then.promptTps && now.genTps > then.genTps) {
    const from = (STEP_ANSWER * (1 / then.genTps - 1 / now.genTps)) / (1 / now.promptTps - 1 / then.promptTps);
    if (from < 20_000) longReads = `It reads more slowly, so a step with more than about ${(Math.round(from / 500) * 500).toLocaleString('en-US')} new tokens to read takes longer than without it.`;
  }
  return { verdict, text, longReads };
}

// Is the expert cache on? Ollama does not say, but it then leaves the experts in RAM out of the
// loaded size: a model that did not fit (`spilledBefore`) reads as all on the cards and yet
// smaller than its own file. One that fits because memory was freed or a card added is not
// smaller: 'maybe', which gets no verdict and is not remembered. 'on' | 'off' | 'maybe' | null.
function cacheState({ moe, spilled, spilledBefore, size, fileSize, versionOk } = {}) {
  if (!moe) return null;
  if (spilled) return 'off';
  if (!spilledBefore || versionOk === false) return null; // it fits, or this Ollama has no such cache
  return size > 0 && fileSize > 0 && size < fileSize * 0.97 ? 'on' : 'maybe';
}

// The best results with the expert cache off and on, carried from one run to the next.
function remember(prev, { cache, after, numCtx }) {
  return { ...(prev?.runs || {}), ...(cache === 'on' || cache === 'off' ? { [cache]: { ...after, numCtx } } : {}) };
}

const rate = (x) => (x >= 100 ? String(Math.round(x)) : x >= 10 ? x.toFixed(0) : x.toFixed(1));
const speedText = (m) => `writes ${rate(m.genTps)} tok/s · reads ${rate(m.promptTps)} tok/s`;

// `kept`: the options an earlier run had left in use, which a run without a winner takes away.
// `names`, `keptNames`: nameCards() of this run and of that one.
function resultText(r, kept, names, keptNames) {
  if (!Object.keys(r.best.options).length) {
    const had = Object.keys(cleanOptions(kept)).length > 0;
    return `No setting was clearly faster than Ollama's own (at least ${Math.round(MIN_GAIN * 100)}% is needed, less is noise): ${speedText(r.base)}. ${had ? `The settings kept before (${describeOptions(kept, keptNames)}) no longer win, so they were removed.` : 'Nothing was changed.'}`;
  }
  return `Kept: ${describeOptions(r.best.options, names)}. A typical agent step takes ${stepSeconds(r.best).toFixed(1)} s instead of ${stepSeconds(r.base).toFixed(1)} s (${r.faster.toFixed(2)}× as fast): ${speedText(r.best)}, before: ${speedText(r.base)}.`;
}

// ---------- the expert cache ----------
// llama.cpp's MoE cache keeps the busiest experts on the cards (Strata's main idea). Ollama does
// not offer it, but its model runner inherits the server's environment, so a variable set where
// Ollama runs turns it on. Published results run from slower to about 2.5 times as fast, so it is
// offered as an experiment: set it, tune again, compare.
const MOE_COMMANDS = {
  win32: 'setx LLAMA_ARG_MOE_CACHE_FIT 1',
  darwin: 'launchctl setenv LLAMA_ARG_MOE_CACHE_FIT 1',
  linux: 'sudo systemctl edit ollama   # add under [Service]:\n# Environment="LLAMA_ARG_MOE_CACHE_FIT=1"\nsudo systemctl restart ollama'
};
const MOE_UNDO = {
  win32: 'setx LLAMA_ARG_MOE_CACHE_FIT 0', // not `reg delete`: programs started from the desktop would keep the old value
  darwin: 'launchctl unsetenv LLAMA_ARG_MOE_CACHE_FIT',
  linux: 'sudo systemctl edit ollama   # remove the LLAMA_ARG_MOE_CACHE_FIT line\nsudo systemctl restart ollama'
};
// `runs`: the best result measured with the cache off and on (remember()), so the advice after
// both have been tried is about this model on these cards, not about published figures. `cache`
// is cacheState()'s answer.
function moeCacheAdvice({ cache, runs, numCtx, versionOk, where = 'This PC', platform } = {}) {
  if (!cache) return null; // a model that fits needs no cache; a dense one has no experts
  const known = !!MOE_COMMANDS[platform];
  const cmds = (set) => (known ? set[platform] : `# Windows\n${set.win32}\n# macOS\n${set.darwin}\n# Linux\n${set.linux}`);
  const restart = 'quit and restart Ollama, then tune again so QWS uses the settings that go with it';
  const usable = (r) => (r?.numCtx === numCtx ? r : null);
  const [on, off] = [usable(runs?.on), usable(runs?.off)];
  const c = on && off ? compare(on, off) : null; // the cache against no cache
  if (cache !== 'off') {
    if (!c || cache === 'maybe') return { text: `This model did not fit the cards before and now does. ${cache === 'on' ? 'That is what llama.cpp\'s expert cache looks like when it is on.' : 'More free memory on the cards does that, and so can llama.cpp\'s expert cache.'} If you turned the cache on and the figures above are worse than without it, turn it off on ${where}: run the command, then ${restart}.`, undo: cmds(MOE_UNDO), known };
    if (c.verdict === 'faster') return { text: `The expert cache pays off here: ${c.text}. Leave it on.${c.longReads ? ` ${c.longReads}` : ''} To turn it off on ${where} anyway: run the command, then ${restart}.`, undo: cmds(MOE_UNDO), known };
    return { text: `The expert cache ${c.verdict === 'slower' ? 'makes this model slower' : 'makes no real difference'} here: ${c.text}. ${c.verdict === 'slower' ? 'Turn it off' : 'You can turn it off'} on ${where}: run the command, then ${restart}. It applies to every model on that Ollama.`, undo: cmds(MOE_UNDO), known };
  }
  if (versionOk === false) return { text: `${where} runs an Ollama older than ${MOE_CACHE_VERSION}. Newer ones can keep a mixture-of-experts model's busiest experts on the graphics cards. Update Ollama there, then tune again.` };
  if (c && c.verdict !== 'faster') return { text: `The expert cache was tried with this model on ${where} and did not help: with it, ${c.text}. It is off, which is right.` };
  if (c) return { text: `The expert cache is off, but it was faster with this model on ${where}: with it, ${c.text}. To turn it on again: run the command, then ${restart}.`, command: cmds(MOE_COMMANDS), undo: cmds(MOE_UNDO), known };
  return {
    text: `Worth trying next: this model does not fit the cards, and llama.cpp has a cache that keeps its busiest experts there. Published results range from slower to about 2.5× as fast, so measure it: on ${where} run the command${known ? '' : ' for its system'}, quit and restart Ollama, then tune again. QWS compares the two. It applies to every model on that Ollama and is not an official Ollama setting.`,
    command: cmds(MOE_COMMANDS),
    undo: cmds(MOE_UNDO),
    known
  };
}

// What a computer runs, as Tailscale names it, in the names the commands go by.
const platformOf = (os) => ({ windows: 'win32', macos: 'darwin', linux: 'linux' })[String(os || '').toLowerCase()];

// ---------- the timed request ----------
// About 3,000 tokens of code with a small edit to make: what an agent step looks like. `nonce`
// comes first so no run can reuse the prompt the one before it left in the cache.
function testPrompt(nonce) {
  const names = ['order', 'invoice', 'customer', 'shipment', 'product', 'refund', 'coupon', 'address', 'payment', 'session', 'account', 'message'];
  const parts = names.map((n, i) => {
    const N = n[0].toUpperCase() + n.slice(1);
    return `export function load${N}(store, id) {\n  const row = store.get('${n}', id);\n  if (!row) throw new Error('${n} not found: ' + id);\n  return { ...row, loadedAt: Date.now(), kind: '${n}' };\n}\n\nexport function total${N}(rows) {\n  let sum = 0;\n  for (const row of rows) {\n    if (row.cancelled) continue;\n    sum += row.amount * ${i + 1} - (row.discount || 0);\n  }\n  return Math.round(sum * 100) / 100;\n}\n\nexport async function save${N}(store, row) {\n  if (!row.id) row.id = store.nextId('${n}');\n  await store.put('${n}', row.id, { ...row, savedAt: Date.now() });\n  return row.id;\n}\n`;
  });
  return `Run ${nonce}. Here is src/records.js:\n\n${parts.join('\n')}\nRewrite the whole file with every "Date.now()" replaced by "clock.now()" and a "clock" parameter added to the functions that need it. Reply with the code only.`;
}

// Ollama's figures for one answer -> speeds, or an error when it says too little.
function speeds(j) {
  const s = (ns) => (Number(ns) || 0) / 1e9;
  const read = (Number(j?.prompt_eval_count) || 0) - (Number(j?.prompt_eval_cached_count) || 0);
  if (!(Number(j?.eval_count) >= MIN_ANSWER) || !(s(j.eval_duration) > 0)) return { error: 'the answer was too short to time' };
  if (!(read > 0) || !(s(j.prompt_eval_duration) > 0)) return { error: 'Ollama did not report the reading speed' };
  return { promptTps: read / s(j.prompt_eval_duration), genTps: j.eval_count / s(j.eval_duration) };
}

// A load that failed because of what was asked of the cards, not because of the prompt.
// (Ollama's words for a model runner that died or ran out of memory while starting.)
const LOAD_FAILED = /out[ -]of[ -]memory|requires more system memory|(unable|failed) to allocate|failed to load|unable to load|error loading model|llama-server process has terminated|llama-server startup failed|waiting for llama-server to start|invalid (value for )?main_gpu/i;

// One line for a try that failed: Ollama's sentence, not its JSON.
function errorText(error) {
  const t = String(error || '');
  const m = /"error"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(t);
  const why = (m ? m[1] : t).replace(/^llama-server process has terminated:\s*/, '').slice(0, 90);
  return LOAD_FAILED.test(t) ? `did not load (${why})` : why;
}

const SpeedTuneExports = { nameCards, sameOptions, triesOf, whyOneCard, errorText, MIN_GAIN, MOE_CACHE_VERSION, LOAD_FAILED, tuneKey, cleanOptions, entryFor, settlesFit, optionsFor, hasDraftLayer, stepSeconds, better, rounds, describeOptions, search, speedText, resultText, compare, cacheState, remember, platformOf, moeCacheAdvice, testPrompt, speeds };
if (typeof module !== 'undefined' && module.exports) module.exports = SpeedTuneExports;
if (typeof window !== 'undefined') window.SpeedTune = SpeedTuneExports;
})();
