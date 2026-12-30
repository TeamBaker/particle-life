'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG, Sim, defaultState, sanitizeState, addCreature, makeInstance, addWheat, growWheat, wheatStage, addGroup, removeGroup, loadCreatureIntoLab } = L;

function lab1(pts) { // one-group lab state + sim
  const st = defaultState();
  st.groups = [{ name: 'A', color: '#ff0000', count: 0, preset: -1, defColor: '#ff0000' }];
  st.matrix = [[0]]; st.wheatMatrix = [[0, 0, 0]];
  const sim = new Sim(CONFIG, () => 0.5);
  for (const [x, y] of pts) { const i = sim.n++; sim.x[i] = x; sim.y[i] = y; sim.vx[i] = 0; sim.vy[i] = 0; sim.type[i] = 0; }
  return { st, sim };
}
// main world with one single-particle creature at (px,py) carrying wheat grid `w`; returns {st, m}
function mainOne(px, py, w) {
  const { st, sim } = lab1([[px, py]]);
  st.wheatMatrix = [w];
  const c = addCreature(st, sim, 'P');
  makeInstance(st, c, px, py);
  const m = new Sim(CONFIG, () => 0.5);
  m.enableInstances(); m.setInstances(st.main.instances); m.placeInstance(0, st.main.instances[0]);
  st.world = Object.assign({}, st.world, { friction: 0, strength: 150, noMaxSpeed: true });
  return { st, m };
}

test('growth: seed -> half -> full advances only with a non-zero grow speed', () => {
  const st = defaultState();
  addWheat(st, 100, 100, 0);
  assert.equal(wheatStage(st.wheat[0]), 0);
  st.world.wheatGrow = 0;
  for (let i = 0; i < 5000; i++) growWheat(st, 1 / 30);
  assert.equal(st.wheat[0].p, 0, 'speed 0 freezes growth');
  st.world.wheatGrow = 1;
  let t = 0, half = -1, full = -1;
  while (t < 40 && full < 0) { growWheat(st, 1 / 30); t += 1 / 30; if (half < 0 && wheatStage(st.wheat[0]) === 1) half = t; if (wheatStage(st.wheat[0]) === 2) full = t; }
  assert.ok(Math.abs(half - CONFIG.WHEAT_STAGE_SECONDS) < 0.1, 'half grown after one stage time: ' + half);
  assert.ok(Math.abs(full - 2 * CONFIG.WHEAT_STAGE_SECONDS) < 0.1, 'fully grown after two: ' + full);
  growWheat(st, 1 / 30); assert.equal(st.wheat[0].p, 2, 'stays fully grown');
  // speed scales the rate: 10x -> 10x faster
  const s2 = defaultState(); addWheat(s2, 1, 1); s2.world.wheatGrow = 10;
  for (let i = 0; i < 30; i++) growWheat(s2, 1 / 30); // 1 s of sim time
  assert.ok(Math.abs(s2.wheat[0].p - 1) < 1e-9, 'p=' + s2.wheat[0].p);
});

test('wheat force: positive cell attracts only to that stage; negative repels; zero ignores', () => {
  const dvx = (w, stage) => {
    const { st, m } = mainOne(500, 500, w);
    addWheat(st, 600, 500, stage); // stem 100 to the right (inside range 150)
    m.step(1 / 60, st);
    return m.vx[0];
  };
  assert.ok(dvx([0, 0, 0.8], 2) > 0, 'full-stem cell attracts toward a full stem');
  assert.equal(dvx([0, 0, 0.8], 1), 0, 'ignores a half grown stem when its half cell is 0');
  assert.equal(dvx([0, 0, 0.8], 0), 0, 'ignores a seed');
  assert.ok(dvx([0, 0.5, 0], 1) > 0, 'half cell attracts to half stems');
  assert.ok(dvx([-0.8, 0, 0], 0) < 0, 'negative seed cell repels from a seed');
  assert.ok(dvx([0, 0, 1], 2) > dvx([0, 0, 0.4], 2), 'stronger cell pulls harder');
});

test('wheat force: exact magnitude, range cutoff, wrap, and per-instance grids', () => {
  const { st, m } = mainOne(500, 500, [0, 0, 1]);
  addWheat(st, 575, 500, 2); // d=75 -> fall 0.5 -> dv = 1*0.5*150*dt
  m.step(1 / 60, st);
  assert.ok(Math.abs(m.vx[0] - 0.5 * 150 / 60) < 1e-4, 'vx=' + m.vx[0]);
  const far = mainOne(500, 500, [0, 0, 1]); addWheat(far.st, 500 + CONFIG.WHEAT_RANGE + 1, 500, 2);
  far.m.step(1 / 60, far.st); assert.equal(far.m.vx[0], 0, 'beyond range: nothing');
  const wrap = mainOne(10, 500, [0, 0, 1]); addWheat(wrap.st, CONFIG.WORLD_W - 40, 500, 2); // 50 away through the edge, to the left
  wrap.m.step(1 / 60, wrap.st); assert.ok(wrap.m.vx[0] < 0, 'attracted across the torus edge');
  // two instances, one with a grid and one without: only the first moves toward the stem
  const { st: s2, sim } = lab1([[500, 500]]); s2.wheatMatrix = [[0, 0, 1]];
  const c1 = addCreature(s2, sim, 'a'); s2.wheatMatrix = [[0, 0, 0]]; const c2 = addCreature(s2, sim, 'b');
  makeInstance(s2, c1, 500, 300); makeInstance(s2, c2, 500, 700);
  const m2 = new Sim(CONFIG, () => 0.5); m2.enableInstances(); m2.setInstances(s2.main.instances);
  s2.main.instances.forEach((it, k) => m2.placeInstance(k, it));
  s2.world = Object.assign({}, s2.world, { friction: 0, strength: 150, noMaxSpeed: true });
  addWheat(s2, 600, 300, 2); addWheat(s2, 600, 700, 2);
  m2.step(1 / 60, s2);
  const byInst = [0, 0]; for (let i = 0; i < m2.n; i++) byInst[m2.inst[i]] = m2.vx[i];
  assert.ok(byInst[0] > 0 && byInst[1] === 0, JSON.stringify(byInst));
});

test('Attraction radius: while > 0 it overrides the wheat field range (widen + narrow); 0 = WHEAT_RANGE again', () => {
  const dvx = (gA, d) => { // one step from rest, stem d to the right, full-stem cell 1
    const { st, m } = mainOne(500, 500, [0, 0, 1]);
    addWheat(st, 500 + d, 500, 2);
    if (gA !== undefined) st.world.attractionRadius = gA;
    m.step(1 / 60, st);
    return m.vx[0];
  };
  // widen: d = 200 is beyond WHEAT_RANGE 150 (no force), but inside an overridden 300
  assert.equal(dvx(undefined, 200), 0, 'beyond WHEAT_RANGE with the override off');
  assert.ok(Math.abs(dvx(300, 200) - (1 - 200 / 300) * 150 / 60) < 1e-6, 'widened reach pulls, vx=' + dvx(300, 200));
  // narrow: d = 75 inside both; the factor reads the override (1 - 75/100), not 1 - 75/150
  assert.ok(Math.abs(dvx(100, 75) - (1 - 75 / 100) * 150 / 60) < 1e-6, 'narrowed reach, vx=' + dvx(100, 75));
  // exact cutoff at the overridden range: d = gA exactly -> nothing
  assert.equal(dvx(200, 200), 0, 'exactly at the overridden range: nothing');
  // live restore in ONE sim: widen pulls, then 0 stops the force (delta back to the WHEAT_RANGE behaviour = 0 here)
  const { st, m } = mainOne(500, 500, [0, 0, 1]);
  addWheat(st, 700, 500, 2);
  st.world.attractionRadius = 300; m.step(1 / 60, st);
  const pulled = m.vx[0];
  assert.ok(pulled > 0, 'pulled while overridden');
  st.world.attractionRadius = 0; m.step(1 / 60, st);
  assert.equal(m.vx[0], pulled, 'override back to 0: d=200 is beyond WHEAT_RANGE so nothing more');
});

test('wheat grid is per creature: follows snapshot, instance, lab load, group add/remove, and save/load', () => {
  const { st, sim } = lab1([[100, 100]]);
  addGroup(st); // 2 groups; wheatMatrix grows a row
  assert.deepEqual(st.wheatMatrix, [[0, 0, 0], [0, 0, 0]]);
  st.wheatMatrix[1] = [0.25, -0.5, 1];
  sim.x[sim.n] = 200; sim.y[sim.n] = 100; sim.type[sim.n] = 1; sim.n++;
  const c = addCreature(st, sim, 'W');
  assert.deepEqual(c.wheat, [[0, 0, 0], [0.25, -0.5, 1]]);
  st.wheatMatrix[1][0] = -1; assert.equal(c.wheat[1][0], 0.25, 'snapshot is a copy');
  const inst = makeInstance(st, c, 50, 50);
  assert.deepEqual(inst.wheat, c.wheat);
  addWheat(st, 10, 20, 1); st.world.wheatGrow = 3.5;
  const back = sanitizeState(JSON.parse(JSON.stringify(st)));
  assert.deepEqual(back.creatures[0].wheat, c.wheat);
  assert.deepEqual(back.main.instances[0].wheat, c.wheat);
  assert.deepEqual(back.wheatMatrix, st.wheatMatrix);
  assert.deepEqual(back.wheat, [{ x: 10, y: 20, p: 1 }]);
  assert.equal(back.world.wheatGrow, 3.5);
  loadCreatureIntoLab(st, sim, c);
  assert.deepEqual(st.wheatMatrix, c.wheat);
  removeGroup(st, 0);
  assert.deepEqual(st.wheatMatrix, [[0.25, -0.5, 1]]);
});

test('sanitize: old saves / garbage get defaults', () => {
  const old = JSON.parse(JSON.stringify(defaultState()));
  delete old.wheat; delete old.wheatMatrix; delete old.world.wheatGrow;
  const s = sanitizeState(old);
  assert.equal(s.world.wheatGrow, 1); assert.deepEqual(s.wheat, []);
  assert.deepEqual(s.wheatMatrix, s.groups.map(() => [0, 0, 0]));
  const bad = JSON.parse(JSON.stringify(defaultState()));
  bad.world.wheatGrow = 1e9; bad.wheat = [null, { x: 'a', y: 5, p: 9 }, { x: 5, y: 5, p: -3 }]; bad.wheatMatrix = [[9, 'x', null]];
  const b = sanitizeState(bad);
  assert.equal(b.world.wheatGrow, 100);
  assert.deepEqual(b.wheat, [{ x: 800, y: 5, p: 2 }, { x: 5, y: 5, p: 0 }]);
  assert.deepEqual(b.wheatMatrix[0], [1, 0, 0]);
});
