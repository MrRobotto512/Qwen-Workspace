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
  const out = { meshes: 0, instanced: 0, copies: 0, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, noGroups: [], lost: [], lostShare: 0, lostTop: 0, lostMats: 0, down: [], empty: [], single: [], nan: [], noPosition: [], zero: [], lights: 0, lit: 0, metal: [], white: [], twice: [], room: [], roomMost: 0, roomHas: 0, painted: 0, tiny: 0, groups: 0, spare: 0 };
  const label = (o) => o.name || (o.geometry && o.geometry.name) || (o.parent && !o.parent.isScene && o.parent.name) || '';
  const add = (list, o) => { list.push(label(o)); };
  for (const scene of scenes) {
    scene.traverseVisible((o) => {
      if (o.isLight) out.lights++;
      if (!o.isMesh && !o.isPoints && !o.isLine) return;
      const g = o.geometry;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      out.meshes++;
      if (mats.length && mats.every((m) => m && m.visible === false)) return; // hidden on purpose
      if (mats.some((m) => m && (m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshToonMaterial))) out.lit++;
      if (!scene.environment && mats.some((m) => m && m.isMeshStandardMaterial && m.metalness >= 0.6 && !m.envMap && !m.metalnessMap)) add(out.metal, o);
      if (o.isInstancedMesh) {
        out.instanced++;
        out.copies += o.count;
        if (!o.count) { add(out.empty, o); if (o.instanceMatrix.count === 1) out.tiny++; return; }
        if (o.count > o.instanceMatrix.count) {
          add(out.room, o);
          if (o.count > out.roomMost) { out.roomMost = o.count; out.roomHas = o.instanceMatrix.count; }
        } else if (o.instanceMatrix.count === 1) add(out.single, o);
      }
      const pos = g && g.attributes && g.attributes.position;
      if (!pos || !pos.count) { add(out.noPosition, o); return; }
      if (Array.isArray(o.material) && !(g.groups && g.groups.length)) { add(out.noGroups, o); return; }
      if (Array.isArray(o.material)) {
        out.groups += g.groups.length;
        out.spare += Math.max(0, g.groups.length - new Set(g.groups.map((x) => x.materialIndex)).size);
        // A group whose materialIndex has no material is skipped in silence.
        const gone = g.groups.filter((x) => x.materialIndex >= o.material.length); // (null in the list: left out on purpose)
        if (gone.length) {
          const sum = (l) => l.reduce((n, x) => n + (Number.isFinite(x.count) ? x.count : 0), 0);
          const share = sum(gone) / Math.max(1, sum(g.groups));
          add(out.lost, o);
          if (share > out.lostShare) { out.lostShare = share; out.lostTop = Math.max(...gone.map((x) => x.materialIndex)); out.lostMats = o.material.length; }
        }
      }
      // Colors painted on the vertices that all came out white: the page looks unpainted.
      const col = g.attributes.color;
      if (col && col.count && !o.instanceColor && mats.some((m) => m && m.vertexColors && !m.map && !(m.color && Math.min(m.color.r, m.color.g, m.color.b) < 0.8))) {
        out.painted++;
        const size = col.itemSize || 3;
        const skip = Math.max(1, Math.floor(col.count / 60)) * size;
        let white = true;
        for (let i = 0; i + 2 < col.array.length && white; i += skip) white = Math.min(col.array[i], col.array[i + 1], col.array[i + 2]) > 0.88 * (!col.normalized ? 1 : col.array.BYTES_PER_ELEMENT === 2 ? 65535 : 255);
        if (white) add(out.white, o);
      }
      // The same dark color on the material and on the vertices: three.js multiplies them.
      if (col && col.count && !col.normalized && !o.instanceColor && o.visible !== false) {
        const size = col.itemSize || 3;
        const parts = Array.isArray(o.material) ? g.groups.map((x) => ({ m: o.material[x.materialIndex], from: x.start, n: x.count })) : [{ m: o.material, from: 0, n: g.index ? g.index.count : col.count }];
        const light = (r, gr, b) => 0.21 * r + 0.72 * gr + 0.07 * b;
        let all = 0;
        let dark = 0;
        for (const q of parts) {
          if (!q.m || !q.m.vertexColors || !q.m.color || !Number.isFinite(q.n) || q.n < 1) continue;
          let sum = 0;
          let n = 0;
          for (let i = q.from; i < q.from + q.n; i += Math.max(1, Math.floor(q.n / 24))) {
            const v = (g.index ? g.index.array[i] : i) * size;
            if (v + 2 < col.array.length) { sum += light(col.array[v], col.array[v + 1], col.array[v + 2]); n++; }
          }
          const vert = n ? sum / n : 1;
          const mat = light(q.m.color.r, q.m.color.g, q.m.color.b);
          all += q.n;
          if (mat < 0.5 && vert < 0.5 && mat * vert < 0.04 && mat * vert < 0.4 * Math.min(mat, vert)) dark += q.n;
        }
        if (all && dark / all > 0.4) add(out.twice, o);
      }
      // Judged by the order of the corners, as the graphics card does: the normals may say "up" all the same.
      if (!o.isInstancedMesh && mats.every((m) => m && m.side === 0) && o.matrixWorld.elements[5] > 0) {
        const p = pos.array;
        const size = pos.itemSize || 3;
        const corners = g.index ? g.index.count : pos.count;
        const corner = (i) => (g.index ? g.index.array[i] : i) * size;
        const faces = Math.floor(corners / 3);
        let down = 0;
        let judged = 0;
        for (let f = 0; f < faces; f += Math.max(1, Math.floor(faces / 40))) {
          const [a, b, d] = [corner(f * 3), corner(f * 3 + 1), corner(f * 3 + 2)];
          const [ux, uy, uz, vx, vy, vz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[d] - p[a], p[d + 1] - p[a + 1], p[d + 2] - p[a + 2]];
          const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
          const len = Math.hypot(nx, ny, nz);
          if (!(len > 0)) continue;
          judged++;
          if (ny / len < -0.5) down++;
        }
        if (judged && down === judged) add(out.down, o);
      }
      const a = pos.array;
      const step = Math.max(1, Math.floor(a.length / 60));
      for (let i = 0; i < a.length; i += step) if (Number.isNaN(a[i])) { add(out.nan, o); return; }
      const e = o.matrixWorld.elements;
      if (e.some((x) => Number.isNaN(x))) { add(out.nan, o); return; }
      if (!o.isInstancedMesh && e[0] === 0 && e[1] === 0 && e[2] === 0) add(out.zero, o);
    });
  }
  const pack = (l) => ({ n: l.length, names: [...new Set(l.filter(Boolean))].slice(0, 6) });
  for (const k of ['twice', 'room', 'white', 'metal', 'lost', 'down', 'noGroups', 'empty', 'single', 'nan', 'noPosition', 'zero']) out[k] = pack(out[k]);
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
  if (s.noGroups.n) why.push(`${p(s.noGroups.n, 'mesh has', 'meshes have')} an array of materials but a geometry without groups${list(s.noGroups)}: three.js draws nothing of them. Where the parts are merged, call geometry.clearGroups() and geometry.addGroup(first, count, materialIndex) with an index into that array, or pass one material.`);
  if (s.lost.n) why.push(`${p(s.lost.n, 'mesh has', 'meshes have')} groups that point to materials that do not exist${list(s.lost)}, for example materialIndex ${s.lostTop} with ${p(s.lostMats, 'material', 'materials')}: those parts, up to ${Math.round(s.lostShare * 100)}% of a mesh, are not drawn. mergeGeometries(list, true) numbers the groups by part, not by material. Give each group the materialIndex of its part's material, or cover everything with one group: clearGroups(); addGroup(0, vertexOrIndexCount, 0).`);
  if (s.nan.n) why.push(`${p(s.nan.n, 'mesh has', 'meshes have')} NaN in the positions or the matrix${list(s.nan)}: look for a division by zero or a missing argument.`);
  if (s.room.n) why.push(`${p(s.room.n, 'InstancedMesh shows', 'InstancedMesh show')} more copies than ${s.room.n === 1 ? 'it has' : 'they have'} room for${list(s.room)}: one has count ${num(s.roomMost)} and room for ${num(s.roomHas)}. The room is the third argument of new THREE.InstancedMesh(geometry, material, room) and never grows; setMatrixAt beyond it is lost. Create each mesh with the most copies it will ever need (for moving things: all of that type) and set mesh.count to those in use, never above the room.`);
  const hints = [];
  if (s.down.n) hints.push(`${p(s.down.n, 'mesh faces', 'meshes face')} straight down${list(s.down)} and can't be seen from above. Right for a ceiling; a road or floor has its triangles wound the wrong way: swap two indices of each triangle, or set side: THREE.DoubleSide.`);
  if (s.noPosition.n) hints.push(`${p(s.noPosition.n, 'mesh has', 'meshes have')} a geometry without vertices${list(s.noPosition)}. Fine for an empty chunk or a trail that has not begun.`);
  if (s.zero.n) hints.push(`${p(s.zero.n, 'mesh is', 'meshes are')} scaled to zero${list(s.zero)}. Fine for a pool or an animation that has not begun.`);
  if (s.single.n >= 5) hints.push(`${num(s.single.n)} InstancedMesh have room for one copy only${list(s.single)}: the third argument of new THREE.InstancedMesh(geometry, material, count) is the most copies it can ever hold. Collect the placements first, then create each mesh with their number.`);
  if (s.empty.n) hints.push(`${p(s.empty.n, 'InstancedMesh has', 'InstancedMesh have')} count 0 and show${s.empty.n === 1 ? 's' : ''} nothing${list(s.empty)}${s.empty.n > 3 ? '. Fine for levels of detail that are not in use, else nothing was placed' : ''}.${s.tiny >= 3 ? ` ${num(s.tiny)} of them have room for one copy only, so they were made before anything was placed: if they stand for moving things (cars, people), give the constructor the number of all of that type, and set mesh.count every frame after the matrices are written; code that runs later must not set it back to 0.` : ''}`);
  if (s.metal.n) hints.push(`${p(s.metal.n, 'mesh has', 'meshes have')} a metallic material (metalness 0.6 or more) and nothing to reflect${list(s.metal)}: metal shows only reflections, so it looks black. Set scene.environment, for example new THREE.PMREMGenerator(renderer).fromScene(skyScene).texture, or lower the metalness to about 0.2.`);
  if (s.twice.n >= 3) hints.push(`${num(s.twice.n)} meshes are nearly black because a dark color counts twice${list(s.twice)}: three.js multiplies material.color by the vertex colors, and both are dark. Where the parts are painted with vertex colors, make the material white: color: 0xffffff with vertexColors: true, also when a color was passed in.`);
  if (s.white.n >= 4 && s.white.n >= s.painted * 0.3) hints.push(`${num(s.white.n)} of ${num(s.painted)} meshes with vertexColors have only white in their color attribute${list(s.white)}, so they show white or grey. Something sets every color to white after the parts were colored, for example a paint(geometry, 0xffffff, jitter) that overwrites: it has to multiply the colors that are there.`);
  if (s.calls > 500 && s.spare > 200) hints.push(`${num(s.calls)} draw calls: the geometries have ${num(s.groups)} groups, and each is a draw call for every mesh. ${num(s.spare)} of them repeat a material of the same geometry. Merge the parts of one material first, so that each geometry has one group per material.`);
  if (s.lit && !s.lights) hints.push('There is no light in the scene, so lit materials are black.');
  const head = `three.js scene: ${p(s.meshes, 'mesh', 'meshes')}${s.instanced ? `, ${num(s.instanced)} of them instanced with ${num(s.copies)} copies in all` : ''}${s.calls > 1 || s.meshes < 3 ? `; the last frame took ${p(s.calls, 'draw call', 'draw calls')} and ${num(s.triangles)} triangles` : ''}.`; // one call for many meshes: the last of several passes
  const bad = s.lost.n + s.noGroups.n + s.nan.n + s.room.n;
  return { bad, hints, text: [head, why.length ? `NEVER DRAWN, fix this first:\n${why.map((w) => `- ${w}`).join('\n')}` : '', hints.length ? `Look at this:\n${hints.map((w) => `- ${w}`).join('\n')}` : ''].filter(Boolean).join('\n') };
}

const SceneCheckExports = { LISTEN, CHECK, inspect, report };
if (typeof module !== 'undefined' && module.exports) module.exports = SceneCheckExports;
if (typeof window !== 'undefined') window.SceneCheck = SceneCheckExports;
})();
