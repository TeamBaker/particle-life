'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG, Sim, defaultState, sanitizeState, addCreature, replaceCreature, removeCreature, makeInstance } = L;

// Lab state with 2 groups: A pulls A strongly (self attract), cross 0.
function labWith(points) {
  const st = defaultState();
  st.groups = [{ name: 'A', color: '#ff0000', count: 0, preset: -1, defColor: '#ff0000' }, { name: 'B', color: '#00ff00', count: 0, preset: -1, defColor: '#00ff00' }];
  st.matrix = [[0.8, 0], [0, 0.8]];
  st.materials = []; st.objects = [];
  const sim = new Sim(CONFIG, () => 0.5);
  for (const [x, y, t] of points) { const i = sim.n++; sim.x[i] = x; sim.y[i] = y; sim.vx[i] = 0; sim.vy[i] = 0; sim.type[i] = t; }
  return { st, sim };
}
function mainSim(st) {
  const m = new Sim(CONFIG, () => 0.5);
  m.enableInstances();
  const insts = st.main.instances;
  m.setInstances(insts);
  insts.forEach((it, k) => m.placeInstance(k, it));
  return m;
}
const world = (st) => Object.assign({}, st.world, { friction: 0, strength: 150 });

test('creature save: snapshot matches lab, offsets relative + min-image, copy not move', () => {
  const { st, sim } = labWith([[100, 100, 0], [130, 110, 1], [1595, 95, 0]]);
  const c = addCreature(st, sim, 'Blob');
  assert.equal(sim.n, 3); // non-destructive
  assert.equal(c.name, 'Blob');
  assert.deepEqual(c.groups, [{ name: 'A', color: '#ff0000' }, { name: 'B', color: '#00ff00' }]);
  assert.deepEqual(c.matrix, st.matrix);
  st.matrix[0][0] = -1; st.groups[0].name = 'Z'; // later lab edits must not leak in
  assert.equal(c.matrix[0][0], 0.8); assert.equal(c.groups[0].name, 'A');
  assert.deepEqual(c.cells.map((k) => [k.dx, k.dy, k.t]), [[0, 0, 0], [30, 10, 1], [-105, -5, 0]]);
  assert.equal(st.creatures.length, 1);
});

test('creature save blocked with 0 particles', () => {
  const { st, sim } = labWith([]);
  assert.equal(addCreature(st, sim, 'x'), null);
  assert.equal(st.creatures.length, 0);
});

test('placement: particles at (x+dx, y+dy); instance drag moves all rigidly', () => {
  const { st, sim } = labWith([[100, 100, 0], [130, 110, 1]]);
  const c = addCreature(st, sim);
  const inst = makeInstance(st, c, 500, 400);
  const m = mainSim(st);
  assert.equal(m.n, 2);
  assert.deepEqual([m.x[0], m.y[0], m.x[1], m.y[1]], [500, 400, 530, 410]);
  m.moveInstance(0, 40, -25);
  assert.deepEqual([m.x[0], m.y[0], m.x[1], m.y[1]], [540, 375, 570, 385]);
  assert.equal(m.pickInstance(541, 376, 15), 0);
  assert.equal(m.pickInstance(900, 900, 15), -1);
  assert.equal(inst.id, 1);
});

test('cross-instance: same creature twice has zero matrix force; same-instance still attracts', () => {
  // Two A particles 40 apart (lobe zone, r=70 core=21): same instance attract; across instances nothing.
  const { st, sim } = labWith([[100, 100, 0], [140, 100, 0]]);
  const c = addCreature(st, sim);
  makeInstance(st, c, 300, 300);
  makeInstance(st, c, 340, 300); // second copy overlapping range of the first copy's partner
  const m = mainSim(st);
  // particles: 0,1 = inst0 at x 300,340 ; 2,3 = inst1 at x 340,380
  const w = { world: world(st) };
  // Probe: with friction 0, strength s, dt: dv = F*strength*dt. Compare to a lone instance.
  const lone = labWith([[100, 100, 0], [140, 100, 0]]);
  const c2 = addCreature(lone.st, lone.sim);
  makeInstance(lone.st, c2, 300, 300);
  const ml = mainSim(lone.st);
  m.step(1 / 60, w); ml.step(1 / 60, w);
  // inst0 particle 0 (x=300): neighbours across instances at 340 (inst1 p2, d=40) and 380: must feel ONLY its own partner,
  // identical to the lone instance. Particle 1 (x=340) overlaps exactly with inst1 p2 (x=340): core repel only, along +/-x.
  assert.ok(ml.vx[0] > 0, 'same-instance attraction toward partner');
  assert.ok(Math.abs(m.vx[0] - ml.vx[0]) < 1e-6 && Math.abs(m.vy[0] - ml.vy[0]) < 1e-6, 'p0 unaffected by other instance');
});

test('cross-instance probe outside core is exactly zero', () => {
  // Single-particle creatures, two instances 40 apart (beyond core 21, inside radius 70): no force at all.
  const { st, sim } = labWith([[100, 100, 0]]);
  const c = addCreature(st, sim);
  makeInstance(st, c, 300, 300); makeInstance(st, c, 340, 300);
  const m = mainSim(st);
  m.step(1 / 60, { world: world(st) });
  assert.equal(m.vx[0], 0); assert.equal(m.vx[1], 0);
  // Control: the same two as ONE creature attract.
  const two = labWith([[100, 100, 0], [140, 100, 0]]);
  const c2 = addCreature(two.st, two.sim);
  makeInstance(two.st, c2, 300, 300);
  const m2 = mainSim(two.st);
  m2.step(1 / 60, { world: world(two.st) });
  assert.ok(m2.vx[0] > 0 && m2.vx[1] < 0);
});

test('repel core across instances still pushes a close pair apart', () => {
  const { st, sim } = labWith([[100, 100, 0]]);
  const c = addCreature(st, sim);
  makeInstance(st, c, 300, 300); makeInstance(st, c, 310, 300); // 10 < core 21
  const m = mainSim(st);
  m.step(1 / 60, { world: world(st) });
  assert.ok(m.vx[0] < 0 && m.vx[1] > 0);
  assert.ok(Math.abs(m.vx[0] + m.vx[1]) < 1e-9); // equal and opposite
});

test('instances use their OWN matrix copy (library edits/deletes do not matter)', () => {
  const { st, sim } = labWith([[100, 100, 0], [140, 100, 0]]);
  const c = addCreature(st, sim);
  makeInstance(st, c, 300, 300);
  c.matrix[0][0] = -1; // tamper with library copy
  assert.equal(st.main.instances[0].matrix[0][0], 0.8);
});

test('library delete leaves placed instances intact', () => {
  const { st, sim } = labWith([[100, 100, 0], [130, 100, 1]]);
  const c = addCreature(st, sim, 'Gone');
  makeInstance(st, c, 300, 300);
  assert.ok(removeCreature(st, c.id));
  assert.equal(st.creatures.length, 0);
  assert.equal(st.main.instances.length, 1);
  const m = mainSim(st);
  assert.equal(m.n, 2);
  const back = sanitizeState(JSON.parse(JSON.stringify(st)));
  assert.equal(back.main.instances.length, 1);
  assert.equal(back.main.instances[0].cells.length, 2);
});

test('removing an instance reindexes the rest', () => {
  const { st, sim } = labWith([[100, 100, 0]]);
  const c = addCreature(st, sim);
  makeInstance(st, c, 100, 100); makeInstance(st, c, 300, 300); makeInstance(st, c, 600, 600);
  const m = mainSim(st);
  m.removeInstanceAt(0); st.main.instances.splice(0, 1); m.setInstances(st.main.instances);
  assert.equal(m.n, 2);
  const xs = [m.x[0], m.x[1]].sort((a, b) => a - b);
  assert.deepEqual(xs, [300, 600]);
  assert.equal(m.pickInstance(600, 600, 5), 1);
  assert.equal(m.pickInstance(300, 300, 5), 0);
});

test('persistence round trip incl. creatures / instances / mode; ids never collide', () => {
  const { st, sim } = labWith([[100, 100, 0], [130, 100, 1]]);
  const c = addCreature(st, sim, 'Pal');
  makeInstance(st, c, 300, 300); makeInstance(st, c, 700, 200);
  st.mode = 'main';
  const back = sanitizeState(JSON.parse(JSON.stringify(st)));
  assert.equal(back.mode, 'main');
  assert.deepEqual(back.creatures, st.creatures);
  assert.deepEqual(back.main.instances, st.main.instances);
  const next = makeInstance(back, back.creatures[0], 1, 1);
  assert.ok(!st.main.instances.some((i) => i.id === next.id));
  const c2 = addCreature(back, sim, 'Two');
  assert.notEqual(c2.id, c.id);
});

test('old save migration: fields absent -> lab, empty library and instances', () => {
  const old = JSON.parse(JSON.stringify(defaultState()));
  delete old.mode; delete old.creatures; delete old.main; delete old.mainNextId; delete old.creatureNextId;
  const s = sanitizeState(old);
  assert.equal(s.mode, 'lab');
  assert.deepEqual(s.creatures, []);
  assert.deepEqual(s.main.instances, []);
  assert.ok(s.mainNextId >= 1);
});

test('sanitize drops garbage creatures/instances', () => {
  const raw = JSON.parse(JSON.stringify(defaultState()));
  raw.mode = 'weird';
  raw.creatures = [null, { id: 1, groups: [], matrix: [], cells: [] }, { id: 2, groups: [{ name: 'a', color: 'zz' }], matrix: [[5]], cells: [{ dx: 1, dy: 2, t: 0 }, { dx: 'x', dy: 0, t: 0 }, { dx: 0, dy: 0, t: 3 }] }];
  raw.main = { instances: [{ id: 9, cid: 2, x: -5, y: 99999, groups: [{ name: 'a', color: '#abcdef' }], matrix: [[0]], cells: [{ dx: 0, dy: 0, t: 0 }] }, { id: 9, groups: [{}], matrix: [[0]], cells: [{ dx: 0, dy: 0, t: 0 }] }] };
  const s = sanitizeState(raw);
  assert.equal(s.mode, 'lab');
  assert.equal(s.creatures.length, 1);
  assert.deepEqual(s.creatures[0].cells, [{ dx: 1, dy: 2, t: 0 }]);
  assert.equal(s.creatures[0].matrix[0][0], 1);
  assert.equal(s.main.instances.length, 1); // duplicate id dropped
  assert.equal(s.main.instances[0].x, 0); assert.equal(s.main.instances[0].y, CONFIG.WORLD_H);
  assert.ok(s.mainNextId > 9);
});

test('loadCreatureIntoLab: shape relative to anchor, counts = histogram, matrix swapped', () => {
  const { st, sim } = labWith([[100, 100, 0], [110, 100, 1], [100, 130, 1]]);
  st.matrix = [[0.5, -0.25], [0.1, 0.9]];
  const c = L.addCreature(st, sim, 'Testy');
  const world = Object.assign({}, st.world);
  st.matrix = [[0, 0], [0, 0]]; st.groups[0].count = 99; sim.n = 0;
  const n = L.loadCreatureIntoLab(st, sim, c);
  assert.equal(n, 3);
  assert.deepEqual(st.groups.map((g) => g.count), [1, 2]);
  assert.deepEqual(st.matrix, c.matrix);
  assert.deepEqual(st.world, world);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(sim.x[i] - sim.x[0] - c.cells[i].dx) < 1e-3 && Math.abs(sim.y[i] - sim.y[0] - c.cells[i].dy) < 1e-3);
    assert.equal(sim.type[i], c.cells[i].t);
  }
  assert.equal(c.cells.length, 3); // library entry untouched
});

test('replaceCreature: in place, same id/name/position, content = current lab, length unchanged', () => {
  const { st, sim } = labWith([[100, 100, 0], [130, 110, 1]]);
  addCreature(st, sim, 'First');
  const mid = addCreature(st, sim, 'Testy');
  addCreature(st, sim, 'Last');
  const ids = st.creatures.map((c) => c.id);
  sim.n = 3; sim.x[2] = 160; sim.y[2] = 100; sim.vx[2] = 0; sim.vy[2] = 0; sim.type[2] = 1;
  st.matrix[0][1] = 0.5;
  const r = replaceCreature(st, sim, mid.id);
  assert.equal(st.creatures.length, 3);
  assert.deepEqual(st.creatures.map((c) => c.id), ids);
  assert.equal(st.creatures[1], r);
  assert.equal(r.name, 'Testy'); assert.equal(r.id, mid.id);
  assert.equal(r.cells.length, 3);
  assert.equal(r.matrix[0][1], 0.5);
  assert.equal(replaceCreature(st, sim, 9999), null);
  assert.equal(st.creatures.length, 3);
});

test('lab tap zone: only the left strip of a card hits', () => {
  const { inLabTapZone } = L;
  assert.equal(inLabTapZone(5, 200), true);
  assert.equal(inLabTapZone(60, 200), true);   // 30% = 60 inclusive
  assert.equal(inLabTapZone(61, 200), false);
  assert.equal(inLabTapZone(100, 200), false); // middle
  assert.equal(inLabTapZone(190, 200), false); // right
  assert.equal(inLabTapZone(-1, 200), false);
  assert.equal(inLabTapZone(0, 0), false);
});

test('confirm-then-load: nothing changes until loadCreatureIntoLab runs', () => {
  const { st, sim } = labWith([[100, 100, 0], [130, 110, 1]]);
  const c = addCreature(st, sim, 'Blob');
  const lab2 = labWith([[500, 500, 1]]);
  lab2.st.creatures = st.creatures;
  assert.equal(lab2.sim.n, 1); // "tap" outside the zone / Cancel = no call -> lab untouched
  L.loadCreatureIntoLab(lab2.st, lab2.sim, c); // Replace
  assert.equal(lab2.sim.n, 2);
});
