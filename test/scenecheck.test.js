'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/renderer/scenecheck.js');

const geo = (groups = [], array = [0, 0, 0, 1, 0, 0, 0, 1, 0]) => ({ attributes: { position: { count: array.length / 3, array } }, groups });
const mesh = (o) => ({ isMesh: true, name: '', material: { isMeshStandardMaterial: true }, geometry: geo(), matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, ...o });
const inst = (count, room, o) => mesh({ isInstancedMesh: true, count, instanceMatrix: { count: room }, ...o });
const page = (objects) => [{ isScene: true, traverseVisible: (f) => objects.forEach(f) }, { info: { render: { calls: 4, triangles: 350000 } }, domElement: {} }];

test('a city that is placed but never drawn: what and why', () => {
  const towers = Array.from({ length: 30 }, (_, i) => inst(1, 1, { name: `tower-${i}`, material: [{}, {}] }));
  const r = S.report(S.inspect(page([{ isLight: true }, mesh(), ...towers, inst(0, 9, { name: 'far' }), mesh({ name: 'bad', geometry: geo([], [NaN, 0, 0]) })])));
  assert.strictEqual(r.bad, 31);
  assert.match(r.text, /33 meshes, 31 of them instanced with 30 copies in all; the last frame took 4 draw calls and 350,000 triangles/);
  assert.match(r.text, /NEVER DRAWN[^]*30 meshes have an array of materials but a geometry without groups \(tower-0, [^)]*…\)[^]*1 mesh has NaN[^]*\(bad\)/);
  assert.match(r.text, /30 InstancedMesh have room for one copy only[^]*1 InstancedMesh has count 0 and shows nothing \(far\)/);
});

test('a scene in order gets one line, a page without three.js none', () => {
  const r = S.report(S.inspect(page([{ isLight: true }, mesh(), inst(40, 50), mesh({ material: [{}, {}], geometry: geo([{ materialIndex: 0, count: 3 }, { materialIndex: 1, count: 3 }]) })])));
  assert.ok(r.bad === 0 && r.text.split('\n').length === 1);
  assert.strictEqual(S.report(S.inspect([])), null);
  assert.strictEqual(S.inspect(undefined), null);
  assert.match(S.report(S.inspect(page([mesh()]))).text, /no light/);
});

test('parts without a material and a road that faces down', () => {
  const groups = Array.from({ length: 60 }, (_, i) => ({ start: i * 36, count: 36, materialIndex: i }));
  const tower = inst(3, 9, { name: 'glass-tower', material: [{}, {}, {}], geometry: geo(groups) });
  const facing = (y, side = 0) => mesh({ name: `road${y}${side}`, material: { side }, geometry: geo([], y < 0 ? [0, 0, 0, 1, 0, 0, 0, 0, 1] : [0, 0, 0, 0, 0, 1, 1, 0, 0]) });
  const r = S.report(S.inspect(page([{ isLight: true }, tower, facing(-1), facing(1), facing(-1, 2)])));
  assert.strictEqual(r.bad, 1, 'a ceiling faces down too: only said');
  assert.match(r.text, /1 mesh has groups that point to materials that do not exist \(glass-tower\), for example materialIndex 59 with 3 materials: those parts, up to 95%/);
  assert.match(r.text, /1 mesh faces straight down \(road-10\)/);
  assert.ok(!/mergeGeometries\(list, true\) does it/.test(r.text));
});

test('what is right in many scenes is no error', () => {
  const sky = mesh({ material: { visible: false }, geometry: geo([], [NaN, 0, 0]) });
  const box = mesh({ material: [{}, null], geometry: geo([{ materialIndex: 0, count: 3 }, { materialIndex: 1, count: 3 }]) });
  const pool = mesh({ matrixWorld: { elements: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] } });
  const scene = page([{ isLight: true }, sky, box, pool, mesh({ geometry: geo([], []) })]);
  scene[1].info.render.calls = 1;
  const r = S.report(S.inspect(scene));
  assert.ok(r.bad === 0 && !/NEVER DRAWN|draw call/.test(r.text) && /scaled to zero[^]*Fine for a pool/.test(r.text), r.text);
});

test('black metal and a draw call for every part', () => {
  const glass = { isMeshStandardMaterial: true, metalness: 0.9 };
  const towers = Array.from({ length: 9 }, (_, i) => inst(2, 4, { name: `t${i}`, material: [glass, {}], geometry: geo(Array.from({ length: 60 }, (_, k) => ({ materialIndex: k % 2, count: 3 }))) }));
  const scene = page([{ isLight: true }, ...towers]);
  scene[1].info.render.calls = 2560;
  const r = S.report(S.inspect(scene));
  assert.ok(r.bad === 0);
  assert.match(r.text, /9 meshes have a metallic material[^]*looks black[^]*2,560 draw calls: the geometries have 540 groups[^]*522 of them repeat/);
  scene[0].environment = {};
  scene[1].info.render.calls = 300;
  assert.ok(!/metallic|draw calls:/.test(S.report(S.inspect(scene)).text));
});

test('colors that were painted over with white', () => {
  const painted = (v, n) => Array.from({ length: n }, (_, i) => mesh({ name: `m${i}`, material: { vertexColors: true, color: { r: 1, g: 1, b: 1 } }, geometry: { ...geo(), attributes: { ...geo().attributes, color: { count: 3, itemSize: 3, array: Array.from({ length: 9 }, () => v) } } } }));
  const tinted = mesh({ material: { vertexColors: true, color: { r: 0.3, g: 0.5, b: 0.2 } }, geometry: painted(0.97, 1)[0].geometry });
  assert.match(S.report(S.inspect(page([{ isLight: true }, ...painted(0.97, 8), ...painted(0.4, 4), tinted]))).text, /8 of 12 meshes with vertexColors have only white[^]*it has to multiply/);
  assert.ok(!/only white/.test(S.report(S.inspect(page([{ isLight: true }, ...painted(0.97, 3), ...painted(0.4, 20)]))).text));
});

test('16-bit colors, tinted copies and textured metal are no mistakes', () => {
  const withColor = (array, more) => mesh({ material: { vertexColors: true, isMeshStandardMaterial: true, metalness: 1, metalnessMap: {} }, geometry: { ...geo(), attributes: { ...geo().attributes, color: { count: 3, itemSize: 3, normalized: true, array } } }, ...more });
  const dark = Array.from({ length: 6 }, () => withColor(new Uint16Array([20000, 3000, 1500, 20000, 3000, 1500, 20000, 3000, 1500])));
  const tinted = Array.from({ length: 6 }, () => withColor(new Uint8Array(9).fill(255), { instanceColor: {} }));
  assert.ok(!/only white|metallic/.test(S.report(S.inspect(page([{ isLight: true }, ...dark, ...tinted]))).text));
  assert.match(S.report(S.inspect(page([{ isLight: true }, ...Array.from({ length: 6 }, () => withColor(new Uint16Array(9).fill(65000)))]))).text, /only white/);
});

test('a road whose corners run the wrong way, whatever its normals say', () => {
  const road = (order) => mesh({ name: 'road', material: { side: 0 }, geometry: { ...geo(), index: { count: 3, array: order }, attributes: { position: { count: 3, itemSize: 3, array: [0, 0, 0, 1, 0, 0, 0, 0, 1] }, normal: { count: 3, array: [0, 1, 0, 0, 1, 0, 0, 1, 0] } } } });
  assert.match(S.report(S.inspect(page([{ isLight: true }, road([0, 1, 2])]))).text, /1 mesh faces straight down \(road\)/);
  assert.ok(!/straight down/.test(S.report(S.inspect(page([{ isLight: true }, road([0, 2, 1])]))).text));
});

test('more copies than there is room for, and a dark color that counts twice', () => {
  const cars = mesh({ name: 'taxi', isInstancedMesh: true, count: 22, instanceMatrix: { count: 1 } });
  const r = S.report(S.inspect(page([{ isLight: true }, cars])));
  assert.match(r.text, /NEVER DRAWN[^]*more copies than it has room for \(taxi\): one has count 22 and room for 1/);
  assert.strictEqual(r.bad, 1);
  const tower = (m, v) => mesh({ name: 'tower', material: { vertexColors: true, color: { r: m, g: m, b: m } }, geometry: { ...geo(), attributes: { ...geo().attributes, color: { count: 3, itemSize: 3, array: Array(9).fill(v) } } } });
  const of = (m, v) => S.report(S.inspect(page([{ isLight: true }, tower(m, v), tower(m, v), tower(m, v)]))).text;
  assert.match(of(0.1, 0.1), /3 meshes are nearly black because a dark color counts twice \(tower/);
  for (const [m, v] of [[1, 0.1], [0.1, 1], [0.6, 0.6], [1, 0.01]]) assert.ok(!/counts twice/.test(of(m, v)), `${m} ${v}`);
});

test('moving things that never got room', () => {
  const r = S.report(S.inspect(page([{ isLight: true }, ...Array.from({ length: 4 }, () => inst(0, 1)), inst(0, 50)])));
  assert.match(r.text, /5 InstancedMesh have count 0[^]*4 of them have room for one copy only[^]*cars, people/);
  assert.ok(!/room for one copy/.test(S.report(S.inspect(page([{ isLight: true }, inst(0, 50), inst(0, 1)]))).text));
});
