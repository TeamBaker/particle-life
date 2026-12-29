/*
 * Particle Life core: config, force law, model helpers, spatial hash, simulation.
 * Dual-mode (browser global `Life` / CommonJS) so the exact same code is unit-tested in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Life = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // CONFIG: every constant the sim or UI relies on lives here. Nothing else in
  // the code scales forces, speeds or sizes behind your back.
  // ---------------------------------------------------------------------------
  const CONFIG = {
    // World is a fixed torus in world units (px at 1:1). Fixed so that density,
    // and therefore behaviour, does not depend on the browser window size.
    WORLD_W: 1600,
    WORLD_H: 1000,

    // Universal repulsion zone as a fraction of the interaction radius. Inside
    // it every pair repels linearly (-1 at d=0 -> 0 at the edge), regardless of group.
    REPEL_CORE: 0.3,

    // Frame time is clamped to this range and used directly as the step, so a
    // backgrounded tab (huge frame gap) cannot inject a huge, explosive step.
    MIN_DT: 1 / 240,
    MAX_DT: 1 / 30,

    MAX_COUNT: 1000, // per group
    MAX_GROUPS: 12,

    // New-group defaults. Cross cells are 0 (neutral); the self cell is mildly
    // negative so a fresh group spreads out instead of piling up.
    NEW_GROUP_COUNT: 200,
    NEW_GROUP_SELF: -0.1,
    NEW_GROUP_CROSS: 0,

    // World slider ranges. friction = exponential velocity damping rate (1/s):
    // v *= exp(-friction*dt). strength = acceleration (world units/s^2) at |force|=1.
    WORLD_LIMITS: {
      radius: { min: 20, max: 200, step: 1 },
      friction: { min: 0, max: 20, step: 0.1 },
      strength: { min: 0, max: 2000, step: 10 },
    },

    DOT_RADIUS: 3, // render only, world units
    STORAGE_KEY: 'particle-life.v1',
  };

  // ---------------------------------------------------------------------------
  // Force law
  // ---------------------------------------------------------------------------
  /**
   * r = distance / radius in [0,1]; a = matrix value in [-1,1].
   * Core: linear repulsion, -1 at r=0 rising to 0 at r=beta (same for all pairs).
   * Outside: a triangular lobe peaking at r=(1+beta)/2 returning to 0 at r=1.
   * Both joins are exactly 0, so the function is continuous (C0) with no jitter.
   */
  function force(r, a, beta) {
    if (beta === undefined) beta = CONFIG.REPEL_CORE;
    if (r <= 0) return -1;
    if (r < beta) return r / beta - 1;
    if (r < 1) return a * (1 - Math.abs(2 * r - 1 - beta) / (1 - beta));
    return 0;
  }

  // ---------------------------------------------------------------------------
  // Model (plain data: {groups:[{name,color,count}], matrix:[[..]], world:{..}})
  // ---------------------------------------------------------------------------
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Snap a matrix value to the 0.05 grid on [-1,1]. Every edit path (and load) goes through this
   *  so stored values are always on the grid. Rounds via *20 / 20 (not *0.05) to avoid float
   *  noise like 0.35000000000000003, and normalises -0. */
  const quantizeCell = (v) => Math.round(clamp(+v || 0, -1, 1) * 20) / 20 + 0;

  function defaultState() {
    // Tuned headlessly (see test/life.test.js "default preset"): a cyclic chase
    // ring E>M>T>D>S>E with self-cohesion; cohesive groups become cells while the
    // chase asymmetry makes the cells crawl and orbit each other.
    const groups = [
      { name: 'Ember', color: '#ff6b5b', count: 300 },
      { name: 'Moss', color: '#6fdc8c', count: 300 },
      { name: 'Tide', color: '#5ab0ff', count: 300 },
      { name: 'Dusk', color: '#b58cff', count: 300 },
      { name: 'Sol', color: '#ffd45e', count: 300 },
    ];
    const matrix = [
      [0.6, 0.5, 0.0, 0.0, -0.4],
      [-0.4, 0.5, 0.5, 0.0, 0.0],
      [0.0, -0.4, 0.6, 0.5, 0.0],
      [0.0, 0.0, -0.4, 0.5, 0.5],
      [0.5, 0.0, 0.0, -0.4, 0.6],
    ];
    return { groups, matrix, world: { radius: 70, friction: 5, strength: 150 } };
  }

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const hex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
    return '#' + hex(f(0)) + hex(f(8)) + hex(f(4));
  }

  function randomColor(rng) {
    rng = rng || Math.random;
    return hslToHex(Math.floor(rng() * 360), 65 + rng() * 15, 58 + rng() * 8);
  }

  function nextGroupName(state) {
    const taken = new Set(state.groups.map((g) => g.name));
    for (let i = state.groups.length + 1; ; i++) {
      if (!taken.has('Group ' + i)) return 'Group ' + i;
    }
  }

  /** Appends a group and grows the matrix by one row and one column. Returns the new index or -1. */
  function addGroup(state, rng) {
    if (state.groups.length >= CONFIG.MAX_GROUPS) return -1;
    const n = state.groups.length;
    state.groups.push({ name: nextGroupName(state), color: randomColor(rng), count: CONFIG.NEW_GROUP_COUNT });
    for (const row of state.matrix) row.push(CONFIG.NEW_GROUP_CROSS);
    const row = new Array(n + 1).fill(CONFIG.NEW_GROUP_CROSS);
    row[n] = CONFIG.NEW_GROUP_SELF;
    state.matrix.push(row);
    return n;
  }

  /** Removes group idx plus its matrix row and column. Returns false (no change) for a bad index. */
  function removeGroup(state, idx) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.groups.length) return false;
    state.groups.splice(idx, 1);
    state.matrix.splice(idx, 1);
    for (const row of state.matrix) row.splice(idx, 1);
    return true;
  }

  /**
   * Validates untrusted (localStorage) data. Returns a clean state or null, so a
   * corrupted/old save can never crash the sim; callers fall back to the preset.
   */
  function sanitizeState(raw) {
    try {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups) || !Array.isArray(raw.matrix)) return null;
      const n = raw.groups.length;
      if (n > CONFIG.MAX_GROUPS || raw.matrix.length !== n) return null;
      const groups = raw.groups.map((g, i) => ({
        name: typeof g.name === 'string' ? g.name.slice(0, 24) : 'Group ' + (i + 1),
        color: /^#[0-9a-fA-F]{6}$/.test(g.color) ? g.color.toLowerCase() : '#888888',
        count: Number.isFinite(+g.count) ? Math.round(clamp(+g.count, 0, CONFIG.MAX_COUNT)) : 0,
      }));
      const matrix = raw.matrix.map((row) => {
        if (!Array.isArray(row) || row.length !== n) throw new Error('matrix not square');
        return row.map((v) => (Number.isFinite(+v) ? quantizeCell(v) : 0));
      });
      const L = CONFIG.WORLD_LIMITS, d = defaultState().world, w = raw.world || {};
      const pick = (k) => (Number.isFinite(+w[k]) ? clamp(+w[k], L[k].min, L[k].max) : d[k]);
      return { groups, matrix, world: { radius: pick('radius'), friction: pick('friction'), strength: pick('strength') } };
    } catch (e) {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Spatial hash (uniform grid, counting sort rebuilt every step; O(N))
  // ---------------------------------------------------------------------------
  class Grid {
    constructor() {
      this.cols = 1; this.rows = 1; this.cellW = 1; this.cellH = 1;
      this.cellStart = new Int32Array(2);
      this.cursor = new Int32Array(1);
      this.order = new Int32Array(0);
      this.cellOf = new Int32Array(0);
      this._scratch = new Int32Array(9);
      this.shiftX = new Float64Array(9); // per-neighbour-cell wrap offsets, so the hot loop needs no min-image branches
      this.shiftY = new Float64Array(9);
    }

    // Cells are at least `cutoff` wide so a 3x3 block always covers every neighbour in range.
    build(x, y, n, cutoff, W, H) {
      const cols = Math.max(1, Math.floor(W / cutoff));
      const rows = Math.max(1, Math.floor(H / cutoff));
      const cells = cols * rows;
      this.cols = cols; this.rows = rows; this.cellW = W / cols; this.cellH = H / rows;
      if (this.cellStart.length < cells + 1) { this.cellStart = new Int32Array(cells + 1); this.cursor = new Int32Array(cells + 1); }
      if (this.order.length < n) { this.order = new Int32Array(n); this.cellOf = new Int32Array(n); }
      const cs = this.cellStart;
      cs.fill(0, 0, cells + 1);
      for (let i = 0; i < n; i++) {
        // clamp: a float32 position can round up to exactly W
        let cx = (x[i] / this.cellW) | 0; if (cx >= cols) cx = cols - 1; else if (cx < 0) cx = 0;
        let cy = (y[i] / this.cellH) | 0; if (cy >= rows) cy = rows - 1; else if (cy < 0) cy = 0;
        const c = cy * cols + cx;
        this.cellOf[i] = c;
        cs[c + 1]++;
      }
      for (let c = 0; c < cells; c++) cs[c + 1] += cs[c];
      this.cursor.set(cs.subarray(0, cells), 0);
      for (let i = 0; i < n; i++) this.order[this.cursor[this.cellOf[i]]++] = i;
    }

    /** Writes the unique wrapped 3x3 cell indices around (cx,cy) into out; returns the count. */
    neighborCells(cx, cy, out) {
      const { cols, rows } = this;
      let n = 0;
      const dedupe = cols < 3 || rows < 3; // tiny grids wrap onto themselves
      for (let dy = -1; dy <= 1; dy++) {
        const ry = (cy + dy + rows) % rows;
        for (let dx = -1; dx <= 1; dx++) {
          const c = ry * cols + ((cx + dx + cols) % cols);
          if (dedupe) {
            let seen = false;
            for (let k = 0; k < n; k++) if (out[k] === c) { seen = true; break; }
            if (seen) continue;
          }
          out[n++] = c;
        }
      }
      return n;
    }

    /** Like neighborCells for grids with >=3 cells per axis, also filling shiftX/shiftY (world-wrap offsets to add to dx/dy). */
    neighborCellsShifted(cx, cy, W, H) {
      const { cols, rows, shiftX, shiftY, _scratch } = this;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        const ry = ny < 0 ? ny + rows : ny >= rows ? ny - rows : ny;
        const oy = ny < 0 ? -H : ny >= rows ? H : 0;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const rx = nx < 0 ? nx + cols : nx >= cols ? nx - cols : nx;
          _scratch[n] = ry * cols + rx;
          shiftX[n] = nx < 0 ? -W : nx >= cols ? W : 0;
          shiftY[n] = oy;
          n++;
        }
      }
      return 9;
    }

    /** Indices of all particles within `radius` of particle i (min-image). Used by tests. */
    query(i, x, y, radius, W, H) {
      const res = [];
      const c = this.cellOf[i];
      const nc = this.neighborCells(c % this.cols, (c / this.cols) | 0, this._scratch);
      const r2 = radius * radius, hw = W / 2, hh = H / 2;
      for (let k = 0; k < nc; k++) {
        const cell = this._scratch[k];
        for (let q = this.cellStart[cell]; q < this.cellStart[cell + 1]; q++) {
          const j = this.order[q];
          if (j === i) continue;
          let dx = x[j] - x[i], dy = y[j] - y[i];
          if (dx > hw) dx -= W; else if (dx < -hw) dx += W;
          if (dy > hh) dy -= H; else if (dy < -hh) dy += H;
          if (dx * dx + dy * dy < r2) res.push(j);
        }
      }
      return res;
    }
  }

  // ---------------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------------
  class Sim {
    constructor(cfg, rng) {
      this.cfg = cfg || CONFIG;
      this.rng = rng || Math.random;
      const cap = this.cfg.MAX_COUNT * this.cfg.MAX_GROUPS;
      this.x = new Float32Array(cap);
      this.y = new Float32Array(cap);
      this.vx = new Float32Array(cap);
      this.vy = new Float32Array(cap);
      this.type = new Uint8Array(cap);
      // Cell-ordered copies of position/type: the O(N * neighbours) inner loop then reads
      // contiguous memory instead of chasing order[] indirections.
      this.sx = new Float64Array(cap);
      this.sy = new Float64Array(cap);
      this.st = new Uint8Array(cap);
      this.n = 0;
      this.grid = new Grid();
    }

    _spawn(t) {
      const i = this.n++;
      this.x[i] = this.rng() * this.cfg.WORLD_W;
      this.y[i] = this.rng() * this.cfg.WORLD_H;
      this.vx[i] = 0; this.vy[i] = 0;
      this.type[i] = t;
    }

    /** Makes per-group particle counts equal the model's, in place. Safe to call every frame. */
    sync(groups) {
      const G = groups.length;
      const counts = new Int32Array(G);
      let stray = false;
      for (let i = 0; i < this.n; i++) { const t = this.type[i]; if (t < G) counts[t]++; else stray = true; }
      if (stray) { // defensive: type index beyond the model; drop rather than index out of bounds
        for (let i = this.n - 1; i >= 0; i--) if (this.type[i] >= G) this._swapRemove(i);
      }
      for (let g = 0; g < G; g++) {
        const want = Math.round(clamp(+groups[g].count || 0, 0, this.cfg.MAX_COUNT));
        let have = counts[g];
        while (have < want) { this._spawn(g); have++; }
        for (let i = this.n - 1; i >= 0 && have > want; i--) {
          if (this.type[i] === g) { this._swapRemove(i); have--; }
        }
      }
    }

    _swapRemove(i) {
      const l = --this.n;
      this.x[i] = this.x[l]; this.y[i] = this.y[l];
      this.vx[i] = this.vx[l]; this.vy[i] = this.vy[l];
      this.type[i] = this.type[l];
    }

    /** Drops all particles of group idx and shifts higher type ids down, mirroring model removeGroup. */
    removeGroup(idx) {
      for (let i = this.n - 1; i >= 0; i--) {
        if (this.type[i] === idx) this._swapRemove(i);
        else if (this.type[i] > idx) this.type[i]--;
      }
      // Walking backwards makes the swap safe: whatever is swapped into slot i came
      // from a higher index, which this pass already visited (and re-typed).
    }

    scatter() {
      for (let i = 0; i < this.n; i++) {
        this.x[i] = this.rng() * this.cfg.WORLD_W;
        this.y[i] = this.rng() * this.cfg.WORLD_H;
        this.vx[i] = 0; this.vy[i] = 0;
      }
    }

    /** Advance by frame time dt seconds (clamped). state supplies matrix + world constants. */
    step(dt, state) {
      const cfg = this.cfg;
      dt = clamp(dt, cfg.MIN_DT, cfg.MAX_DT);
      const G = state.groups.length, n = this.n;
      if (G === 0 || n === 0) return;
      const W = cfg.WORLD_W, H = cfg.WORLD_H;
      // The 3x3 shifted-cell scheme needs >=3 cells per axis, i.e. radius <= world/3 (UI max is far below).
      const rmax = Math.min(state.world.radius, W / 3, H / 3), rmax2 = rmax * rmax;
      // Same force law as force(), pre-folded into distance units so the hot loop does one sqrt and one divide per pair.
      const beta = cfg.REPEL_CORE, coreD = beta * rmax, kCore = 1 / coreD;
      const midD = ((1 + beta) / 2) * rmax, kLobe = 2 / ((1 - beta) * rmax);
      const strength = state.world.strength, damp = Math.exp(-state.world.friction * dt);

      // Flatten each frame so matrix edits land on the very next step.
      const M = new Float64Array(G * G);
      for (let a = 0; a < G; a++) for (let b = 0; b < G; b++) M[a * G + b] = clamp(+state.matrix[a][b] || 0, -1, 1);

      const { x, y, vx, vy, type, grid, sx, sy, st } = this;
      grid.build(x, y, n, rmax, W, H);
      const { cols, rows, cellStart, order } = grid;
      const scratch = grid._scratch;
      for (let p = 0; p < n; p++) { const i = order[p]; sx[p] = x[i]; sy[p] = y[i]; st[p] = type[i]; }

      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          const c0 = cy * cols + cx;
          const s0 = cellStart[c0], e0 = cellStart[c0 + 1];
          if (s0 === e0) continue;
          const nc = grid.neighborCellsShifted(cx, cy, W, H);
          const shiftX = grid.shiftX, shiftY = grid.shiftY;
          for (let p = s0; p < e0; p++) {
            const xi = sx[p], yi = sy[p], row = st[p] * G;
            let fx = 0, fy = 0;
            for (let k = 0; k < nc; k++) {
              const cell = scratch[k], ox = shiftX[k], oy = shiftY[k];
              for (let q = cellStart[cell], qe = cellStart[cell + 1]; q < qe; q++) {
                if (q === p) continue;
                let dx = sx[q] - xi + ox, dy = sy[q] - yi + oy;
                let d2 = dx * dx + dy * dy;
                if (d2 >= rmax2) continue;
                if (d2 < 1e-12) { dx = p < q ? 1e-3 : -1e-3; dy = 0; d2 = 1e-6; } // exact overlap: pick a side deterministically
                const d = Math.sqrt(d2), invd = 1 / d;
                // s = force/d, so dx*s is the force component along dx
                const s = d < coreD ? kCore - invd : M[row + st[q]] * (invd - kLobe * Math.abs(1 - midD * invd));
                fx += dx * s; fy += dy * s;
              }
            }
            const i = order[p];
            vx[i] = vx[i] * damp + fx * strength * dt;
            vy[i] = vy[i] * damp + fy * strength * dt;
          }
        }
      }

      for (let i = 0; i < n; i++) {
        let nx = x[i] + vx[i] * dt, ny = y[i] + vy[i] * dt;
        if (nx < 0) nx += W; else if (nx >= W) nx -= W;
        if (ny < 0) ny += H; else if (ny >= H) ny -= H;
        x[i] = nx; y[i] = ny;
      }
    }
  }

  return { CONFIG, force, defaultState, quantizeCell, addGroup, removeGroup, sanitizeState, randomColor, hslToHex, Grid, Sim };
});
