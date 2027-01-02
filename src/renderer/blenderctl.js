'use strict';

// Blender tools (v0.80, set up by blendersetup.js): what the model is told about them, and when a
// script asks first. Safe mode keeps a script away from the system, but Blender itself can write
// files anywhere and throw away an unsaved scene. So in Full auto too, a script asks when it
// saves, exports or renders to a place that is not clearly in the project, or opens another scene.
// Pure: no DOM.

(() => {
const SYSTEM_LINE = '- Blender (the mcp__blender__ tools) works in the scene the user has open. Look first with get_scene_info, then change one thing per execute_blender_code call (bpy; under about 60 lines; give objects clear names), and check each change with look before the next. Units are metres, Z is up. Never delete or overwrite objects you did not make unless asked. Only bpy, bmesh, mathutils and plain Python modules may be imported: no os, open() or network. To hand a model to a game or app, set its origin to the base, apply transforms, and export it with bpy.ops.export_scene.gltf(filepath=<full path in the project>, use_selection=True). Write every path in full as one plain string, and set scene.render.filepath in the same call as the render; otherwise QWS has to ask the user. If a call says it cannot connect, ask the user to open Blender; do not retry.';

const isBlenderTool = (server, tool) => server === 'blender' && /^(?:get_scene_info|look|execute_blender_code|search_assets|import_asset)$/.test(tool);

// ---------- reading a script ----------
// The script with every string replaced by «n» and comments dropped, so words in a text are not
// taken for code.
const RUNS = /\bops\b|:=|__|\b(?:save|write|unpack|export|open|exec|eval|compile|getattr|setattr|globals|locals|vars|remove)\w*\s*\(/;
// What stands in the braces of an f-string, also in one that is not closed: since Python 3.12 the
// same quotes may be used inside, and the text seems to end there.
function inBraces(t) {
  let depth = 0;
  let out = '';
  for (const ch of t.replace(/\{\{|\}\}(?!\})/g, ' ')) {
    if (ch === '{') depth++;
    else if (ch === '}') { depth = Math.max(0, depth - 1); out += '\n'; } else if (depth) out += ch;
  }
  return out;
}
function tokens(script) {
  const texts = [];
  // Python ends a line at a lone \r too, and reads wide letters in names as plain ones.
  const code = String(script || '').replace(/\r\n?/g, '\n').replace(/#[^\n]*|(?<!\w)([rRbBuUfF]{0,2})("""|\'\'\'|"|')((?:\\[^]|(?!\2)[^\\])*)\2/g, (all, kind, q, t) => {
    if (q === undefined) return '';
    const raw = /r/i.test(kind);
    texts.push({
      text: raw ? t : t.replace(/\\\\/g, '\\'),
      fields: /f/i.test(kind) && /[{}]/.test(t),
      // Code in an f-string's braces runs as well: f"{bpy.ops.wm.save_mainfile()}".
      runs: /f/i.test(kind) && RUNS.test(inBraces(t).normalize('NFKC').replace(/\.__name__\b/g, '')),
      // An escape such as \t in C:\temp makes it another path than it looks.
      known: !/\n/.test(t) && (raw || !/\\[abfnrtvxuUN0-7'"\n]/.test(t.replace(/\\\\/g, '')))
    });
    return `«${texts.length - 1}»`;
  }).replace(/\\\n/g, ' ').normalize('NFKC');
  return { code, texts };
}
const OPEN = '([{';
const CLOSE = ')]}';
// The text between a bracket at `at` and the one that closes it.
function inBrackets(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if (OPEN.includes(code[i])) depth++;
    else if (CLOSE.includes(code[i]) && --depth === 0) return code.slice(at + 1, i);
  }
  return code.slice(at + 1);
}
// Split at a character that is not inside brackets.
function splitAt(code, chars) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < code.length; i++) {
    if (OPEN.includes(code[i])) depth++;
    else if (CLOSE.includes(code[i])) depth = Math.max(0, depth - 1);
    else if (!depth && chars.includes(code[i])) { out.push({ text: code.slice(from, i), at: from }); from = i + 1; }
  }
  out.push({ text: code.slice(from), at: from });
  return out;
}
const list = (args) => splitAt(args, ',').map((a) => a.text.trim()).filter(Boolean);
// The statements with their place and indentation. `inline`: behind "if x:" on the same line.
function statementsOf(code) {
  const out = [];
  for (const line of splitAt(code, '\n')) {
    const indent = /^\s*/.exec(line.text)[0].length;
    let { text, at } = line;
    let inline = false;
    const head = /^\s*(?:if|elif|else|for|while|with|try|except|finally|def|class)\b/.test(text) && splitAt(text, ':');
    if (head && head.length > 1) {
      out.push({ text: head[0].text.trim(), at, indent, head: true });
      at += head[1].at;
      text = text.slice(head[1].at);
      inline = true;
    }
    for (const part of splitAt(text, ';')) if (part.text.trim()) out.push({ text: part.text.trim(), at: at + part.at, indent, inline });
  }
  return out;
}
// What each name can be: a list of expressions, null where that can't be told.
function namesOf(code, statements) {
  const names = new Map();
  const give = (name, value) => { if (!names.has(name)) names.set(name, []); names.get(name).push(value); };
  const every = (text, value) => { for (const n of text.match(/[A-Za-z_]\w*/g) || []) give(n, value); };
  for (const s of statements) {
    const loop = /^for\b([^]*?)\bin\b([^]*)$/.exec(s.text);
    if (loop) { every(loop[1], { each: loop[2].trim() }); continue; }
    const def = /^def\s+(\w+)\s*\(/.exec(s.text);
    if (def) {
      const params = list(inBrackets(s.text, def[0].length - 1)).map((p) => /^(\**)\s*(\w+)\s*(?::[^=]*)?(?:=\s*([^]*))?$/.exec(p));
      const calls = [...code.matchAll(new RegExp(`(?<![\\w.])${def[1]}\\s*\\(`, 'g'))].filter((m) => !/\bdef\s+$/.test(code.slice(Math.max(0, m.index - 8), m.index))).map((m) => list(inBrackets(code, m.index + m[0].length - 1)));
      params.forEach((p, i) => {
        if (!p) return;
        if (p[1]) return give(p[2], null);
        if (!calls.length) give(p[2], p[3] || null);
        for (const args of calls) {
          const named = args.find((a) => new RegExp(`^${p[2]}\\s*=(?!=)`).test(a));
          const spread = args.some((a) => a.startsWith('*'));
          const at = args[i] && !/^\w+\s*=(?!=)/.test(args[i]) ? args[i] : null;
          give(p[2], spread ? null : named ? named.replace(/^\w+\s*=\s*/, '') : at || p[3] || null);
        }
      });
      continue;
    }
    if (s.head) { const as = /\bas\b([^]*)$/.exec(s.text); if (as) every(as[1], null); continue; }
    if (/^(?:global|nonlocal|import|from)\b/.test(s.text)) { const as = /\bas\s+(\w+)/.exec(s.text); if (as) give(as[1], null); continue; }
    const parts = splitAt(s.text.replace(/[=!<>]=/g, '~~'), '=');
    if (parts.length < 2) continue;
    const value = s.text.slice(parts[parts.length - 1].at).trim();
    for (const p of parts.slice(0, -1)) {
      const t = p.text.trim();
      const one = /^([A-Za-z_]\w*)\s*(?::[^]*)?$/.exec(t);
      if (one) give(one[1], value);
      else if (/^[A-Za-z_]\w*\s*[-+*/%|&^@<>]+$/.test(t)) every(t, null); // +=
      else if (/^[\w\s,()[\]*]+$/.test(t) && /[,(]/.test(t) && !/^\w+\s*\[/.test(t)) every(t, null); // a, b =
    }
  }
  for (const m of code.matchAll(/\b([A-Za-z_]\w*)\s*:=/g)) give(m[1], null);
  for (const m of code.matchAll(/\blambda\b([^:]*):/g)) every(m[1], null);
  return names;
}
const MANY = 200;
// Every text an expression can be, or null. Numbers in a path count as "0".
function reader(texts, names) {
  const join = (a, b) => (a && b && a.length * b.length <= MANY ? a.flatMap((x) => b.map((y) => x + y)) : null);
  const all = (lists) => (lists.every(Boolean) && lists.length ? [...new Set(lists.flat())].slice(0, MANY + 1) : null);
  const fit = (v) => (v && v.length <= MANY ? v : null);
  const text = (t, seen) => {
    if (!t.known) return null;
    if (!t.fields) return [t.text];
    let out = [''];
    for (const part of t.text.split(/(\{[^{}]*\})/)) {
      const field = /^\{([^{}]*)\}$/.exec(part);
      if (!field) { if (/[{}]/.test(part)) return null; out = join(out, [part]); continue; }
      const num = /^[^:!]+:0?\d*[dfg]$|^[^:!]+:\.\d+f$/.test(field[1]);
      out = join(out, num ? ['0'] : /^[A-Za-z_]\w*$/.test(field[1].trim()) ? of(field[1].trim(), seen) : null);
      if (!out) return null;
    }
    return out;
  };
  const each = (iter, seen) => {
    const e = iter.trim();
    if (/^range\s*\(/.test(e)) return ['0'];
    const wrap = /^(?:enumerate|list|tuple|sorted|reversed)\s*\(/.exec(e);
    if (wrap) { const v = each(list(inBrackets(e, wrap[0].length - 1))[0] || '', seen); return /^enumerate/.test(e) && v ? ['0', ...v] : v; }
    if (/^[A-Za-z_]\w*$/.test(e)) { const g = names.get(e); return g && g.length === 1 && typeof g[0] === 'string' && /^[[(]/.test(g[0]) ? each(g[0], seen) : null; }
    if (!/^[[(]/.test(e) || /\bfor\b/.test(e)) return null;
    // A list written out: any of its texts (the numbers beside them are no paths).
    const words = e.replace(/«\d+»/g, '').match(/[A-Za-z_]\w*/g) || [];
    if (words.some((w) => !/^(?:math|pi|radians|sin|cos|True|False|None|Vector|e)$/.test(w))) return null;
    const strings = e.match(/«\d+»/g) || [];
    return strings.length ? fit(all(strings.map((x) => of(x, seen)))) : ['0'];
  };
  const of = (expr, seen = []) => {
    let e = String(expr || '').trim();
    while (/^\(/.test(e) && inBrackets(e, 0).length === e.length - 2) e = e.slice(1, -1).trim();
    const lit = /^«(\d+)»$/.exec(e);
    if (lit) return text(texts[lit[1]], seen);
    if (/^\d+$/.test(e)) return ['0'];
    const abs = /^bpy\.path\.abspath\s*\(([^]*)\)$/.exec(e);
    if (abs) return of(abs[1], seen);
    const sum = splitAt(e, '+');
    if (sum.length > 1) return sum.reduce((a, p) => a && join(a, of(p.text, seen)), ['']);
    if (/^str\s*\([^]*\)$/.test(e)) return of(inBrackets(e, e.indexOf('(')), seen);
    if (!/^[A-Za-z_]\w*$/.test(e) || seen.includes(e)) return null;
    const given = names.get(e);
    if (!given) return null;
    const next = [...seen, e];
    return fit(all(given.map((g) => (g == null ? null : g.each !== undefined ? each(g.each, next) : of(g, next)))));
  };
  return of;
}

// ---------- what a script may do without asking ----------
const norm = (p) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
const SCENE = 'It opens or removes a scene, which throws away what is not saved in it.';
const ELSEWHERE = 'It writes a file outside this project.';
const UNKNOWN = 'It writes a file, and QWS can\'t tell where.';
const OPENS = /^(?:open_mainfile|read_homefile|read_factory\w*|read_history|revert_mainfile|recover_\w+|quit_blender)$/;
// Operators that build, change or show the scene. Any other group has to name its file.
const BUILDS = new Set('action anim armature boid buttons cloth collection constraint curve curves cycles ed font geometry gpencil graph grease_pencil image import_anim import_curve import_mesh import_scene lattice marker mask material mball mesh nla node object outliner paint palette particle pose ptcache render rigidbody scene screen sculpt sculpt_curves sequencer sound surface text_editor texture transform uv view2d view3d world clip dpaint brush poselib'.split(' '));
const WM_FREE = /^(?:\w*import\w*|append|link|redraw_timer|call_\w+|context_\w+|tool_\w+|properties_\w+|operator_\w+|search_\w+|window_\w+|lib_reload)$/;
const WRITES = /save|export|screenshot|mixdown|sysinfo|merge_images|denoise_animation|image_from_view|write/;
// Always asks: what it writes or deletes is not named in the call.
const HIDDEN = /^(?:\w*unpack\w*|\w*preset_(?:add|remove)|previews_\w+|(?:re)?build_proxy|rebuild_proxy|delete_proxy|asset_(?:delete|update|modify|save\w*)|create_pose_asset|directory_new|save_userpref|save_homefile)$/;
const READS = /import|open|load|append|link|_add$|^new$|replace|reference/;
// Where Blender will write later: a render, a File Output node, an image, a simulation's cache.
const PLACE = /\.\s*(filepath|filepath_raw|base_path|directory|cache_directory|bake_directory|image_output_path|proxy_dir)\s*([-+*/%|&]?)=(?!=)/g;

// '' when a script may run without a card in Full auto, else why it asks. Every call that writes
// must name its own file, in full, inside the project.
function asksWhy(script, root) {
  const { code, texts } = tokens(script);
  const statements = statementsOf(code);
  const names = namesOf(code, statements);
  const valuesOf = reader(texts, names);
  // bmesh.ops only changes a mesh in memory. Not when something else goes by that name here.
  const meshOps = !names.has('bmesh') && !/\bas\s+bmesh\b/.test(code);
  const home = norm(String(root || ''));
  const found = new Set();
  const climbs = (p) => /(?:^|[\\/])\.\.[ .]*(?:[\\/]|$)/.test(p);
  const inside = (p, folder) => !!home && !climbs(p) && (norm(p).startsWith(`${home}/`) || (norm(p) === home && (folder || /[\\/]$/.test(p))));
  const why = (expr, folder) => {
    const v = valuesOf(expr);
    return !v ? UNKNOWN : v.every((p) => inside(p, folder)) ? '' : ELSEWHERE;
  };
  const beside = (expr) => { const v = valuesOf(expr); return !!v && v.every((p) => inside(p, true) || (!climbs(p) && !/^(?:[A-Za-z]:|[\\/~])/.test(p))); };
  const at = (index) => { let n = 0; while (n + 1 < statements.length && statements[n + 1].at <= index) n++; return n; };
  // Whether statement a has always run when b does.
  const before = (a, b) => a < b && !statements[a].inline && statements.slice(a + 1, b + 1).every((s) => s.indent >= statements[a].indent);
  const show = (t) => t.replace(/«(\d+)»/g, (m, n) => JSON.stringify(texts[n].text)).replace(/\s+/g, '');
  const ownerAt = (index) => show(/(?:[\w.]|[ \t](?=[.\w])|\[[^[\]\n]*\]|«\d+»)*$/.exec(code.slice(Math.max(0, index - 160), index))[0].replace(/^(?:\s|(?:return|if|and|or|not|in)\s)+/, ''));
  const argsAt = (m) => inBrackets(code, m.index + m[0].length - 1);
  const arg = (args, name) => { const a = args.find((x) => new RegExp(`^(?:${name})\\s*=(?!=)`).test(x)); return a && a.replace(/^\w+\s*=\s*/, ''); };
  const FILE = 'filepath|output_filepath|filename|file|path';
  const fileOf = (args) => arg(args, FILE) || args.find((a) => !/^\w+\s*=(?!=)/.test(a) && !(valuesOf(a) || []).some((v) => /^(?:EXEC|INVOKE)_/.test(v))) || '';

  const places = [...code.matchAll(PLACE)].map((m) => {
    const n = at(m.index);
    const end = n + 1 < statements.length ? statements[n + 1].at : code.length;
    const folder = !/^filepath/.test(m[1]);
    return { n, at: m.index, kind: m[1], folder, owner: ownerAt(m.index), why: m[2] || /,\s*[\w.]+\s*=/.test(statements[n].text.split('=')[0] + '=') ? UNKNOWN : why(splitAt(code.slice(m.index + m[0].length, end), ';')[0].text, folder) };
  });
  const isRender = (owner) => (/(?:^|\.)render$/.test(owner) && !/scenes\[/.test(owner)) || (/^\w+$/.test(owner) && statements.some((s) => new RegExp(`^${owner}\\s*=.*\\.\\s*render$`).test(s.text)));
  for (const p of places) if (p.folder) found.add(p.why);
  for (const s of statements) {
    const slot = /\b(?:file_slots|layer_slots|file_output_items)\b.*\.\s*path\s*=(?!=)([^]*)$/.exec(s.text);
    if (slot && !beside(slot[1])) found.add(UNKNOWN);
    if (/^from\s+bpy\s*\.\s*ops\b|^import\s+bpy\s*\.\s*ops\b|^from\s+bpy\s+import\b.*\bops\s+as\b/.test(s.text)) found.add(UNKNOWN);
  }

  // 1. operators
  const taken = [];
  for (const m of code.matchAll(/(?<!\w)ops\b(?:\s*\.\s*(\w+))?(?:\s*\.\s*(\w+))?(?:\s*\.\s*(\w+))?\s*(\()?/g)) {
    const [, group, op, more, call] = m;
    taken.push([m.index, m.index + m[0].length]);
    if (meshOps && group && !op && call && /(?<![\w.])bmesh\s*\.\s*$/.test(code.slice(Math.max(0, m.index - 20), m.index))) continue;
    const asked = /\bhasattr\s*\(\s*(?:bpy\s*\.\s*)?$/.test(code.slice(Math.max(0, m.index - 30), m.index));
    if (asked || /^(?:poll|get_rna_type|bl_rna|idname|idname_py)$/.test(more || '')) continue;
    if (!group && /^\s*(?:import|from)\b/.test(statements[at(m.index)].text)) continue;
    if (!group || (!op && !BUILDS.has(group))) { found.add(UNKNOWN); continue; } // handed on
    if (!op) continue;
    if (OPENS.test(op) || (group === 'scene' && op === 'delete')) { found.add(SCENE); continue; }
    const args = call ? list(argsAt(m)) : ['**'];
    const spread = args.some((a) => a.startsWith('**'));
    if (HIDDEN.test(op) || (group === 'fluid' && /^free/.test(op))) { found.add(UNKNOWN); continue; }
    if (group === 'render' && /^(?:render|opengl)$/.test(op)) {
      const on = (name) => { const v = arg(args, name); return v !== undefined && v !== 'False'; };
      if (!spread && !on('write_still') && !on('animation')) continue;
      const n = at(m.index);
      const mine = places.filter((p) => p.kind === 'filepath' && isRender(p.owner) && p.n < n);
      if (spread || arg(args, 'scene') !== undefined || !mine.some((p) => before(p.n, n))) found.add(UNKNOWN);
      for (const p of mine) found.add(p.why);
      continue;
    }
    if (group === 'object' && op === 'bake') {
      const mode = arg(args, 'save_mode');
      if (spread) found.add(UNKNOWN);
      else if (arg(args, 'filepath') !== undefined || (mode !== undefined && (valuesOf(mode) || []).join() !== 'INTERNAL')) found.add(why(arg(args, 'filepath')));
      continue;
    }
    // Simulations that go to a folder set elsewhere in the script.
    if ((group === 'fluid' && /^bake/.test(op)) || (group === 'dpaint' && op === 'bake') || op === 'ocean_bake' || /(?:simulation|geometry)_node\w*bake/.test(op)) {
      const mine = places.filter((p) => !isRender(p.owner));
      if (!mine.length) found.add(UNKNOWN);
      for (const p of mine) found.add(p.why);
      continue;
    }
    const writes = WRITES.test(op) || /^export/.test(group) || (!BUILDS.has(group) && !(group === 'wm' && WM_FREE.test(op)))
      || (!READS.test(op) && !/^import/.test(group) && args.some((a) => /^(?:output_)?(?:filepath|directory)\s*=(?!=)/.test(a)));
    if (!writes) continue;
    found.add(spread ? UNKNOWN : why(fileOf(args) || arg(args, 'directory'), !fileOf(args)));
    const dir = arg(args, 'export_texture_dir');
    if (dir !== undefined && !beside(dir)) found.add(UNKNOWN);
  }

  // 2. methods: an image's save(), libraries.write(), unpack()
  for (const m of code.matchAll(/\.\s*(save\w*|write\w*|unpack\w*|export\w*)\s*(\(|=(?!=))?/g)) {
    if (taken.some(([a, b]) => m.index >= a && m.index < b) || m[2] === '=') continue;
    if (m[2] !== '(') { if (/^(?:save|save_render|write|unpack)$/.test(m[1])) found.add(UNKNOWN); continue; }
    const args = list(argsAt(m));
    if (/^unpack/.test(m[1])) { found.add(UNKNOWN); continue; }
    if (m[1] === 'save' && !args.length) { // goes where the image's own path was set to
      const owner = ownerAt(m.index);
      const n = at(m.index);
      const last = statements.reduce((a, s, i) => (i < n && new RegExp(`^(?:for\\b.*)?\\b${owner.replace(/[^\w]/g, '\\$&')}\\b\\s*(?:=(?!=)|,|in\\b)`).test(s.text) ? i : a), -1);
      const mine = places.filter((p) => p.owner === owner && /^filepath/.test(p.kind) && p.n > last && before(p.n, n));
      found.add(mine.length ? mine[mine.length - 1].why : UNKNOWN);
      continue;
    }
    found.add(args.some((a) => a.startsWith('**')) ? UNKNOWN : why(fileOf(args)));
  }
  // 3. the rest
  if (/\bscenes\s*\.\s*remove\b/.test(code)) found.add(SCENE);
  if (/\buse_disk_cache\s*=\s*True/.test(code)) found.add(UNKNOWN);
  if (texts.some((t) => t.runs)) found.add(UNKNOWN);
  const nodes = [...code.matchAll(/\.\s*new\s*\(\s*(?:type\s*=\s*)?«(\d+)»/g)].filter((m) => texts[m[1]].text === 'CompositorNodeOutputFile').length;
  if (nodes > new Set(places.filter((p) => /^(?:base_path|directory)$/.test(p.kind)).map((p) => p.owner)).size) found.add(UNKNOWN);
  for (const m of code.matchAll(/\b([gs])etattr\s*\(/g)) {
    const name = (valuesOf(list(argsAt(m))[1]) || ['save']).join(' ');
    if (OPENS.test(name)) found.add(SCENE);
    else if (m[1] === 'g' ? /^(?:save|write|unpack|export|ops)/.test(name) : /^(?:filepath|filepath_raw|base_path|directory|\w+_directory|image_output_path|proxy_dir)$/.test(name)) found.add(UNKNOWN);
  }
  return [SCENE, ELSEWHERE, UNKNOWN].find((w) => found.has(w)) || '';
}

const BlenderCtlExports = { SYSTEM_LINE, isBlenderTool, asksWhy };
if (typeof module !== 'undefined' && module.exports) module.exports = BlenderCtlExports;
if (typeof window !== 'undefined') window.BlenderCtl = BlenderCtlExports;
})();
