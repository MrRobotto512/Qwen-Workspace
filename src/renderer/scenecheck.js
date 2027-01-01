'use strict';

// What a three.js page really draws (v0.81). A field test: Qwen placed a whole city, the page
// loaded without an error, and the picture showed an empty meadow. Every InstancedMesh had room
// for one copy, and meshes with several materials had no groups, which three.js skips in silence.
// three.js tells an inspector about each scene and renderer (window.__THREE_DEVTOOLS__); the page
// test listens, looks through the scene, and says what is never drawn and why. Pure: no DOM.

(() => {
// Runs in the page before its own scripts.
const LISTEN = `(() => { if (window.__THREE_DEVTOOLS__) return; const t = new EventTarget(); const seen = []; t.addEventListener('observe', (e) => { if (seen.length < 50) seen.push(e.detail); }); Object.defineProperty(window, '__THREE_DEVTOOLS__', { value: t }); Object.defineProperty(window, '__qwsSeen', { value: seen }); })()`;

// Runs in the page after it was used. Returns plain figures, or null without a three.js scene.
function inspect(seen) {
  const scenes = (seen || []).filter((x) => x && x.isScene);
  const renderer = (seen || []).filter((x) => x && x.info && x.domElement).pop();
  if (!scenes.length || !renderer) return null;
  const out = { meshes: 0, instanced: 0, copies: 0, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, noGroups: [], empty: [], single: [], nan: [], noPosition: [], zero: [], lights: 0, lit: 0 };
  const label = (o) => o.name || (o.geometry && o.geometry.name) || (o.parent && !o.parent.isScene && o.parent.name) || '';
  const add = (list, o) => { list.push(label(o)); };
  for (const scene of scenes) {
    scene.traverseVisible((o) => {
      if (o.isLight) out.lights++;
      if (!o.isMesh && !o.isPoints && !o.isLine) return;
      const g = o.geometry;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      out.meshes++;
      if (mats.some((m) => m && m.lights && !m.isShaderMaterial)) out.lit++;
      if (o.isInstancedMesh) {
        out.instanced++;
        out.copies += o.count;
        if (!o.count) { add(out.empty, o); return; }
        if (o.instanceMatrix.count === 1) add(out.single, o);
      }
      const pos = g && g.attributes && g.attributes.position;
      if (!pos || !pos.count) { add(out.noPosition, o); return; }
      if (Array.isArray(o.material) && !(g.groups && g.groups.length)) { add(out.noGroups, o); return; }
      const a = pos.array;
      const step = Math.max(1, Math.floor(a.length / 60));
      for (let i = 0; i < a.length; i += step) if (Number.isNaN(a[i])) { add(out.nan, o); return; }
      const e = o.matrixWorld.elements;
      if (e.some((x) => Number.isNaN(x))) { add(out.nan, o); return; }
      if (!o.isInstancedMesh && e[0] === 0 && e[1] === 0 && e[2] === 0) add(out.zero, o);
    });
  }
  const pack = (l) => ({ n: l.length, names: [...new Set(l.filter(Boolean))].slice(0, 6) });
  for (const k of ['noGroups', 'empty', 'single', 'nan', 'noPosition', 'zero']) out[k] = pack(out[k]);
  return out;
}
const CHECK = `(${inspect.toString()})(window.__qwsSeen)`;

const list = (x) => (x.names.length ? ` (${x.names.join(', ')}${x.n > x.names.length ? ', …' : ''})` : '');
// { text, bad }: lines for the model, and how many meshes never show for a clear reason.
function report(s) {
  if (!s) return null;
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const p = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
  const why = [];
  if (s.noGroups.n) why.push(`${p(s.noGroups.n, 'mesh has', 'meshes have')} an array of materials but a geometry without groups${list(s.noGroups)}: three.js draws nothing of them. Where the parts are merged, call geometry.addGroup(firstIndex, indexCount, materialIndex) for each part (mergeGeometries(list, true) does it), or pass one material.`);
  if (s.noPosition.n) why.push(`${p(s.noPosition.n, 'mesh has', 'meshes have')} a geometry without vertices${list(s.noPosition)}.`);
  if (s.nan.n) why.push(`${p(s.nan.n, 'mesh has', 'meshes have')} NaN in the positions or the matrix${list(s.nan)}: look for a division by zero or a missing argument.`);
  if (s.zero.n) why.push(`${p(s.zero.n, 'mesh is', 'meshes are')} scaled to zero${list(s.zero)}.`);
  const hints = [];
  if (s.single.n >= 5) hints.push(`${num(s.single.n)} InstancedMesh have room for one copy only${list(s.single)}: the third argument of new THREE.InstancedMesh(geometry, material, count) is the most copies it can ever hold. Collect the placements first, then create each mesh with their number.`);
  if (s.empty.n) hints.push(`${p(s.empty.n, 'InstancedMesh has', 'InstancedMesh have')} count 0 and show${s.empty.n === 1 ? 's' : ''} nothing${list(s.empty)}${s.empty.n > 3 ? '. Fine for levels of detail that are not in use, else nothing was placed' : ''}.`);
  if (s.lit && !s.lights) hints.push('There is no light in the scene, so lit materials are black.');
  const head = `three.js scene: ${p(s.meshes, 'mesh', 'meshes')}${s.instanced ? `, ${num(s.instanced)} of them instanced with ${num(s.copies)} copies in all` : ''}; the last frame took ${p(s.calls, 'draw call', 'draw calls')} and ${num(s.triangles)} triangles.`;
  const bad = s.noGroups.n + s.noPosition.n + s.nan.n + s.zero.n;
  return { bad, text: [head, why.length ? `NEVER DRAWN, fix this first:\n${why.map((w) => `- ${w}`).join('\n')}` : '', hints.length ? `Look at this:\n${hints.map((w) => `- ${w}`).join('\n')}` : ''].filter(Boolean).join('\n') };
}

const SceneCheckExports = { LISTEN, CHECK, inspect, report };
if (typeof module !== 'undefined' && module.exports) module.exports = SceneCheckExports;
if (typeof window !== 'undefined') window.SceneCheck = SceneCheckExports;
})();
