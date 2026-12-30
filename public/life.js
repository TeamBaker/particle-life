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
      simSpeed: { min: 1, max: 100, step: 1 }, // sim steps per frame multiplier; range slider in the UI, applies live while dragging (owner: cap lowered 500 -> 100)
      mapScale: { min: 0.25, max: 4, step: 0.05 }, // LAB only: lab world = WORLD_W*S x WORLD_H*S (the Main world stays fixed)
      countMult: { min: 0.01, max: 100, step: 0.01 }, // LAB only: every group's particle count = max(1, round(base*M)); no ceiling on the result
      stick: { min: 0, max: 50, step: 0.1 }, // speed dampener: rate (1/s) at zero distance; 0 = off
      stickRadius: { min: 1, max: 200, step: 1 }, // reach of each particle's dampening field
      wheatGrow: { min: 0, max: 100, step: 0.1 }, // MAIN world dev setting: wheat growth speed multiplier (0 = frozen)
      attractionRadius: { min: 0, max: 2000, step: 10 }, // Game dev: global attraction/influence radius for ALL objects + wheat; 0 = off (big fields reachable, no low ceiling)
      // maxSpeed / densityRadius / densityStrength are deliberately NOT here: they are plain typed numbers with no
      // ceiling (see sanitizeState), so a user can set any value they like.
    },
    // Value Max speed takes when the user first unticks "no max" (the shipped default is NO max).
    DEFAULT_MAX_SPEED: 100,

    // Density force: every pair closer than densityRadius pushes apart with densityStrength * (1 - d/densityRadius).
    // Strength 0 = off, so the shipped physics is unchanged. Radius is independent of the interaction radius.
    // Stacking: each pair's push is further multiplied by 1 + (count_p + count_q)/2, where count is the particle's soft
    // neighbour count inside the radius (see Sim.step).
    DEFAULT_DENSITY_RADIUS: 30,
    DEFAULT_DENSITY_STRENGTH: 0.01,
    // Stick: every particle damps the SPEED of neighbours inside stickRadius. Per pair the speed is multiplied by
    // exp(-stick * (1 - d/R)^2 * dt): in (0,1] (never reverses or adds energy), smooth, exactly 1 at d = R, stronger closer.
    // Pair factors multiply, so the per-particle result is exp(-stick * dt * sum of w). Stick 0 = off (no cost, no change).
    DEFAULT_STICK: 0.5, DEFAULT_STICK_RADIUS: 1,

    // Attraction radius: world-level absolute for object/wheat fields (0 = off = each field's own reach).
    DEFAULT_ATTRACTION_RADIUS: 0,

    // Static objects: solid discs that never move. Range = global influence range of every object's attract/repel field.
    DEFAULT_OBJECT_RANGE: 150,
    DEFAULT_OBJECT_RADIUS: 40,
    // Wheat objects (main world): 0 seed, 1 half grown stem, 2 fully grown stem. Growth progress p runs 0..2 and each
    // stage takes WHEAT_STAGE_SECONDS of sim time at grow speed 1. Their force field on particles reaches WHEAT_RANGE
    // from the stem, with a soft core (WHEAT_CORE) so attracted particles settle on it instead of jittering.
    // Breaking: a particle inside a stem's collision (hit) circle at speed >= that stage's break speed breaks it.
    // WHEAT_HIT_RADIUS is the DEFAULT hit radius per stage = the stage's drawn footprint; a per-type value > 0
    // (Objects tab) overrides it. Break speed 0 = unbreakable. Wheat stays non-solid (the circle is the hit zone only).
    WHEAT_STAGE_SECONDS: 10, MAX_WHEAT: 300, WHEAT_RANGE: 150, WHEAT_CORE: 6,
    WHEAT_HIT_RADIUS: [5, 22, 74], // seed ellipse ~5, half stem ~22 tall, full stem to the awn tips ~74
    WHEAT_MIN_SEPARATION: 150, // respawn spots keep ~a couple of collision radii from every existing stem
    WHEAT_SPOT_TRIES: 200, // random tries per respawn spot before giving up (then fewer seeds spawn)
    // Dying wheat: when a stem breaks (any stage) the stem leaves the field and becomes a dying body -
    // a wheat sprite glued to a heavy physics BALL of the stage's effective collision radius - that
    // falls straight down under WHEAT_FALL_GRAVITY for WHEAT_FALL_TIME seconds of real frame time
    // (the fall/shrink is a visual, so sim speed and pause do not stretch it), bounces on the world's
    // bottom-edge GROUND (no torus wrap for corpses: the ground replaced it; particles still wrap),
    // then quickly shrinks to nothing over WHEAT_SHRINK_TIME and is removed. Corpses are app-side
    // visuals only: not wheat (no field, cannot be re-broken), never saved.
    WHEAT_FALL_TIME: 3, // seconds a broken stem is a physics ball before the shrink-out starts
    WHEAT_SHRINK_TIME: 0.4, // seconds the quick shrink-out takes (smooth ease, exactly 0 at the end)
    WHEAT_FALL_GRAVITY: 380, // px/s^2 straight down: reads as a real, weighty fall in the 1600x1000 world
    WHEAT_GROUND_BOUNCE: 0.35, // corpse-ball restitution on the bottom-edge ground: a couple of diminishing hops, then rest
    WHEAT_GROUND_FRICTION: 4, // corpse-ball ground friction: exponential vx decay rate (1/s) while touching the ground, so it settles

    // Main-world VIEW (presentation + pointer mapping only; the sim stays 2D): the map is drawn as a
    // plane leaned back MAIN_TILT degrees from top-down and seen with a mild true perspective - the
    // far (top) edge renders at MAIN_TILT_DEPTH of the near (bottom) edge's scale (1 = flat, 0.75..0.9
    // reads as "slight"). projectMain/unprojectMain below are the exact pair; toWorld() unprojects
    // pointer input through the same functions so drops land exactly under the cursor.
    MAIN_TILT: 15, // degrees the Main world's plane leans back from top-down (0 = flat like the Lab)
    MAIN_TILT_DEPTH: 0.8, // far-edge scale as a fraction of the near-edge scale
    MAX_MATERIALS: 24,
    DEFAULT_MATERIAL_COLOR: '#9aa4b2',

    // Hold-to-reset gesture: press this long without moving more than HOLD_MOVE_PX to reset a value.
    HOLD_MS: 600,
    HOLD_MOVE_PX: 4,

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
    // `preset` = index into this table (-1 for user-added groups) and `defColor` = the color the
    // group was born with: together they are what hold-to-reset restores, and they must survive
    // renames, removals of other groups and reloads.
    groups.forEach((g, i) => { g.preset = i; g.defColor = g.color; });
    const matrix = [
      [0.6, 0.5, 0.0, 0.0, -0.4],
      [-0.4, 0.5, 0.5, 0.0, 0.0],
      [0.0, -0.4, 0.6, 0.5, 0.0],
      [0.0, 0.0, -0.4, 0.5, 0.5],
      [0.5, 0.0, 0.0, -0.4, 0.6],
    ];
    return {
      groups, matrix,
      world: {
        radius: 100, friction: 5, strength: 300,
        maxSpeed: CONFIG.DEFAULT_MAX_SPEED, noMaxSpeed: true, // owner default (screenshot 2026-12-29): NO max speed
        densityRadius: CONFIG.DEFAULT_DENSITY_RADIUS, densityStrength: CONFIG.DEFAULT_DENSITY_STRENGTH,
        simSpeed: 1, mapScale: 1, countMult: 1, wheatGrow: 1,
        stick: CONFIG.DEFAULT_STICK, stickRadius: CONFIG.DEFAULT_STICK_RADIUS,
        attractionRadius: CONFIG.DEFAULT_ATTRACTION_RADIUS, // global override for ALL object + wheat fields; 0 = off
      },
      wheatMatrix: matrix.map(() => [0, 0, 0]), // per group: attraction to [seed, half stem, full stem] (+ attracts); the creature's 2nd forces grid
      wheat: [], // main-world wheat objects [{x, y, p}] (p = growth progress 0..2)
      wheatBroken: 0, // fully grown wheat stems broken so far (ever-increasing HUD counter; only stage-2 breaks count)
      // Per object type (today exactly the three wheat stages; rows are generated from the type list):
      // attractionRadius = that type's field range (0 = follow the global Attraction radius, then WHEAT_RANGE),
      // collisionRadius = the hit-zone disc (0 = the stage's drawn footprint), breakSpeed = speed needed to
      // break it (0 = unbreakable). Wheat is still non-solid: the collision circle is the hit zone only.
      objectStats: WHEAT_NAMES.map(() => ({ attractionRadius: 0, collisionRadius: 0, breakSpeed: 0 })),
      // materials own the attraction stats; objects just point at one (mat) and may scale / override reach.
      materials: [], // [{color, strengths: [one per group, -1..1 on the 0.05 grid; + attracts], strengthMult, reach}]
      objects: [], // [{x, y, radius, mat, strengthMult, reach (number | null = follow material)}]
      mode: 'lab', // 'lab' | 'main'
      creatures: [], creatureNextId: 1, // library of frozen snapshots
      main: { instances: [] }, mainNextId: 1, // placed instances (each carries its own copy of the creature)
    };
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
    const color = randomColor(rng);
    state.groups.push({ name: nextGroupName(state), color, count: CONFIG.NEW_GROUP_COUNT, preset: -1, defColor: color });
    for (const row of state.matrix) row.push(CONFIG.NEW_GROUP_CROSS);
    const row = new Array(n + 1).fill(CONFIG.NEW_GROUP_CROSS);
    row[n] = CONFIG.NEW_GROUP_SELF;
    state.matrix.push(row);
    if (state.wheatMatrix) state.wheatMatrix.push([0, 0, 0]);
    if (state.materials) for (const m of state.materials) { while (m.strengths.length < n) m.strengths.push(0); m.strengths.push(0); }
    return n;
  }

  /** Removes group idx plus its matrix row and column. Returns false (no change) for a bad index. */
  function removeGroup(state, idx) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.groups.length) return false;
    state.groups.splice(idx, 1);
    state.matrix.splice(idx, 1);
    for (const row of state.matrix) row.splice(idx, 1);
    if (state.wheatMatrix) state.wheatMatrix.splice(idx, 1);
    if (state.materials) for (const m of state.materials) m.strengths.splice(idx, 1);
    return true;
  }

  /** Lab world size for a state: the fixed world times world.mapScale (1 when missing/invalid). The Main world never uses this. */
  function labSize(state) {
    const s = state && state.world ? +state.world.mapScale : 1, L = CONFIG.WORLD_LIMITS.mapScale;
    const k = Number.isFinite(s) && s >= L.min && s <= L.max ? s : 1;
    return { w: CONFIG.WORLD_W * k, h: CONFIG.WORLD_H * k, scale: k };
  }

  /** Particles a group wants: its slider base (clamped to MAX_COUNT as before) times the lab multiplier M, rounded,
   *  at least 1. A base of 0 stays 0, and M = 1 (or missing/invalid) is the plain base. M's result is NOT capped. */
  function scaledCount(count, mult, maxCount) {
    const base = Math.round(clamp(+count || 0, 0, maxCount === undefined ? CONFIG.MAX_COUNT : maxCount));
    const m = mult === undefined || mult === null || mult === '' ? 1 : +mult;
    if (m === 1 || !Number.isFinite(m) || m <= 0 || base === 0) return base;
    return Math.max(1, Math.round(base * m));
  }

  /** Appends a static object at a staggered free spot (never exactly stacked on another) with one 0 strength per group.
   *  Returns the new index. */
  function addObject(state, rng) {
    if (!state.objects) state.objects = [];
    const { w: W, h: H } = labSize(state), R = CONFIG.DEFAULT_OBJECT_RADIUS;
    const objs = state.objects;
    const free = (x, y) => objs.every((o) => Math.hypot(o.x - x, o.y - y) >= o.radius + R + 10);
    let px = W / 2, py = H / 2;
    for (let k = 0; k < 400; k++) { // golden-angle spiral outward from the world centre
      const r = k === 0 ? 0 : 70 * Math.sqrt(k), a = k * 2.399963;
      const x = clamp(W / 2 + r * Math.cos(a), 0, W), y = clamp(H / 2 + r * Math.sin(a), 0, H);
      px = x; py = y;
      if (free(x, y)) break;
    }
    while (objs.some((o) => o.x === px && o.y === py)) { px = clamp(px + 13, 0, W); py = clamp(py + 7, 0, H); if (px === W && py === H) { px = W - 1; py = H - 1 - objs.length; } }
    if (!state.materials || state.materials.length === 0) addMaterial(state, rng);
    objs.push({ x: px, y: py, radius: R, mat: 0, strengthMult: 1, reach: null });
    return objs.length - 1;
  }

  /** Appends a neutral material (all-zero strengths, mult 1, default reach). Returns the new index or -1 at the cap. */
  function addMaterial(state, rng) {
    if (!state.materials) state.materials = [];
    if (state.materials.length >= CONFIG.MAX_MATERIALS) return -1;
    const first = state.materials.length === 0;
    state.materials.push({
      color: first ? CONFIG.DEFAULT_MATERIAL_COLOR : randomColor(rng),
      strengths: new Array(state.groups.length).fill(0), strengthMult: 1, reach: CONFIG.DEFAULT_OBJECT_RANGE,
    });
    return state.materials.length - 1;
  }

  /** Removes material idx; its objects move to the first remaining material and higher indices shift down.
   *  Returns false (no change) for a bad index or when it is the last material. */
  function removeMaterial(state, idx) {
    const ms = state.materials;
    if (!ms || !Number.isInteger(idx) || idx < 0 || idx >= ms.length || ms.length <= 1) return false;
    ms.splice(idx, 1);
    if (state.objects) for (const o of state.objects) {
      if (o.mat === idx) o.mat = 0; else if (o.mat > idx) o.mat--;
    }
    return true;
  }

  /** Matrix-square tint for value v in [-1,1]: gray at 0, toward green (attract) / red (repel) with |v|. Returns "rgb(r,g,b)". */
  function cellTint(v) {
    v = Math.max(-1, Math.min(1, +v || 0));
    const t = Math.abs(v), to = v >= 0 ? [46, 204, 113] : [231, 76, 60], from = [42, 47, 58];
    return 'rgb(' + from.map((c, i) => Math.round(c + (to[i] - c) * t)).join(',') + ')';
  }

  /** Removes object idx. Returns false (no change) for a bad index. */
  function removeObject(state, idx) {
    if (!state.objects || !Number.isInteger(idx) || idx < 0 || idx >= state.objects.length) return false;
    state.objects.splice(idx, 1);
    return true;
  }

  // ---- wheat (main world) ----
  const WHEAT_NAMES = ['Wheat seed', 'Half grown wheat stem', 'Fully grown wheat stem'];
  const wheatStage = (w) => (w.p >= 2 ? 2 : w.p >= 1 ? 1 : 0);
  /** Wheat grid for n groups: n rows of 3 values on the 0.05 grid; missing/garbage entries are 0. */
  function cleanWheatMatrix(raw, n) {
    return Array.from({ length: n }, (_, a) => [0, 1, 2].map((s) => (Array.isArray(raw) && Array.isArray(raw[a]) && raw[a][s] !== null && Number.isFinite(+raw[a][s]) ? quantizeCell(raw[a][s]) : 0)));
  }
  /** Places a wheat object at (x, y) at stage 0..2 (seed by default). Returns it, or null at the MAX_WHEAT cap. */
  function addWheat(state, x, y, stage) {
    if (!state.wheat) state.wheat = [];
    if (state.wheat.length >= CONFIG.MAX_WHEAT) return null;
    const w = { x, y, p: [0, 1, 2].includes(stage) ? stage : 0 };
    state.wheat.push(w);
    return w;
  }
  /** Grows every wheat object by dt seconds of sim time (clamped like Sim.step) at world.wheatGrow stages per
   *  WHEAT_STAGE_SECONDS. Grow speed 0 (or invalid) freezes growth. Returns how many objects changed stage. */
  function growWheat(state, dt) {
    const speed = state.world ? +state.world.wheatGrow : 0;
    if (!state.wheat || !(speed > 0) || !Number.isFinite(speed)) return 0;
    const dp = (speed * clamp(dt, CONFIG.MIN_DT, CONFIG.MAX_DT)) / CONFIG.WHEAT_STAGE_SECONDS;
    let changed = 0;
    for (const w of state.wheat) {
      if (w.p >= 2) continue;
      const before = wheatStage(w);
      w.p = Math.min(2, w.p + dp);
      if (wheatStage(w) !== before) changed++;
    }
    return changed;
  }
  /** Per-type object stats, one entry per object type (today the three wheat stages): attractionRadius /
   *  collisionRadius / breakSpeed, all >= 0 with garbage (null / '' / boolean / negative / non-finite) -> 0.
   *  0 = off: attraction follows the global Attraction radius then WHEAT_RANGE, collision the stage's drawn
   *  footprint, break speed 0 = unbreakable. */
  function cleanObjectStats(raw, n) {
    return Array.from({ length: n }, (_, t) => {
      const r = Array.isArray(raw) && raw[t] && typeof raw[t] === 'object' ? raw[t] : {};
      const num = (v) => (v !== null && v !== '' && v !== undefined && typeof v !== 'boolean' && Number.isFinite(+v) && +v >= 0 ? +v : 0);
      return { attractionRadius: num(r.attractionRadius), collisionRadius: num(r.collisionRadius), breakSpeed: num(r.breakSpeed) };
    });
  }
  /** Pure spot picker for wheat respawns (the rng decides, so tests can seed it): up to `count` points inside
   *  the fixed world, each at least WHEAT_MIN_SEPARATION (min-image) from every existing stem and from the
   *  other picked spots. Returns [{x, y}]; fewer than `count` when the tries budget finds no free spot. */
  function pickWheatSpots(state, rng, count) {
    const out = [];
    if (!state || !Array.isArray(state.wheat) || !(count > 0)) return out;
    const r = typeof rng === 'function' ? rng : Math.random;
    const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H, sep = CONFIG.WHEAT_MIN_SEPARATION;
    const near = (w, x, y) => Math.hypot(wrapDelta(w.x - x, W), wrapDelta(w.y - y, H)) < sep;
    for (let k = 0; k < count; k++) {
      let placed = false;
      for (let t = 0; t < CONFIG.WHEAT_SPOT_TRIES && !placed; t++) {
        const x = r() * W, y = r() * H;
        if (!state.wheat.some((w) => near(w, x, y)) && !out.some((s) => near(s, x, y))) { out.push({ x, y }); placed = true; }
      }
      if (!placed) break; // no free spot left: spawn what we have rather than bunching stems together
    }
    return out;
  }

  // ---- dying wheat (broken stems): app-side corpses, never part of the saved state ----
  /** Starts a dying body for a just-broken stem at (x, y): a wheat sprite glued to a heavy physics
   *  BALL of radius `r` (the stage's effective collision radius: pass the per-type override when
   *  there is one; omitted -> the stage's WHEAT_HIT_RADIUS footprint). The ball falls straight down
   *  for WHEAT_FALL_TIME, bounces on the world's bottom-edge ground, then shrinks out over
   *  WHEAT_SHRINK_TIME. Corpses are visuals only: no attraction field, cannot be re-broken (never
   *  re-enter state.wheat), never saved. */
  function spawnWheatCorpse(list, x, y, stage, radius) {
    const r = Number.isFinite(+radius) && +radius > 0 ? +radius : CONFIG.WHEAT_HIT_RADIUS[stage] || CONFIG.WHEAT_HIT_RADIUS[0];
    list.push({ x, y, stage, vx: 0, vy: 0, angle: 0, r, t: 0 }); // t = seconds alive, real frame time (not sim time)
  }
  /** Advances every corpse by real frame dt. Physics phase (the first WHEAT_FALL_TIME): semi-implicit
   *  Euler gravity straight down (vx coasts unchanged); the GROUND is the world's bottom edge - when
   *  y + r would pass it the ball clamps to the surface and reflects vy with WHEAT_GROUND_BOUNCE (hops
   *  decay to rest; the torus wrap does NOT apply to corpses - the ground replaced it), ground
   *  friction decays vx while touching, and the sprite rolls with the contact (angle += vx*dt/r).
   *  x is kept inside the world with a simple wall clamp (a ball off-world would look broken).
   *  Shrink phase: frozen, only the timer runs. Fully shrunk corpses are removed. Non-positive or
   *  non-finite dt (paused frame, NaN) burns no time. */
  function stepWheatCorpses(list, dt) {
    if (!(typeof dt === 'number' && Number.isFinite(dt) && dt > 0)) return;
    const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H;
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      c.t += dt;
      if (c.t < CONFIG.WHEAT_FALL_TIME) { // physics: fall, bounce on the bottom-edge ground, roll
        c.vy += CONFIG.WHEAT_FALL_GRAVITY * dt;
        c.y += c.vy * dt;
        c.x += c.vx * dt;
        let touching = false;
        if (c.y + c.r >= H) { // ground = the world's bottom edge (replaces the old torus wrap)
          c.y = H - c.r;
          if (c.vy > 0) {
            c.vy = -c.vy * CONFIG.WHEAT_GROUND_BOUNCE;
            if (-c.vy < CONFIG.WHEAT_FALL_GRAVITY * dt) c.vy = 0; // hop under a frame of gravity: rest instead of micro-jitter
          }
          touching = true;
        }
        if (c.x < c.r) { c.x = c.r; if (c.vx < 0) c.vx = 0; } // simple wall clamps, no rebound invented
        if (c.x > W - c.r) { c.x = W - c.r; if (c.vx > 0) c.vx = 0; }
        if (touching) {
          c.angle += (c.vx / c.r) * dt; // rolls with the ground contact (the sprite rotates with the roll)
          c.vx *= Math.exp(-CONFIG.WHEAT_GROUND_FRICTION * dt); // ground friction settles it
        }
      }
      if (c.t >= CONFIG.WHEAT_FALL_TIME + CONFIG.WHEAT_SHRINK_TIME) list.splice(i, 1); // fully shrunk: gone
    }
  }
  /** Draw scale of a dying corpse: 1 for the whole fall, then a smoothstep ease to exactly 0 at the
   *  end of WHEAT_SHRINK_TIME (zero slope at both ends, so it never snaps or jitters). */
  function wheatCorpseScale(c) {
    const q = (c.t - CONFIG.WHEAT_FALL_TIME) / CONFIG.WHEAT_SHRINK_TIME;
    if (q <= 0) return 1;
    if (q >= 1) return 0;
    return 1 - q * q * (3 - 2 * q); // smoothstep: 1 -> 0
  }

  // ---- Main-world view projection (pure presentation; the sim stays 2D) ----
  // A pinhole camera looking at the world centre with the plane rotated about the horizontal axis
  // through it by MAIN_TILT: the bottom edge (y = WORLD_H) is nearest (largest scale), the top edge
  // farthest (MAIN_TILT_DEPTH of the near scale). Real perspective of a plane, so straight world
  // lines stay straight on screen and compression with depth is smooth and monotone. Units are
  // normalised so the scale at the world centre is exactly 1; the app letterboxes the projected
  // bounding box into the canvas exactly like the Lab view.
  const MAIN_SIN = Math.sin((CONFIG.MAIN_TILT * Math.PI) / 180);
  const MAIN_COS = Math.cos((CONFIG.MAIN_TILT * Math.PI) / 180);
  const MAIN_ZC = ((CONFIG.WORLD_H / 2) * MAIN_SIN * (1 + CONFIG.MAIN_TILT_DEPTH)) / (1 - CONFIG.MAIN_TILT_DEPTH); // camera distance: fixes the far/near ratio
  /** Projects a Main-world point to view units: returns { x, y, s } where (x, y) is measured from the
   *  projected world centre and s = local view-units-per-world-unit at that depth (used to scale
   *  radii). Pass `out` to reuse an object (the hot per-particle path does). */
  function projectMain(x, y, out) {
    const t = y - CONFIG.WORLD_H / 2; // + toward the near (bottom) edge
    const z = MAIN_ZC - t * MAIN_SIN; // camera depth: the near edge is closest
    const s = MAIN_ZC / z;
    const px = (x - CONFIG.WORLD_W / 2) * s, py = t * MAIN_COS * s;
    if (out) { out.x = px; out.y = py; out.s = s; return out; }
    return { x: px, y: py, s };
  }
  /** Exact inverse of projectMain (unproject(project(p)) == p to float precision, edges included):
   *  view units -> world units. toWorld() runs Main-world pointer input through this, so drops and
   *  drags land exactly under the cursor in the tilted view. */
  function unprojectMain(sx, sy) {
    const t = (sy * MAIN_ZC) / (MAIN_COS * MAIN_ZC + sy * MAIN_SIN); // invert v = t*cos*Zc / (Zc - t*sin)
    const z = MAIN_ZC - t * MAIN_SIN;
    return { x: (sx * z) / MAIN_ZC + CONFIG.WORLD_W / 2, y: CONFIG.WORLD_H / 2 + t };
  }

  // ---- creatures (frozen snapshots of the lab) and main-world instances ----
  const wrapDelta = (d, L) => (d > L / 2 ? d - L : d < -L / 2 ? d + L : d);

  /** Snapshot of everything in `sim` as a creature, or null when there are no particles (save is blocked).
   *  Offsets are torus min-image deltas from particle 0. Groups/matrix are deep copies at this moment. */
  function snapshotCreature(state, sim, name) {
    if (!sim || sim.n === 0 || state.groups.length === 0) return null;
    const W = sim.cfg.WORLD_W, H = sim.cfg.WORLD_H, cells = [];
    for (let i = 0; i < sim.n; i++) {
      if (sim.type[i] >= state.groups.length) continue;
      cells.push({ dx: wrapDelta(sim.x[i] - sim.x[0], W), dy: wrapDelta(sim.y[i] - sim.y[0], H), t: sim.type[i] });
    }
    if (cells.length === 0) return null;
    if (!state.creatures) state.creatures = [];
    const id = state.creatureNextId || 1;
    state.creatureNextId = id + 1;
    return {
      id, name: String(name || 'Creature ' + id).slice(0, 24),
      groups: state.groups.map((g) => ({ name: g.name, color: g.color })),
      matrix: state.matrix.map((r) => r.slice()), cells,
      wheat: cleanWheatMatrix(state.wheatMatrix, state.groups.length),
    };
  }

  /** Snapshots the lab and appends it to the library. Returns the creature or null. */
  function addCreature(state, sim, name) {
    const c = snapshotCreature(state, sim, name);
    if (c) state.creatures.push(c);
    return c;
  }

  /** Replaces library entry `id` IN PLACE with a fresh snapshot of the lab (same id, name and array position).
   *  Returns the new entry, or null when the id is unknown or there is nothing to snapshot (library untouched). */
  // Lab tap-to-edit hit zone: only the left 30% of a library card (x measured from the card's left edge).
  const LAB_TAP_FRAC = 0.3;
  function inLabTapZone(x, width) { return width > 0 && x >= 0 && x <= width * LAB_TAP_FRAC; }
  function replaceCreature(state, sim, id) {
    const i = (state.creatures || []).findIndex((c) => c.id === id);
    if (i < 0) return null;
    const old = state.creatures[i];
    const nid = state.creatureNextId;
    const c = snapshotCreature(state, sim, old.name);
    if (!c) { state.creatureNextId = nid; return null; }
    c.id = old.id; c.name = old.name;
    state.creatures[i] = c;
    return c;
  }

  /** Loads creature c into the lab, REPLACING the lab's groups, matrix and particles (previous content is discarded).
   *  Cells are anchored at the lab centre (particle 0 there) with torus wrap; each group's count = its cell histogram.
   *  World settings are untouched. Does not call sim.sync. Returns the number of particles loaded. */
  function loadCreatureIntoLab(state, sim, c) {
    const G = c.groups.length, W = sim.cfg.WORLD_W, H = sim.cfg.WORLD_H;
    const counts = new Array(G).fill(0);
    for (const k of c.cells) counts[k.t]++;
    state.groups = c.groups.map((g, i) => ({ name: g.name, color: g.color, count: counts[i], preset: -1, defColor: g.color }));
    state.matrix = c.matrix.map((r) => r.slice());
    state.wheatMatrix = cleanWheatMatrix(c.wheat, G);
    if (state.materials) for (const m of state.materials) { m.strengths = m.strengths.slice(0, G); while (m.strengths.length < G) m.strengths.push(0); }
    sim._ensureCap(c.cells.length);
    const wrap = (v, L) => { v %= L; return v < 0 ? v + L : v; };
    sim.n = 0;
    for (const k of c.cells) {
      const i = sim.n++;
      sim.x[i] = wrap(W / 2 + k.dx, W); sim.y[i] = wrap(H / 2 + k.dy, H);
      sim.vx[i] = 0; sim.vy[i] = 0; sim.type[i] = k.t; sim.dens[i] = 0; sim.inst[i] = 0;
    }
    return sim.n;
  }

  /** Removes a library entry only; placed instances own their copies and are untouched. */
  function removeCreature(state, id) {
    const i = (state.creatures || []).findIndex((c) => c.id === id);
    if (i < 0) return false;
    state.creatures.splice(i, 1);
    return true;
  }

  /** Radius (from the creature's reference particle) that contains every cell; used for the drag ghost. */
  function creatureRadius(c) {
    let r = 0;
    for (const k of c.cells) r = Math.max(r, Math.hypot(k.dx, k.dy));
    return r;
  }

  /** Adds an instance of creature c at (x, y) holding its own deep copy. Returns the instance. */
  function makeInstance(state, c, x, y) {
    if (!state.main) state.main = { instances: [] };
    const id = state.mainNextId || 1;
    state.mainNextId = id + 1;
    const inst = {
      id, cid: c.id, name: c.name, x, y,
      groups: c.groups.map((g) => ({ name: g.name, color: g.color })),
      matrix: c.matrix.map((r) => r.slice()),
      wheat: cleanWheatMatrix(c.wheat, c.groups.length),
      cells: c.cells.map((k) => ({ dx: k.dx, dy: k.dy, t: k.t })),
    };
    state.main.instances.push(inst);
    return inst;
  }

  /** Factory count for a group: the preset's for preset groups, NEW_GROUP_COUNT for user-added ones. */
  function defaultCount(g) {
    return g.preset >= 0 ? defaultState().groups[g.preset].count : CONFIG.NEW_GROUP_COUNT;
  }

  /** Factory value of matrix cell (a,b): the preset's when both groups are preset groups, else what
   *  a freshly added group would have had (self NEW_GROUP_SELF, cross NEW_GROUP_CROSS). */
  function defaultCell(groups, a, b) {
    const pa = groups[a].preset, pb = groups[b].preset;
    if (pa >= 0 && pb >= 0) return defaultState().matrix[pa][pb];
    return a === b ? CONFIG.NEW_GROUP_SELF : CONFIG.NEW_GROUP_CROSS;
  }

  /** Validates one creature-shaped record (library entry or instance). Returns a clean copy or null. */
  function cleanCreature(c, withPos) {
    if (!c || typeof c !== 'object' || !Array.isArray(c.groups) || !Array.isArray(c.matrix) || !Array.isArray(c.cells)) return null;
    const n = c.groups.length;
    if (n < 1 || n > CONFIG.MAX_GROUPS || c.matrix.length !== n) return null;
    const hex = (v) => (/^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : '#888888');
    const cap = CONFIG.MAX_COUNT * CONFIG.MAX_GROUPS;
    const cells = [];
    for (const k of c.cells) {
      if (cells.length >= cap) break;
      if (k && Number.isFinite(+k.dx) && Number.isFinite(+k.dy) && k.dx !== null && k.dy !== null && Number.isInteger(k.t) && k.t >= 0 && k.t < n) cells.push({ dx: +k.dx, dy: +k.dy, t: k.t });
    }
    if (cells.length === 0) return null;
    const out = {
      name: typeof c.name === 'string' ? c.name.slice(0, 24) : 'Creature',
      groups: c.groups.map((g, i) => ({ name: g && typeof g.name === 'string' ? g.name.slice(0, 24) : 'Group ' + (i + 1), color: hex(g && g.color) })),
      matrix: c.matrix.map((row) => {
        if (!Array.isArray(row) || row.length !== n) throw new Error('creature matrix not square');
        return row.map((v) => (Number.isFinite(+v) ? quantizeCell(v) : 0));
      }),
      cells,
      wheat: cleanWheatMatrix(c.wheat, n),
    };
    if (withPos) {
      out.x = Number.isFinite(+c.x) && c.x !== null ? clamp(+c.x, 0, CONFIG.WORLD_W) : CONFIG.WORLD_W / 2;
      out.y = Number.isFinite(+c.y) && c.y !== null ? clamp(+c.y, 0, CONFIG.WORLD_H) : CONFIG.WORLD_H / 2;
    }
    return out;
  }

  /** Library + instances from a raw save; absent fields give an empty library/instances. Ids are unique and the counters
   *  always exceed every id in use, so ids never collide after a reload. */
  function sanitizeCreatures(raw) {
    const creatures = [], instances = [];
    const cids = new Set(), iids = new Set();
    let maxC = 0, maxI = 0, total = 0;
    for (const rc of Array.isArray(raw.creatures) ? raw.creatures : []) {
      const c = cleanCreature(rc, false);
      if (!c || !Number.isInteger(rc.id) || rc.id < 1 || cids.has(rc.id)) continue;
      c.id = rc.id; cids.add(c.id); maxC = Math.max(maxC, c.id); creatures.push(c);
    }
    const rawInst = raw.main && Array.isArray(raw.main.instances) ? raw.main.instances : [];
    for (const ri of rawInst) {
      const it = cleanCreature(ri, true);
      if (!it || !Number.isInteger(ri.id) || ri.id < 1 || iids.has(ri.id)) continue;
      if (total + it.cells.length > CONFIG.MAX_COUNT * CONFIG.MAX_GROUPS) continue; // sim capacity
      total += it.cells.length;
      it.id = ri.id; it.cid = Number.isInteger(ri.cid) ? ri.cid : 0;
      iids.add(it.id); maxI = Math.max(maxI, it.id); instances.push(it);
    }
    const nx = (v, m) => Math.max(m + 1, Number.isInteger(v) && v >= 1 ? v : 1);
    return { creatures, instances, creatureNextId: nx(raw.creatureNextId, maxC), mainNextId: nx(raw.mainNextId, maxI) };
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
      const hex = (c) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : null);
      const presets = defaultState().groups, usedPreset = new Set();
      const groups = raw.groups.map((g, i) => {
        const color = hex(g.color) || '#888888';
        // Saves from <= v1.0.1 carry no `preset`; recognise the shipped groups by their exact
        // name so their factory defaults still apply. Anything else counts as user-added.
        let preset = Number.isInteger(g.preset) && g.preset >= 0 && g.preset < presets.length ? g.preset
          : g.preset === undefined ? presets.findIndex((p) => p.name === g.name) : -1;
        if (usedPreset.has(preset)) preset = -1; // a preset identity can only belong to one group
        if (preset >= 0) usedPreset.add(preset);
        return {
          name: typeof g.name === 'string' ? g.name.slice(0, 24) : 'Group ' + (i + 1),
          color,
          count: Number.isFinite(+g.count) ? Math.round(clamp(+g.count, 0, CONFIG.MAX_COUNT)) : 0,
          preset,
          defColor: preset >= 0 ? presets[preset].color : hex(g.defColor) || color,
        };
      });
      const matrix = raw.matrix.map((row) => {
        if (!Array.isArray(row) || row.length !== n) throw new Error('matrix not square');
        return row.map((v) => (Number.isFinite(+v) ? quantizeCell(v) : 0));
      });
      const L = CONFIG.WORLD_LIMITS, d = defaultState().world, w = raw.world || {};
      const pick = (k) => (Number.isFinite(+w[k]) ? clamp(+w[k], L[k].min, L[k].max) : d[k]);
      // Lab map scale / count multiplier: anything invalid OR out of range takes the default (no clamping).
      const pickIn = (k) => (w[k] !== null && w[k] !== '' && typeof w[k] !== 'boolean' && Number.isFinite(+w[k]) && +w[k] >= L[k].min && +w[k] <= L[k].max ? +w[k] : d[k]);
      // Stick values: clamped into range; null / '' / boolean / non-finite take the default.
      const pickG = (k) => (w[k] !== null && w[k] !== '' && typeof w[k] !== 'boolean' && Number.isFinite(+w[k]) ? clamp(+w[k], L[k].min, L[k].max) : d[k]);
      const mapScale = pickIn('mapScale'), LW = CONFIG.WORLD_W * mapScale, LH = CONFIG.WORLD_H * mapScale; // objects live in the lab world
      // Max speed is off unless the save explicitly says otherwise (old saves have no such field). It has
      // no upper bound, so only validity is checked: a non-finite or < 1 value is garbage and falls back
      // to the shipped "no max" state with the default number.
      const capOk = Number.isFinite(+w.maxSpeed) && +w.maxSpeed >= 1;
      const [maxSpeed, noMaxSpeed] = capOk ? [+w.maxSpeed, w.noMaxSpeed !== false] : [d.maxSpeed, d.noMaxSpeed];
      // Density values are unbounded too; garbage (non-finite, radius < 1, strength < 0) takes the shipped default.
      // Old saves' maxDensity / noMaxDensity are simply not copied.
      const num = (k, min) => (w[k] !== null && w[k] !== '' && Number.isFinite(+w[k]) && +w[k] >= min ? +w[k] : d[k]);
      const rawObjs = (Array.isArray(raw.objects) ? raw.objects : []).filter((o) => o && typeof o === 'object');
      const strVec = (arr) => Array.from({ length: n }, (_, k) => (Array.isArray(arr) && Number.isFinite(+arr[k]) && arr[k] !== null ? quantizeCell(arr[k]) : 0));
      const reachOk = (v) => v !== null && v !== '' && v !== undefined && Number.isFinite(+v) && +v >= 1;
      const multOk = (v, d) => (v !== null && v !== '' && v !== undefined && Number.isFinite(+v) && +v >= 0 ? +v : d);
      let materials, objMat;
      if (Array.isArray(raw.materials) && raw.materials.length > 0) {
        materials = raw.materials.filter((m) => m && typeof m === 'object').slice(0, CONFIG.MAX_MATERIALS).map((m) => ({
          color: hex(m.color) || CONFIG.DEFAULT_MATERIAL_COLOR,
          strengths: strVec(m.strengths),
          strengthMult: multOk(m.strengthMult, 1),
          reach: reachOk(m.reach) ? +m.reach : CONFIG.DEFAULT_OBJECT_RANGE,
        }));
        if (materials.length === 0) materials = null;
      }
      if (materials) {
        objMat = rawObjs.map((o) => (Number.isInteger(o.mat) && o.mat >= 0 && o.mat < materials.length ? o.mat : 0));
      } else {
        // Legacy save: per-object strengths + color, global world.objectRange. One material per distinct strengths vector.
        const oldRange = reachOk(w.objectRange) ? +w.objectRange : CONFIG.DEFAULT_OBJECT_RANGE;
        materials = []; objMat = [];
        const seen = new Map();
        for (const o of rawObjs) {
          const sv = strVec(o.strengths), key = sv.join(',');
          if (!seen.has(key)) { seen.set(key, materials.length); materials.push({ color: hex(o.color) || CONFIG.DEFAULT_MATERIAL_COLOR, strengths: sv, strengthMult: 1, reach: oldRange }); }
          objMat.push(seen.get(key));
        }
      }
      const objects = rawObjs.map((o, i) => ({
        x: Number.isFinite(+o.x) && o.x !== null ? clamp(+o.x, 0, LW) : LW / 2,
        y: Number.isFinite(+o.y) && o.y !== null ? clamp(+o.y, 0, LH) : LH / 2,
        radius: Number.isFinite(+o.radius) && o.radius !== null ? Math.max(1, +o.radius) : CONFIG.DEFAULT_OBJECT_RADIUS,
        mat: objMat[i],
        strengthMult: multOk(o.strengthMult, 1),
        reach: reachOk(o.reach) ? +o.reach : null,
      }));
      const cr = sanitizeCreatures(raw);
      const wheat = (Array.isArray(raw.wheat) ? raw.wheat : []).filter((o) => o && typeof o === 'object').slice(0, CONFIG.MAX_WHEAT).map((o) => ({
        x: Number.isFinite(+o.x) && o.x !== null ? clamp(+o.x, 0, CONFIG.WORLD_W) : CONFIG.WORLD_W / 2,
        y: Number.isFinite(+o.y) && o.y !== null ? clamp(+o.y, 0, CONFIG.WORLD_H) : CONFIG.WORLD_H / 2,
        p: Number.isFinite(+o.p) && o.p !== null ? clamp(+o.p, 0, 2) : 0,
      }));
      // Broken counter: an ever-increasing non-negative integer; garbage / missing -> 0 (old saves start at 0).
      const wheatBroken = Number.isFinite(+raw.wheatBroken) && +raw.wheatBroken > 0 ? Math.floor(+raw.wheatBroken) : 0;
      return {
        groups, matrix, materials, objects, wheat, wheatMatrix: cleanWheatMatrix(raw.wheatMatrix, n),
        wheatBroken, objectStats: cleanObjectStats(raw.objectStats, WHEAT_NAMES.length),
        mode: raw.mode === 'main' ? 'main' : raw.mode === 'objects' ? 'objects' : 'lab',
        creatures: cr.creatures, creatureNextId: cr.creatureNextId,
        main: { instances: cr.instances }, mainNextId: cr.mainNextId,
        world: {
          radius: pick('radius'), friction: pick('friction'), strength: pick('strength'),
          maxSpeed, noMaxSpeed, densityRadius: num('densityRadius', 1), densityStrength: num('densityStrength', 0),
          stick: pickG('stick'), stickRadius: pickG('stickRadius'), simSpeed: pick('simSpeed'), mapScale, countMult: pickIn('countMult'), wheatGrow: pick('wheatGrow'),
          attractionRadius: pickG('attractionRadius'),
        },
      };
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
      this.sc = new Float64Array(cap); // cell-ordered copy of dens for the inner loop
      // Soft neighbour count within the density radius, measured by the PREVIOUS step (counts are only known after
      // the pair loop; one frame of lag is invisible for this slow effect and avoids a second grid pass).
      // 0 = unknown / density off -> base strength, no stacking.
      this.dens = new Float32Array(cap);
      this.broken = []; // transient per-step records of just-broken stems (the app spawns dying bodies from these)
      this.n = 0;
      // Main-world instance isolation. `instMode` false (lab) = none of this is read and the pair loop is exactly the old one.
      // In instance mode inst[i] = index of particle i's instance; type[i] is a LOCAL group index into that instance's matrix.
      this.instMode = false;
      this.inst = new Uint16Array(cap);
      this.si = new Uint16Array(cap); // cell-ordered copy of inst for the inner loop
      this.instM = new Float64Array(0); // all instance matrices, flattened back to back
      this.instOff = new Int32Array(0); // instance -> offset of its matrix in instM
      this.instG = new Int32Array(0); // instance -> its group count
      this.instW = new Float64Array(0); // all instance wheat grids (g rows x 3), back to back
      this.instWOff = new Int32Array(0); // instance -> offset of its wheat grid in instW
      this._wOn = false; // any non-zero wheat cell anywhere (else the wheat pass is skipped entirely)
      this._wx = new Float64Array(0); this._wy = new Float64Array(0); this._wst = new Uint8Array(0);
      this.grid = new Grid();
      // Static-object scratch (flat, reused every step; only regrown when the object/group count grows).
      this._oc = 0; this._og = 0;
      this._ox = new Float64Array(0); this._oy = new Float64Array(0); this._orr = new Float64Array(0); this._os = new Float64Array(0); this._orc = new Float64Array(0);
    }

    /** Copies state.objects into flat scratch arrays (no allocation unless capacity must grow). Returns the object count.
     *  gA = the world's Attraction radius; while > 0 it replaces EVERY object's effective reach (object pin /
     *  material reach / default stay stored underneath and take effect again when gA is 0). */
    _loadObjects(state, G, gA) {
      const objs = state.objects, O = Array.isArray(objs) ? objs.length : 0;
      if (O === 0) return 0;
      if (this._ox.length < O) { this._ox = new Float64Array(O); this._oy = new Float64Array(O); this._orr = new Float64Array(O); this._orc = new Float64Array(O); }
      if (this._os.length < O * G) this._os = new Float64Array(O * G);
      for (let k = 0; k < O; k++) {
        const o = objs[k];
        this._ox[k] = +o.x || 0; this._oy[k] = +o.y || 0;
        this._orr[k] = Math.max(1, +o.radius || 1);
        // Effective stats are re-read from state every frame: material/object edits apply on the next step.
        const m = state.materials && state.materials[o.mat];
        const s = m && m.strengths;
        const mult = (m && Number.isFinite(+m.strengthMult) ? +m.strengthMult : 1) * (Number.isFinite(+o.strengthMult) ? +o.strengthMult : 1);
        const rc = gA > 0 ? gA
          : o.reach != null && Number.isFinite(+o.reach) && +o.reach >= 1 ? +o.reach
          : m && Number.isFinite(+m.reach) && +m.reach >= 1 ? +m.reach : CONFIG.DEFAULT_OBJECT_RANGE;
        this._orc[k] = rc;
        for (let g = 0; g < G; g++) this._os[k * G + g] = s && Number.isFinite(+s[g]) ? clamp(+s[g], -1, 1) * mult : 0;
      }
      return O;
    }

    /** Grows every per-particle buffer (doubling) so at least `need` particles fit. Never shrinks. Only the lab
     *  needs this: the count multiplier can ask for far more than MAX_COUNT*MAX_GROUPS particles. */
    _ensureCap(need) {
      const old = this.x.length;
      if (need <= old) return;
      const cap = Math.max(need, old * 2);
      const grow = (a, T) => { const b = new T(cap); b.set(a); return b; };
      this.x = grow(this.x, Float32Array); this.y = grow(this.y, Float32Array);
      this.vx = grow(this.vx, Float32Array); this.vy = grow(this.vy, Float32Array);
      this.type = grow(this.type, Uint8Array); this.dens = grow(this.dens, Float32Array);
      this.inst = grow(this.inst, Uint16Array);
      this.sx = new Float64Array(cap); this.sy = new Float64Array(cap); this.st = new Uint8Array(cap);
      this.sc = new Float64Array(cap); this.si = new Uint16Array(cap); // cell-ordered scratch: rewritten every step
    }

    /** Resizes this Sim's own torus (cfg is copied first so the shared CONFIG is never touched) and wraps
     *  every particle back inside it. */
    setWorldSize(w, h) {
      if (this.cfg === CONFIG) this.cfg = Object.assign({}, CONFIG);
      this.cfg.WORLD_W = w; this.cfg.WORLD_H = h;
      for (let i = 0; i < this.n; i++) {
        let px = this.x[i] % w, py = this.y[i] % h;
        if (px < 0) px += w; if (py < 0) py += h;
        this.x[i] = px; this.y[i] = py;
      }
    }

    _spawn(t) {
      if (this.n >= this.x.length) this._ensureCap(this.n + 1);
      const i = this.n++;
      this.x[i] = this.rng() * this.cfg.WORLD_W;
      this.y[i] = this.rng() * this.cfg.WORLD_H;
      this.vx[i] = 0; this.vy[i] = 0;
      this.type[i] = t;
      this.dens[i] = 0;
    }

    /** Makes per-group particle counts equal the model's, in place. Safe to call every frame. */
    sync(groups, mult) {
      const G = groups.length;
      const counts = new Int32Array(G);
      let stray = false;
      for (let i = 0; i < this.n; i++) { const t = this.type[i]; if (t < G) counts[t]++; else stray = true; }
      if (stray) { // defensive: type index beyond the model; drop rather than index out of bounds
        for (let i = this.n - 1; i >= 0; i--) if (this.type[i] >= G) this._swapRemove(i);
      }
      for (let g = 0; g < G; g++) {
        const want = scaledCount(groups[g].count, mult, this.cfg.MAX_COUNT);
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
      this.dens[i] = this.dens[l];
      this.inst[i] = this.inst[l];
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
        this.dens[i] = 0; // positions are new, so the old counts are meaningless
      }
    }

    // ---- main-world instances (used only by the second Sim; the lab Sim never calls these) ----
    /** Switches this Sim to instance mode. Particles are owned by instances; call setInstances after any instance list change. */
    enableInstances() { this.instMode = true; }

    /** Re-flattens every instance's matrix into one table. Call on placement/removal only, never per frame. */
    setInstances(instances) {
      let total = 0;
      for (const it of instances) total += it.groups.length * it.groups.length;
      this.instM = new Float64Array(total);
      this.instOff = new Int32Array(instances.length);
      this.instG = new Int32Array(instances.length);
      this.instW = new Float64Array(instances.reduce((a, it) => a + it.groups.length * 3, 0));
      this.instWOff = new Int32Array(instances.length);
      this._wOn = false;
      let off = 0, woff = 0;
      instances.forEach((it, k) => {
        const g = it.groups.length;
        this.instWOff[k] = woff;
        for (let a = 0; a < g; a++) for (let s = 0; s < 3; s++) {
          const v = it.wheat && it.wheat[a] ? clamp(+it.wheat[a][s] || 0, -1, 1) : 0;
          this.instW[woff + a * 3 + s] = v; if (v !== 0) this._wOn = true;
        }
        woff += g * 3;
        this.instOff[k] = off; this.instG[k] = g;
        for (let a = 0; a < g; a++) for (let b = 0; b < g; b++) this.instM[off + a * g + b] = clamp(+it.matrix[a][b] || 0, -1, 1);
        off += g * g;
      });
    }

    /** Spawns instance #idx's particles at (inst.x + dx, inst.y + dy), wrapped. Returns false if over capacity. */
    placeInstance(idx, inst) {
      const W = this.cfg.WORLD_W, H = this.cfg.WORLD_H, cap = this.x.length;
      if (this.n + inst.cells.length > cap) return false;
      for (const c of inst.cells) {
        const i = this.n++;
        let px = (inst.x + c.dx) % W, py = (inst.y + c.dy) % H;
        if (px < 0) px += W; if (py < 0) py += H;
        this.x[i] = px; this.y[i] = py; this.vx[i] = 0; this.vy[i] = 0;
        this.type[i] = c.t; this.dens[i] = 0; this.inst[i] = idx;
      }
      return true;
    }

    /** Drops instance #idx's particles and shifts higher instance indices down (mirrors splice on the instance list). */
    removeInstanceAt(idx) {
      for (let i = this.n - 1; i >= 0; i--) {
        if (this.inst[i] === idx) this._swapRemove(i);
        else if (this.inst[i] > idx) this.inst[i]--;
      }
    }

    /** Rigidly shifts every particle of instance #idx by (dx, dy), wrapping on the torus. */
    moveInstance(idx, dx, dy) {
      const W = this.cfg.WORLD_W, H = this.cfg.WORLD_H;
      for (let i = 0; i < this.n; i++) {
        if (this.inst[i] !== idx) continue;
        let px = (this.x[i] + dx) % W, py = (this.y[i] + dy) % H;
        if (px < 0) px += W; if (py < 0) py += H;
        this.x[i] = px; this.y[i] = py; this.vx[i] = 0; this.vy[i] = 0;
      }
    }

    /** Instance index of the particle nearest (x, y) within `slop` world units (min-image), or -1. */
    pickInstance(x, y, slop) {
      const W = this.cfg.WORLD_W, H = this.cfg.WORLD_H;
      let best = -1, bd = slop * slop;
      for (let i = 0; i < this.n; i++) {
        let dx = this.x[i] - x, dy = this.y[i] - y;
        if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
        if (dy > H / 2) dy -= H; else if (dy < -H / 2) dy += H;
        const d2 = dx * dx + dy * dy;
        if (d2 <= bd) { bd = d2; best = this.inst[i]; }
      }
      return best;
    }

    /** Corpse-ball push (the app calls this for each dying-wheat ball every frame, before drawing):
     *  applies the SAME response the sim's static discs give particles - every particle inside the
     *  disc of radius `r` + DOT_RADIUS ends exactly on that surface and loses only its INWARD velocity
     *  component (tangential preserved). One-way: the ball is a heavy body and never reacts. */
    pushParticlesCircle(x, y, r) {
      const W = this.cfg.WORLD_W, H = this.cfg.WORLD_H, pr = this.cfg.DOT_RADIUS;
      const Rr = r + pr, hw = W / 2, hh = H / 2;
      for (let i = 0; i < this.n; i++) {
        let dx = this.x[i] - x, dy = this.y[i] - y;
        if (dx > hw) dx -= W; else if (dx < -hw) dx += W;
        if (dy > hh) dy -= H; else if (dy < -hh) dy += H;
        const d2 = dx * dx + dy * dy;
        if (d2 >= Rr * Rr) continue;
        let d = Math.sqrt(d2), ux, uy;
        if (d < 1e-9) { ux = 1; uy = 0; } else { ux = dx / d; uy = dy / d; }
        const vn = this.vx[i] * ux + this.vy[i] * uy;
        if (vn < 0) { this.vx[i] -= vn * ux; this.vy[i] -= vn * uy; } // inward component only
        let nx = this.x[i] + (ux * Rr - dx), ny = this.y[i] + (uy * Rr - dy);
        if (nx < 0) nx += W; else if (nx >= W) nx -= W; // particles wrap on the torus as always
        if (ny < 0) ny += H; else if (ny >= H) ny -= H;
        this.x[i] = nx; this.y[i] = ny;
      }
    }

    /** Advance by frame time dt seconds (clamped). state supplies matrix + world constants. */
    step(dt, state) {
      const cfg = this.cfg;
      this.broken.length = 0; // one step of break records; the app consumes them right after step returns
      dt = clamp(dt, cfg.MIN_DT, cfg.MAX_DT);
      const useInst = this.instMode;
      const G = useInst ? 1 : state.groups.length, n = this.n;
      if (G === 0 || n === 0) return;
      const W = cfg.WORLD_W, H = cfg.WORLD_H;
      // The 3x3 shifted-cell scheme needs >=3 cells per axis, i.e. radius <= world/3 (UI max is far below).
      const rmax = Math.min(state.world.radius, W / 3, H / 3), rmax2 = rmax * rmax;
      // Same force law as force(), pre-folded into distance units so the hot loop does one sqrt and one divide per pair.
      const beta = cfg.REPEL_CORE, coreD = beta * rmax, kCore = 1 / coreD;
      const midD = ((1 + beta) / 2) * rmax, kLobe = 2 / ((1 - beta) * rmax);
      const strength = state.world.strength, damp = Math.exp(-state.world.friction * dt);
      // Max speed is active only when its "no max" flag is explicitly false and the value is usable,
      // so worlds without these fields (older callers, tests) behave exactly as before.
      const wd = state.world;
      const vCap = wd.noMaxSpeed === false && Number.isFinite(+wd.maxSpeed) ? +wd.maxSpeed : Infinity;
      // Density force: independent of the interaction radius, so the neighbour query must reach the larger of
      // the two (the grid cell is >= the query radius). The 3x3 scheme caps it at world/3 like rmax. When
      // strength is 0 the query stays at rmax, so the default physics and cost are untouched.
      const dStr = Number.isFinite(+wd.densityStrength) ? +wd.densityStrength : 0;
      const densOn = dStr > 0 && Number.isFinite(+wd.densityRadius) && +wd.densityRadius > 0;
      const rd = densOn ? Math.min(+wd.densityRadius, W / 3, H / 3) : 0, rd2 = rd * rd, invRd = densOn ? 1 / rd : 0;
      // Stick: speed dampener around each particle, same neighbour query. Like the other Game dev settings it is an
      // absolute: it damps ALL creatures (no same-instance filter). Off (stick 0) leaves qr and the loop untouched.
      const stk = Number.isFinite(+wd.stick) ? +wd.stick : 0;
      const stkOn = stk > 0 && Number.isFinite(+wd.stickRadius) && +wd.stickRadius > 0;
      const rs = stkOn ? Math.min(+wd.stickRadius, W / 3, H / 3) : 0, rs2 = rs * rs, invRs = stkOn ? 1 / rs : 0;
      const qr = Math.max(rmax, rd, rs), qr2 = qr * qr;

      // Flatten each frame so matrix edits land on the very next step.
      // Instance mode: the per-instance matrices were flattened when instances changed (setInstances), not per frame.
      let M;
      if (useInst) M = this.instM;
      else {
        M = new Float64Array(G * G);
        for (let a = 0; a < G; a++) for (let b = 0; b < G; b++) M[a * G + b] = clamp(+state.matrix[a][b] || 0, -1, 1);
      }

      const { x, y, vx, vy, type, grid, sx, sy, st, sc, dens, inst, si, instOff, instG } = this;
      if (!densOn) dens.fill(0, 0, n); // off -> clear, so re-enabling later starts from a clean "unknown" 
      grid.build(x, y, n, qr, W, H);
      const { cols, rows, cellStart, order } = grid;
      const scratch = grid._scratch;
      for (let p = 0; p < n; p++) { const i = order[p]; sx[p] = x[i]; sy[p] = y[i]; st[p] = type[i]; sc[p] = dens[i]; }
      if (useInst) for (let p = 0; p < n; p++) si[p] = inst[order[p]];

      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          const c0 = cy * cols + cx;
          const s0 = cellStart[c0], e0 = cellStart[c0 + 1];
          if (s0 === e0) continue;
          const nc = grid.neighborCellsShifted(cx, cy, W, H);
          const shiftX = grid.shiftX, shiftY = grid.shiftY;
          for (let p = s0; p < e0; p++) {
            const xi = sx[p], yi = sy[p];
            const ip = useInst ? si[p] : 0;
            const row = useInst ? instOff[ip] + st[p] * instG[ip] : st[p] * G;
            const i = order[p];
            let fx = 0, fy = 0, cnt = 0, sw = 0;
            const ci = sc[p];
            for (let k = 0; k < nc; k++) {
              const cell = scratch[k], ox = shiftX[k], oy = shiftY[k];
              for (let q = cellStart[cell], qe = cellStart[cell + 1]; q < qe; q++) {
                if (q === p) continue;
                let dx = sx[q] - xi + ox, dy = sy[q] - yi + oy;
                let d2 = dx * dx + dy * dy;
                if (d2 >= qr2) continue;
                if (d2 < 1e-12) { dx = p < q ? 1e-3 : -1e-3; dy = 0; d2 = 1e-6; } // exact overlap: pick a side deterministically
                const d = Math.sqrt(d2), invd = 1 / d;
                if (d2 < rmax2) {
                  // s = force/d, so dx*s is the force component along dx
                  // Different instances: matrix value is 0, so only the universal repel core acts (collision stays).
                  const s = d < coreD ? kCore - invd : useInst && si[q] !== ip ? 0 : M[row + st[q]] * (invd - kLobe * Math.abs(1 - midD * invd));
                  fx += dx * s; fy += dy * s;
                }
                // Linear falloff, exactly 0 at the edge. Push is along (p - q) = -dx; magnitude
                // dStr*(1 - d/rd)*(1 + (cnt_p + cnt_q)/2), folded into dx units: dx * dStr * (invd - 1/rd) * stack.
                // Stacking: crowded neighbourhoods push harder per pair. Averaging the two counts makes the factor
                // identical from p's and q's side, so the pair stays equal-and-opposite (no momentum drift); one
                // side's count alone would not. cnt is the soft count from the previous step (continuous: the same
                // count weight below, so a particle crossing the edge adds 0 and nothing pops). The count uses its OWN
                // weight, min(1, 2(1 - d/rd)): the force falloff already handles distance once, and a settled blob
                // pushes neighbours out near the edge where (1 - d/rd) ~ 0, so reusing it made the count collapse
                // (~0.07 vs 2-4 real neighbours) and stacking vanish at equilibrium. Full weight over the inner half,
                // linear fade over the outer half: continuous, still 0 at the edge.
                if (stkOn && d2 < rs2) { const u = 1 - d * invRs; sw += u * u; } // stick: ANY neighbour inside the radius damps speed (absolute, not per-creature)
                if (d2 < rd2 && (!useInst || si[q] === ip)) { // no density force across instances
                  const w = dStr * (invd - invRd) * (1 + 0.5 * (ci + sc[q]));
                  fx -= dx * w; fy -= dy * w;
                  { const cw = 2 * (1 - d * invRd); cnt += cw < 1 ? cw : 1; }
                }
              }
            }
            let nvx = vx[i] * damp + fx * strength * dt, nvy = vy[i] * damp + fy * strength * dt;
            if (sw > 0) { const k = Math.exp(-stk * sw * dt); nvx *= k; nvy *= k; } // product of per-pair factors, each in (0,1]
            if (vCap !== Infinity) {
              const v2 = nvx * nvx + nvy * nvy;
              if (v2 > vCap * vCap) { const k = vCap / Math.sqrt(v2); nvx *= k; nvy *= k; } // rescale, keep direction
            }
            vx[i] = nvx; vy[i] = nvy;
            if (densOn) dens[i] = cnt; // sc[] was snapshotted above, so neighbours this frame still see last frame's value
          }
        }
      }

      // Static objects. Force: strength * fall along the centre-particle axis (+ pulls toward the centre); fall = 1 for d <= r,
      // 1 - (d-r)/range out to d = r + range (range measured from the EDGE), exactly 0 beyond, in the same units as a matrix force (so it is scaled by the world Strength like one),
      // and NOT multiplied by the density stacking factor. Uses the nearest periodic image of each object.
      // Attraction radius (Game dev): while > 0 it overrides the influence radius of EVERY object field and the
      // wheat field (absolute, same for all; geometry unchanged). 0 = off = exactly the old behaviour.
      const gA = state.world && Number.isFinite(+state.world.attractionRadius) ? +state.world.attractionRadius : 0;
      const O = useInst ? 0 : this._loadObjects(state, G, gA); // no objects in the main world
      const oX = this._ox, oY = this._oy, oR = this._orr, oS = this._os, oC = this._orc;
      if (O > 0) {
        const hw = W / 2, hh = H / 2, k = strength * dt;
        for (let i = 0; i < n; i++) {
          const gi = type[i];
          let ax = 0, ay = 0;
          for (let o = 0; o < O; o++) {
            const s = oS[o * G + gi];
            if (s === 0) continue;
            let dx = x[i] - oX[o], dy = y[i] - oY[o];
            if (dx > hw) dx -= W; else if (dx < -hw) dx += W;
            if (dy > hh) dy -= H; else if (dy < -hh) dy += H;
            const d2 = dx * dx + dy * dy;
            const range = oC[o], reach = oR[o] + range; // range is measured from the object's EDGE
            if (d2 >= reach * reach || d2 < 1e-12) continue;
            const d = Math.sqrt(d2), fall = d <= oR[o] ? 1 : 1 - (d - oR[o]) / range;
            const f = -s * fall / d; // negative: toward the centre when s > 0
            ax += dx * f; ay += dy * f;
          }
          if (ax !== 0 || ay !== 0) {
            let nvx = vx[i] + ax * k, nvy = vy[i] + ay * k;
            if (vCap !== Infinity) {
              const v2 = nvx * nvx + nvy * nvy;
              if (v2 > vCap * vCap) { const c = vCap / Math.sqrt(v2); nvx *= c; nvy *= c; }
            }
            vx[i] = nvx; vy[i] = nvy;
          }
        }
      }

      // Wheat objects (main world only). Each particle feels every wheat object with the strength of ITS instance's wheat
      // grid cell [local group][stage]: toward the stem when positive, away when negative. Same units as a matrix force
      // (scaled by the world Strength); fall = 1 at the stem fading linearly to 0 at the range, with a soft core so it
      // settles on the stem. Non-solid. Skipped entirely when no grid cell is non-zero or there is no wheat.
      // Range per stem, specific beats general: the type's own Attraction radius (Objects tab) when > 0, else the
      // global Attraction radius (gA) when > 0, else CONFIG.WHEAT_RANGE (150).
      const wl = useInst && this._wOn && Array.isArray(state.wheat) ? Math.min(state.wheat.length, cfg.MAX_WHEAT) : 0;
      if (wl > 0) {
        if (this._wx.length < wl) { this._wx = new Float64Array(wl); this._wy = new Float64Array(wl); this._wst = new Uint8Array(wl); }
        for (let k = 0; k < wl; k++) { const w = state.wheat[k]; this._wx[k] = +w.x || 0; this._wy[k] = +w.y || 0; this._wst[k] = wheatStage(w); }
        const hw = W / 2, hh = H / 2, k = strength * dt, core = cfg.WHEAT_CORE, wx = this._wx, wy = this._wy, wst = this._wst, instW = this.instW, instWOff = this.instWOff;
        const oStats = state.objectStats || [];
        const wRng = [0, 1, 2].map((sg) => { const t = oStats[sg]; return t && +t.attractionRadius > 0 ? +t.attractionRadius : gA > 0 ? gA : cfg.WHEAT_RANGE; });
        for (let i = 0; i < n; i++) {
          const base = instWOff[inst[i]] + type[i] * 3;
          let ax = 0, ay = 0;
          for (let o = 0; o < wl; o++) {
            const s = instW[base + wst[o]];
            if (s === 0) continue;
            const rr = wRng[wst[o]];
            let dx = x[i] - wx[o], dy = y[i] - wy[o];
            if (dx > hw) dx -= W; else if (dx < -hw) dx += W;
            if (dy > hh) dy -= H; else if (dy < -hh) dy += H;
            const d2 = dx * dx + dy * dy;
            if (d2 >= rr * rr || d2 < 1e-12) continue;
            const d = Math.sqrt(d2), f = -s * (1 - d / rr) * (d < core ? d / core : 1) / d; // negative: toward the stem when s > 0
            ax += dx * f; ay += dy * f;
          }
          if (ax !== 0 || ay !== 0) {
            let nvx = vx[i] + ax * k, nvy = vy[i] + ay * k;
            if (vCap !== Infinity) {
              const v2 = nvx * nvx + nvy * nvy;
              if (v2 > vCap * vCap) { const c = vCap / Math.sqrt(v2); nvx *= c; nvy *= c; }
            }
            vx[i] = nvx; vy[i] = nvy;
          }
        }
      }

      // Wheat breaking (main world only, i.e. instance mode). A particle inside a stem's collision (hit) circle
      // whose speed coming into the contact is >= that stage's break speed breaks it: the wheat is removed.
      // Break speed 0 = unbreakable; the circle is the HIT ZONE ONLY - no bounce, wheat stays non-solid.
      // Fully grown (stage 2): the broken counter bumps and two seeds respawn at random free spots (MAX_WHEAT
      // respected; spawn as many as fit). Any other stage is simply deleted (no counter, no respawn).
      if (useInst && Array.isArray(state.wheat) && state.wheat.length) {
        const hw = W / 2, hh = H / 2, stats = state.objectStats || [], brk = [];
        for (let o = 0; o < state.wheat.length; o++) {
          const w = state.wheat[o], stg = wheatStage(w), t = stats[stg];
          const bs = t && +t.breakSpeed > 0 ? +t.breakSpeed : 0;
          if (!(bs > 0)) continue; // 0 = unbreakable
          const hr = t && +t.collisionRadius > 0 ? +t.collisionRadius : cfg.WHEAT_HIT_RADIUS[stg];
          if (!(hr > 0)) continue;
          for (let i = 0; i < n; i++) {
            let dx = x[i] - (+w.x || 0), dy = y[i] - (+w.y || 0);
            if (dx > hw) dx -= W; else if (dx < -hw) dx += W;
            if (dy > hh) dy -= H; else if (dy < -hh) dy += H;
            if (dx * dx + dy * dy <= hr * hr && Math.hypot(vx[i], vy[i]) >= bs) { brk.push(o); break; }
          }
        }
        for (let k = brk.length - 1; k >= 0; k--) { // reverse order so the later indices stay valid while splicing
          const o = brk[k], stg = wheatStage(state.wheat[o]);
          const w = state.wheat[o]; // leaving state.wheat here; the app turns it into a dying body
          state.wheat.splice(o, 1);
          this.broken.push({ x: +w.x || 0, y: +w.y || 0, stage: stg }); // corpse spawn info at the break instant
          if (stg === 2) {
            state.wheatBroken = (Number.isFinite(+state.wheatBroken) ? +state.wheatBroken : 0) + 1;
            const slots = cfg.MAX_WHEAT - state.wheat.length; // spawn as many as fit; a full map spawns none
            for (const s of pickWheatSpots(state, this.rng, Math.min(2, Math.max(0, slots)))) addWheat(state, s.x, s.y, 0);
          }
        }
      }

      const pr = cfg.DOT_RADIUS;
      for (let i = 0; i < n; i++) {
        const x0 = x[i], y0 = y[i];
        let nx = x0 + vx[i] * dt, ny = y0 + vy[i] * dt;
        // Solid objects: swept test (so no speed can tunnel through) then overlap projection. The particle ends
        // exactly on the surface of radius (R + particle radius) and loses its inward velocity component only.
        for (let o = 0; o < O; o++) {
          const Rr = oR[o] + pr;
          let rx = x0 - oX[o], ry = y0 - oY[o];
          if (rx > W / 2) rx -= W; else if (rx < -W / 2) rx += W;
          if (ry > H / 2) ry -= H; else if (ry < -H / 2) ry += H;
          const ddx = nx - x0, ddy = ny - y0;
          let ex = rx + ddx, ey = ry + ddy; // end position relative to the centre
          let hit = false;
          const c0 = rx * rx + ry * ry - Rr * Rr;
          if (c0 > 0) {
            const a = ddx * ddx + ddy * ddy, b = rx * ddx + ry * ddy;
            if (a > 0 && b < 0) {
              const disc = b * b - a * c0;
              if (disc >= 0) {
                const t = (-b - Math.sqrt(disc)) / a;
                if (t >= 0 && t <= 1) { ex = rx + ddx * t; ey = ry + ddy * t; hit = true; }
              }
            }
          }
          if (!hit && ex * ex + ey * ey < Rr * Rr) hit = true;
          if (hit) {
            let d = Math.sqrt(ex * ex + ey * ey), ux, uy;
            if (d < 1e-9) { ux = 1; uy = 0; } else { ux = ex / d; uy = ey / d; }
            ex = ux * Rr; ey = uy * Rr;
            const vn = vx[i] * ux + vy[i] * uy;
            if (vn < 0) { vx[i] -= vn * ux; vy[i] -= vn * uy; }
            nx = x0 + (ex - rx); ny = y0 + (ey - ry);
          }
        }
        if (nx < 0) nx += W; else if (nx >= W) nx -= W;
        if (ny < 0) ny += H; else if (ny >= H) ny -= H;
        x[i] = nx; y[i] = ny;
      }
    }
  }

  /** Whole sim steps to run per rendered frame for a Sim speed value (always >= 1). */
  // Log-scaled slider track: p in [0,1] <-> value in [min,max] (min 0.01, max 100 puts 1 at p=0.5).
  function trackToValue(p, min, max) {
    p = Math.min(1, Math.max(0, +p));
    const v = min * Math.pow(max / min, p);
    return Math.min(max, Math.max(min, +v.toPrecision(3)));
  }
  function valueToTrack(v, min, max) {
    v = Math.min(max, Math.max(min, +v));
    return Math.log(v / min) / Math.log(max / min);
  }
  function stepsPerFrame(simSpeed) { const lim = CONFIG.WORLD_LIMITS.simSpeed; return Math.min(lim.max, Math.max(lim.min, Math.round(Number.isFinite(+simSpeed) ? +simSpeed : 1))); }

  return { CONFIG, labSize, scaledCount, trackToValue, valueToTrack, stepsPerFrame, force, defaultState, quantizeCell, defaultCount, defaultCell, addGroup, removeGroup, addObject, removeObject, WHEAT_NAMES, wheatStage, cleanWheatMatrix, cleanObjectStats, addWheat, growWheat, pickWheatSpots, spawnWheatCorpse, stepWheatCorpses, wheatCorpseScale, projectMain, unprojectMain, addMaterial, removeMaterial, cellTint, sanitizeState, snapshotCreature, inLabTapZone, replaceCreature, loadCreatureIntoLab, addCreature, removeCreature, creatureRadius, makeInstance, randomColor, hslToHex, Grid, Sim };
});
