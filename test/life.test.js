'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG } = L;

function rng(seed) { // deterministic so failures reproduce
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('force: repels at close range for every matrix value', () => {
  for (const a of [-1, -0.5, 0, 0.5, 1]) {
    for (let r = 0.001; r < CONFIG.REPEL_CORE - 1e-6; r += 0.01) {
      assert.ok(L.force(r, a) < 0, `r=${r} a=${a} should repel`);
    }
  }
  assert.equal(L.force(0, 1), -1);
});

test('force: core repulsion is independent of the matrix value', () => {
  assert.equal(L.force(0.1, 1), L.force(0.1, -1));
});

test('force: continuous on [0,1+] and zero at both joins and beyond range', () => {
  const beta = CONFIG.REPEL_CORE;
  for (const a of [-1, 0.3, 1]) {
    assert.ok(Math.abs(L.force(beta, a)) < 1e-12, 'zero at core edge');
    assert.ok(Math.abs(L.force(1, a)) < 1e-12, 'zero at radius');
    assert.equal(L.force(1.5, a), 0);
    // Lipschitz bound: slope is at most max(1/beta, 2a/(1-beta)) so no jumps anywhere.
    const h = 1e-4, maxSlope = Math.max(1 / beta, 2 / (1 - beta)) * 1.01;
    for (let r = 0; r < 1.1; r += h) {
      assert.ok(Math.abs(L.force(r + h, a) - L.force(r, a)) <= maxSlope * h + 1e-12, `jump near r=${r}`);
    }
  }
});

test('force: sign outside core follows the matrix value', () => {
  const mid = (1 + CONFIG.REPEL_CORE) / 2;
  assert.ok(L.force(mid, 0.7) > 0);
  assert.ok(L.force(mid, -0.7) < 0);
  assert.equal(L.force(mid, 0), 0);
});

test('matrix is asymmetric: A pulled by B does not pull B toward A', () => {
  const state = {
    groups: [{ name: 'A', color: '#fff', count: 0 }, { name: 'B', color: '#fff', count: 0 }],
    matrix: [[0, 1], [0, 0]], // A is pulled by B only
    world: { radius: 100, friction: 1, strength: 500 },
  };
  state.matrix[0][1] = 1;
  assert.equal(state.matrix[1][0], 0);
  const sim = new L.Sim(CONFIG, rng(1));
  sim.n = 2;
  sim.x[0] = 500; sim.y[0] = 500; sim.type[0] = 0; // A
  sim.x[1] = 560; sim.y[1] = 500; sim.type[1] = 1; // B, in the attraction lobe (r=0.6)
  sim.vx.fill(0); sim.vy.fill(0);
  sim.step(1 / 60, state);
  assert.ok(sim.vx[0] > 0, 'A accelerates toward B');
  assert.equal(sim.vx[1], 0, 'B feels nothing from A (cell B,A = 0)');
  state.matrix[0][1] = 0; state.matrix[1][0] = 1; // flip: now only B chases A
  sim.vx.fill(0);
  sim.step(1 / 60, state);
  assert.equal(sim.vx[0], 0);
  assert.ok(sim.vx[1] < 0);
});

test('spatial hash returns the same neighbours as brute force (incl. wraparound)', () => {
  const W = 400, H = 300, radius = 60, n = 250, r = rng(7);
  const x = new Float32Array(n), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { x[i] = r() * W; y[i] = r() * H; }
  // force some pairs across the seams
  x[0] = 2; y[0] = 3; x[1] = W - 4; y[1] = H - 5;
  const g = new L.Grid();
  g.build(x, y, n, radius, W, H);
  assert.ok(g.cols >= 3 && g.rows >= 3);
  for (let i = 0; i < n; i++) {
    const brute = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      let dx = Math.abs(x[j] - x[i]), dy = Math.abs(y[j] - y[i]);
      dx = Math.min(dx, W - dx); dy = Math.min(dy, H - dy);
      if (dx * dx + dy * dy < radius * radius) brute.push(j);
    }
    assert.deepEqual(g.query(i, x, y, radius, W, H).sort((a, b) => a - b), brute, `particle ${i}`);
  }
  assert.ok(g.query(0, x, y, radius, W, H).includes(1), 'seam pair found');
});

test('spatial hash with a tiny grid (<3 cells) does not double count', () => {
  const W = 100, H = 100, radius = 60, n = 40, r = rng(3);
  const x = new Float32Array(n), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { x[i] = r() * W; y[i] = r() * H; }
  const g = new L.Grid(); g.build(x, y, n, radius, W, H);
  for (let i = 0; i < n; i++) {
    const res = g.query(i, x, y, radius, W, H);
    assert.equal(new Set(res).size, res.length);
  }
});

function assertSquare(state) {
  const n = state.groups.length;
  assert.equal(state.matrix.length, n);
  for (const row of state.matrix) assert.equal(row.length, n);
}

test('addGroup grows the matrix: new cross cells neutral, self mildly negative', () => {
  const s = L.defaultState();
  const before = JSON.stringify(s.matrix);
  const i = L.addGroup(s);
  assert.equal(i, 5);
  assertSquare(s);
  assert.equal(s.groups[i].count, CONFIG.NEW_GROUP_COUNT);
  assert.match(s.groups[i].color, /^#[0-9a-f]{6}$/);
  for (let k = 0; k < i; k++) { assert.equal(s.matrix[i][k], 0); assert.equal(s.matrix[k][i], 0); }
  assert.ok(s.matrix[i][i] < 0 && s.matrix[i][i] >= -0.3);
  assert.equal(JSON.stringify(s.matrix.slice(0, 5).map((r) => r.slice(0, 5))), before, 'old cells untouched');
  assert.equal(new Set(s.groups.map((g) => g.name)).size, s.groups.length, 'unique names');
});

test('removeGroup drops row+column and keeps remaining values aligned', () => {
  const s = L.defaultState();
  const orig = s.matrix.map((r) => r.slice());
  assert.ok(L.removeGroup(s, 2));
  assertSquare(s);
  assert.equal(s.groups.length, 4);
  const keep = [0, 1, 3, 4];
  keep.forEach((a, ia) => keep.forEach((b, ib) => assert.equal(s.matrix[ia][ib], orig[a][b])));
  assert.equal(L.removeGroup(s, 99), false);
  assert.equal(L.removeGroup(s, -1), false);
  while (s.groups.length) L.removeGroup(s, 0);
  assert.deepEqual(s.matrix, []);
  assert.equal(L.addGroup(s), 0); // add after emptying still works
  assertSquare(s);
});

test('sim particles follow add/remove group and count edits in place', () => {
  const s = L.defaultState();
  const sim = new L.Sim(CONFIG, rng(5));
  sim.sync(s.groups);
  const count = (t) => { let c = 0; for (let i = 0; i < sim.n; i++) if (sim.type[i] === t) c++; return c; };
  assert.equal(sim.n, 1500);
  s.groups[1].count = 10; sim.sync(s.groups);
  assert.equal(count(1), 10); assert.equal(count(0), 300);
  s.groups[1].count = 500; sim.sync(s.groups);
  assert.equal(count(1), 500);
  sim.removeGroup(0); L.removeGroup(s, 0);
  assert.equal(sim.n, 4 * 300 + 200);
  for (let t = 0; t < 4; t++) assert.equal(count(t), s.groups[t].count);
  for (let i = 0; i < sim.n; i++) assert.ok(sim.type[i] < s.groups.length);
  for (let k = 0; k < 5; k++) sim.step(1 / 60, s); // no crash after removal
  const t = L.addGroup(s); sim.sync(s.groups);
  assert.equal(count(t), CONFIG.NEW_GROUP_COUNT);
});

test('sim stays finite, in-bounds and survives a huge frame gap', () => {
  const s = L.defaultState();
  const sim = new L.Sim(CONFIG, rng(9));
  sim.sync(s.groups);
  for (let k = 0; k < 30; k++) sim.step(k === 10 ? 30 : 1 / 60, s); // 30s tab-switch spike
  for (let i = 0; i < sim.n; i++) {
    assert.ok(Number.isFinite(sim.x[i] + sim.y[i] + sim.vx[i] + sim.vy[i]));
    assert.ok(sim.x[i] >= 0 && sim.x[i] <= CONFIG.WORLD_W && sim.y[i] >= 0 && sim.y[i] <= CONFIG.WORLD_H);
  }
});

test('sanitizeState rejects garbage and clamps out-of-range values', () => {
  assert.equal(L.sanitizeState(null), null);
  assert.equal(L.sanitizeState({ groups: [{}], matrix: [] }), null);
  assert.equal(L.sanitizeState({ groups: [{}], matrix: [[1, 2]] }), null);
  const s = L.sanitizeState({ groups: [{ name: 'x', color: 'red', count: 99999 }], matrix: [[5]], world: { radius: -3 } });
  assert.equal(s.groups[0].count, CONFIG.MAX_COUNT);
  assert.equal(s.groups[0].color, '#888888');
  assert.equal(s.matrix[0][0], 1);
  assert.equal(s.world.radius, CONFIG.WORLD_LIMITS.radius.min);
  const d = L.defaultState();
  assert.deepEqual(L.sanitizeState(JSON.parse(JSON.stringify(d))), d);
});

// Headless stand-in for "watch the canvas for 15 s": measures structure, not pixels.
test('default preset forms moving structures within 15 s (not gas, blob or frozen)', () => {
  const s = L.defaultState();
  const sim = new L.Sim(CONFIG, rng(1));
  sim.sync(s.groups);
  const start = { x: Float32Array.from(sim.x.subarray(0, sim.n)), y: Float32Array.from(sim.y.subarray(0, sim.n)) };
  for (let k = 0; k < 15 * 60; k++) sim.step(1 / 60, s);
  const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H, n = sim.n, link = s.world.radius * 0.45;
  const g = new L.Grid(); g.build(sim.x, sim.y, n, link, W, H);
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let i = 0; i < n; i++) for (const j of g.query(i, sim.x, sim.y, link, W, H)) parent[find(i)] = find(j);
  const sizes = new Map();
  for (let i = 0; i < n; i++) sizes.set(find(i), (sizes.get(find(i)) || 0) + 1);
  const big = [...sizes.values()].filter((v) => v >= 15);
  const largest = Math.max(...sizes.values()) / n;
  const inStructures = big.reduce((a, b) => a + b, 0) / n;
  let speed = 0; for (let i = 0; i < n; i++) speed += Math.hypot(sim.vx[i], sim.vy[i]);
  speed /= n;
  assert.ok(big.length >= 3, `expected several structures, got ${big.length}`);
  assert.ok(inStructures > 0.6, `most particles should be in structures, got ${inStructures}`);
  assert.ok(largest < 0.4, `no single blob, largest=${largest}`);
  assert.ok(speed > 5, `must not be frozen, speed=${speed}`);
  assert.ok(speed < 300, `must not be jittering wildly, speed=${speed}`);
});

test('optimised hot loop matches the reference force() at many distances', () => {
  const radius = 90, strength = 400, dt = 1 / 60;
  for (const a of [-1, -0.4, 0.8]) {
    for (let d = 2; d < 100; d += 3.7) {
      const state = {
        groups: [{ name: 'A', color: '#fff', count: 0 }, { name: 'B', color: '#fff', count: 0 }],
        matrix: [[0, a], [0, 0]], world: { radius, friction: 0, strength },
      };
      const sim = new L.Sim(CONFIG, rng(1));
      sim.n = 2;
      sim.x[0] = 700; sim.y[0] = 400; sim.type[0] = 0;
      sim.x[1] = 700 + d; sim.y[1] = 400; sim.type[1] = 1;
      sim.vx.fill(0); sim.vy.fill(0);
      sim.step(dt, state);
      // force > 0 pulls A toward B (+x)
      const expected = L.force(d / radius, a) * strength * dt;
      assert.ok(Math.abs(sim.vx[0] - expected) < 1e-3 * Math.max(1, Math.abs(expected)) + 1e-3, `d=${d} a=${a}: ${sim.vx[0]} vs ${expected}`);
    }
  }
});

test('particles interact across the world seam (torus)', () => {
  const state = {
    groups: [{ name: 'A', color: '#fff', count: 0 }, { name: 'B', color: '#fff', count: 0 }],
    matrix: [[0, 1], [0, 0]], world: { radius: 100, friction: 0, strength: 500 },
  };
  const sim = new L.Sim(CONFIG, rng(1));
  sim.n = 2;
  sim.x[0] = 10; sim.y[0] = 500; sim.type[0] = 0;
  sim.x[1] = CONFIG.WORLD_W - 50; sim.y[1] = 500; sim.type[1] = 1; // 60 away through the seam
  sim.vx.fill(0); sim.vy.fill(0);
  sim.step(1 / 60, state);
  assert.ok(sim.vx[0] < 0, 'A is pulled left, through the left edge, toward B');
});

test('matrix values always land on the 0.05 grid', () => {
  for (let i = -1200; i <= 1200; i++) {
    const v = i / 1000 + 1e-4;
    const q = L.quantizeCell(v);
    assert.ok(q >= -1 && q <= 1);
    assert.equal(q, Math.round(q * 20) / 20, `${v} -> ${q} off grid`);
    assert.ok(!Object.is(q, -0));
  }
  assert.equal(L.quantizeCell(-0.34), -0.35);
  assert.equal(L.quantizeCell(0.02), 0);
  assert.equal(L.quantizeCell(0.03), 0.05);
  assert.equal(L.quantizeCell(5), 1);
  assert.equal(L.quantizeCell(NaN), 0);
  // loaded (possibly old, off-grid) saves are snapped too; the preset is already on-grid
  assert.deepEqual(L.sanitizeState({ groups: [{}], matrix: [[0.37]] }).matrix, [[0.35]]);
  const d = L.defaultState();
  assert.deepEqual(d.matrix.map((r) => r.map(L.quantizeCell)), d.matrix);
});

// ---- world caps ------------------------------------------------------------
function twoWorld(extra) {
  return { groups: [{ name: 'A', color: '#fff', count: 0 }], matrix: [[0]], world: Object.assign({ radius: 100, friction: 0, strength: 500 }, extra) };
}

test('max speed clamps velocity magnitude, and is a no-op with "no max"', () => {
  const run = (extra) => {
    const sim = new L.Sim(CONFIG, rng(1));
    sim.n = 1; sim.x[0] = 500; sim.y[0] = 500; sim.vx[0] = 300; sim.vy[0] = 400; // |v| = 500
    sim.step(1 / 60, twoWorld(extra));
    return Math.hypot(sim.vx[0], sim.vy[0]);
  };
  assert.ok(Math.abs(run({ noMaxSpeed: false, maxSpeed: 120 }) - 120) < 1e-3);
  assert.ok(run({ noMaxSpeed: false, maxSpeed: 900 }) > 499, 'below the cap nothing changes');
  assert.ok(Math.abs(run({ noMaxSpeed: true, maxSpeed: 120 }) - 500) < 1e-3);
  assert.ok(Math.abs(run({}) - 500) < 1e-3);
});

// The pairwise push reads each particle's PREVIOUS-step rho (sim.rho), so tests seed it directly.
// Particle 0 sits at (500,500); the others are placed at offsets from it, all inside the full-weight zone.
function densDelta(offsets, rho0, extra, K) {
  const run = (w) => {
    const old = CONFIG.PUSH_MAX;
    if (K !== undefined) CONFIG.PUSH_MAX = K;
    try {
      const sim = new L.Sim(CONFIG, rng(1));
      sim.n = offsets.length + 1; sim.x[0] = 500; sim.y[0] = 500; sim.rho[0] = rho0;
      offsets.forEach(([dx, dy], k) => { sim.x[k + 1] = 500 + dx; sim.y[k + 1] = 500 + dy; });
      sim.step(1 / 60, twoWorld(w));
      return [sim.vx[0], sim.vy[0]];
    } finally { CONFIG.PUSH_MAX = old; }
  };
  const base = run({}), on = run(extra);
  return [on[0] - base[0], on[1] - base[1]];
}

test('pairwise excess push points away from each specific neighbour, not the mean', () => {
  const A = [30, 0], B = [0, 40];
  const capped = { noMaxDensity: false, maxDensity: 4 };
  const [ax, ay] = densDelta([A], 10, capped);
  const [bx, by] = densDelta([B], 10, capped);
  const [sx, sy] = densDelta([A, B], 10, capped);
  assert.ok(ax < 0 && Math.abs(ay) < 1e-9, 'A is at +x: pushed along -x only');
  assert.ok(by < 0 && Math.abs(bx) < 1e-9, 'B is at +y: pushed along -y only');
  assert.ok(Math.abs(sx - ax) < 1e-9 && Math.abs(sy - by) < 1e-9, 'each neighbour contributes its own independent push');
  // Expected magnitude: strength * dt * PUSH_MAX * ex / (ex + PUSH_SOFTEN) / rho * c, c = 1 well inside the radius.
  const ex = 10 - 4, exp = 500 * (1 / 60) * CONFIG.PUSH_MAX * ex / (ex + CONFIG.PUSH_SOFTEN) / 10;
  assert.ok(Math.abs(ax + exp) < 1e-6 * exp, 'magnitude matches the saturating law');
});

test('pairwise push does not cancel in a symmetric clump: opposite neighbours both repel', () => {
  // The mean direction of two opposite neighbours is ~0, so the old single-vector push vanished here.
  // Seeding the two OUTER particles over the cap, each is pushed away from the centre one.
  const mk = (w) => {
    const sim = new L.Sim(CONFIG, rng(1));
    sim.n = 3; sim.x[0] = 500; sim.y[0] = 500; sim.x[1] = 530; sim.y[1] = 500; sim.x[2] = 470; sim.y[2] = 500;
    sim.rho[1] = 10; sim.rho[2] = 10;
    sim.step(1 / 60, twoWorld(w));
    return sim;
  };
  const on = mk({ noMaxDensity: false, maxDensity: 4 }), base = mk({});
  assert.ok(on.vx[1] > base.vx[1] && on.vx[2] < base.vx[2], 'pushed outward, away from the centre');
});

test('density push is exactly zero at or below the cap and when rho is unknown; scales with PUSH_MAX', () => {
  const offs = [[30, 0], [20, 10], [25, -8]];
  for (const cap of [10, 12, 50]) {
    assert.deepEqual(densDelta(offs, 10, { noMaxDensity: false, maxDensity: cap }), [0, 0], 'rho <= cap -> no force (cap ' + cap + ')');
  }
  assert.deepEqual(densDelta(offs, 0, { noMaxDensity: false, maxDensity: 1 }), [0, 0], 'no stored rho (frame 1) -> no push');
  assert.deepEqual(densDelta(offs, 10, { noMaxDensity: true, maxDensity: 1 }), [0, 0], '"no max" disables it');
  const c = { noMaxDensity: false, maxDensity: 4 };
  const d1 = densDelta(offs, 10, c, 10), d2 = densDelta(offs, 10, c, 20);
  assert.ok(Math.abs(d2[0] - 2 * d1[0]) < 1e-4 && Math.abs(d2[1] - 2 * d1[1]) < 1e-4, 'linear in PUSH_MAX');
  const more = densDelta(offs, 10, { noMaxDensity: false, maxDensity: 1 }, 10);
  assert.ok(Math.hypot(...more) > Math.hypot(...d1), 'grows with the excess');
});

test('density push saturates: total per-particle force is bounded as rho grows', () => {
  // One-sided cluster of n neighbours (all at +x, within full-weight range) so the pushes add up; seeded rho = n, cap 10.
  const total = (n) => {
    const offs = [];
    for (let k = 0; k < n; k++) offs.push([20 + (k % 7), (k % 5) - 2]);
    return Math.hypot(...densDelta(offs, n, { noMaxDensity: false, maxDensity: 10 }));
  };
  const f20 = total(20), f40 = total(40), f160 = total(160);
  assert.ok(f40 < 1.5 * f20, 'rho 4x cap < 1.5x force of rho 2x cap: ' + f40 + ' vs ' + f20);
  const ceil = 500 / 60 * CONFIG.PUSH_MAX;
  assert.ok(f160 < ceil && f160 > f40, 'bounded by the PUSH_MAX ceiling: ' + f160 + ' < ' + ceil);
  assert.ok(total(11) < total(12) && total(10) === 0, 'smooth rise from zero at the cap');
});

test('density push is symmetric-crowd neutral and continuous across the radius edge', () => {
  // A neighbour sliding across the radius edge must not change the push abruptly.
  const push = (d) => {
    const mk = (extra) => {
      const sim = new L.Sim(CONFIG, rng(1));
      sim.n = 3; sim.x[0] = 500; sim.y[0] = 500;
      sim.x[1] = 540; sim.y[1] = 500; sim.x[2] = 500 + d; sim.y[2] = 540;
      sim.step(1 / 60, twoWorld(extra));
      return sim.vy[0];
    };
    return mk({ noMaxDensity: false, maxDensity: 1 }) - mk({});
  };
  const a = push(99.9), b = push(100.1);
  assert.ok(Math.abs(a - b) < 0.5, `no popping at the edge (${a} vs ${b})`);
});

test('sanitizeState defaults missing cap fields to "no max"; old saves load cleanly', () => {
  const s = L.sanitizeState({ groups: [{ name: 'Ember', color: '#ff6b5b', count: 300 }], matrix: [[0.5]], world: { radius: 70, friction: 5, strength: 150 } });
  assert.equal(s.world.noMaxDensity, true);
  assert.equal(s.world.noMaxSpeed, true);
  assert.equal(s.world.maxDensity, CONFIG.DEFAULT_MAX_DENSITY);
  assert.equal(s.world.maxSpeed, CONFIG.DEFAULT_MAX_SPEED);
  const t = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { noMaxDensity: false, maxDensity: 12.7, noMaxSpeed: false, maxSpeed: 9999 } });
  assert.deepEqual([t.world.noMaxDensity, t.world.maxDensity, t.world.noMaxSpeed, t.world.maxSpeed], [false, 13, false, 9999]);
  const big = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { noMaxDensity: false, maxDensity: 5000, noMaxSpeed: false, maxSpeed: 50000 } });
  assert.deepEqual([big.world.noMaxDensity, big.world.maxDensity, big.world.noMaxSpeed, big.world.maxSpeed], [false, 5000, false, 50000], 'no ceiling');
  for (const bad of [0, 0.5, -3, 'abc', null, NaN, Infinity]) {
    const g = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { noMaxDensity: false, maxDensity: bad, noMaxSpeed: false, maxSpeed: bad } });
    assert.deepEqual([g.world.noMaxDensity, g.world.maxDensity, g.world.noMaxSpeed, g.world.maxSpeed], [true, CONFIG.DEFAULT_MAX_DENSITY, true, CONFIG.DEFAULT_MAX_SPEED], 'garbage -> no max: ' + bad);
  }
  const d = L.defaultState();
  assert.equal(d.world.noMaxDensity && d.world.noMaxSpeed, true);
});

// ---- hold-to-reset defaults ---------------------------------------------------
test('factory defaults: preset groups use the preset, user groups use creation values', () => {
  const st = L.defaultState();
  const u = L.addGroup(st, rng(5));
  assert.equal(L.defaultCount(st.groups[0]), 300);
  assert.equal(L.defaultCount(st.groups[u]), CONFIG.NEW_GROUP_COUNT);
  assert.equal(L.defaultCell(st.groups, 1, 2), L.defaultState().matrix[1][2]);
  assert.equal(L.defaultCell(st.groups, u, u), CONFIG.NEW_GROUP_SELF);
  assert.equal(L.defaultCell(st.groups, 0, u), CONFIG.NEW_GROUP_CROSS);
  assert.equal(st.groups[u].defColor, st.groups[u].color);
  // identity survives removing an earlier group and a save/load round trip
  L.removeGroup(st, 0);
  const back = L.sanitizeState(JSON.parse(JSON.stringify(st)));
  assert.equal(L.defaultCell(back.groups, 0, 1), L.defaultState().matrix[1][2]);
  assert.equal(back.groups[0].defColor, '#6fdc8c');
});

test('old saves (no preset field) recognise shipped groups by name', () => {
  const s = L.sanitizeState({ groups: [{ name: 'Tide', color: '#123456', count: 5 }, { name: 'Mine', color: '#654321', count: 5 }], matrix: [[0, 0], [0, 0]] });
  assert.equal(s.groups[0].preset, 2);
  assert.equal(s.groups[0].defColor, '#5ab0ff');
  assert.equal(s.groups[1].preset, -1);
  assert.equal(s.groups[1].defColor, '#654321');
});

test('max density cap 12 at factory defaults actually reduces crowding; cap off does not', () => {
  const run = (cap) => {
    const st = L.defaultState();
    if (cap) { st.world.noMaxDensity = false; st.world.maxDensity = cap; }
    const sim = new L.Sim(CONFIG, rng(7));
    sim.sync(st.groups);
    for (let s = 0; s < 600; s++) sim.step(1 / 60, st); // 10 sim-seconds
    const R = st.world.radius, e = 0.1 * R;
    let tot = 0;
    for (let i = 0; i < sim.n; i++) {
      for (let j = 0; j < sim.n; j++) {
        if (i === j) continue;
        let dx = Math.abs(sim.x[j] - sim.x[i]), dy = Math.abs(sim.y[j] - sim.y[i]);
        if (dx > CONFIG.WORLD_W / 2) dx = CONFIG.WORLD_W - dx;
        if (dy > CONFIG.WORLD_H / 2) dy = CONFIG.WORLD_H - dy;
        const d = Math.hypot(dx, dy);
        if (d < R) tot += Math.min(1, (R - d) / e);
      }
    }
    assert.ok(Number.isFinite(tot));
    return tot / sim.n;
  };
  assert.ok(run(12) < 18, 'capped: mean soft band density stays near the cap');
  assert.ok(run(0) > 18, 'uncapped: clumps grow past it');
});

test('density cap 12 steady state: the tail collapses, not just the mean; loose cap and cap off behave', () => {
  const run = (cap) => {
    const st = L.defaultState();
    if (cap) { st.world.noMaxDensity = false; st.world.maxDensity = cap; }
    const sim = new L.Sim(CONFIG, rng(7));
    sim.sync(st.groups);
    let maxv = 0;
    for (let s = 0; s < 600; s++) {
      sim.step(1 / 60, st);
      for (let i = 0; i < sim.n; i++) maxv = Math.max(maxv, Math.hypot(sim.vx[i], sim.vy[i]));
    }
    const R = st.world.radius, e = 0.1 * R, r = [];
    for (let i = 0; i < sim.n; i++) {
      let t = 0;
      for (let j = 0; j < sim.n; j++) {
        if (i === j) continue;
        let dx = Math.abs(sim.x[j] - sim.x[i]), dy = Math.abs(sim.y[j] - sim.y[i]);
        if (dx > CONFIG.WORLD_W / 2) dx = CONFIG.WORLD_W - dx;
        if (dy > CONFIG.WORLD_H / 2) dy = CONFIG.WORLD_H - dy;
        const d = Math.hypot(dx, dy);
        if (d < R) t += Math.min(1, (R - d) / e);
      }
      r.push(t);
    }
    assert.ok(Number.isFinite(maxv));
    r.sort((a, b) => a - b);
    return { mean: r.reduce((a, b) => a + b, 0) / r.length, p90: r[Math.floor(r.length * 0.9)], max: r[r.length - 1], maxv };
  };
  const off = run(0), tight = run(12), loose = run(60);
  assert.ok(tight.mean <= 13, 'mean at/just below the cap: ' + tight.mean);
  assert.ok(tight.p90 <= 14, 'p90 collapsed (was 14-16 with the mean-vector push): ' + tight.p90);
  assert.ok(tight.max <= 17, 'max collapsed (was 19-25): ' + tight.max);
  assert.ok(tight.maxv < off.maxv * 5, 'smooth: peak speed same order as no cap: ' + tight.maxv + ' vs ' + off.maxv);
  assert.ok(loose.mean > 20 && loose.max > 50, 'loose cap: big clusters survive: ' + JSON.stringify(loose));
  assert.ok(off.mean > 18 && off.max > 50, 'cap off: clumps grow');
});

test('stress: strong self-attraction blob under a density cap settles (no boom-reform pulsing)', () => {
  const run = (cap) => {
    const st = L.defaultState();
    st.groups[0].count = 1000; st.matrix[0][0] = 0.9;
    if (cap) { st.world.noMaxDensity = false; st.world.maxDensity = cap; }
    const sim = new L.Sim(CONFIG, rng(3));
    sim.sync(st.groups);
    let peak = 0; const rhos = [];
    for (let s = 0; s < 1200; s++) { // 20 sim-seconds
      sim.step(1 / 60, st);
      for (let i = 0; i < sim.n; i++) peak = Math.max(peak, Math.hypot(sim.vx[i], sim.vy[i]));
      if (cap && s % 60 === 59) { let m = 0; for (let i = 0; i < sim.n; i++) m += sim.rho[i]; rhos.push(m / sim.n); }
    }
    return { peak, rhos };
  };
  const off = run(0), on = run(40);
  assert.ok(on.peak < 2 * off.peak, 'peak |v| within 2x of cap off: ' + on.peak + ' vs ' + off.peak);
  const late = on.rhos.slice(-10), mean = late.reduce((a, b) => a + b) / late.length;
  assert.ok(Math.max(...late) - Math.min(...late) < 0.1 * mean, 'late mean rho steady: ' + late.join(','));
});
