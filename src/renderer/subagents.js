'use strict';

// Parallel subagents across Ollama nodes (an idea from Hermes Agent's delegate_task). The agent
// hands up to 4 independent subtasks to delegate_tasks; each runs as a fresh child conversation
// pinned to its own node, all at once, and only each child's final summary (plus the files it
// changed) comes back — the parent's context never sees the children's tool chatter. This file
// is the pure logic: argument checks, node assignment, the child's instructions, the result.

const MAX_SUBTASKS = 4;
const SUMMARY_CAP = 3000;

// Model per job (an idea from fpapleux/sdd-skill's role tiers): each subtask may ask for a tier.
// strong → the ⚡ node or the planner model (spec writing and review, design, hard debugging,
// independent verification); mid → the everyday model (the default); light → a smaller sibling
// of the everyday model (simple mechanical work). Common aliases are accepted, so a skill written
// for Claude Code ("opus", "sonnet", "haiku") maps onto the same three tiers.
const TIER_ALIASES = {
  strong: 'strong', opus: 'strong', high: 'strong', heavy: 'strong', planner: 'strong', best: 'strong',
  mid: 'mid', medium: 'mid', sonnet: 'mid', standard: 'mid', default: 'mid', normal: 'mid',
  light: 'light', low: 'light', haiku: 'light', small: 'light', fast: 'light', cheap: 'light'
};
const normTier = (v) => TIER_ALIASES[String(v || '').trim().toLowerCase()] || 'mid';

// The tool arguments → { tasks } or { error }. Accepts strings or { task, context, tier } objects.
function parseTasks(args) {
  const raw = Array.isArray(args?.tasks) ? args.tasks : null;
  if (!raw || !raw.length) return { error: 'Give "tasks": a list of 1 to 4 subtasks, each { "task": "...", "context": "...", "tier": "strong" | "mid" | "light" }.' };
  const tasks = [];
  for (const t of raw) {
    const task = String(typeof t === 'string' ? t : t?.task || '').trim();
    const context = typeof t === 'object' && t ? String(t.context || '').trim() : '';
    const tier = normTier(typeof t === 'object' && t ? t.tier || t.model : '');
    if (task) tasks.push({ task: task.slice(0, 2000), context: context.slice(0, 6000), tier });
  }
  if (!tasks.length) return { error: 'Every subtask was empty.' };
  if (tasks.length > MAX_SUBTASKS) return { error: `At most ${MAX_SUBTASKS} subtasks at once; you gave ${tasks.length}. Group them, or delegate the rest after these finish.` };
  return { tasks };
}

// A smaller model of the same family that is installed: "qwen3:8b" with qwen3:4b and qwen3:1.7b
// installed → qwen3:4b (one step down keeps the quality closest). Null when there is none.
function sizeOf(name) {
  const m = /^(.+?):(\d+(?:\.\d+)?)b\b(.*)$/i.exec(String(name || '').trim());
  return m ? { base: m[1].toLowerCase(), size: Number(m[2]) } : null;
}
function lighterModel(model, available) {
  const cur = sizeOf(model);
  if (!cur) return null;
  let best = null;
  for (const name of available || []) {
    const s = sizeOf(name);
    if (!s || s.base !== cur.base || !(s.size < cur.size) || s.size < 1) continue;
    if (!best || s.size > best.size) best = { name, size: s.size };
  }
  return best ? best.name : null;
}

// Subtasks that share a target (the same machine) run one after another; different targets run
// at the same time. Keys → groups of task indexes, in order of first appearance.
function groupByKey(keys) {
  const groups = new Map();
  (keys || []).forEach((k, i) => {
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  });
  return [...groups.values()];
}

const hasModel = (h, model, sameModel) => !!h && h.up === true && (h.models || []).some((m) => sameModel(m, model));

// One node per subtask: healthy enabled nodes that have the model first (each used once before
// any is reused), then other healthy nodes (Ollama pulls nothing — it just reports the missing
// model), wrapping around when there are more subtasks than nodes. Null when nothing is healthy.
function assignNodes(nodes, health, model, count, sameModel) {
  const same = sameModel || ((a, b) => a === b);
  const up = (nodes || []).filter((n) => n.enabled && health?.[n.id]?.up === true);
  if (!up.length) return null;
  // One computer was put to work (v0.73): subtasks run there too, or on another with the model.
  const work = nodes.find((n) => n.work && n.enabled);
  if (work) {
    const has = up.filter((n) => hasModel(health[n.id], model, same));
    const pick = has.includes(work) ? work : has[0] || (up.includes(work) ? work : null);
    return pick ? Array(count).fill(pick) : null;
  }
  const pool = [...up.filter((n) => hasModel(health[n.id], model, same)), ...up.filter((n) => !hasModel(health[n.id], model, same))];
  return Array.from({ length: count }, (_, i) => pool[i % pool.length]);
}

const SUBAGENT_INSTRUCTIONS = [
  '<subagent>',
  'You are a subagent: another agent handed you ONE subtask and runs other subtasks in parallel. Do only your subtask.',
  '- Work only on the files your subtask names; other subagents may be editing other files right now.',
  '- You cannot ask the user anything. Make reasonable assumptions and state them in your summary.',
  '- When done, reply with a short summary for the agent that delegated to you: what you did or found, the files you changed, anything left undone. That summary is all it will see.',
  '</subagent>'
].join('\n');

function childPrompt(t) {
  return t.context ? `${t.task}\n\nContext from the agent that delegated this:\n${t.context}` : t.task;
}

// The changes of one subtask, cut to `max` characters: whole files first come, first served, the
// rest named. `changes`: [{ path, diff, deleted, broken }].
function diffText(changes, max) {
  const parts = [];
  let left = Math.max(400, max);
  const over = [];
  for (const ch of changes || []) {
    const head = `--- ${ch.path}${ch.deleted ? ' (deleted)' : ''}${ch.broken ? ` — STILL BROKEN: ${ch.broken}` : ''}`;
    if (ch.deleted) { parts.push(head); continue; }
    if (left < 300) { over.push(ch); continue; }
    let d = String(ch.diff || '').trim();
    if (d.length > left) d = `${d.slice(0, left).replace(/\n[^\n]*$/, '')}\n[... ${d.length - left > 0 ? 'the rest of this change is not shown: read_file it' : ''}]`;
    if (/^\(change too large/.test(d)) d = '(largely rewritten: read_file it)'; // that text is for the user's screen
    left -= d.length;
    parts.push(`${head}\n${d}`);
  }
  if (over.length) parts.push(`[Not shown, read them: ${over.map((ch) => `${ch.path}${ch.broken ? ' (still broken)' : ''}`).join(', ')}]`);
  return parts.join('\n');
}

// The tool result: one section per subtask, in the order given.
function formatResults(results) {
  const parts = results.map((r, i) => {
    const head = `### Subtask ${i + 1}${r.node ? ` (on ${r.node}${r.tier && r.tier !== 'mid' ? `, ${r.tier}` : ''})` : ''}: ${r.task.slice(0, 160)}`;
    const status = r.status === 'done' ? 'finished' : r.status === 'stopped' ? 'stopped before finishing' : 'failed';
    const files = r.files?.length ? `\nFiles changed: ${r.files.join(', ')}` : '\nNo files changed.';
    let summary = String(r.summary || '').trim() || '(no summary)';
    if (summary.length > SUMMARY_CAP) summary = summary.slice(0, SUMMARY_CAP) + '…';
    // The helper model's work is shown as it is, not only as it describes it (from superpowers'
    // task review: a report is a claim, the diff is what happened).
    const shown = r.diff ? `\n\nWhat it really changed (judge this, not the summary above):\n${r.diff}` : r.checkWork && !r.files?.length ? '\n\nIt changed no file with the edit tools, whatever the summary above says.' : '';
    return `${head}\nStatus: ${status}${r.note ? ` (${r.note})` : ''}${files}\n${summary}${shown}`;
  });
  const ok = results.filter((r) => r.status === 'done').length;
  return `${ok} of ${results.length} subtasks finished.\n\n${parts.join('\n\n')}`;
}

const SubagentsExports = { MAX_SUBTASKS, SUBAGENT_INSTRUCTIONS, TIER_ALIASES, normTier, parseTasks, lighterModel, groupByKey, assignNodes, childPrompt, diffText, formatResults };
if (typeof module !== 'undefined' && module.exports) module.exports = SubagentsExports;
if (typeof window !== 'undefined') window.Subagents = SubagentsExports;
