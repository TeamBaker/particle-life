'use strict';
// Dying wheat (v1.0.26; still fall-tip-fade, now drawn back on the tilted Main view since v1.0.28): a
// broken stem becomes a dying body that falls straight down under gravity
// for WHEAT_CORPSE_TIME of real frame time, toppling slightly in one fixed per-corpse direction
// (accelerating ease-in) while its sprite fades smoothly to exactly 0 by the deadline - no ground,
// no bounce, no roll, no walls, no wrap, no particle shoving (corpses are visuals only).
// These tests cover the pure lifecycle/pose helpers, the sim-side break records the app spawns
// corpses from, and the removal of the v1.0.25 corpse ball.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG, Sim, defaultState, sanitizeState, addCreature, makeInstance, addWheat, wheatStage, spawnWheatCorpse, stepWheatCorpses, corpsePose } = L;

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

const T = CONFIG.WHEAT_CORPSE_TIME, HOLD = CONFIG.WHEAT_CORPSE_FADE_HOLD, TIP = CONFIG.WHEAT_CORPSE_TIP,
  G = CONFIG.WHEAT_FALL_GRAVITY, H = CONFIG.WORLD_H, W = CONFIG.WORLD_W;

test('constants: ~1.1 s life, weighty gravity, small tip bound, short full-opacity beat', () => {
  assert.equal(T, 1.1, 'the whole life is one new snappy constant (old 3 s + 0.4 s are gone)');
  assert.ok(Number.isFinite(G) && G >= 250 && G <= 500,
    'gravity must read as a real, weighty fall (250..500 px/s^2)');
  assert.equal(TIP, 0.6, 'the topple is small: a tip, not a tumble');
  assert.ok(HOLD > 0 && HOLD < T, 'a short full-opacity beat before the fade-out starts');
});

test('spawn: rest start, fixed per-corpse direction, no ball leftovers', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 400, 2);
  const c = list[0];
  assert.equal(c.vy, 0, 'starts at rest');
  assert.equal(c.t, 0, 'fresh timer');
  assert.equal(c.x, 800); assert.equal(c.y, 400); assert.equal(c.stage, 2);
  assert.ok(c.dir === 1 || c.dir === -1, 'direction is a sign');
  assert.ok(!('r' in c) && !('vx' in c) && !('angle' in c), 'no ball radius / vx / roll angle fields');
  const signs = new Set();
  for (let k = 0; k < 200; k++) { const a = []; spawnWheatCorpse(a, 0, 0, 0); signs.add(a[0].dir); }
  assert.ok(signs.has(1) && signs.has(-1), 'both directions occur (random sign per corpse)');
  const pinL = []; spawnWheatCorpse(pinL, 0, 0, 0, -1);
  const pinR = []; spawnWheatCorpse(pinR, 0, 0, 0, 1);
  assert.equal(pinL[0].dir, -1, 'explicit direction wins (test pin)');
  assert.equal(pinR[0].dir, 1);
});

test('fall: accelerates straight down, ~1/2 g t^2, no drift', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 400, 2, 1);
  const c = list[0], dt = 1 / 60;
  let dropped = 0, dFirst = 0, dLast = 0, steps = 0, vy = 0;
  while (c.t + dt < T - 1e-9) { // across the whole life (removal timing pinned separately)
    vy = c.vy;
    const before = c.y;
    stepWheatCorpses(list, dt);
    assert.ok(c.y >= before, 'falls downward only');
    assert.equal(c.x, 800, 'no horizontal drift');
    const d = c.y - before;
    dropped += d;
    if (steps < 30) dFirst += d; else dLast += d;
    steps++;
  }
  const t = steps * dt, want = 0.5 * G * t * t;
  assert.ok(Math.abs(dropped - want) / want < 0.03, `distance ~ 1/2 g t^2 (got ${dropped.toFixed(1)}, want ${want.toFixed(1)})`);
  assert.ok(Math.abs(vy - G * t) < 0.02 * G * t, 'vy ~ g*t at the end of the fall');
  assert.ok(dLast > dFirst * 2, 'accelerating: later half drops clearly farther than the first');
  assert.equal(list.length, 1, 'still alive through the whole fall');
});

test('no ground, no wrap: a corpse near the bottom edge falls freely past it (no clamp, no re-entry)', () => {
  const list = [];
  spawnWheatCorpse(list, 100, H - 5, 2, 1);
  const c = list[0], dt = 1 / 60;
  let low = false;
  for (let k = 0; k < 60; k++) { // one second of falling from just above the bottom edge
    stepWheatCorpses(list, dt);
    if (c.y > H) low = true;
  }
  assert.ok(low && c.y > H, 'fell freely past the bottom edge: no ground clamp, no bounce, no wrap');
  assert.equal(c.x, 100, 'no horizontal drift');
});

test('tip: monotone, bounded, accelerating ease-in, direction fixed per corpse', () => {
  const poseAt = (t, dir) => corpsePose({ t, dir });
  assert.equal(poseAt(0, 1).rot, 0, 'rot 0 at birth');
  assert.equal(poseAt(T, 1).rot, TIP, 'reaches the bound exactly at the deadline');
  let prev = 0;
  for (let q = 0.05; q <= 1.0001; q += 0.05) {
    const r = poseAt(T * q, 1).rot;
    assert.ok(r >= prev, 'monotone increasing');
    assert.ok(r <= TIP + 1e-12, 'bounded by WHEAT_CORPSE_TIP');
    prev = r;
  }
  assert.ok(Math.abs(poseAt(T * 0.5, 1).rot - TIP * 0.25) < 1e-12, 'quadratic ease-in: half the time -> a quarter of the tip (matches the fall)');
  assert.ok(Math.abs(poseAt(T * 0.25, 1).rot - TIP / 16) < 1e-12, 'quarter time -> 1/16 of the tip');
  assert.ok(poseAt(T * 0.5, -1).rot < 0, 'a negative dir tips the other way');
  assert.equal(Math.abs(poseAt(T * 0.5, -1).rot), poseAt(T * 0.5, 1).rot, 'symmetric in the direction');
  // live integration: the direction stays fixed while the corpse topples
  const list = [];
  spawnWheatCorpse(list, 800, 400, 2, 1);
  const dt = 1 / 60;
  let tipped = 0;
  for (let k = 0; k < 30; k++) {
    stepWheatCorpses(list, dt);
    const r = corpsePose(list[0]).rot;
    assert.ok(r > tipped, 'topple keeps going in the SAME direction');
    assert.ok(r <= TIP + 1e-12, 'never past the bound');
    assert.equal(list[0].dir, 1, 'dir never flips');
    tipped = r;
  }
  assert.ok(tipped > 0.05, 'visibly tipped: ' + tipped.toFixed(3) + ' rad');
});

test('fade: full opacity for the beat, then smooth monotone to exactly 0 at the deadline', () => {
  const at = (t) => corpsePose({ t, dir: 1 }).alpha;
  assert.equal(at(0), 1, 'full opacity at birth');
  assert.equal(at(HOLD - 1e-9), 1, 'full opacity during the beat');
  assert.ok(at(HOLD + 0.01) < 1, 'fading starts right after the hold');
  const mid = at(HOLD + (T - HOLD) / 2);
  assert.ok(Math.abs(mid - 0.5) < 1e-9, 'smoothstep midpoint: exactly half at mid-fade');
  let prev = 1;
  for (let q = 0.01; q <= 1.0001; q += 0.01) {
    const a = at(HOLD + (T - HOLD) * q);
    assert.ok(a <= prev, 'monotone decreasing through the fade');
    assert.ok(a >= 0, 'never negative');
    prev = a;
  }
  assert.ok(at(T - 1e-6) > 0, 'tiny but not 0 just before the deadline (no snap)');
  assert.equal(at(T), 0, 'exactly 0 at the deadline');
  assert.equal(at(T + 10), 0, 'stays 0 past the deadline');
});

test('removal timing: alive just before the deadline, gone within a step after', () => {
  const list = [];
  spawnWheatCorpse(list, 5, 5, 2, 1);
  const dt = 0.01;
  const step = (s) => { for (let k = 0; k < Math.round(s / dt); k++) stepWheatCorpses(list, dt); };
  step(T - dt - 0.001); // t ~ T - dt
  assert.equal(list.length, 1, 'still alive a hair before the deadline');
  assert.ok(corpsePose(list[0]).alpha > 0, 'and still visible');
  let guard = 0;
  while (list.length && guard++ < 10) stepWheatCorpses(list, dt);
  assert.equal(list.length, 0, 'removed once the timer passes WHEAT_CORPSE_TIME');
  assert.ok(guard <= 2, 'removal happens within a step or two of the deadline, not earlier');
  stepWheatCorpses(list, 10);
  assert.equal(list.length, 0, 'stays gone, no residue');
});

test('several corpses run independently on their own timers', () => {
  const list = [];
  spawnWheatCorpse(list, 10, 20, 2, 1);
  const dt = 0.05;
  const step = (s) => { for (let k = 0; k < Math.round(s / dt); k++) stepWheatCorpses(list, dt); };
  step(0.7); // A is 0.7 s in
  spawnWheatCorpse(list, 300, 400, 0, -1); // B starts late, tips the other way
  assert.equal(list.length, 2);
  step(0.5); // A 1.2 s (past the 1.1 s deadline), B 0.5 s
  assert.equal(list.length, 1, 'A finished on time, B untouched');
  assert.equal(list[0].x, 300, 'B keeps its own x');
  assert.ok(list[0].y > 400, 'B kept falling from its own spawn spot');
  step(0.45); // B 0.95 s
  assert.equal(list.length, 1, 'B still finishing its own timer');
  step(0.2); // B 1.15 s
  assert.equal(list.length, 0, 'B finishes on its own schedule');
});

test('bad dt burns no time: NaN/0/negative frames cannot strand or skip a corpse', () => {
  const list = [];
  spawnWheatCorpse(list, 0, 0, 2, 1);
  for (const bad of [NaN, 0, -1 / 60, undefined]) stepWheatCorpses(list, bad);
  assert.equal(list.length, 1, 'corpse still there');
  assert.equal(list[0].t, 0, 'no time burned by invalid dt');
  assert.equal(list[0].y, 0, 'position untouched');
  stepWheatCorpses(list, 0.016);
  assert.ok(list[0].t > 0, 'a real frame dt advances it again');
});

// ---- the corpse's source and its visual-only contract ----

test('break records: a full break records {x, y, stage} in the same step as counter + 2 seeds', () => {
  const { st, m } = mainOne(600, 500 - 30, { seed: 7 });
  addWheat(st, 600, 500, 2); // particle 30 below the stem, inside the 60 hit circle
  st.objectStats[2].breakSpeed = 100; st.objectStats[2].collisionRadius = 60;
  m.vx[0] = 100;
  m.step(1 / 60, st);
  assert.deepEqual(m.broken, [{ x: 600, y: 500, stage: 2 }], 'one record at the break instant');
  assert.equal(st.wheatBroken, 1, 'counter ticks in the same step');
  assert.equal(st.wheat.length, 2, 'exactly two seeds spawn in the same step');
});

test('break records: a stage-0 break records too, with no counter and no respawn', () => {
  const { st, m } = mainOne(600, 500, {});
  addWheat(st, 600, 500, 0);
  st.objectStats[0].breakSpeed = 10;
  m.vx[0] = 10; // sits ON the seed: d = 0, speed 10 >= 10
  m.step(1 / 60, st);
  assert.deepEqual(m.broken, [{ x: 600, y: 500, stage: 0 }]);
  assert.equal(st.wheatBroken, 0, 'no counter for a seed break');
  assert.equal(st.wheat.length, 0, 'no respawn for a seed break');
});

test('corpses are visuals only: never enter state/saves, cannot be re-broken, no ball interaction left', () => {
  const { st, m } = mainOne(600, 500 - 30, { seed: 7 });
  addWheat(st, 600, 500, 2);
  st.objectStats[2].breakSpeed = 100; st.objectStats[2].collisionRadius = 60;
  m.vx[0] = 100;
  m.step(1 / 60, st);
  const corpses = []; // what the app would spawn from the record above
  spawnWheatCorpse(corpses, 600, 500, 2);
  for (let k = 0; k < 10; k++) { m.step(1 / 60, st); stepWheatCorpses(corpses, 1 / 60); }
  assert.ok(!('corpses' in st), 'no corpse state in the model');
  assert.ok(st.wheat.every((w) => wheatStage(w) === 0), 'corpses never enter state.wheat');
  assert.equal(st.wheatBroken, 1, 'a dying body cannot be re-broken (nothing counts again)');
  assert.equal(corpses.length, 1, 'the corpse lives out its own timer');
  assert.equal(m.pushParticlesCircle, undefined, 'the v1.0.25 corpse-ball push is gone from the sim');
  const back = sanitizeState(JSON.parse(JSON.stringify(st)));
  assert.ok(!('corpses' in back) && !('corpse' in back), 'sanitize never carries corpse fields');
  assert.deepEqual(back.wheat, st.wheat, 'saves hold only wheat, never corpses');
  assert.equal(back.wheatBroken, 1, 'the counter round-trips');
  // the sim itself is untouched by a dying body: particles wrap as always, nothing shoves them
  m.vx[0] = 3000;
  m.step(1 / 60, st);
  assert.ok(m.x[0] >= 0 && m.x[0] < W, 'particle still wrapped on the torus');
});

test('v1.0.28: the Main-view tilt is back AND the fall-tip-fade corpse helpers stay', () => {
  assert.equal(typeof L.projectMain, 'function', 'projectMain restored to the API');
  assert.equal(typeof L.unprojectMain, 'function', 'unprojectMain restored to the API');
  assert.ok('MAIN_TILT' in CONFIG && 'MAIN_TILT_DEPTH' in CONFIG, 'tilt constants restored');
  assert.equal(typeof L.corpsePose, 'function', 'the fall-tip-fade pose helper stays');
  assert.equal(typeof L.spawnWheatCorpse, 'function', 'corpse spawning stays');
  assert.equal(typeof L.stepWheatCorpses, 'function', 'corpse stepping stays');
});
