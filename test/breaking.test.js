'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG, Sim, defaultState, sanitizeState, addCreature, makeInstance, addWheat, wheatStage } = L;

function rng(seed) { // deterministic so failures reproduce (same generator as life.test.js)
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Main world (instance mode) with ONE single-particle creature at (px, py). friction 0 + the given strength,
// matrix 0 and wheat grid `w`, density/stick off: a velocity set on the particle therefore survives a step
// exactly (except for wheat pulls), which makes break thresholds exact. The sim's rng is seeded so respawn
// spots are reproducible.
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
const mdx = (a, b, Lw) => { let d = a - b; if (d > Lw / 2) d -= Lw; else if (d < -Lw / 2) d += Lw; return d; };
const minImage = (a, b) => Math.hypot(mdx(a.x, b.x, CONFIG.WORLD_W), mdx(a.y, b.y, CONFIG.WORLD_H));

test('break threshold: speed >= breakSpeed inside the collision circle breaks; below it survives untouched', () => {
  const mk = (speed) => {
    const { st, m } = mainOne(600, 500 - 30, {}); // particle 30 from the stem, inside the 60 hit circle
    addWheat(st, 600, 500, 2);
    st.objectStats[2].breakSpeed = 100; st.objectStats[2].collisionRadius = 60;
    m.vx[0] = speed;
    m.step(1 / 60, st);
    return { st, m };
  };
  const under = mk(80);
  assert.equal(under.st.wheat.length, 1, 'below the threshold: wheat survives');
  assert.equal(wheatStage(under.st.wheat[0]), 2);
  assert.equal(under.st.wheatBroken, 0, 'no counter tick');
  assert.equal(under.m.vx[0], 80, 'no collision response: velocity untouched (non-solid)');
  const at = mk(100); // exactly the threshold: >= breaks
  assert.equal(at.st.wheatBroken, 1, 'counter ticks to 1');
  assert.equal(at.st.wheat.length, 2, 'stem removed, two seeds spawned');
  assert.ok(at.st.wheat.every((w) => wheatStage(w) === 0), 'respawns are seeds (stage 0)');
  assert.equal(at.m.vx[0], 100, 'the breaking particle keeps its velocity (no bounce added)');
});

test('collision radius is the hit zone only: outside it nothing breaks; widening/narrowing moves the edge', () => {
  // seed footprint is 5: a particle 30 away at speed 100 breaks nothing until the radius is raised
  const base = mainOne(600, 500 - 30, {});
  addWheat(base.st, 600, 500, 0);
  base.st.objectStats[0].breakSpeed = 50;
  base.m.vx[0] = 100;
  base.m.step(1 / 60, base.st);
  assert.equal(base.st.wheat.length, 1, 'outside the default footprint: no break');
  const wide = mainOne(600, 500 - 30, {});
  addWheat(wide.st, 600, 500, 0);
  wide.st.objectStats[0].breakSpeed = 50; wide.st.objectStats[0].collisionRadius = 60;
  wide.m.vx[0] = 100;
  wide.m.step(1 / 60, wide.st);
  assert.equal(wide.st.wheat.length, 0, 'inside the widened zone: seed deleted');
  assert.equal(wide.st.wheatBroken, 0, 'seed break: counter unchanged, no respawn');
  // full stem: the default footprint 74 covers d = 50, a pinned smaller 40 does not
  const def = mainOne(600, 500 - 50, {});
  addWheat(def.st, 600, 500, 2);
  def.st.objectStats[2].breakSpeed = 50; // collisionRadius 0 -> drawn footprint 74
  def.m.vx[0] = 100;
  def.m.step(1 / 60, def.st);
  assert.equal(def.st.wheatBroken, 1, 'default footprint (74) covers d=50');
  const narrow = mainOne(600, 500 - 50, {});
  addWheat(narrow.st, 600, 500, 2);
  narrow.st.objectStats[2].breakSpeed = 50; narrow.st.objectStats[2].collisionRadius = 40;
  narrow.m.vx[0] = 100;
  narrow.m.step(1 / 60, narrow.st);
  assert.equal(narrow.st.wheat.length, 1, 'outside the pinned smaller zone: survives');
  narrow.m.step(1 / 60, narrow.st); // and it flies on: wheat is non-solid, no bounce
  assert.equal(narrow.m.vx[0], 100, 'still no collision response');
});

test('stages: fully grown break = counter +1 + exactly 2 seeds; seed/half break = deleted only', () => {
  const half = mainOne(600, 500, {});
  addWheat(half.st, 600, 500, 1);
  half.st.objectStats[1].breakSpeed = 10;
  half.m.step(1 / 60, half.st); // speed 0 < 10
  assert.equal(half.st.wheat.length, 1, 'slow contact does not break');
  half.m.vx[0] = 10; // particle sits ON the stem: d = 0, speed 10 >= 10
  half.m.step(1 / 60, half.st);
  assert.equal(half.st.wheat.length, 0, 'half grown: simply deleted');
  assert.equal(half.st.wheatBroken, 0, 'no counter for a half grown break');
  const two = mainOne(620, 500, { seed: 3 });
  addWheat(two.st, 600, 500, 2); addWheat(two.st, 640, 500, 2); // particle 20 from both
  two.st.objectStats[2].breakSpeed = 100;
  two.m.vx[0] = 200;
  two.m.step(1 / 60, two.st);
  assert.equal(two.st.wheatBroken, 2, 'one counter tick per fully grown break');
  assert.equal(two.st.wheat.length, 4, 'exactly two seeds per break, same step');
  assert.ok(two.st.wheat.every((w) => w.p === 0), 'all respawns are seeds');
});

test('respawn spots: inside the world, min-image separated from every stem and each other, rng-deterministic', () => {
  const st = defaultState();
  st.wheat = [{ x: 20, y: 20, p: 0 }]; // stem near the corner: separation must wrap across the seams
  const spots = L.pickWheatSpots(st, rng(42), 2);
  assert.equal(spots.length, 2);
  for (const s of spots) {
    assert.ok(s.x >= 0 && s.x < CONFIG.WORLD_W && s.y >= 0 && s.y < CONFIG.WORLD_H, 'inside the world');
    for (const w of st.wheat) assert.ok(minImage(s, w) >= CONFIG.WHEAT_MIN_SEPARATION, 'separated from stems');
  }
  assert.ok(minImage(spots[0], spots[1]) >= CONFIG.WHEAT_MIN_SEPARATION, 'spots separated from each other');
  assert.deepEqual(L.pickWheatSpots(st, rng(42), 2), spots, 'same seed -> same spots (pure in rng)');
  assert.notDeepEqual(L.pickWheatSpots(st, rng(43), 2), spots, 'a different seed moves the spots');
  // two sims with the same seed respawn at the same places
  const a = mainOne(600, 500 - 30, { seed: 9 }), b = mainOne(600, 500 - 30, { seed: 9 });
  for (const o of [a, b]) {
    addWheat(o.st, 600, 500, 2);
    o.st.objectStats[2].breakSpeed = 100;
    o.m.vx[0] = 100;
    o.m.step(1 / 60, o.st);
  }
  assert.deepEqual(a.st.wheat.map((w) => [w.x, w.y, w.p]), b.st.wheat.map((w) => [w.x, w.y, w.p]), 'seeded sims respawn identically');
});

test('respawn spots: when nothing is free, fewer or no spots are returned', () => {
  const st = defaultState();
  for (let x = 50; x < CONFIG.WORLD_W; x += 100) for (let y = 50; y < CONFIG.WORLD_H; y += 100) st.wheat.push({ x, y, p: 0 });
  assert.deepEqual(L.pickWheatSpots(st, rng(1), 2), [], 'a map with no point 150+ from a stem yields nothing');
  const one = defaultState(); one.wheat = [{ x: 500, y: 500, p: 0 }];
  assert.equal(L.pickWheatSpots(one, rng(5), 0).length, 0, 'count 0 asks for nothing');
});

test('MAX_WHEAT: a respawn fills only the free slots and never exceeds the cap', () => {
  const { st, m } = mainOne(600, 500, { seed: 11 });
  st.objectStats[2].breakSpeed = 100;
  for (let k = 0; k < CONFIG.MAX_WHEAT - 1; k++) addWheat(st, 100 + (k % 50) * 3, 100 + Math.floor(k / 50) * 3, 0); // 299 filler seeds
  addWheat(st, 600, 500, 2); // the 300th: at the cap
  assert.equal(st.wheat.length, CONFIG.MAX_WHEAT);
  m.vx[0] = 200;
  m.step(1 / 60, st);
  assert.equal(st.wheatBroken, 1);
  assert.equal(st.wheat.length, CONFIG.MAX_WHEAT, 'break frees one slot, one seed refills it, cap kept');
  assert.equal(st.wheat.filter((w) => wheatStage(w) === 0).length, CONFIG.MAX_WHEAT, 'everything is seeds now');
  // and a full map whose respawns find no room still just counts the break without over-filling
  const full = mainOne(600, 500, { seed: 12 });
  full.st.objectStats[2].breakSpeed = 100;
  for (let k = 0; k < CONFIG.MAX_WHEAT; k++) addWheat(full.st, 10 + k, 900, 0);
  addWheat(full.st, 600, 500, 2); // rejected at the cap -> nothing to break either
  full.m.vx[0] = 200;
  full.m.step(1 / 60, full.st);
  assert.equal(full.st.wheatBroken, 0, 'nothing broke (the stem never fit)');
  assert.equal(full.st.wheat.length, CONFIG.MAX_WHEAT);
});

test('attraction layering: per-type radius > global Attraction radius > WHEAT_RANGE 150', () => {
  const pull = (opts, d, gA) => {
    const { st, m } = mainOne(500, 500, { strength: 150, w: [0, 0, 1] });
    addWheat(st, 500 + d, 500, 2);
    if (gA !== undefined) st.world.attractionRadius = gA;
    Object.assign(st.objectStats[2], opts);
    m.step(1 / 60, st);
    return m.vx[0];
  };
  assert.equal(pull({}, 200, 0), 0, 'both off: default 150, d=200 -> nothing');
  assert.ok(Math.abs(pull({ attractionRadius: 400 }, 200, 0) - (1 - 200 / 400) * 150 / 60) < 1e-6, 'per-type 400 widens, exact factor');
  assert.equal(pull({ attractionRadius: 400 }, 450, 0), 0, 'beyond the per-type radius: nothing');
  assert.ok(Math.abs(pull({ attractionRadius: 0 }, 200, 300) - (1 - 200 / 300) * 150 / 60) < 1e-6, 'per-type 0: the global governs');
  assert.equal(pull({ attractionRadius: 100 }, 200, 300), 0, 'per-type 100 beats the global 300 (narrows)');
  assert.ok(Math.abs(pull({ attractionRadius: 500 }, 200, 300) - (1 - 200 / 500) * 150 / 60) < 1e-6, 'per-type 500 beats the global (widens)');
  assert.ok(Math.abs(pull({}, 75, 0) - (1 - 75 / 150) * 150 / 60) < 1e-6, 'both off inside 150: unchanged default behaviour');
});

test('attraction radius is per type: widening the full stem does not widen a seed', () => {
  const { st, m } = mainOne(500, 500, { strength: 150, w: [1, 0, 0] });
  addWheat(st, 500 + 200, 500, 0); // seed 200 away, beyond the default 150
  st.objectStats[2].attractionRadius = 400; // only the FULL stem is widened
  m.step(1 / 60, st);
  assert.equal(m.vx[0], 0, 'seed field still 150');
  st.objectStats[0].attractionRadius = 400;
  m.step(1 / 60, st);
  assert.ok(Math.abs(m.vx[0] - (1 - 200 / 400) * 150 / 60) < 1e-6, 'seed now widened');
});

test('the lab never breaks wheat: without instance mode there is no breaking', () => {
  const st = defaultState();
  st.groups = [{ name: 'A', color: '#f00', count: 0, preset: -1, defColor: '#f00' }];
  st.matrix = [[0]]; st.wheatMatrix = [[0, 0, 0]];
  Object.assign(st.world, { friction: 0, strength: 0 });
  const sim = new Sim(CONFIG, () => 0.5);
  const i = sim.n++; sim.x[i] = 600; sim.y[i] = 500; sim.vx[i] = 500; sim.vy[i] = 0; sim.type[i] = 0;
  addWheat(st, 600, 500, 2);
  st.objectStats[2].breakSpeed = 10;
  sim.step(1 / 60, st);
  assert.equal(st.wheat.length, 1, 'wheat untouched in the lab');
  assert.equal(st.wheatBroken, 0);
});

test('sanitize: mode objects, per-type stats and the counter round-trip; old saves start clean', () => {
  const st = defaultState();
  st.mode = 'objects'; st.wheatBroken = 7;
  st.objectStats = [
    { attractionRadius: 0, collisionRadius: 0, breakSpeed: 30 },
    { attractionRadius: 200, collisionRadius: 18, breakSpeed: 0 },
    { attractionRadius: 400, collisionRadius: 74, breakSpeed: 120 },
  ];
  const back = sanitizeState(JSON.parse(JSON.stringify(st)));
  assert.equal(back.mode, 'objects');
  assert.equal(back.wheatBroken, 7);
  assert.deepEqual(back.objectStats, st.objectStats);
  assert.deepEqual(sanitizeState(JSON.parse(JSON.stringify(back))), back, 'round 2 stable');
  // garbage: negatives / strings / booleans -> 0, counter floor 0, extra rows dropped, missing rows filled
  const bad = defaultState();
  bad.objectStats = [{ attractionRadius: -5, collisionRadius: 'x', breakSpeed: true }, null, { attractionRadius: 1e9, collisionRadius: 10, breakSpeed: 0 }, { attractionRadius: 9 }];
  bad.wheatBroken = -3; bad.mode = 'weird';
  const b = sanitizeState(JSON.parse(JSON.stringify(bad)));
  assert.deepEqual(b.objectStats, [
    { attractionRadius: 0, collisionRadius: 0, breakSpeed: 0 },
    { attractionRadius: 0, collisionRadius: 0, breakSpeed: 0 },
    { attractionRadius: 1e9, collisionRadius: 10, breakSpeed: 0 },
  ]);
  assert.equal(b.objectStats.length, 3, 'always one row per type');
  assert.equal(b.wheatBroken, 0);
  assert.equal(b.mode, 'lab', 'unknown mode falls back to lab');
  const old = JSON.parse(JSON.stringify(defaultState()));
  delete old.objectStats; delete old.wheatBroken; delete old.mode;
  const o = sanitizeState(old);
  assert.deepEqual(o.objectStats, defaultState().objectStats, 'old saves: all stats off');
  assert.equal(o.wheatBroken, 0, 'old saves: counter starts at 0');
  assert.equal(o.mode, 'lab');
  // a fractional counter is floored to an integer
  const frac = defaultState(); frac.wheatBroken = 3.7;
  assert.equal(sanitizeState(JSON.parse(JSON.stringify(frac))).wheatBroken, 3);
});
