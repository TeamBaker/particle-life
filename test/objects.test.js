'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG } = L;

function mkState(strength) {
  const s = L.defaultState();
  s.groups = s.groups.slice(0, 1);
  s.matrix = [[0]];
  s.world.friction = 0; s.world.strength = strength === undefined ? 100 : strength;
  s.materials = [{ color: '#ff0000', strengths: [0], strengthMult: 1, reach: 150 }];
  s.objects = [{ x: 800, y: 500, radius: 40, mat: 0, strengthMult: 1, reach: null }];
  return s;
}
function mkSim(px, py, vx, vy) {
  const sim = new L.Sim(CONFIG, () => 0.5);
  sim.n = 1; sim.x[0] = px; sim.y[0] = py; sim.vx[0] = vx || 0; sim.vy[0] = vy || 0; sim.type[0] = 0;
  return sim;
}
const dist = (sim) => Math.hypot(sim.x[0] - 800, sim.y[0] - 500);
const DT = 1 / 60;

test('collision: particle seeded inside a disc ends on the surface, inward velocity removed', () => {
  const s = mkState();
  const sim = mkSim(810, 500, -30, 20); // inside; v has inward (-x) and tangential (+y) parts
  sim.step(DT, s);
  assert.ok(Math.abs(dist(sim) - (40 + CONFIG.DOT_RADIUS)) < 1e-3, 'on surface: ' + dist(sim));
  const ux = (sim.x[0] - 800) / dist(sim), uy = (sim.y[0] - 500) / dist(sim);
  assert.ok(Math.abs(sim.vx[0] * ux + sim.vy[0] * uy) < 1e-4, 'normal velocity removed');
  // tangential component is preserved: (-30,20) . (-uy,ux) before == after
  assert.ok(Math.abs((sim.vx[0] * -uy + sim.vy[0] * ux) - (-30 * -uy + 20 * ux)) < 1e-3);
});

test('collision: strong attraction never lets a particle into the disc or through it', () => {
  const s = mkState(5000);
  s.materials[0].strengths = [1]; s.materials[0].reach = 600;
  const sim = mkSim(700, 500, 3000, 0); // fast, aimed straight at the object
  const Rr = 40 + CONFIG.DOT_RADIUS;
  for (let i = 0; i < 300; i++) {
    sim.step(DT, s);
    assert.ok(dist(sim) >= Rr - 1e-3, `step ${i}: dist ${dist(sim)}`);
  }
  assert.ok(sim.x[0] < 800, 'stayed on the near side');
  assert.ok(dist(sim) < Rr + 1, 'piled on the surface');
});

test('collision: huge speed does not tunnel', () => {
  const s = mkState(0);
  const sim = mkSim(600, 500, 1e5, 0);
  sim.step(DT, s); // moves ~1666 units in one step
  assert.ok(dist(sim) >= 43 - 1e-3);
  assert.ok(sim.x[0] < 800);
});

test('force profile: range measured from the EDGE (1 inside/at surface, linear to 0 at r+R, 0 beyond), + attracts, not stacked', () => {
  const range = 150, str = 100, r = 20;
  const probe = (d, sgn) => { // velocity change along +x after one step for a particle d (from centre) to the right
    const s = mkState(str); s.materials[0].strengths = [sgn]; s.materials[0].reach = range;
    s.objects[0].radius = r;
    const sim = mkSim(800 + d, 500, 0, 0);
    sim.step(DT, s);
    return sim.vx[0] / (str * DT);
  };
  const near = (a, b) => Math.abs(a - b) < 1e-4;
  const pr = CONFIG.DOT_RADIUS; // particles can't sit closer than r + dot radius (collision); there the factor is 1-(pr/R)
  assert.ok(near(probe(r + pr + 0.1, 1), -(1 - (pr + 0.1) / range))); // at the collision surface: ~full strength, toward centre (-x)
  assert.ok(near(probe(r + 75, 1), -0.5));      // halfway through the range
  assert.ok(near(probe(r + 75, -1), 0.5));      // negative repels
  assert.ok(Math.abs(probe(r + 149.9, 1)) < 1e-3);
  assert.equal(probe(r + 150, 1), 0);
  assert.equal(probe(r + 300, 1), 0);
});

test('force profile: factor is 1.0 for d <= r (checked via a tiny range-independent probe)', () => {
  // With r large and the particle exactly on the collision surface the force must be ~strength (1 - dot/range), not ~0.7.
  const s = mkState(100); s.materials[0].strengths = [1]; s.objects[0].radius = 40; s.materials[0].reach = 150;
  const sim = mkSim(800 + 40 + CONFIG.DOT_RADIUS + 0.1, 500, 0, 0); sim.step(DT, s);
  assert.ok(sim.vx[0] / (100 * DT) < -0.97);
});

test('cellTint: gray at 0, green for +, red for -, saturation grows with |v|', () => {
  assert.equal(L.cellTint(0), 'rgb(42,47,58)');
  const rgb = (t) => t.match(/\d+/g).map(Number);
  const g1 = rgb(L.cellTint(0.3)), g2 = rgb(L.cellTint(1)), r2 = rgb(L.cellTint(-1));
  assert.ok(g2[1] > g2[0] && g2[1] > g1[1]);
  assert.ok(r2[0] > r2[1]);
  assert.equal(L.cellTint(5), L.cellTint(1)); // clamped
  assert.equal(L.cellTint(NaN), L.cellTint(0));
});

test('object moved onto a crowd: no particle remains inside after a step', () => {
  const s = mkState(0); s.materials[0].strengths = [0]; s.objects[0].radius = 30;
  const sim = new L.Sim(CONFIG, () => 0.5);
  sim.n = 200;
  for (let i = 0; i < 200; i++) { sim.x[i] = 300 + (i % 20) * 6; sim.y[i] = 300 + Math.floor(i / 20) * 6; sim.vx[i] = sim.vy[i] = 0; sim.type[i] = 0; }
  for (let k = 0; k <= 20; k++) { // fast drag straight across the crowd
    s.objects[0].x = 200 + k * 20; s.objects[0].y = 330;
    sim.step(DT, s);
    for (let i = 0; i < sim.n; i++) {
      const d = Math.hypot(sim.x[i] - s.objects[0].x, sim.y[i] - s.objects[0].y);
      assert.ok(d >= 30 + CONFIG.DOT_RADIUS - 1e-3, `particle ${i} inside at k=${k}: ${d}`);
    }
  }
});

test('d = 0 exactly stays finite', () => {
  // d = 0 exactly is handled by collision, not force: just must be finite
  const s = mkState(); s.materials[0].strengths = [1];
  const sim = mkSim(800, 500, 0, 0); sim.step(DT, s);
  assert.ok(Number.isFinite(sim.x[0]) && Number.isFinite(sim.vx[0]));
});

test('sign matches the matrix: positive object strength attracts like a positive matrix cell', () => {
  const s = mkState(100); s.materials[0].strengths = [1]; s.objects[0].radius = 1;
  const sim = mkSim(850, 500, 0, 0); sim.step(DT, s);
  assert.ok(sim.vx[0] < 0); // moved toward the centre at x=800
});

test('persistence round-trip of the new shape incl. reach=null and a pinned reach', () => {
  const s = L.defaultState();
  L.addObject(s); L.addObject(s); L.addMaterial(s);
  s.objects[0].x = 123; s.objects[0].y = 456; s.objects[0].radius = 17;
  s.objects[0].strengthMult = 1.5; s.objects[1].reach = 222; s.objects[1].mat = 1;
  s.materials[0].strengths[2] = 0.35; s.materials[1].strengths[4] = -1; s.materials[1].strengthMult = 2; s.materials[1].reach = 321;
  const back = L.sanitizeState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back.objects, s.objects);
  assert.deepEqual(back.materials, s.materials);
  assert.equal(back.objects[0].reach, null);
  assert.equal(back.world.objectRange, undefined);
});

test('sanitize: clamps object fields, repairs bad materials, defaults', () => {
  const s = L.defaultState();
  s.materials = [{ color: 'bad', strengths: [5, 'x'], strengthMult: -3, reach: 0 }];
  s.objects = [{ x: -5, y: 99999, radius: 0, mat: 7, strengthMult: 'q', reach: 0 }];
  const b = L.sanitizeState(JSON.parse(JSON.stringify(s)));
  const o = b.objects[0], m = b.materials[0];
  assert.equal(o.x, 0); assert.equal(o.y, CONFIG.WORLD_H); assert.equal(o.radius, 1);
  assert.equal(o.mat, 0); assert.equal(o.strengthMult, 1); assert.equal(o.reach, null);
  assert.equal(m.strengths.length, 5); assert.equal(m.strengths[0], 1); assert.equal(m.strengths[1], 0);
  assert.equal(m.strengthMult, 1); assert.equal(m.reach, 150);
  const old = JSON.parse(JSON.stringify(L.defaultState())); delete old.objects; delete old.materials;
  const c = L.sanitizeState(old);
  assert.deepEqual(c.objects, []); assert.deepEqual(c.materials, []);
});

function oldShape() {
  const s = JSON.parse(JSON.stringify(L.defaultState()));
  delete s.materials;
  s.world.objectRange = 220;
  s.objects = [
    { x: 300, y: 300, radius: 30, color: '#ff0000', strengths: [1, 0, 0, 0, 0] },
    { x: 900, y: 600, radius: 40, color: '#00ff00', strengths: [0, 0.5, 0, 0, -1] },
    { x: 500, y: 700, radius: 20, color: '#0000ff', strengths: [1, 0, 0, 0, 0] }, // dup of #0
  ];
  return s;
}

test('migration: old shape -> deduped materials, objects assigned, reach from world.objectRange', () => {
  const m = L.sanitizeState(oldShape());
  assert.equal(m.materials.length, 2);
  assert.deepEqual(m.objects.map((o) => o.mat), [0, 1, 0]);
  assert.equal(m.materials[0].color, '#ff0000'); assert.equal(m.materials[1].color, '#00ff00');
  assert.deepEqual(m.materials[1].strengths, [0, 0.5, 0, 0, -1]);
  for (const x of m.materials) { assert.equal(x.strengthMult, 1); assert.equal(x.reach, 220); }
  for (const o of m.objects) { assert.equal(o.strengthMult, 1); assert.equal(o.reach, null); }
  assert.equal(m.world.objectRange, undefined);
  const noRange = oldShape(); delete noRange.world.objectRange;
  assert.equal(L.sanitizeState(noRange).materials[0].reach, 150);
});

test('migration: force probe on a fixed particle is identical before/after (old behaviour reproduced by hand)', () => {
  const m = L.sanitizeState(oldShape());
  m.world.friction = 0;
  for (const [gi, px, py] of [[0, 370, 300], [1, 900, 700], [4, 560, 700], [0, 620, 300]]) {
    const sim = mkSim(px, py, 0, 0); sim.type[0] = gi; sim.step(DT, m);
    // reference: legacy formula evaluated directly from the OLD save
    const old = oldShape(); let ax = 0, ay = 0;
    for (const o of old.objects) {
      const sgn = o.strengths[gi], dx = px - o.x, dy = py - o.y, d = Math.hypot(dx, dy);
      if (!sgn || d >= o.radius + 220) continue;
      const fall = d <= o.radius ? 1 : 1 - (d - o.radius) / 220;
      ax += -sgn * fall * dx / d; ay += -sgn * fall * dy / d;
    }
    const k = old.world.strength * DT;
    assert.ok(Math.abs(sim.vx[0] - ax * k) < 1e-6 && Math.abs(sim.vy[0] - ay * k) < 1e-6, `probe ${gi}`);
  }
});

test('multiplication: strength x material mult x object mult; reach override vs material reach', () => {
  const str = 100, r = 20, d = r + 50;
  const probe = (mut) => {
    const s = mkState(str); s.materials[0].strengths = [0.5]; s.materials[0].reach = 200; s.objects[0].radius = r;
    mut(s);
    const sim = mkSim(800 + d, 500, 0, 0); sim.step(DT, s);
    return sim.vx[0] / (str * DT);
  };
  const base = probe(() => {});
  assert.ok(Math.abs(base - -0.5 * (1 - 50 / 200)) < 1e-6);
  const mult = probe((s) => { s.materials[0].strengthMult = 2; s.objects[0].strengthMult = 1.5; });
  assert.ok(Math.abs(mult - base * 3) < 1e-6, 'x3 total');
  const pinned = probe((s) => { s.objects[0].reach = 100; });
  assert.ok(Math.abs(pinned - -0.5 * (1 - 50 / 100)) < 1e-6);
  assert.equal(probe((s) => { s.objects[0].reach = 40; }), 0, 'beyond pinned reach');
  const nul = probe((s) => { s.objects[0].reach = null; s.materials[0].reach = 100; });
  assert.ok(Math.abs(nul - pinned) < 1e-6, 'null follows the material');
});

test('Attraction radius: while > 0 it overrides EVERY object reach (pinned + material); 0 restores them live', () => {
  const str = 100, r = 20, d = r + 50; // particle 70 from the centre, 50 from the edge
  const probe = (mut) => {
    const s = mkState(str); s.materials[0].strengths = [0.5]; s.materials[0].reach = 200; s.objects[0].radius = r;
    mut(s);
    const sim = mkSim(800 + d, 500, 0, 0); sim.step(DT, s);
    return sim.vx[0] / (str * DT);
  };
  // off (0): the material reach 200 governs, same as before the feature existed
  assert.ok(Math.abs(probe(() => {}) - -0.5 * (1 - 50 / 200)) < 1e-6, 'off = material reach');
  // on: gA replaces the material reach (factor 1 - 50/100, NOT 1 - 50/200)
  assert.ok(Math.abs(probe((s) => { s.world.attractionRadius = 100; }) - -0.5 * (1 - 50 / 100)) < 1e-6, 'gA overrides material');
  // on: gA also beats a PINNED object reach, both widening (40 -> force appears) and narrowing (200 -> force vanishes)
  assert.ok(Math.abs(probe((s) => { s.world.attractionRadius = 100; s.objects[0].reach = 40; }) - -0.5 * (1 - 50 / 100)) < 1e-6, 'gA beats a pinned reach');
  assert.equal(probe((s) => { s.world.attractionRadius = 40; }), 0, 'gA smaller than the edge distance kills the field');
  // live toggle in ONE sim: 40 (beyond reach, nothing) -> 0 (material reach 200 takes effect again)
  const s = mkState(str); s.materials[0].strengths = [0.5]; s.materials[0].reach = 200; s.objects[0].radius = r;
  const sim = mkSim(800 + d, 500, 0, 0);
  s.world.attractionRadius = 40; sim.step(DT, s);
  assert.equal(sim.vx[0], 0, 'gA 40: beyond reach');
  s.world.attractionRadius = 0; sim.step(DT, s);
  assert.ok(Math.abs(sim.vx[0] - -0.5 * (1 - 50 / 200) * str * DT) < 1e-6, 'gA back to 0: material reach restored, vx=' + sim.vx[0]);
});

test('sanitize: attractionRadius round-trips, clamps 0..2000, garbage -> 0', () => {
  const mk = (v) => { const s = L.defaultState(); s.world.attractionRadius = v; return L.sanitizeState(JSON.parse(JSON.stringify(s))).world.attractionRadius; };
  assert.equal(mk(123), 123);
  assert.equal(mk(500), 500, 'big fields allowed (no low ceiling)');
  assert.equal(mk(5000), 2000, 'clamped to the max');
  assert.equal(mk(-5), 0, 'negative clamped to 0');
  for (const bad of ['abc', null, '', true, NaN, undefined]) assert.equal(mk(bad), 0, 'garbage ' + String(bad));
  const old = JSON.parse(JSON.stringify(L.defaultState())); delete old.world.attractionRadius;
  assert.equal(L.sanitizeState(old).world.attractionRadius, 0, 'old saves default to off');
});

test('live edit: two objects share a material; editing it changes both forces next step (no reload)', () => {
  const s = mkState(100); s.materials[0].strengths = [0.2];
  s.objects.push({ x: 300, y: 500, radius: 40, mat: 0, strengthMult: 1, reach: null });
  const sim = new L.Sim(CONFIG, () => 0.5);
  sim.n = 2; sim.type[0] = sim.type[1] = 0; sim.vx[0] = sim.vx[1] = sim.vy[0] = sim.vy[1] = 0;
  const run = () => { sim.x[0] = 880; sim.y[0] = 500; sim.x[1] = 380; sim.y[1] = 500; sim.vx[0] = sim.vx[1] = 0; sim.step(DT, s); return [sim.vx[0], sim.vx[1]]; };
  const a = run();
  s.materials[0].strengths[0] = 0.8;
  const b = run();
  assert.ok(Math.abs(b[0] / a[0] - 4) < 1e-6 && Math.abs(b[1] / a[1] - 4) < 1e-6);
  s.materials[0].strengthMult = 0; assert.deepEqual(run(), [0, 0]);
  s.materials[0].strengthMult = 1; s.materials[0].reach = 1; assert.deepEqual(run(), [0, 0]);
});

test('materials: add/remove keeps strengths length == groups; removal reassigns objects; last is protected', () => {
  const s = L.defaultState();
  L.addMaterial(s); L.addMaterial(s); L.addMaterial(s); L.addMaterial(s);
  L.addObject(s); L.addObject(s); L.addObject(s);
  s.objects[0].mat = 2; s.objects[1].mat = 1; s.objects[2].mat = 3;
  L.addGroup(s);
  for (const m of s.materials) assert.equal(m.strengths.length, 6);
  L.removeGroup(s, 0);
  for (const m of s.materials) assert.equal(m.strengths.length, s.groups.length);
  assert.ok(L.removeMaterial(s, 1)); // objects on 1 -> first; on 2 -> shift to 1; on 3 -> shift to 2
  assert.deepEqual(s.objects.map((o) => o.mat), [1, 0, 2]);
  assert.ok(L.removeMaterial(s, 0)); assert.ok(L.removeMaterial(s, 0));
  assert.equal(s.materials.length, 1);
  assert.ok(s.objects.every((o) => o.mat === 0));
  assert.equal(L.removeMaterial(s, 0), false); assert.equal(s.materials.length, 1);
  const e = L.defaultState(); L.addObject(e); // auto-creates the default material
  assert.equal(e.materials.length, 1); assert.equal(e.objects[0].mat, 0);
  assert.ok(e.materials[0].strengths.every((v) => v === 0) && e.materials[0].reach === 150 && e.materials[0].strengthMult === 1);
  assert.ok(L.removeObject(e, 0)); assert.ok(!L.removeObject(e, 9));
});

test('addObject: staggered, never stacked, default radius 40, inside the world', () => {
  const s = L.defaultState();
  for (let i = 0; i < 20; i++) L.addObject(s);
  const seen = new Set();
  for (const o of s.objects) {
    assert.equal(o.radius, 40);
    assert.ok(o.x >= 0 && o.x <= CONFIG.WORLD_W && o.y >= 0 && o.y <= CONFIG.WORLD_H);
    const key = o.x + ',' + o.y; assert.ok(!seen.has(key)); seen.add(key);
  }
});
