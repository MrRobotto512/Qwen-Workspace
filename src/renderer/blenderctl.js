'use strict';

// Blender tools (v0.80, set up by blendersetup.js): what the model is told about them, and when a
// script asks first. Safe mode keeps a script away from the system, but Blender itself can write
// files anywhere and throw away an unsaved scene. So in Full auto too, a script asks when it
// saves, exports or renders to a place that is not clearly in the project, or opens another scene.
// Pure: no DOM.

(() => {
const SYSTEM_LINE = '- Blender (the mcp__blender__ tools) works in the scene the user has open. Look first with get_scene_info, then change one thing per execute_blender_code call (bpy; under about 60 lines; give objects clear names), and check each change with look before the next. Units are metres, Z is up. Never delete or overwrite objects you did not make unless asked. Only bpy, bmesh, mathutils and plain Python modules may be imported: no os, open() or network. To hand a model to a game or app, set its origin to the base, apply transforms, and export it with bpy.ops.export_scene.gltf(filepath=<full path in the project>, use_selection=True). If a call says it cannot connect, ask the user to open Blender; do not retry.';

const isBlenderTool = (server, tool) => server === 'blender' && /^(?:get_addon_status|get_scene_info|look|execute_blender_code|search_assets|import_asset)$/.test(tool);

const norm = (p) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
const WRITES = /\b(?:save\w*|export\w*)\s*\(|\bexport_\w+|\bwrite_still\b|\.filepath(?:_raw)?\s*=|\banimation\s*=\s*True|\bbake\w*\s*\(/;
const OPENS = /\b(?:open_mainfile|read_homefile|read_factory\w*|revert_mainfile|recover_\w+|quit_blender)\b/;

// '' when a script may run without a card in Full auto, else why it asks.
function asksWhy(code, root) {
  const t = String(code || '');
  if (OPENS.test(t)) return 'It opens another scene, which throws away what is not saved in this one.';
  if (!WRITES.test(t)) return '';
  const home = norm(String(root || ''));
  const texts = [...t.matchAll(/(["'])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2].replace(/\\\\/g, '\\'));
  const paths = texts.filter((s) => /^(?:[A-Za-z]:[\\/]|[\\/~]|\/\/)/.test(s) || /\.(?:blend|glb|gltf|fbx|obj|stl|ply|usd\w?|abc|png|jpe?g|exr|mp4)$/i.test(s));
  const inside = (p) => home && norm(p).startsWith(`${home}/`) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p);
  if (paths.length && paths.every(inside)) return '';
  return paths.length ? 'It writes a file outside this project.' : 'It writes a file, and QWS can\'t tell where.';
}

const BlenderCtlExports = { SYSTEM_LINE, isBlenderTool, asksWhy };
if (typeof module !== 'undefined' && module.exports) module.exports = BlenderCtlExports;
if (typeof window !== 'undefined') window.BlenderCtl = BlenderCtlExports;
})();
