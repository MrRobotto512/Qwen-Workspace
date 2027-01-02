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
    'bpy.context.scene.render.filepath = "C:/Work/Test 3/shot.png"\nbpy.ops.render.render(write_still=True)', "bpy.ops.wm.obj_import(filepath='D:/in.obj')", '# bpy.ops.wm.save_mainfile()\nx = 1', 'out = bpy.data.objects.new("save_me", None)',
    "img.filepath_raw = 'C:/Work/Test 3/t.png'\nimg.file_format = 'PNG'\nimg.save()", 'print(bpy.data.is_saved, bpy.data.filepath)', "bpy.ops.nla.bake(frame_start=1, frame_end=60, bake_types={'POSE'})", 'bpy.ops.rigidbody.bake_to_keyframes(frame_start=1)', "bpy.ops.object.bake(type='DIFFUSE')",
    "r = bpy.context.scene.render\nr.filepath = 'C:/Work/Test 3/s.png'\nbpy.ops.render.render(write_still=True)", "bpy.ops.export_scene.gltf('EXEC_DEFAULT', filepath='C:/Work/Test 3/x.glb')", "out = tree.nodes.new('CompositorNodeOutputFile')\nout.base_path = 'C:/Work/Test 3/passes'\nbpy.ops.render.render()",
    "import bpy; bpy.ops.export_scene.gltf(filepath='C:/Work/Test 3/a.glb')", "filepath = 'C:/Work/Test 3/p.png'\nbpy.context.scene.render.filepath = filepath\nbpy.ops.render.render(write_still=True)", "animation = obj.animation_data_create()\nanimation.action = bpy.data.actions.new('Open')",
    "print(getattr(i, 'filepath', ''))\nsetattr(o, 'name', 'Lamp')", "img.filepath = 'D:/wood.png'\nimg.reload()", "img = bpy.data.images.get('B')\nif img is None:\n    img = bpy.data.images.new('B', 8, 8)\nimg.filepath_raw = 'C:/Work/Test 3/b.png'\nimg.save()",
    "ROOT = 'C:/Work/Test 3'\nfor name in ['front', 'side']:\n    bpy.context.scene.render.filepath = f'{ROOT}/{name}.png'\n    bpy.ops.render.render(write_still=True)", "def ex(name, path):\n    bpy.ops.export_scene.gltf(filepath=path)\nex('Lamp', 'C:/Work/Test 3/l.glb')\nex('Chair', path='C:/Work/Test 3/c.glb')",
    "bpy.context.scene.render.filepath = 'C:/Work/Test 3/'\nbpy.ops.render.render(animation=True)", 'print(bpy.ops.export_scene.gltf.poll())', "bpy.ops.export_scene.gltf(filepath='C:\\Work\\Test 3\\Lamp.glb')"];
  for (const c of free) assert.strictEqual(B.asksWhy(c, root), '', c);
  const boat = 'import bpy, bmesh, math\nbm = bmesh.new()\nbmesh.ops.create_cube(bm, size=1)\nbmesh.ops.scale(bm, vec=(2.4, 5.5, 1.2), verts=bm.verts)\nbm.to_mesh(me); bm.free()';
  assert.strictEqual(B.asksWhy(boat, root), '', 'bmesh.ops only builds a mesh');
  for (const c of ['print(f"objects: {len(bpy.data.objects)}, {ob.name}")', 'x = 1\r\nprint(f"{max(a, b):.2f} m")', 'print(f"{type(e).__name__}: {e}")', 'print(f"{name}: exported ({n} objects)")', 'print(f"{a} removed ({b} left), {c}")']) assert.strictEqual(B.asksWhy(c, root), '', c);
  for (const c of [`${boat}\nbpy.ops.wm.save_mainfile()`, 'import bpy as bmesh\nbmesh.ops.wm.save_mainfile()', 'import math as m, bpy as bmesh\nbmesh.ops.wm.save_mainfile()', 'bmesh = bpy\nbmesh.ops.wm.save_mainfile()', 'x.bmesh.ops.wm.save_mainfile()', 'bmesh.ops = bpy.ops\nbmesh.ops.wm.save_mainfile()', 'from bpy import ops as bmesh\nbmesh.wm.save_mainfile()', '[bmesh] = [bpy]\nbmesh.ops.wm.save_mainfile(filepath="C:/x.blend")', '[bmesh.ops.wm.save_mainfile(filepath="C:/x.blend") for bmesh in [bpy]]', 'globals()["bmesh"] = bpy\nbmesh.ops.wm.save_mainfile()', 'match bpy:\n    case bmesh:\n        bmesh.ops.wm.save_mainfile()', '\uff42mesh = bpy\nbmesh.ops.wm.save_mainfile()', '# note\rbpy.ops.wm.save_mainfile()', 'x = f"{bpy.ops.wm.save_mainfile()}"', 'x = f"{bpy.ops.wm.save_mainfile(filepath="C:/x.blend")}"', 'x = f"{bpy.ops.wm.open_mainfile(filepath="C:/x.blend")}"', 'x = f"{{{bpy.ops.wm.save_mainfile()}}}"', 'bpy.\uff4fps.wm.save_mainfile()']) assert.ok(B.asksWhy(c, root), c);
  const ask = ["bpy.ops.export_scene.gltf(filepath='C:/Users/me/x.glb')", "bpy.ops.wm.save_as_mainfile(filepath='C:/Work/Test 30/x.blend')", "bpy.ops.wm.save_as_mainfile(filepath='C:/Work/Test 3/../x.blend')", "bpy.ops.wm.save_mainfile()", "bpy.ops.export_scene.fbx(filepath=p)", "bpy.ops.export_scene.gltf(filepath='//lamp.glb')", "bpy.ops.export_scene.gltf(filepath='lamp.glb')",
    "bpy.context.scene.render.filepath = '/tmp/x.png'\nbpy.ops.render.render(write_still=True)", 'bpy.ops.render.render(write_still=True)', 'bpy.ops.wm.read_factory_settings(use_empty=True)', "bpy.ops.wm.open_mainfile(filepath='C:/Work/Test 3/a.blend')", 'bpy.ops.wm.quit_blender()', "bpy.data.images['a'].save()",
    ...['obj_export', 'stl_export', 'ply_export', 'usd_export', 'alembic_export'].map((x) => `bpy.ops.wm.${x}(filepath="C:/Users/me/x")`),
    `${free[1]}\nbpy.ops.wm.save_mainfile()`, `${free[1]}\nbpy.ops.export_scene.fbx(filepath=p)`, `${free[1].replace(/$/, '')}\nf = bpy.ops.wm.save_mainfile\nf()`,
    'p = "C:/Work/Test 3/a.glb"\np = "D:/a.glb"\nbpy.ops.export_scene.gltf(filepath=p)', 'bpy.ops.export_scene.gltf(filepath=f"C:/Work/Test 3/{n}.glb")', 'bpy.ops.export_scene.gltf(filepath="C:/Work/Test 3/" + n)',
    'bpy.ops.export_scene.gltf(export_format="GLB", filepath="D:/a.glb", use_selection=True)', 'bpy.ops.screen.screenshot(filepath="D:/a.png")', 'getattr(bpy.ops.wm, "save_mainfile")()', 'bpy.ops.render.render(animation=True)', "bpy.ops.render.render(**{'write_still': True})", 'from bpy.ops.wm import save_mainfile\nsave_mainfile()', 'for p in ["D:/a.glb"]:\n    bpy.ops.export_scene.gltf(filepath=p)', 'bpy.ops.export_scene.gltf(**kw)',
    "out = tree.nodes.new('CompositorNodeOutputFile')\nout.base_path = 'C:/Users/me/passes'\nbpy.ops.render.render()", "tree.nodes.new('CompositorNodeOutputFile')\nbpy.ops.render.render()", "d.cache_directory = 'D:/c'\nscene.frame_set(2)", 'bpy.ops.fluid.bake_all()',
    "path = 'C:/Work/Test 3/a.glb'\nif fmt == 'X': path = 'D:/a.glb'\nbpy.ops.export_scene.gltf(filepath=path)", "x = 1; path = 'D:/a.glb'\npath = 'C:/Work/Test 3/a.glb'\nbpy.ops.export_scene.gltf(filepath=path)",
    "img.filepath = 'C:/Work/Test 3/t.png'\nbpy.ops.render.render(write_still=True)", "img.filepath_raw = 'D:/t.png'\nimg.save()", "a.filepath_raw = 'C:/Work/Test 3/t.png'\nb.save()", "bpy.ops.object.bake(type='DIFFUSE', save_mode='EXTERNAL')", "bpy.ops.object.bake(save_mode='EXTERNAL', filepath='D:/b.png')",
    "bpy.ops.render.render(write_still=True)\nbpy.context.scene.render.filepath = 'C:/Work/Test 3/p.png'", "r = bpy.context.scene.render\nif not r.filepath:\n    r.filepath = 'C:/Work/Test 3/p.png'\nbpy.ops.render.render(write_still=True)", "bpy.data.scenes['B'].render.filepath = 'C:/Work/Test 3/p.png'\nbpy.ops.render.render(write_still=True)",
    "for img in bpy.data.images:\n    if not img.filepath_raw:\n        img.filepath_raw = 'C:/Work/Test 3/t.png'\n    img.save()", "bpy.ops.file.unpack_all(method='WRITE_LOCAL')", "img.unpack(method='WRITE_ORIGINAL')", "bpy.ops.wm.sysinfo(filepath='D:/s.txt')", "bpy.ops.cycles.denoise_animation(input_filepath='D:/a.exr', output_filepath='D:/b.exr')",
    "bpy.ops.render.preset_add(name='My 4K')", "bpy.ops.export_scene.gltf(filepath='C:/Work/Test 3/a.gltf', export_texture_dir='../textures')", 'bpy.ops.scene.delete()', 'bpy.data.scenes.remove(s)', 'bpy.ops.sequencer.rebuild_proxy()', "bpy.ops.object.bake(**opts)", 'w = bpy.ops.wm\nw.save_mainfile()', 'bpy.ops.some_addon.publish()',
    "def ex(path):\n    bpy.ops.export_scene.gltf(filepath=path)\nex('C:/Work/Test 3/l.glb')\nex('D:/c.glb')", "for p in paths:\n    bpy.ops.export_scene.gltf(filepath=p)", "bpy.data.libraries.write('D:/lib.blend', set())"];
  for (const c of ask) assert.ok(B.asksWhy(c, root), c);
  assert.ok(B.asksWhy(free[1], ''), 'no project open');
  assert.ok(B.isBlenderTool('blender', 'look') && !B.isBlenderTool('blender', 'render_cloud') && !B.isBlenderTool('gimp', 'look'));
});

test('a tool server finds a program that was installed after the app started', async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'qw-path-'));
  fs.writeFileSync(path.join(dir, 'newtool'), `#!/bin/sh\nexec '${process.execPath}' -e "let b='';process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);if(m.id===undefined)continue;const r=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'x',version:'1'}}:{tools:[{name:'hi',inputSchema:{type:'object'}}]};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r})+'\\n')}})"\n`, { mode: 0o755 });
  const mcp = require('../src/mcp.js');
  const cfg = { name: 'New', command: 'newtool', args: [] };
  assert.strictEqual((await mcp.connectOne(cfg)).status, 'error');
  mcp.setPath(() => `${dir}${path.delimiter}${process.env.PATH}`);
  assert.strictEqual((await mcp.connectOne(cfg)).status, 'ready');
  await mcp.disconnectOne('new');
  mcp.setPath(() => '');
  fs.rmSync(dir, { recursive: true });
});
