'use strict';

// Blender tools (v0.80, set up by blendersetup.js): what the model is told about them, and when a
// script asks first. Safe mode keeps a script away from the system, but Blender itself can write
// files anywhere and throw away an unsaved scene. So in Full auto too, a script asks when it
// saves, exports or renders to a place that is not clearly in the project, or opens another scene.
// Pure: no DOM.

(() => {
const SYSTEM_LINE = '- Blender (the mcp__blender__ tools) works in the scene the user has open. Look first with get_scene_info, then change one thing per execute_blender_code call (bpy; under about 60 lines; give objects clear names), and check each change with look before the next. Units are metres, Z is up. Never delete or overwrite objects you did not make unless asked. Only bpy, bmesh, mathutils and plain Python modules may be imported: no os, open() or network. To hand a model to a game or app, set its origin to the base, apply transforms, and export it with bpy.ops.export_scene.gltf(filepath=<full path in the project>, use_selection=True). If a call says it cannot connect, ask the user to open Blender; do not retry.';

const isBlenderTool = (server, tool) => server === 'blender' && /^(?:get_scene_info|look|execute_blender_code|search_assets|import_asset)$/.test(tool);

// The script with every string replaced by «n» and comments dropped, so words in a text are not
// taken for code. `texts[n]` is the string's value, or null when it can't be known from here.
function tokens(script) {
  const texts = [];
  const code = String(script || '').replace(/#[^\n]*|(?<!\w)([rRbBuUfF]{0,2})("""|\'\'\'|"|')((?:\\[^]|(?!\2)[^\\])*)\2/g, (all, kind, q, t) => {
    if (q === undefined) return '';
    const raw = /r/i.test(kind);
    const open = (/f/i.test(kind) && /[{}]/.test(t)) || /\n/.test(t) || (!raw && /\\[^\\/. -]/.test(t.replace(/\\\\/g, '')));
    texts.push({ text: raw ? t : t.replace(/\\\\/g, '\\'), known: !open });
    return `«${texts.length - 1}»`;
  });
  return { code, texts };
}
// The text between a "(" at `at` and its ")".
function inParens(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i]) && --depth === 0) return code.slice(at + 1, i);
  }
  return code.slice(at + 1);
}
// The code outside all brackets: where names get their values.
function outside(code) {
  let depth = 0;
  return [...code].map((ch) => {
    if ('([{'.includes(ch)) return depth++ ? ' ' : ch;
    if (')]}'.includes(ch)) return --depth > 0 ? ' ' : ch;
    return depth > 0 && ch !== '\n' ? ' ' : ch;
  }).join('');
}

const norm = (p) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
const OPENS = /\b(?:open_mainfile|read_homefile|read_factory\w*|revert_mainfile|recover_\w+|quit_blender)\b/;
// What writes a file: an attribute named for it. export_scene.gltf has the format behind it.
const WRITER = /\.\s*(\w*(?:save|export|screenshot|mixdown|bake)\w*|write\w*)((?:\s*\.\s*\w+)*)\s*(\(|=(?!=))?/g;
const ELSEWHERE = 'It writes a file outside this project.';
const UNKNOWN = 'It writes a file, and QWS can\'t tell where.';

// '' when a script may run without a card in Full auto, else why it asks. Every call that writes
// must name its own file, in full, inside the project.
function asksWhy(script, root) {
  const { code, texts } = tokens(script);
  const byName = /\b[gs]etattr\s*\(/.test(code) ? texts.map((t) => t.text).filter((t) => /^\w+$/.test(t)).join(' ') : '';
  if (OPENS.test(code) || OPENS.test(byName)) return 'It opens another scene, which throws away what is not saved in this one.';
  const home = norm(String(root || ''));
  const top = outside(code);
  // A value written out here, or a name that is given one such value and nothing else.
  const valueOf = (expr) => {
    const e = String(expr || '').trim();
    const lit = /^«(\d+)»$/.exec(e);
    if (lit) return texts[lit[1]].known ? texts[lit[1]].text : null;
    if (!/^[A-Za-z_]\w*$/.test(e)) return null;
    const given = top.match(new RegExp(`^[^=\\n]*\\b${e}\\b[^=\\n]*=(?!=).*$`, 'gm')) || [];
    const once = given.length === 1 && new RegExp(`^\\s*${e}\\s*=\\s*(«\\d+»)\\s*;?\\s*$`).exec(given[0]);
    const other = new RegExp(`\\b(?:for|as|global|nonlocal|def|lambda)\\b[^:\\n]*\\b${e}\\b|\\b${e}\\s*:=`).test(code) || /\)\s*=(?!=)/.test(top);
    return once && !other ? valueOf(once[1]) : null;
  };
  const why = (expr) => {
    const p = valueOf(expr);
    if (p == null) return UNKNOWN;
    return home && norm(p).startsWith(`${home}/`) && !/(?:^|[\\/])\.\.[ .]*(?:[\\/]|$)/.test(p) ? '' : ELSEWHERE;
  };
  const found = [];
  for (const m of code.matchAll(WRITER)) {
    if (m[3] === '=') continue; // a setting such as save_as_render
    if (m[3] !== '(') { found.push(UNKNOWN); continue; } // the function itself, handed on
    const args = inParens(code, m.index + m[0].length - 1);
    const own = outside(args).split(',').map((a) => a.trim());
    const named = own.find((a) => /^(?:filepath|filename|file|path)\s*=/.test(a));
    found.push(why(named ? named.replace(/^\w+\s*=/, '') : /=/.test(own[0]) ? '' : own[0]));
  }
  const set = [...code.matchAll(/\.\s*filepath(?:_raw)?\s*([-+*/%|&]?)=(?!=)\s*([^\n;]*)/g)].map((m) => (m[1] ? UNKNOWN : why(m[2])));
  found.push(...set);
  // A render goes where the scene's setting says: fine when this script set it.
  if (/\b(?:write_still|animation)\s*=\s*(?!False\b)\w/.test(code) && !set.length) found.push(UNKNOWN);
  if (/save|export|filepath|screenshot|mixdown/i.test(byName)) found.push(UNKNOWN);
  if (texts.some((t) => t.text === 'write_still') || /\bimport\b[^\n]*(?:save|export)/.test(code)) found.push(UNKNOWN);
  return found.includes(ELSEWHERE) ? ELSEWHERE : found.includes(UNKNOWN) ? UNKNOWN : '';
}

const BlenderCtlExports = { SYSTEM_LINE, isBlenderTool, asksWhy };
if (typeof module !== 'undefined' && module.exports) module.exports = BlenderCtlExports;
if (typeof window !== 'undefined') window.BlenderCtl = BlenderCtlExports;
})();
