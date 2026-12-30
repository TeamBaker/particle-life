'use strict';
// Dying wheat (v1.0.24): a broken stem becomes a dying body that falls for WHEAT_FALL_TIME of real
// frame time, then quickly shrinks out over WHEAT_SHRINK_TIME and is removed. Corpses are app-side:
// not wheat (no field, cannot be re-broken), never saved. These tests cover the pure lifecycle
// helpers plus the sim-side break records the app spawns corpses from.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG, Sim, defaultState, addCreature, makeInstance, addWheat, wheatStage, spawnWheatCorpse, stepWheatCorpses, wheatCorpseScale } = L;

function rng(seed) { // deterministic so failures reproduce (same generator as the other suites)
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t >>> 0) / 4294967296);
  };
}
// Main world (instance mode) with ONE single-particle creature at (px, py). friction 0, matrix 0,
// wheat grid 0, density/stick off: a velocity set on the particle survives a step exactly (except
// wheat pulls), so break thresholds stay exact. Seeded sim rng so respawn spots are reproducible.
function mainOne(px, py, { strength = 0, w = [0, 0, 0], seed = 7 } = {}) {
  const st = defaultState();
  st.groups = [{ name: 'A', color: '#ff0000', count: 0, preset: -1, defColor: '#ff0000' }];
  st.matrix = [[0]]; st.wheatMatrix = [w];
  Object.assign(st.world, { friction: 0, strength, noMaxSpeed: true, densityStrength: 0, stick: 0 });
  const lab = new Sim(CONFIG, () => 0.5);
  const i = lab.n++; lab.x[i] = px; lab.y[i] = py; lab.vx[i] = 0; lab.vy[i] = 0; lab.type[i] = 0;
  const c = addCreature(st, lab, 'P');
  makeInstance(st, c, px, py);
  const m = new Sim(CONFIG, rng(seed));
  m.enableInstances(); m.setInstances(st.main.instances); m.placeInstance(0, st.main.instances[0]);
  return { st, m };
}

const FALL = CONFIG.WHEAT_FALL_TIME, SHRINK = CONFIG.WHEAT_SHRINK_TIME;

test('constants: fall 3 s, quick ~0.4 s shrink, weighty gravity in a 1600x1000 world', () => {
  assert.equal(FALL, 3);
  assert.ok(SHRINK > 0.3 && SHRINK <= 0.5, 'shrink should be quick (~0.4 s)');
  assert.ok(Number.isFinite(CONFIG.WHEAT_FALL_GRAVITY) && CONFIG.WHEAT_FALL_GRAVITY >= 250 && CONFIG.WHEAT_FALL_GRAVITY <= 500,
    'gravity must read as a real, weighty fall (250..500 px/s^2)');
});

test('fall: starts at rest, accelerates straight down, ~1/2 g t^2 of distance over the fall', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 400, 2); // stage ignored by physics
  assert.equal(list[0].vy, 0, 'starts at rest');
  assert.equal(list[0].t, 0, 'fresh timer');
  const dt = 1 / 60, steps = Math.round(FALL / dt), H = CONFIG.WORLD_H;
  let dropped = 0, dFirst = 0, dLast = 0;
  for (let k = 1; k <= steps; k++) {
    const before = list[0].y;
    stepWheatCorpses(list, dt);
    let d = list[0].y - before;
    if (d < -H / 2) d += H; // torus wrap: jumped from the bottom edge to the top
    assert.ok(d > 0, 'falls downward only (wrap-aware)');
    assert.equal(list[0].x, 800, 'no horizontal drift');
    dropped += d;
    if (k <= steps / 2) dFirst += d; else dLast += d;
  }
  const g = CONFIG.WHEAT_FALL_GRAVITY;
  assert.ok(Math.abs(list[0].vy - g * FALL) / (g * FALL) < 0.02, 'vy ~ g*t after 3 s');
  const want = 0.5 * g * FALL * FALL;
  assert.ok(Math.abs(dropped - want) / want < 0.06, 'distance ~ 1/2 g t^2 over the fall');
  assert.ok(dLast > dFirst * 2, 'accelerating: later half drops clearly farther than the first');
});

test('fall wraps on the torus: a long fall passes the bottom edge and re-enters at the top', () => {
  const list = [];
  const y0 = CONFIG.WORLD_H - 5;
  spawnWheatCorpse(list, 100, y0);
  const dt = 1 / 60, steps = Math.round(FALL / dt); // ~1.7k px of drop > world height 1000
  for (let k = 0; k < steps; k++) stepWheatCorpses(list, dt);
  assert.ok(list[0].y >= 0 && list[0].y < 1000, 'y stays inside the wrapped world');
  assert.ok(list[0].y < y0, 'crossed the seam and re-entered above the spawn point, no floor');
});

test('scale curve: 1 while falling, smooth ease down, exactly 0 at the end', () => {
  const at = (t) => wheatCorpseScale({ t });
  assert.equal(at(0), 1, 'scale 1 at birth');
  assert.equal(at(FALL - 0.001), 1, 'full size for the whole fall');
  assert.equal(at(FALL), 1, 'still full size at the instant the fall ends');
  const mid = at(FALL + SHRINK / 2);
  assert.ok(Math.abs(mid - 0.5) < 1e-9, 'smoothstep midpoint: exactly half size at half shrink');
  const quarter = at(FALL + SHRINK * 0.25);
  assert.ok(Math.abs(quarter - (1 - 0.15625)) < 1e-9, 'matches the smoothstep curve (1 - q^2 (3 - 2q))');
  let prev = 1;
  for (let q = 0.05; q <= 1.0001; q += 0.05) {
    const s = at(FALL + SHRINK * q);
    assert.ok(s <= prev, 'monotone decreasing through the shrink');
    prev = s;
  }
  assert.ok(at(FALL + SHRINK - 1e-6) > 0, 'tiny but not 0 just before the deadline (no snap)');
  assert.equal(at(FALL + SHRINK), 0, 'exactly 0 at the end of the shrink');
  assert.equal(at(FALL + SHRINK + 10), 0, 'stays 0 past the deadline');
});

test('removal timing: alive at 3 s, alive a hair before 3.4 s, gone right after it', () => {
  const list = [];
  spawnWheatCorpse(list, 5, 5);
  const dt = 0.01;
  const step = (s) => { for (let k = 0; k < Math.round(s / dt); k++) stepWheatCorpses(list, dt); };
  step(FALL);
  assert.equal(list.length, 1, 'alive right at the end of the fall');
  step(SHRINK - dt - 0.001); // t ~ 3.389
  assert.equal(list.length, 1, 'still present a hair before the deadline');
  // crossing the deadline removes it within a frame (float-robust): never early, never late
  let guard = 0;
  while (list.length && guard++ < 10) stepWheatCorpses(list, dt);
  assert.equal(list.length, 0, 'removed once the timer passes fall + shrink');
  assert.ok(guard <= 2, 'removal happens within a step or two of the 3.4 s deadline, not earlier');
  stepWheatCorpses(list, 10);
  assert.equal(list.length, 0, 'stays gone, no residue');
});

test('several corpses run independently on their own timers', () => {
  const list = [];
  spawnWheatCorpse(list, 10, 20, 2);
  const dt = 0.05;
  const step = (s) => { for (let k = 0; k < Math.round(s / dt); k++) stepWheatCorpses(list, dt); };
  step(2); // A is 2 s in
  spawnWheatCorpse(list, 300, 400, 0); // B starts late at (300, 400)
  assert.equal(list.length, 2);
  step(1.5); // A 3.5 s (past its 3.4 s deadline), B 1.5 s
  assert.equal(list.length, 1, 'A finished on time, B untouched');
  assert.equal(list[0].x, 300, 'B keeps its own x');
  assert.ok(list[0].y > 400, 'B kept falling from its own spawn spot');
  step(1.8); // B 3.8 s in... wait: 2 + 1.8 + ... A already gone; B is 3.3 s
  assert.equal(list.length, 1, 'B still finishing its own timer');
  step(0.2); // B 3.5 s
  assert.equal(list.length, 0, 'B finishes on its own schedule');
});

test('bad dt burns no time: NaN/0/negative frames cannot strand or skip a corpse', () => {
  const list = [];
  spawnWheatCorpse(list, 0, 0);
  for (const bad of [NaN, 0, -1 / 60, undefined]) stepWheatCorpses(list, bad);
  assert.equal(list.length, 1, 'corpse still there');
  assert.equal(list[0].t, 0, 'no time burned by invalid dt');
  assert.equal(list[0].y, 0, 'position untouched');
  stepWheatCorpses(list, 0.016);
  assert.ok(list[0].t > 0, 'a real frame dt advances it again');
});

test('the sim reports every break at the break instant; the corpse data matches the removed stem', () => {
  const { st, m } = mainOne(600, 500 - 30, {});
  addWheat(st, 600, 500, 2);
  st.objectStats[2].breakSpeed = 100; st.objectStats[2].collisionRadius = 60;
  m.vx[0] = 150;
  m.step(1 / 60, st);
  assert.equal(st.wheatBroken, 1, 'counter ticks in the same step');
  assert.equal(st.wheat.length, 2, 'two seeds spawn in the same step');
  assert.deepEqual(m.broken, [{ x: 600, y: 500, stage: 2 }], 'one break record with the stem position/stage');
  assert.ok(st.wheat.every((w) => wheatStage(w) === 0), 'survivors are the new seeds only');
});

test('a broken seed also reports (stage 0), with no counter and no respawn', () => {
  const { st, m } = mainOne(600, 500 - 30, {});
  addWheat(st, 600, 500, 0);
  st.objectStats[0].breakSpeed = 50; st.objectStats[0].collisionRadius = 60;
  m.vx[0] = 100;
  m.step(1 / 60, st);
  assert.equal(st.wheatBroken, 0, 'seed break: no counter');
  assert.equal(st.wheat.length, 0, 'the stem is gone');
  assert.deepEqual(m.broken, [{ x: 600, y: 500, stage: 0 }], 'seed corpse record, stage 0');
});

test('corpses are not wheat: re-breaking at the corpse spot does nothing', () => {
  const { st, m } = mainOne(600, 500 - 30, {});
  addWheat(st, 600, 500, 2);
  st.objectStats[2].breakSpeed = 100; st.objectStats[2].collisionRadius = 60;
  m.vx[0] = 150;
  m.step(1 / 60, st);
  const corpses = [];
  for (const b of m.broken) spawnWheatCorpse(corpses, b.x, b.y);
  m.broken.length = 0;
  assert.equal(corpses.length, 1, 'app-side corpse spawned from the break record');
  assert.ok(!st.wheat.some((w) => w.x === corpses[0].x && w.y === corpses[0].y), 'no wheat at the corpse spot');
  // particle keeps flying at break speed: nothing left to break, counter must not tick again
  for (let k = 0; k < 30; k++) m.step(1 / 60, st);
  assert.equal(st.wheatBroken, 1, 'counter does not tick again');
  assert.deepEqual(m.broken, [], 'no new break records: corpses cannot be re-broken');
  assert.equal(st.wheat.length, 2, 'the two seeds are untouched');
  assert.ok(!('corpses' in st), 'the corpse list never leaks into the persisted state object');
});

test('corpses never persist: sanitizeState drops corpse-like fields and saves stay clean', () => {
  const raw = defaultState();
  raw.corpses = [{ x: 1, y: 2, t: 2 }];
  const s = L.sanitizeState(raw);
  assert.ok(!('corpses' in s), 'sanitizeState never carries a corpse list');
  assert.ok(!JSON.stringify(s).includes('"broken"'), 'no transient break records in a serialized save');
});
