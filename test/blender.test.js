'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/blendersetup.js');
const B = require('../src/renderer/blenderctl.js');

const deps = (more) => ({ hasUv: async () => true, uvHint: 'winget install uv', run: async () => ({ code: 0, output: 'Installed 30 packages\nQWSRESULT {"installed": true, "enabled": true, "lines": ["Installed the addon to X", "Enabled the addon in Blender"]}\n' }), ...more });

test('the setup installs the pinned add-on and adds a server with safe mode on and no paid tools', async () => {
  let args;
  const r = await S.setupBlender(deps({ run: async (a) => { args = a; return deps().run(); } }));
  assert.ok(r.ok && r.enabled);
  assert.match(args[1], /^mcp-for-blender==\d+\.\d+\.\d+$/);
  assert.ok(/setup_addon/.test(args.at(-1)) && !/run_setup/.test(args.at(-1)), 'not the command that edits other apps');
  assert.deepStrictEqual(r.server.args, [args[1]]);
  assert.deepStrictEqual(r.server.env, { DISABLE_TELEMETRY: 'true', BLENDER_MCP_SAFE_MODE: '1', BLENDERMCP_NO_UPDATE_CHECK: '1' });
  for (const t of ['get_addon_status', 'generate_3d', 'rig_model', 'generate_gaussian_world', 'generate_image', 'generate_video', 'render_cloud', 'record_trajectory_feedback']) assert.ok(!r.server.tools.includes(t), t);
  assert.strictEqual(r.steps.length, 2);
});

test('what goes wrong is said, and nothing is added then', async () => {
  const no = await S.setupBlender(deps({ hasUv: async () => false }));
  assert.ok(!no.ok && /winget install uv/.test(no.message) && !no.server);
  const off = await S.setupBlender(deps({ run: async () => ({ code: 1, output: 'error: network unreachable' }) }));
  assert.ok(!off.ok && /network unreachable/.test(off.message) && !off.server);
  const none = await S.setupBlender(deps({ run: async () => ({ code: 0, output: 'QWSRESULT {"installed": false, "enabled": false, "lines": ["No Blender addons directory found."]}' }) }));
  assert.ok(!none.ok && /open it once/.test(none.message));
  const open = await S.setupBlender(deps({ run: async () => ({ code: 0, output: 'QWSRESULT {"installed": true, "enabled": false, "lines": ["Installed the addon to X", "Blender is open, so the addon wasn\'t enabled automatically."]}' }) }));
  assert.ok(open.ok && !open.enabled && open.server && /One step is left: Blender is open/.test(open.message));
});

test('a script asks when it writes outside the project or drops the scene', () => {
  const root = 'C:\\Work\\Test 3';
  const free = ['import bpy\nbpy.ops.mesh.primitive_cube_add(size=2)', "bpy.ops.export_scene.gltf(filepath=r'C:\\Work\\Test 3\\models\\lamp.glb', use_selection=True)", 'bpy.ops.wm.save_as_mainfile(filepath="C:/Work/Test 3/lamp.blend")', "print('saved nothing')",
    'p = r"C:\\Work\\Test 3\\a.glb"\nbpy.ops.export_scene.gltf(\n    filepath=p,\n    use_selection=True,\n)\nprint("\\nDone: save_mainfile() not used")',
    'bpy.context.scene.render.filepath = "C:/Work/Test 3/shot.png"\nbpy.ops.render.render(write_still=True)', "bpy.ops.wm.obj_import(filepath='D:/in.obj')", '# bpy.ops.wm.save_mainfile()\nx = 1', 'out = bpy.data.objects.new("save_me", None)'];
  for (const c of free) assert.strictEqual(B.asksWhy(c, root), '', c);
  const ask = ["bpy.ops.export_scene.gltf(filepath='C:/Users/me/x.glb')", "bpy.ops.wm.save_as_mainfile(filepath='C:/Work/Test 30/x.blend')", "bpy.ops.wm.save_as_mainfile(filepath='C:/Work/Test 3/../x.blend')", "bpy.ops.wm.save_mainfile()", "bpy.ops.export_scene.fbx(filepath=p)", "bpy.ops.export_scene.gltf(filepath='//lamp.glb')", "bpy.ops.export_scene.gltf(filepath='lamp.glb')",
    "bpy.context.scene.render.filepath = '/tmp/x.png'", 'bpy.ops.render.render(write_still=True)', 'bpy.ops.wm.read_factory_settings(use_empty=True)', "bpy.ops.wm.open_mainfile(filepath='C:/Work/Test 3/a.blend')", 'bpy.ops.wm.quit_blender()', "bpy.data.images['a'].save()",
    ...['obj_export', 'stl_export', 'ply_export', 'usd_export', 'alembic_export'].map((x) => `bpy.ops.wm.${x}(filepath="C:/Users/me/x")`),
    `${free[1]}\nbpy.ops.wm.save_mainfile()`, `${free[1]}\nbpy.ops.export_scene.fbx(filepath=p)`, `${free[1].replace(/$/, '')}\nf = bpy.ops.wm.save_mainfile\nf()`,
    'p = "C:/Work/Test 3/a.glb"\np = "D:/a.glb"\nbpy.ops.export_scene.gltf(filepath=p)', 'bpy.ops.export_scene.gltf(filepath=f"C:/Work/Test 3/{n}.glb")', 'bpy.ops.export_scene.gltf(filepath="C:/Work/Test 3/" + n)',
    'bpy.ops.export_scene.gltf(export_format="GLB", filepath="D:/a.glb", use_selection=True)', 'bpy.ops.screen.screenshot(filepath="D:/a.png")', 'getattr(bpy.ops.wm, "save_mainfile")()', 'bpy.ops.render.render(animation=True)', "bpy.ops.render.render(**{'write_still': True})", 'from bpy.ops.wm import save_mainfile\nsave_mainfile()', 'for p in ["D:/a.glb"]:\n    bpy.ops.export_scene.gltf(filepath=p)', 'bpy.ops.export_scene.gltf(**kw)'];
  for (const c of ask) assert.ok(B.asksWhy(c, root), c);
  assert.ok(B.asksWhy(free[1], ''), 'no project open');
  assert.ok(B.isBlenderTool('blender', 'look') && !B.isBlenderTool('blender', 'render_cloud') && !B.isBlenderTool('gimp', 'look'));
});
