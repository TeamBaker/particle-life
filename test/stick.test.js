'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CONFIG, Sim, defaultState, sanitizeState } = require('../public/life.js');

// one group, particles at pts with velocities; no forces/friction so only Stick can change speed
function world(pts, stick, stickRadius = 25) {
  const st = defaultState();
  st.groups = [{ name: 'A', color: '#f00', count: 0, preset: -1, defColor: '#f00' }];
  st.matrix = [[0]]; st.wheatMatrix = [[0, 0, 0]];
  Object.assign(st.world, { friction: 0, strength: 0, noMaxSpeed: true, stick, stickRadius });
  const sim = new Sim(CONFIG, () => 0.5);
  for (const [x, y, vx = 0, vy = 0] of pts) { const i = sim.n++; sim.x[i] = x; sim.y[i] = y; sim.vx[i] = vx; sim.vy[i] = vy; sim.type[i] = 0; }
  return { st, sim };
}

test('stick: lone particle is not damped by its own field', () => {
  const { st, sim } = world([[500, 500, 80, -30]], 20);
  for (let k = 0; k < 10; k++) sim.step(0.016, st);
  assert.equal(sim.vx[0], 80); assert.equal(sim.vy[0], -30);
});

test('stick 0 leaves velocities bit-identical, even with neighbours', () => {
  const { st, sim } = world([[500, 500, 80, 10], [505, 500, 0, 0]], 0);
  sim.step(0.016, st);
  assert.equal(sim.vx[0], 80); assert.equal(sim.vy[0], 10); assert.equal(sim.vx[1], 0);
});

test('stick: neighbour inside radius loses speed, mutual, never reverses; outside radius untouched', () => {
  const { st, sim } = world([[500, 500, 80, 0], [510, 500, -60, 0], [700, 500, 50, 0]], 10);
  sim.step(0.016, st);
  assert.ok(sim.vx[0] > 0 && sim.vx[0] < 80, 'p0 slowed, same sign: ' + sim.vx[0]);
  assert.ok(sim.vx[1] < 0 && sim.vx[1] > -60, 'p1 slowed (mutual): ' + sim.vx[1]);
  assert.equal(sim.vx[2], 50, 'far particle untouched');
  // exactly at / beyond the radius: no effect
  const b = world([[500, 500, 80, 0], [525, 500, 0, 0]], 10, 25); b.sim.step(0.016, b.st);
  assert.equal(b.sim.vx[0], 80);
});

test('stick: falloff is monotonic - closer = more damping; huge stick*dt stays >= 0', () => {
  let prev = Infinity;
  for (const d of [24, 20, 15, 10, 5, 2]) { // closer -> lower speed after the step
    const { st, sim } = world([[500, 500, 100, 0], [500 + d, 500, 0, 0]], 5);
    sim.step(0.016, st);
    assert.ok(sim.vx[0] < prev, `d=${d}: ${sim.vx[0]} !< ${prev}`); prev = sim.vx[0];
  }
  const { st, sim } = world([[500, 500, 100, 0], [501, 500, 0, 0]], 50);
  sim.step(0.1, st);
  assert.ok(sim.vx[0] >= 0 && sim.vx[0] < 100);
});

test('stick: instance mode - a particle is damped by ANY creature inside the radius, not just its own (cross-instance)', () => {
  const st = defaultState();
  st.groups = [{ name: 'A', color: '#f00', count: 0, preset: -1, defColor: '#f00' }];
  st.matrix = [[0]]; st.wheatMatrix = [[0, 0, 0]];
  Object.assign(st.world, { friction: 0, strength: 0, noMaxSpeed: true, stick: 10, stickRadius: 25 });
  const sim = new Sim(CONFIG, () => 0.5);
  sim.enableInstances();
  sim.setInstances([
    { groups: [{ name: 'A', color: '#f00' }], matrix: [[0]], wheat: null },
    { groups: [{ name: 'B', color: '#00f' }], matrix: [[0]], wheat: null },
  ]);
  const add = (x, y, vx, vy, inst) => {
    const i = sim.n++; sim.x[i] = x; sim.y[i] = y; sim.vx[i] = vx; sim.vy[i] = vy;
    sim.type[i] = 0; sim.inst[i] = inst;
  };
  add(500, 500, 80, 0, 0);   // moving, creature A
  add(505, 500, 0, 0, 1);    // stationary, creature B, inside the radius
  add(900, 500, 50, 0, 0);   // control: far from everyone
  sim.step(0.016, st);
  assert.ok(sim.vx[0] > 0 && sim.vx[0] < 80, 'cross-instance damping applied: ' + sim.vx[0]);
  assert.equal(sim.vx[1], 0, 'stationary neighbour stays at 0 (no energy gain)');
  assert.equal(sim.vx[2], 50, 'particle outside any radius untouched');
});

test('sanitizeState: stick / stickRadius round-trip, clamp, garbage -> defaults', () => {
  const d = defaultState();
  assert.equal(d.world.stick, 0.5); assert.equal(d.world.stickRadius, 1);
  const ok = defaultState(); ok.world.stick = 3.5; ok.world.stickRadius = 60;
  const back = sanitizeState(JSON.parse(JSON.stringify(ok)));
  assert.equal(back.world.stick, 3.5); assert.equal(back.world.stickRadius, 60);
  const big = defaultState(); big.world.stick = 1e9; big.world.stickRadius = -4;
  const c = sanitizeState(JSON.parse(JSON.stringify(big)));
  assert.equal(c.world.stick, 50); assert.equal(c.world.stickRadius, 1);
  for (const g of ['abc', null, '', true, NaN, undefined]) {
    const bad = JSON.parse(JSON.stringify(defaultState())); bad.world.stick = g; bad.world.stickRadius = g;
    const e = sanitizeState(bad);
    assert.equal(e.world.stick, 0.5, 'garbage ' + g); assert.equal(e.world.stickRadius, 1);
  }
  const old = JSON.parse(JSON.stringify(defaultState())); delete old.world.stick; delete old.world.stickRadius;
  assert.equal(sanitizeState(old).world.stick, 0.5);
});
