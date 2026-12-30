'use strict';

// Escalation triggers: pure functions over the conversation history that decide when the
// local model should hand work to the planner. The wiring (settings checks, notices, the
// actual handoff) lives in agent-loop.js; everything here is testable with plain objects.
// All triggers are off by default — with them off, behavior is exactly as before.

// The run_command executions in order: [{ command, failed }]. A declined command (the user
// said no) produces no entry — refusing is not failing. Results that aren't "Exit code: N"
// (empty command, declines) are skipped the same way.
function commandRuns(history) {
  const pending = new Map(); // tool_call id -> command, until its result arrives
  const runs = [];
  for (const m of history || []) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (tc?.function?.name !== 'run_command') continue;
        let cmd = '';
        try {
          cmd = String(JSON.parse(tc.function.arguments || '{}').command || '').trim();
        } catch {
          /* unparsable arguments — not a run */
        }
        if (cmd) pending.set(tc.id, cmd);
      }
    } else if (m.role === 'tool' && pending.has(m.tool_call_id)) {
      const exit = /^Exit code: (-?\d+)/.exec(String(m.content || ''));
      if (exit) runs.push({ command: pending.get(m.tool_call_id), failed: Number(exit[1]) !== 0 });
      pending.delete(m.tool_call_id);
    }
  }
  return runs;
}

// How many times the most recent command has failed in a row (0 if it succeeded). Only
// consecutive runs of that same command count — a different command in between resets it,
// because "tried something else" is progress, not a loop.
function commandFailStreak(history) {
  const runs = commandRuns(history);
  const last = runs[runs.length - 1];
  if (!last || !last.failed) return { command: last?.command || '', count: 0 };
  let count = 0;
  for (let i = runs.length - 1; i >= 0 && runs[i].command === last.command && runs[i].failed; i--) count++;
  return { command: last.command, count };
}

// Distinct file names mentioned in a todo list (todo_write's todos array). Only names with
// a known code/config extension count, so versions ("0.9.28") and prose ("Node.js setup"
// counts node.js once, fine) don't inflate the number.
const FILE_EXT = /(?:^|[\s"'`(,:])((?:[\w./\\-]*[/\\])?[\w.-]+\.(?:js|mjs|cjs|jsx|ts|tsx|py|rs|go|java|kt|c|h|cc|cpp|hpp|cs|rb|php|swift|json|yml|yaml|toml|ini|cfg|xml|html|css|scss|md|txt|sql|sh|bat|ps1|cmake|gradle|proto|vue|svelte))\b/gi;

function planFiles(todos) {
  const out = new Set();
  for (const t of todos || []) {
    const text = String((t && t.content) ?? t ?? '');
    for (const m of text.matchAll(FILE_EXT)) out.add(m[1].toLowerCase());
  }
  return [...out];
}

// The files the user named in their own words ("make subwaysurfer.html"), in their spelling,
// so the plan and the work use exactly those names (a field report's 8B model built index.html
// and script.js instead). Library names ("Three.js") and URLs are not files to create.
// Notes and agent instructions, not things to build: QWEN.md, AGENTS.md, CLAUDE.md, README,
// CHANGELOG, NOTES, TODO (any folder, .md or .txt).
const isNotesFile = (f) => /(^|[\\/])(qwen|agents|claude|user|readme|changelog|notes|todo)(\.(md|txt))?$/i.test(String(f || '').trim());

const LIBRARY_NAMES = /^(three|node|vue|next|nuxt|react|express|chart|d3|p5|babylon|pixi|socket\.io|anime|matter|cannon|tone|howler|phaser|alpine|jquery|moment|lodash)\.js$/i;
function namedFiles(texts) {
  const out = [];
  for (const t of [].concat(texts || [])) {
    FILE_EXT.lastIndex = 0;
    for (const m of String(t || '').matchAll(FILE_EXT)) {
      const f = m[1].replace(/^\.?[\\/]+/, '');
      if (!f || /\/\/|^https?/i.test(f) || LIBRARY_NAMES.test(f.split(/[\\/]/).pop()) || /^\d/.test(f)) continue;
      if (!out.some((x) => x.toLowerCase() === f.toLowerCase())) out.push(f);
    }
  }
  return out.slice(0, 8);
}

// Plan-first mode: the instruction the high-performance node gets for the one planning turn
// that opens a task. It must produce a plan a smaller model can follow mechanically — files
// and commands by name, simplest stack, recorded as todos — and must not start executing.
const PLAN_FIRST_REMINDER = [
  'You are the planning model for this task (a stronger model than the one that will do the work). Write a concrete plan that a smaller model will execute mechanically:',
  '- First, in your reply text, explain in detail how you would complete the request: the files; the main objects, functions and data and how they fit together; the numbers to use (sizes, speeds, limits, colours); the order of the work; and what could go wrong and how to avoid it. Write it for a developer who will follow it without asking questions.',
  '- Then give EVERY todo a `details` field: how to do that step — what to write, with the names of the functions, variables and data; the exact values; how it connects to earlier steps; pitfalls; and the check that shows it is done. The smaller model sees one step\'s details at a time, so each must stand on its own. Several lines per step, not a sentence.',
  '- Make every decision NOW and bake it into the plan. A step may never say "choose", "decide" or "pick an approach" — the small model cannot make that call. If one crucial decision genuinely needs the user, ask with ask_user in this turn instead of planning.',
  '- Every step must name the exact file to create or change, or the exact command to run. A step with neither is not a step.',
  '- Each step is ONE piece the smaller model can finish in one or two tool calls and then check: write it as "<file or command>: <what to add, with the user\'s specifics and numbers> — done when <a check test_app, a command or a self-test step can show>". Never one step that builds the whole thing ("create the full game/app"): split it into the parts it needs — for a game, e.g. scene and track; player and controls; obstacles and pickups; score, start and game-over screens; and a window.selfTest() that measures each of them.',
  '- No step that only tests, verifies, polishes, ensures or improves: put the check into the step it belongs to, so every step ends checked.',
  '- Command-line stacks only: the plan builds and runs everything with commands the small model can execute. Never plan around a GUI IDE (Xcode, Visual Studio, Android Studio) or an app store — if a toolchain is needed, the plan installs it with a command or install_app.',
  '- Prefer the simplest stack that satisfies the request, and avoid installing anything that is not strictly needed. Assume only standard OS tooling is present; make the first step verify the chosen toolchain with a version command.',
  '- Record the plan as one todo_write call with 3-8 steps (4-8 for anything built from scratch). The todo list is the deliverable of this turn.',
  'Do not execute any step yourself — the everyday model takes over after this turn.'
].join('\n');

// Architect mode (after a plan, when the task builds new files): the planner writes the first
// complete version itself — the part small models get wrong — and the everyday model tests and
// fixes it. Its turn only gets the tools to look and write.
const ARCHITECT_TOOLS = new Set(['write_file', 'read_file', 'list_files']);
function architectTools(tools) {
  return (tools || []).filter((t) => ARCHITECT_TOOLS.has(t?.function?.name));
}
const isArchitectTool = (name) => ARCHITECT_TOOLS.has(name);
const ARCHITECT_REFUSAL = 'Error: not now — you are the architect: write the files with write_file. The everyday model runs and tests them after your turn.';
function architectReminder(files) {
  return [
    `You are the architect for this task. Write the complete, working first version of ${files.join(', ')} now, following the plan above and the user's request.`,
    '- Every feature in the plan and the request, not a stub or a skeleton: the everyday model that takes over after you is much weaker and must only test and fix.',
    '- One write_file call per file, with the whole file. Keep it compact and readable; one file unless the plan says otherwise.',
    '- For a game, include the window.selfTest() the plan describes, measuring the game\'s own state.',
    '- Do not run or test anything, and do not re-plan: the everyday model tests your files with test_app and fixes what fails.'
  ].join('\n');
}
function architectHandoff(files, model) {
  return `The architect (${model}) wrote the first version of ${files.join(', ')}. You are the everyday model now. Do not rewrite these files: test them with test_app (a game's self-test runs automatically), then fix what fails with small edit_file changes, working through the plan and marking each step done when its check passes.`;
}

// The planning turn only gets planning tools: the plan (todo_write) and, when a decision is
// genuinely needed, the user (ask_user). Everything else would tempt it to start executing.
const PLANNING_TOOLS = new Set(['todo_write', 'ask_user']);
function planningTools(tools) {
  return (tools || []).filter((t) => PLANNING_TOOLS.has(t?.function?.name));
}

// A plan step is concrete when it names a file (known extension), carries a `backticked`
// token, or mentions a recognizable command — mechanical, so the app can bounce a vague plan
// back to the planning model once instead of handing the small model mush like "Create
// project directory and initial files" (a field report's 30B plan, written despite explicit
// instructions; prompts alone don't make a 30B obey).
const PLAN_COMMAND_RE = /\b(swift|swiftc|npm|npx|yarn|pnpm|pip3?|python3?|cargo|rustc|go|git|mkdir|touch|brew|winget|apt(-get)?|dotnet|node|deno|bun|make|cmake|gcc|clang|javac|gradle|mvn|curl|wget|tsc|install_app|xcode-select|electron|pyinstaller|pytest|unzip|tar)\b/i;

// Two more ways a step fails a small model, from a field report's plan ("Create
// subwaysurfer.html with full 3D endless runner game" / "Test game in browser, verify
// playability and fix issues" / "Polish: ensure 60fps…"): one step that builds everything, and
// a step that only "tests" or "polishes" without saying what check shows it done.
const WHOLE_THING = /\b(full|complete|entire|whole|fully[- ]featured|all (the )?(features|requirements))\b[^.]{0,40}\b(game|app|application|site|website|program|implementation|project|runner|system)\b/i;
const CHECK_ONLY = /^\s*(test|verify|polish|ensure|improve|optimi[sz]e|refine|review|fine-tune|finali[sz]e|clean ?up|make sure)\b/i;
const NAMED_CHECK = /test_app|self-?test|`[^`]+`|\bdone when\b|\b(npm|npx|pytest|node|python3?|cargo|go|dotnet|make)\s+\S/i;

// A step's `details` shorter than this is a heading, not instructions.
const MIN_DETAILS = 120;

// Each problem step as { step, why }: no file or command, the whole thing at once, or a
// test/polish step with no check named.
function planProblems(todos) {
  const out = [];
  (todos || []).forEach((t, i) => {
    const text = String((t && t.content) ?? t ?? '');
    FILE_EXT.lastIndex = 0; // shared global regex: reset between tests
    const concrete = FILE_EXT.test(text) || /`[^`]+`/.test(text) || PLAN_COMMAND_RE.test(text);
    const details = String((t && t.details) || '').trim();
    if (!concrete) out.push({ step: i + 1, why: 'names no file and no command' });
    else if (WHOLE_THING.test(text)) out.push({ step: i + 1, why: 'builds the whole thing in one step' });
    else if (CHECK_ONLY.test(text) && !NAMED_CHECK.test(text)) out.push({ step: i + 1, why: 'only tests or polishes, with no check named' });
    else if (details.length < MIN_DETAILS) out.push({ step: i + 1, why: details ? 'has only a line of details — say how to do it: names, values, the check' : 'has no details (how to do it)' });
  });
  return out;
}

function vaguePlanSteps(todos) {
  return planProblems(todos).map((p) => p.step);
}

// The one corrective re-ask a vague plan gets before the handoff proceeds anyway. With the
// problems, each step is named with what is wrong with it.
function planRetryReminder(vagueSteps, problems) {
  const list = Array.isArray(problems) && problems.length
    ? problems.map((p) => `step ${p.step} ${p.why}`).join('; ')
    : `step${vagueSteps.length === 1 ? '' : 's'} ${vagueSteps.join(', ')} name${vagueSteps.length === 1 ? 's' : ''} no file and no command`;
  return `Your plan is not executable by a smaller model: ${list}. Rewrite the COMPLETE todo list now in one todo_write call: every step names an exact file path (with extension) or an exact command, adds ONE piece of the work, ends with "done when <check>" (test_app, a command, or a self-test step), and has a \`details\` field saying how to do it — names, exact values, how it connects to earlier steps, pitfalls and the check, in several lines. Split anything that builds the whole thing into its parts, and fold testing and polish into the steps they check.`;
}

// A planning turn may only plan. A field report's ⚡ node answered the rewrite request with
// run_command (not even offered on that turn); the call ran, no new plan came, and the vague
// plan went down to the small model anyway. Calls outside the planning tools are refused now.
const isPlanningTool = (name) => PLANNING_TOOLS.has(name);
const PLAN_ONLY_REFUSAL = 'Error: not now — this is the planning turn. Do not run or change anything yet; the everyday model executes after you. Reply with ONE todo_write call holding the complete plan.';
function planMissingReminder() {
  return 'You did not write a plan. Do not execute any step yourself. Reply now with ONE todo_write call holding the complete todo list (3-8 steps); every step must contain an exact file path (with extension) or an exact command.';
}

// ---------- a helper that could not take its turn (v0.69) ----------
// The planner (or the ⚡ node) was asked to plan or to write the first version, but it cannot be
// reached or every model of it is busy. The instructions meant for it are the newest thing in
// the history; left there, the everyday model would read "you are the architect: write only, do
// not test". `releaseHelperTurn` takes them out (never a message the user sent meanwhile) and
// says what the everyday model does instead. Changes `history` in place.
const EXECUTE_PLAN = 'The plan above was written by the planning model. You are the everyday model now: execute the todo list step by step, starting with the first item. Do not re-plan.';
const PLAN_YOURSELF = 'No plan was written. You are the everyday model: make a short plan yourself with todo_write (one checked piece per step, using the file names the user gave), then carry it out.';
const HELPER_MARKS = ['You are the architect for this task.', 'You are the planning model for this task', 'You did not write a plan. Do not execute any step yourself.', 'Your plan is not executable by a smaller model:', 'Your previous reply was cut off before', 'Your last tool call was malformed'];
function releaseHelperTurn(history, { architect = false, hasPlan = false } = {}) {
  for (let i = history.length - 1; i >= 0 && history[i].role === 'user'; i--) {
    const t = typeof history[i].content === 'string' ? history[i].content : '';
    if (t.startsWith('<system-reminder>\n') && HELPER_MARKS.some((m) => t.startsWith(m, '<system-reminder>\n'.length))) history.splice(i, 1);
  }
  history.push({ role: 'user', content: `<system-reminder>\n${architect || hasPlan ? EXECUTE_PLAN : PLAN_YOURSELF}\n</system-reminder>` });
}

const EscalationExports = { EXECUTE_PLAN, PLAN_YOURSELF, releaseHelperTurn, isNotesFile, architectTools, isArchitectTool, ARCHITECT_REFUSAL, architectReminder, architectHandoff, namedFiles, commandRuns, commandFailStreak, planFiles, PLAN_FIRST_REMINDER, planningTools, isPlanningTool, PLAN_ONLY_REFUSAL, MIN_DETAILS, planProblems, vaguePlanSteps, planRetryReminder, planMissingReminder };
if (typeof module !== 'undefined' && module.exports) module.exports = EscalationExports;
if (typeof window !== 'undefined') window.Escalation = EscalationExports;
