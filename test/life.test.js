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

// ---- density force ---------------------------------------------------------
// Two particles d apart with chosen previous-step soft counts; returns [dvx0, dvx1] from the density force alone.
function densPair(d, c0, c1, S) {
  const run = (str) => {
    const sim = new L.Sim(CONFIG, rng(1));
    sim.n = 2; sim.x[0] = 500; sim.y[0] = 500; sim.x[1] = 500 + d; sim.y[1] = 500;
    sim.dens[0] = c0; sim.dens[1] = c1;
    sim.step(1 / 60, twoWorld({ radius: 100, densityRadius: 60, densityStrength: str }));
    return [sim.vx[0], sim.vx[1]];
  };
  const a = run(S), b = run(0);
  return [a[0] - b[0], a[1] - b[1]];
}

test('density stacking: pair force scales like 1 + (c0 + c1)/2 for the same geometry', () => {
  const base = densPair(20, 0, 0, 3)[0];
  assert.ok(base < 0);
  for (const [c0, c1] of [[4, 4], [2, 6], [10, 0], [0.5, 1.5]]) {
    const got = densPair(20, c0, c1, 3)[0];
    assert.ok(Math.abs(got / base - (1 + (c0 + c1) / 2)) < 1e-3, `${c0},${c1}: ${got / base}`);
  }
});

test('density stacking: equal and opposite when the two particles have different counts', () => {
  for (const [c0, c1] of [[0, 9], [7, 1], [3, 3]]) {
    const [a, b] = densPair(25, c0, c1, 3);
    assert.ok(Math.abs(a + b) < 1e-4 * Math.abs(a), `${c0},${c1}: ${a} vs ${b}`);
  }
});

test('density stacking: still exactly 0 at the edge even with huge counts; rises smoothly as a neighbour enters', () => {
  assert.equal(densPair(60, 50, 50, 3)[0], 0);
  let prev = 0;
  for (let d = 60; d > 40; d -= 0.5) { // neighbour walking in from the edge
    const f = Math.abs(densPair(d, 5, 5, 3)[0]);
    assert.ok(f >= prev - 1e-9 && f - prev < 0.2 * 5 * 3 * 500 / 60 * 0.5 / 60 * 7, 'monotone, no jump at d=' + d);
    prev = f;
  }
});

test('density stacking: the soft count is measured from the pair loop, continuous at the edge, and cleared when off', () => {
  const measure = (d, S) => {
    const sim = new L.Sim(CONFIG, rng(1));
    sim.n = 2; sim.x[0] = 500; sim.y[0] = 500; sim.x[1] = 500 + d; sim.y[1] = 500;
    sim.dens[0] = sim.dens[1] = 9;
    sim.step(1 / 60, twoWorld({ radius: 20, densityRadius: 60, densityStrength: S }));
    return sim.dens[0];
  };
  assert.equal(measure(15, 3), 1, 'inner half counts fully');
  assert.ok(Math.abs(measure(45, 3) - 0.5) < 1e-6, 'outer half fades linearly: d=0.75R -> 0.5');
  assert.equal(measure(60, 3), 0, 'weight 0 at the edge');
  assert.ok(measure(59.9, 3) < 0.01, 'no pop as it crosses');
  assert.equal(measure(15, 0), 0, 'strength 0 clears stale counts');
});

test('density stacking: a neighbour at mid-radius still gives a multiplier well above 1 (soft count not collapsed)', () => {
  // Regression: weighting the count by (1 - d/R) gave 0.5 here and ~0.07 for a settled blob's edge neighbours.
  const measure = (d) => {
    const sim = new L.Sim(CONFIG, rng(1));
    sim.n = 2; sim.x[0] = 500; sim.y[0] = 500; sim.x[1] = 500 + d; sim.y[1] = 500;
    sim.step(1 / 60, twoWorld({ radius: 20, densityRadius: 60, densityStrength: 3 }));
    return sim.dens[0];
  };
  assert.equal(measure(30), 1);
  const mult = 1 + 0.5 * (measure(30) + measure(30)); // what the next step applies to this pair
  assert.ok(mult >= 1.9, 'multiplier ' + mult);
  assert.ok(measure(40) >= 0.6, 'two-thirds out still counts substantially');
});

test('density strength 0: physics is independent of stale counts (identical to the unstacked sim)', () => {
  const run = (stale) => {
    const sim = new L.Sim(CONFIG, rng(4));
    const st = L.defaultState(); st.groups[0].count = 200; st.world.densityStrength = 0;
    sim.sync(st.groups);
    if (stale) sim.dens.fill(7);
    for (let i = 0; i < 30; i++) sim.step(1 / 60, st);
    return Array.from(sim.x.slice(0, sim.n)).concat(Array.from(sim.vx.slice(0, sim.n)));
  };
  assert.deepEqual(run(true), run(false));
});

test('density counts stay consistent through spawn, swap-remove, group removal and scatter', () => {
  const sim = new L.Sim(CONFIG, rng(2));
  const st = L.defaultState(); st.world.densityRadius = 40; st.world.densityStrength = 5;
  sim.sync(st.groups);
  for (let i = 0; i < 5; i++) sim.step(1 / 60, st);
  assert.ok(sim.dens.slice(0, sim.n).some((v) => v > 0));
  sim.scatter();
  assert.ok(sim.dens.slice(0, sim.n).every((v) => v === 0));
  for (let i = 0; i < 3; i++) sim.step(1 / 60, st);
  st.groups[0].count += 10; sim.sync(st.groups);
  assert.equal(sim.dens[sim.n - 1], 0, 'newly spawned particle starts unknown');
  const last = sim.dens[sim.n - 1]; sim.dens[sim.n - 1] = 3.25; sim._swapRemove(0);
  assert.equal(sim.dens[0], 3.25, 'swap-remove moves the count with the particle'); void last;
});

// Particle 0 at (500,500), particle 1 at +d in x. Returns particle 0's velocity change from the density force alone
// (the matrix force is cancelled by differencing against a run with strength 0). friction 0 so v = a*dt.
function densPush(d, world, interaction) {
  const run = (extra) => {
    const sim = new L.Sim(CONFIG, rng(1));
    sim.n = 2; sim.x[0] = 500; sim.y[0] = 500; sim.x[1] = 500 + d; sim.y[1] = 500;
    sim.step(1 / 60, twoWorld(Object.assign({ radius: interaction || 100 }, extra)));
    return sim.vx[0];
  };
  return run(world) - run({ densityRadius: world.densityRadius, densityStrength: 0 });
}

test('density force follows S*(1 - d/R) away from the neighbour, exactly 0 at and beyond the edge', () => {
  const S = 3, R = 60, k = 500 / 60;
  for (const d of [1, 10, 30, 45, 59, 59.99]) {
    const got = densPush(d, { densityRadius: R, densityStrength: S });
    assert.ok(Math.abs(got - -S * (1 - d / R) * k) < 1e-3, `d=${d}: ${got}`); // neighbour at +x -> pushed to -x
  }
  assert.equal(densPush(R, { densityRadius: R, densityStrength: S }), 0);
  assert.equal(densPush(R + 5, { densityRadius: R, densityStrength: S }), 0);
});

test('density force scales linearly with Density strength and is off at strength 0', () => {
  const f = (S) => densPush(20, { densityRadius: 50, densityStrength: S });
  assert.equal(f(0), 0);
  assert.ok(Math.abs(f(4) - 4 * f(1)) < 1e-4 && Math.abs(f(10) - 10 * f(1)) < 1e-4);
});

test('density force is independent of the interaction radius and works when density radius is larger', () => {
  const w = { densityRadius: 200, densityStrength: 2 };
  const expect = -2 * (1 - 150 / 200) * 500 / 60;
  // d = 150 is far outside every interaction radius below, and inside a 300 density radius (grid cell must grow).
  for (const ir of [20, 70, 100, 190]) assert.ok(Math.abs(densPush(150, w, ir) - expect) < 1e-3, 'interaction ' + ir);
  // inside the interaction radius the same extra force applies on top of the matrix force
  assert.ok(Math.abs(densPush(15, w, 100) - -2 * (1 - 15 / 200) * 500 / 60) < 1e-3);
  const big = { densityRadius: 300, densityStrength: 1 };
  assert.ok(Math.abs(densPush(250, big, 30) - -(1 - 250 / 300) * 500 / 60) < 1e-3, 'radius 300 genuinely works');
});

test('density force wraps across the world seam', () => {
  const sim = new L.Sim(CONFIG, rng(1));
  sim.n = 2; sim.x[0] = 5; sim.y[0] = 500; sim.x[1] = CONFIG.WORLD_W - 25; sim.y[1] = 500; // 30 apart through the seam
  sim.step(1 / 60, twoWorld({ radius: 20, densityRadius: 100, densityStrength: 2 }));
  assert.ok(sim.vx[0] > 0, 'neighbour is on the -x side through the seam, so push is +x');
});

test('density defaults and persistence round-trip; old maxDensity saves drop those fields', () => {
  const d = L.defaultState().world;
  assert.deepEqual([d.densityRadius, d.densityStrength], [30, 0.01]);
  assert.ok(!('maxDensity' in d) && !('noMaxDensity' in d));
  const t = L.sanitizeState(JSON.parse(JSON.stringify({ groups: [{}], matrix: [[0]], world: { densityRadius: 4000, densityStrength: 12345.5 } })));
  assert.deepEqual([t.world.densityRadius, t.world.densityStrength], [4000, 12345.5], 'no ceiling');
  const old = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { radius: 70, friction: 5, strength: 150, maxDensity: 40, noMaxDensity: false } });
  assert.deepEqual([old.world.densityRadius, old.world.densityStrength], [30, 0.01]);
  assert.ok(!('maxDensity' in old.world) && !('noMaxDensity' in old.world));
  for (const bad of [0.5, -3, 'abc', null, NaN, Infinity, '']) {
    const g = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { densityRadius: bad, densityStrength: bad } });
    assert.equal(g.world.densityRadius, 30, 'radius ' + bad);
    assert.equal(g.world.densityStrength, bad === 0.5 ? 0.5 : 0.01, 'strength ' + bad);
  }
  assert.equal(L.sanitizeState({ groups: [{}], matrix: [[0]], world: { densityStrength: 0 } }).world.densityStrength, 0);
});

test('sanitizeState: Max speed defaults to NO max (value 100 kept); garbage falls back', () => {
  const s = L.sanitizeState({ groups: [{ name: 'Ember', color: '#ff6b5b', count: 300 }], matrix: [[0.5]], world: { radius: 70, friction: 5, strength: 150 } });
  assert.equal(s.world.noMaxSpeed, true);
  assert.equal(s.world.maxSpeed, CONFIG.DEFAULT_MAX_SPEED);
  const t = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { noMaxSpeed: false, maxSpeed: 50000 } });
  assert.deepEqual([t.world.noMaxSpeed, t.world.maxSpeed], [false, 50000]);
  for (const bad of [0, 0.5, -3, 'abc', null, NaN, Infinity]) {
    const g = L.sanitizeState({ groups: [{}], matrix: [[0]], world: { noMaxSpeed: false, maxSpeed: bad } });
    assert.deepEqual([g.world.noMaxSpeed, g.world.maxSpeed], [true, CONFIG.DEFAULT_MAX_SPEED], 'garbage: ' + bad);
  }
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

test('stress: strong self-attracting blob with a strong density force settles (no boom-reform pulsing)', () => {
  const run = (strength) => {
    const st = L.defaultState();
    st.groups[0].count = 1000; st.matrix[0][0] = 0.9;
    st.world.densityRadius = 40; st.world.densityStrength = strength;
    const sim = new L.Sim(CONFIG, rng(3));
    sim.sync(st.groups);
    const spread = [], peaks = []; let peak = 0, nan = false;
    for (let s = 0; s < 900; s++) { // 15 sim-seconds
      sim.step(1 / 60, st);
      for (let i = 0; i < sim.n; i++) { const v = Math.hypot(sim.vx[i], sim.vy[i]); if (!(v >= 0)) nan = true; peak = Math.max(peak, v); }
      if (s % 60 === 59) { // per second: blob spread (rms distance to the first group's centroid, torus-unwrapped about particle 0) and peak speed
        let m = 0; for (let i = 0; i < sim.n; i++) m = Math.max(m, Math.hypot(sim.vx[i], sim.vy[i]));
        let cx = 0, cy = 0; const wrap = (d, L2) => (d > L2 / 2 ? d - L2 : d < -L2 / 2 ? d + L2 : d);
        for (let i = 0; i < sim.n; i++) { cx += wrap(sim.x[i] - sim.x[0], CONFIG.WORLD_W); cy += wrap(sim.y[i] - sim.y[0], CONFIG.WORLD_H); }
        cx /= sim.n; cy /= sim.n; let r2 = 0;
        for (let i = 0; i < sim.n; i++) r2 += (wrap(sim.x[i] - sim.x[0], CONFIG.WORLD_W) - cx) ** 2 + (wrap(sim.y[i] - sim.y[0], CONFIG.WORLD_H) - cy) ** 2;
        spread.push(Math.sqrt(r2 / sim.n)); peaks.push(m);
      }
    }
    assert.ok(!nan && Number.isFinite(peak), 'no NaN');
    return { peak, spread, peaks };
  };
  // The count now has real headcount (~3 in a settled blob, so stacking multiplies strength by ~4), so the settling
  // range is lower than before: headless table (seeds 3,7) settles for 5-20, jitters at 30 (late |v| ~300), stiff at
  // >= 50. 10 sits mid-range, well clear of the cliff, so the test is meaningful but not flaky.
  const off = run(0), on = run(10);
  assert.ok(on.peak < 2 * off.peak, `peak |v| not worse than density off: ${on.peak} vs ${off.peak}`);
  const lateSpread = on.spread.slice(-5), lateV = on.peaks.slice(-5);
  const mean = lateSpread.reduce((a, b) => a + b) / 5;
  assert.ok(Math.max(...lateSpread) - Math.min(...lateSpread) < 0.15 * mean, 'late spread steady: ' + lateSpread.join(','));
  // The owner's default caps |v| at 100, so the early peak reads exactly the cap; "settled" means the late
  // peaks sit well below that cap (no boom-reform pulsing back up to it), not a ratio against the clamped peak.
  // v1.0.22: the shipped default is NO max speed, so the early boom is uncapped; "settled" means the late
  // peaks stay far below that early boom (no pulsing back up), not a ratio against the clamped peak.
  assert.ok(Math.max(...lateV) < 0.1 * on.peak, 'late peak speed far below the early boom (no pulsing): ' + lateV.join(',') + ' vs early peak ' + on.peak);
});

test('simSpeed: sanitizeState round-trip + invalid -> 1; two steps at speed 2 go ~2x one step', () => {
  const L = require('../public/life.js');
  const st = L.defaultState();
  assert.equal(st.world.simSpeed, 1);
  st.world.simSpeed = 4.5;
  assert.equal(L.sanitizeState(JSON.parse(JSON.stringify(st))).world.simSpeed, 4.5);
  for (const bad of ['abc', null, NaN, '']) { const s = JSON.parse(JSON.stringify(st)); s.world.simSpeed = bad; assert.equal(L.sanitizeState(s).world.simSpeed, 1); }
  assert.equal(L.stepsPerFrame(1), 1);
  assert.equal(L.stepsPerFrame(2), 2);
  assert.equal(L.stepsPerFrame(0.2), 1);
  const free = (steps) => {
    const s = L.defaultState(); s.groups = s.groups.slice(0, 1); s.matrix = [[0]]; s.materials = []; s.objects = [];
    s.world.friction = 0;
    const sim = new L.Sim(L.CONFIG, () => 0.5);
    const i = sim.n++; sim.x[i] = 100; sim.y[i] = 100; sim.vx[i] = 50; sim.vy[i] = 0; sim.type[i] = 0;
    for (let k = 0; k < steps; k++) sim.step(0.02, s);
    return sim.x[i] - 100;
  };
  const one = free(1), two = free(L.stepsPerFrame(2));
  assert.ok(one > 0);
  assert.ok(Math.abs(two / one - 2) < 0.05, `ratio ${two / one}`);
});

test('simSpeed: slider range is 1..100; out-of-range stored values clamp back into it', () => {
  assert.deepEqual(CONFIG.WORLD_LIMITS.simSpeed, { min: 1, max: 100, step: 1 });
  const st = L.defaultState();
  for (const [v, want] of [[100, 100], [101, 100], [700, 100], [1e9, 100], [25, 25], [1, 1], [0, 1], [-3, 1], ['12', 12]]) {
    const s = JSON.parse(JSON.stringify(st)); s.world.simSpeed = v;
    assert.equal(L.sanitizeState(s).world.simSpeed, want, `simSpeed ${v} should restore as ${want}`);
  }
});

test('simSpeed: stepsPerFrame follows the slider limit (1..100) in both directions', () => {
  assert.equal(L.stepsPerFrame(1), 1);
  assert.equal(L.stepsPerFrame(25), 25);
  assert.equal(L.stepsPerFrame(100), 100);
  assert.equal(L.stepsPerFrame(101), 100);
  assert.equal(L.stepsPerFrame(1e9), 100);
  assert.equal(L.stepsPerFrame(0), 1);
  assert.equal(L.stepsPerFrame(-10), 1);
  assert.equal(L.stepsPerFrame('abc'), 1);
});

// ---- lab map scale + particle count multiplier ----
test('scaledCount: round, min 1, M=1 identity, no ceiling', () => {
  const { scaledCount, CONFIG } = require('../public/life.js');
  assert.equal(scaledCount(300, 1), 300);
  assert.equal(scaledCount(300, undefined), 300);
  assert.equal(scaledCount(300, 0.5), 150);
  assert.equal(scaledCount(300, 2), 600);
  assert.equal(scaledCount(300, 0.01), 3);
  assert.equal(scaledCount(200, 0.01), 2);
  assert.equal(scaledCount(10, 0.01), 1); // min 1
  assert.equal(scaledCount(300, 100), 30000); // above MAX_COUNT * MAX_GROUPS-free: no clamp on the product
  assert.equal(scaledCount(1000, 100), 100000);
  assert.ok(CONFIG.MAX_COUNT < 30000);
});

test('sim.sync applies the multiplier, base counts untouched, back to M=1 is exact', () => {
  const { Sim, CONFIG, defaultState } = require('../public/life.js');
  const st = defaultState(), sim = new Sim(CONFIG, () => 0.5);
  st.groups.forEach((g) => { g.count = 300; });
  const G = st.groups.length;
  sim.sync(st.groups, 1); assert.equal(sim.n, 300 * G);
  sim.sync(st.groups, 0.5); assert.equal(sim.n, 150 * G);
  sim.sync(st.groups, 100); assert.equal(sim.n, 30000 * G);
  sim.sync(st.groups, 0.01); assert.equal(sim.n, 3 * G);
  sim.sync(st.groups, 1); assert.equal(sim.n, 300 * G);
  assert.ok(st.groups.every((g) => g.count === 300));
});

test('sanitize: mapScale / countMult out-of-range and garbage fall back to 1, valid kept, round-trip', () => {
  const { sanitizeState, defaultState } = require('../public/life.js');
  const mk = (w) => { const s = defaultState(); s.world = Object.assign({}, s.world, w); return sanitizeState(JSON.parse(JSON.stringify(s))); };
  for (const bad of [0, -1, 0.2, 4.5, 'abc', null, '', NaN, true, 1e9, 101]) assert.equal(mk({ mapScale: bad }).world.mapScale, 1, 'mapScale ' + bad);
  for (const bad of [0, -1, 100.5, 101, 'abc', null, '', NaN, true, 1e9, 0.001]) assert.equal(mk({ countMult: bad }).world.countMult, 1, 'countMult ' + bad);
  assert.equal(mk({ mapScale: 4, countMult: 100 }).world.mapScale, 4);
  assert.equal(mk({ mapScale: 0.25, countMult: 0.01 }).world.countMult, 0.01);
  const ok = mk({ mapScale: 2.5, countMult: 7.25 }).world;
  assert.equal(ok.mapScale, 2.5); assert.equal(ok.countMult, 7.25);
  const old = defaultState(); delete old.world.mapScale; delete old.world.countMult;
  assert.equal(sanitizeState(JSON.parse(JSON.stringify(old))).world.mapScale, 1);
});

test('scaled lab torus wraps at W*S; main sim and CONFIG stay 1600x1000', () => {
  const { Sim, CONFIG, defaultState } = require('../public/life.js');
  const st = defaultState(); st.groups = st.groups.slice(0, 1); st.matrix = [[0]]; st.groups[0].count = 1;
  st.world.friction = 0; st.world.strength = 0; st.world.noMaxSpeed = true; // wrap geometry test: the 1000-speed setup must not hit the owner's 100 cap
  const lab = new Sim(CONFIG, () => 0.5), main = new Sim(CONFIG, () => 0.5);
  lab.setWorldSize(3200, 2000);
  assert.equal(CONFIG.WORLD_W, 1600); assert.equal(main.cfg.WORLD_W, 1600);
  lab.sync(st.groups); assert.equal(lab.n, 1);
  lab.x[0] = 1590; lab.y[0] = 500; lab.vx[0] = 1000; lab.vy[0] = 0;
  lab.step(0.016, st);
  assert.ok(lab.x[0] > 1600 && lab.x[0] < 3200, 'no wrap at 1600, x=' + lab.x[0]);
  lab.x[0] = 3195; lab.vx[0] = 1000; lab.step(0.016, st);
  assert.ok(lab.x[0] < 100, 'wraps at 3200, x=' + lab.x[0]);
  lab.setWorldSize(800, 500);
  lab.x[0] = 795; lab.y[0] = 100; lab.vx[0] = 1000; lab.vy[0] = 0; lab.step(0.016, st);
  assert.ok(lab.x[0] < 100, 'wraps at 800, x=' + lab.x[0]);
  lab.setWorldSize(3200, 2000); lab.setWorldSize(800, 500); // shrink wraps stored positions
  assert.ok(lab.x[0] >= 0 && lab.x[0] < 800);
});

// ---- log-scaled count multiplier track ----
test('log track: 0/0.25/0.5/0.75/1 -> 0.01/0.1/1/10/100', () => {
  const lim = CONFIG.WORLD_LIMITS.countMult;
  const got = [0, 0.25, 0.5, 0.75, 1].map((p) => L.trackToValue(p, lim.min, lim.max));
  assert.deepEqual(got, [0.01, 0.1, 1, 10, 100]);
});
test('log track: value -> track round-trip, 1 is the middle', () => {
  const lim = CONFIG.WORLD_LIMITS.countMult;
  assert.equal(L.valueToTrack(1, lim.min, lim.max), 0.5);
  assert.equal(L.valueToTrack(0.01, lim.min, lim.max), 0);
  assert.equal(L.valueToTrack(100, lim.min, lim.max), 1);
  for (const v of [0.01, 0.05, 0.3, 1, 2.5, 40, 100]) {
    assert.ok(Math.abs(L.trackToValue(L.valueToTrack(v, lim.min, lim.max), lim.min, lim.max) - v) < 1e-9 * Math.max(1, v), String(v));
  }
});
test('log track: persisted true multiplier is unchanged by sanitize', () => {
  const s = defaultStateForLog(); s.world.countMult = 7.5;
  assert.equal(L.sanitizeState(JSON.parse(JSON.stringify(s))).world.countMult, 7.5);
});
function defaultStateForLog() { return L.defaultState(); }
