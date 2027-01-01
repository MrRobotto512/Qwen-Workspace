'use strict';

// One-click Blender setup (v0.80). MCP for Blender (github.com/ahujasid/mcp-for-blender, GPL-3.0,
// not bundled: uv downloads it on request) is two parts: an add-on that listens inside Blender, on
// this PC only, and a server QWS starts with uvx. Its own "setup" command also edits other apps'
// settings (Claude, Cursor, ...), so QWS calls only the function in it that installs the add-on
// and switches it on. The version is the one reviewed for QWS; bump it after reading the diff.
//  - safe mode is on: code the model sends may use bpy, bmesh, mathutils and plain Python, not
//    files, programs or the network;
//  - its usage reporting and update check are off;
//  - only the tools listed here reach the model: the others cost money (cloud models, cloud
//    rendering), are about data collection, or can replace the add-on with a newer version
//    nobody has reviewed (get_addon_status).

const BLENDER_MCP = 'mcp-for-blender==2.7.1';
const TOOLS = ['get_scene_info', 'look', 'execute_blender_code', 'search_assets', 'import_asset'];
const ENV = { DISABLE_TELEMETRY: 'true', BLENDER_MCP_SAFE_MODE: '1', BLENDERMCP_NO_UPDATE_CHECK: '1' };
const SCRIPT = "import json;from blender_mcp.setup_cli import setup_addon;r=setup_addon(False);print('QWSRESULT '+json.dumps({'installed':r.installed,'enabled':r.enabled,'lines':r.lines}))";

const serverEntry = () => ({ name: 'Blender', command: 'uvx', args: [BLENDER_MCP], env: { ...ENV }, tools: [...TOOLS], enabled: true });

// `deps`: { hasUv, uvHint, run }. `run(args)` starts uvx and gives { code, output }.
async function setupBlender({ hasUv, uvHint, run }) {
  if (!(await hasUv())) {
    return { ok: false, message: `The Blender tools run with uv, which is not installed. Install it (${uvHint}), restart QWS, then click Set up Blender again. Nothing was changed.` };
  }
  const r = await run(['--from', BLENDER_MCP, 'python', '-c', SCRIPT]);
  const line = String(r.output || '').split(/\r?\n/).find((l) => l.startsWith('QWSRESULT '));
  let got = null;
  try {
    got = line && JSON.parse(line.slice('QWSRESULT '.length));
  } catch {
    /* answered below */
  }
  if (!got) return { ok: false, message: `The add-on could not be installed: ${String(r.output || '').trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || `uvx ended with code ${r.code}`}. Nothing was added here.` };
  const steps = (got.lines || []).map((l) => String(l));
  if (!got.installed) return { ok: false, steps: [], message: `${steps.join(' ') || 'The add-on was not installed.'} Install Blender 3.0 or newer, open it once, then try again.` };
  return {
    ok: true,
    steps: got.enabled ? steps : steps.slice(0, 1),
    enabled: !!got.enabled,
    server: serverEntry(),
    message: got.enabled
      ? 'Open (or restart) Blender and keep it open. Then ask, for example: "Use Blender to make a low-poly street lamp and show me how it looks."'
      : `One step is left: ${steps.slice(1).join(' ')}`
  };
}

module.exports = { BLENDER_MCP, TOOLS, ENV, serverEntry, setupBlender };
