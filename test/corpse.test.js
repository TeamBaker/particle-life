'use strict';
// Dying wheat (v1.0.25): a broken stem becomes a wheat sprite glued to a heavy physics BALL that
// falls for WHEAT_FALL_TIME of real frame time, bounces on the world's bottom-edge GROUND (the torus
// wrap no longer applies to corpses - the ground replaced it), rolls with the ground contact, shoves
// particles aside via the sim's static-disc response, then quickly shrinks out over WHEAT_SHRINK_TIME
// and is removed. Corpses are app-side: not wheat (no field, cannot be re-broken), never saved.
// These tests cover the pure lifecycle/physics helpers, the new Sim.pushParticlesCircle, and the
// sim-side break records the app spawns corpses from.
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
// Bare sim for the push tests: n particles placed by hand, no stepping.
function pushSim() {
  const m = new Sim(CONFIG, () => 0.5);
  m.n = 0;
  m.add = (x, y, vx, vy) => { const i = m.n++; m.x[i] = x; m.y[i] = y; m.vx[i] = vx || 0; m.vy[i] = vy || 0; m.type[i] = 0; return i; };
  return m;
}

const FALL = CONFIG.WHEAT_FALL_TIME, SHRINK = CONFIG.WHEAT_SHRINK_TIME, H = CONFIG.WORLD_H, W = CONFIG.WORLD_W, G = CONFIG.WHEAT_FALL_GRAVITY;

test('constants: fall 3 s, quick ~0.4 s shrink, weighty gravity, ground bounce + friction in range', () => {
  assert.equal(FALL, 3);
  assert.ok(SHRINK > 0.3 && SHRINK <= 0.5, 'shrink should be quick (~0.4 s)');
  assert.ok(Number.isFinite(G) && G >= 250 && G <= 500,
    'gravity must read as a real, weighty fall (250..500 px/s^2)');
  assert.ok(CONFIG.WHEAT_GROUND_BOUNCE > 0.1 && CONFIG.WHEAT_GROUND_BOUNCE < 0.6,
    'restitution ~0.35: a couple of diminishing bounces, then rest');
  assert.ok(CONFIG.WHEAT_GROUND_FRICTION > 0 && CONFIG.WHEAT_GROUND_FRICTION <= 20,
    'ground friction decays vx while touching so the ball settles');
});

test('ball radius: the stage footprint by default, the per-type collision radius when passed', () => {
  const a = []; spawnWheatCorpse(a, 800, 400, 2);
  assert.equal(a[0].r, CONFIG.WHEAT_HIT_RADIUS[2], 'stage 2 default = the drawn footprint');
  const b = []; spawnWheatCorpse(b, 0, 0, 0);
  assert.equal(b[0].r, CONFIG.WHEAT_HIT_RADIUS[0]);
  const c = []; spawnWheatCorpse(c, 0, 0, 1, 37);
  assert.equal(c[0].r, 37, 'explicit radius (the per-type override) wins');
});

test('fall: starts at rest, accelerates straight down, ~1/2 g t^2 until the ground', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 400, 2); // r = WHEAT_HIT_RADIUS[2]
  const c = list[0], dt = 1 / 60;
  assert.equal(c.vy, 0, 'starts at rest');
  assert.equal(c.t, 0, 'fresh timer');
  let dropped = 0, dFirst = 0, dLast = 0, steps = 0, vyPre = 0;
  while (c.y + c.r < H && steps < 1000) { // until the first ground contact
    vyPre = c.vy;
    const before = c.y;
    stepWheatCorpses(list, dt);
    assert.ok(c.y >= before, 'falls downward only');
    assert.equal(c.x, 800, 'no horizontal drift (vx starts and stays 0)');
    const d = c.y - before;
    dropped += d;
    if (steps < 45) dFirst += d; else dLast += d;
    steps++;
  }
  assert.ok(c.y + c.r >= H, 'reached the ground');
  const t = steps * dt, want = 0.5 * G * t * t;
  assert.ok(Math.abs(dropped - want) / want < 0.03, `distance ~ 1/2 g t^2 (got ${dropped.toFixed(1)}, want ${want.toFixed(1)})`);
  assert.ok(Math.abs(Math.abs(vyPre) - G * t) / (G * t) < 0.02, 'vy ~ g*t at impact (before the bounce reflect)');
  assert.ok(dLast > dFirst * 2, 'accelerating: later half drops clearly farther than the first');
});

test('no wrap anymore: the ground replaces the torus - a long fall stops at the bottom edge', () => {
  const list = [];
  spawnWheatCorpse(list, 100, H - 5, 2); // spawned inside the ground band: clamps onto the surface at once
  stepWheatCorpses(list, 1 / 60);
  assert.equal(list[0].y, H - list[0].r, 'clamped onto the ground, NOT wrapped to the top');
  const list2 = [];
  spawnWheatCorpse(list2, 100, 0, 2); // the full height of the world to fall
  const c = list2[0], dt = 1 / 60;
  let low = false, wrapped = false;
  for (let k = 0; k < Math.round(FALL / dt); k++) {
    stepWheatCorpses(list2, dt);
    assert.ok(c.y + c.r <= H + 1e-9, 'never below the ground');
    if (c.y > H / 2) low = true;
    if (low && c.y < H / 2) wrapped = true;
  }
  assert.ok(low, 'fell into the lower half');
  assert.ok(!wrapped, 'never re-entered at the top: no torus wrap for corpses');
  assert.ok(c.y + c.r > H - 220, 'still bouncing just above the ground when the physics phase ends');
  assert.equal(list2[0].x, 100, 'no horizontal drift');
});

test('ground: bounces with diminishing hops, then settles to rest exactly on the surface', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 600, 2); // low enough that several hops fit inside the 3 s
  const c = list[0], dt = 1 / 60;
  const impacts = [];
  let prevVy = 0;
  for (let k = 0; k < Math.round(FALL / dt); k++) {
    stepWheatCorpses(list, dt);
    assert.ok(c.y + c.r <= H + 1e-9, 'never below the ground');
    if (prevVy > 0 && c.vy <= 0) impacts.push(-c.vy); // upward speed right after a bounce (0 = rest cutoff)
    prevVy = c.vy;
  }
  assert.ok(impacts.length >= 3, 'several bounces: ' + impacts.length);
  for (let i = 1; i < impacts.length; i++) assert.ok(impacts[i] < impacts[i - 1], 'each hop slower than the last');
  assert.equal(c.vy, 0, 'settled: vy exactly 0');
  assert.equal(c.y, H - c.r, 'resting exactly on the surface');
  for (let k = 0; k < 30; k++) { // stays at rest for the rest of the physics phase
    stepWheatCorpses(list, dt);
    assert.equal(c.y, H - c.r, 'no jitter while resting');
    assert.equal(c.vy, 0);
  }
});

test('roll: sprite rotates with the ground contact (angle += vx*dt/r), never while free-falling', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 700, 2); // low drop: lands early, several ground-rolling seconds fit in 3 s
  const c = list[0], dt = 1 / 60, f = CONFIG.WHEAT_GROUND_FRICTION;
  c.vx = 120; // real breaks start vx = 0 (no spin in the air); the roll machinery must react to vx
  let touched = false;
  for (let k = 0; k < Math.round(FALL / dt) - 1; k++) {
    const a0 = c.angle, v0 = c.vx, x0 = c.x;
    stepWheatCorpses(list, dt);
    if (c.y !== H - c.r) { // airborne this frame (mid-fall or mid-hop)
      assert.equal(c.angle, a0, 'no spin while free-falling');
      assert.equal(c.vx, v0, 'no air friction, vx coasts');
    } else { // clamped to the surface this frame: touching
      touched = true;
      assert.ok(Math.abs(c.angle - a0 - (v0 / c.r) * dt) < 1e-9, 'angle += vx*dt/r while touching');
      assert.ok(Math.abs(c.vx - v0 * Math.exp(-f * dt)) < 1e-6, 'ground friction decays vx while touching');
      assert.ok(c.x >= x0, 'still rolling forward along the ground');
    }
  }
  assert.ok(touched, 'reached the ground within the physics phase');
  assert.ok(c.angle > 0.3, 'accumulated a visible roll: ' + c.angle.toFixed(3) + ' rad');
  assert.ok(c.x - 800 > 10, 'the ball actually rolled along the ground');
});

test('wall clamp: the ball never leaves the world sideways, outward vx is zeroed', () => {
  const list = [];
  spawnWheatCorpse(list, 100, 700, 2); // r = 74 > 100 - r... lands early, settles before 3 s
  const c = list[0], dt = 1 / 60;
  c.vx = -300;
  for (let k = 0; k < Math.round(FALL / dt); k++) {
    stepWheatCorpses(list, dt);
    assert.ok(c.x >= c.r - 1e-9 && c.x <= W - c.r + 1e-9, 'inside the walls');
  }
  assert.equal(c.x, c.r, 'pinned at the left wall');
  assert.equal(c.vx, 0, 'outward vx zeroed by the clamp');
  assert.equal(c.y, H - c.r, 'and settled on the ground');
  assert.equal(c.vy, 0);
});

test('shrink phase: physics (and the roll) are frozen; only the scale timer runs', () => {
  const list = [];
  spawnWheatCorpse(list, 800, 100, 2);
  const c = list[0], dt = 1 / 60;
  c.vx = 100;
  const step = (s) => { for (let k = 0; k < Math.round(s / dt); k++) stepWheatCorpses(list, dt); };
  step(FALL);
  const snap = { x: c.x, y: c.y, vx: c.vx, vy: c.vy, angle: c.angle };
  step(SHRINK / 2);
  assert.deepEqual({ x: c.x, y: c.y, vx: c.vx, vy: c.vy, angle: c.angle }, snap, 'mid-shrink: nothing moves');
  step(SHRINK / 2 + dt);
  assert.equal(list.length, 0, 'gone at the 3.4 s deadline');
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
  step(1.8); // B 3.3 s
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

// ---- Sim.pushParticlesCircle: the corpse ball shoves particles like a static disc ----

test('push: inside -> ends on the surface (r + DOT_RADIUS), inward velocity removed, tangential preserved', () => {
  const m = pushSim(), bx = 800, by = 500, r = 60, Rr = r + CONFIG.DOT_RADIUS;
  m.add(bx + 30, by, -50, 20); // inside; v has inward (-x) and tangential (+y) parts
  m.add(bx + 30, by + 30, 0, 40); // inside; purely tangential velocity
  m.pushParticlesCircle(bx, by, r);
  const d0 = Math.hypot(m.x[0] - bx, m.y[0] - by);
  assert.ok(Math.abs(d0 - Rr) < 1e-3, 'on the surface: ' + d0); // f32 positions: ~1e-3 like objects.test.js
  const ux = (m.x[0] - bx) / d0, uy = (m.y[0] - by) / d0;
  assert.ok(Math.abs(m.vx[0] * ux + m.vy[0] * uy) < 1e-6, 'inward velocity component removed');
  assert.ok(Math.abs((m.vx[0] * -uy + m.vy[0] * ux) - 20) < 1e-3, 'tangential component preserved');
  const d1 = Math.hypot(m.x[1] - bx, m.y[1] - by);
  assert.ok(Math.abs(d1 - Rr) < 1e-3, 'second particle on the surface too');
  assert.equal(m.vx[1], 0, 'outward-pointing velocity untouched');
  assert.equal(m.vy[1], 40, 'purely tangential velocity kept exactly');
});

test('push: particles outside the disc are untouched (position and velocity bit-identical)', () => {
  const m = pushSim(), bx = 800, by = 500, r = 60;
  m.add(bx + 200, by, 10, 10); // far outside
  m.add(bx + 64, by, -5, 0); // just past r + DOT_RADIUS (63) - outside, not pushed
  m.pushParticlesCircle(bx, by, r);
  assert.equal(m.x[0], bx + 200); assert.equal(m.y[0], by);
  assert.equal(m.vx[0], 10); assert.equal(m.vy[0], 10);
  assert.equal(m.x[1], bx + 64); assert.equal(m.vx[1], -5, 'boundary respect: outside stays untouched');
});

test('push: exact overlap resolves deterministically, like the static-disc response', () => {
  const m = pushSim(), bx = 800, by = 500, Rr = 60 + CONFIG.DOT_RADIUS;
  m.add(bx, by, 0, 0); // seeded exactly at the ball centre
  m.pushParticlesCircle(bx, by, 60);
  assert.equal(m.x[0], bx + Rr, 'pushed to (+x) surface, deterministic');
  assert.equal(m.y[0], by);
});

test('push: min-image across the seam, and the displaced particle wraps like any particle', () => {
  const m = pushSim(), Rr = 60 + CONFIG.DOT_RADIUS;
  m.add(1590, 500, 0, 0); // 1540 in raw x, but 60 away on the torus from the ball at x=50
  m.pushParticlesCircle(50, 500, 60);
  assert.equal(m.x[0], 50 - Rr + W, 'pushed out across the left seam, wrapped back into the world');
  assert.equal(m.y[0], 500);
});

test('sim behaviour untouched: a normal step still wraps particles, corpses never enter the sim', () => {
  const { st, m } = mainOne(600, 500, {});
  m.vx[0] = 3000; // flies far in one step
  m.step(1 / 60, st);
  assert.ok(m.x[0] >= 0 && m.x[0] < W, 'particle still wrapped on the torus');
  assert.ok(!('corpses' in st), 'no corpse state in the model');
  assert.equal(m.pushParticlesCircle(800, 500, 74), undefined, 'push is a plain method, no return contract');
});
