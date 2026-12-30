'use strict';
// Main-world view projection (v1.0.25): pure presentation math in life.js - the Main map is DRAWN as
// a plane leaned back CONFIG.MAIN_TILT degrees from top-down with mild true perspective (the far/top
// edge renders at CONFIG.MAIN_TILT_DEPTH of the near/bottom-edge scale). The sim stays 2D; toWorld()
// unprojects pointer input through the exact same pair, so these round-trip / monotonicity /
// straightness pins are the whole pointer + drawing contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/life.js');
const { CONFIG, projectMain, unprojectMain } = L;
const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H;

test('constants: a slight tilt with mild perspective compression (75..90% far/near)', () => {
  assert.ok(CONFIG.MAIN_TILT > 5 && CONFIG.MAIN_TILT < 25, 'tilt reads as "slight", not isometric-flat: ' + CONFIG.MAIN_TILT);
  assert.ok(CONFIG.MAIN_TILT_DEPTH >= 0.75 && CONFIG.MAIN_TILT_DEPTH <= 0.9, 'far edge 75..90% of near: ' + CONFIG.MAIN_TILT_DEPTH);
  assert.ok(CONFIG.MAIN_TILT_DEPTH < 1, 'there IS compression');
});

test('round trip: unproject(project(p)) == p across the whole world incl. edges and corners', () => {
  const pts = [];
  for (let gx = 0; gx <= 8; gx++) for (let gy = 0; gy <= 8; gy++) pts.push([(gx * W) / 8, (gy * H) / 8]);
  pts.push([W / 2, H / 2], [0.5, 0.5], [W - 0.5, H - 0.5], [0, H], [W, 0], [1e-9, H - 1e-9]);
  let worst = 0;
  for (const [x, y] of pts) {
    const p = projectMain(x, y), u = unprojectMain(p.x, p.y);
    worst = Math.max(worst, Math.abs(u.x - x), Math.abs(u.y - y));
  }
  assert.ok(worst < 1e-8, 'max round-trip error ' + worst);
});

test('the bottom edge is NEAR (largest scale), the top edge FAR, compression smooth + monotone', () => {
  const sTop = projectMain(W / 2, 0).s, sBot = projectMain(W / 2, H).s;
  assert.ok(Math.abs(sTop / sBot - CONFIG.MAIN_TILT_DEPTH) < 1e-9, `far/near ratio ${sTop / sBot} == MAIN_TILT_DEPTH`);
  let prev = 0;
  for (let gy = 0; gy <= 40; gy++) {
    const s = projectMain(W / 2, (gy / 40) * H).s;
    assert.ok(s > prev, `local scale strictly increasing with world y at row ${gy}`);
    prev = s;
  }
  const a = projectMain(0, 0), b = projectMain(0, H);
  assert.ok(b.y > a.y, 'the near edge draws lower on screen than the far edge');
  assert.ok(b.s > a.s, 'the near edge draws larger than the far edge');
});

test('straight world lines stay straight on screen (real perspective, no jitter)', () => {
  const line = (x0, y0, x1, y1) => {
    const p0 = projectMain(x0, y0), p1 = projectMain(x1, y1);
    const dx = p1.x - p0.x, dy = p1.y - p0.y, len = Math.hypot(dx, dy);
    for (let k = 1; k < 24; k++) {
      const t = k / 24;
      const p = projectMain(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      const cross = ((p.x - p0.x) * dy - (p.y - p0.y) * dx) / len;
      assert.ok(Math.abs(cross) < 1e-7 * len, `point off the line by ${cross} at t=${t}`);
    }
  };
  line(0, 200, W, 700); // diagonal across the depth
  line(300, 0, 1200, H);
  line(W / 2, 0, W / 2, H); // centre meridian
  line(0, H, W, 0); // the other diagonal
  line(0, H, W, H); // the near edge itself
});

test('pointer mapping contract: a drawn world point unprojects back to the same screen spot (toWorld in main mode)', () => {
  // toWorld(e) = unprojectMain((screen - view offset) / zoom); the app draws projectMain(p) at that
  // same screen position, so a wheat drop, creature drop or instance drag must land exactly under
  // the cursor: draw(unproject(screen)) == screen to float precision.
  for (const [x, y] of [[400, 300], [1200, 800], [W / 2, H / 2], [10, 990], [1590, 10], [0, 0], [W, H]]) {
    const scr = projectMain(x, y);
    const u = unprojectMain(scr.x, scr.y);
    assert.ok(Math.abs(u.x - x) < 1e-6 && Math.abs(u.y - y) < 1e-6, `unproject at ${x},${y}`);
    const back = projectMain(u.x, u.y);
    assert.ok(Math.abs(back.x - scr.x) < 1e-9 && Math.abs(back.y - scr.y) < 1e-9, 'draw(unproject(screen)) == screen');
  }
});

test('every screen point of the visible view unprojects to a finite world point (no horizon blowups)', () => {
  // The app unprojects wherever the pointer can be: across the whole projected bounding box of the
  // world (and a margin beyond), the result must be finite (overWorld() then bounds-checks it).
  const a = projectMain(0, 0), b = projectMain(W, 0), c = projectMain(0, H), d = projectMain(W, H);
  const x0 = Math.min(a.x, c.x) - 10, x1 = Math.max(b.x, d.x) + 10, y0 = Math.min(a.y, b.y) - 10, y1 = Math.max(c.y, d.y) + 10;
  for (let gx = 0; gx <= 10; gx++) for (let gy = 0; gy <= 10; gy++) {
    const u = unprojectMain(x0 + ((x1 - x0) * gx) / 10, y0 + ((y1 - y0) * gy) / 10);
    assert.ok(Number.isFinite(u.x) && Number.isFinite(u.y), `finite at ${gx},${gy}`);
  }
});

test('local scale s is what sizes radii: a fixed world radius shrinks with depth, same s for x and y steps', () => {
  const near = projectMain(W / 2, H - 1), far = projectMain(W / 2, 1);
  assert.ok(near.s > far.s * 1.1, 'depth scale visibly differs between near and far rows');
  // s must be isotropic in the sense the app relies on: it scales both the radius and the x spread
  const p1 = projectMain(W / 2 - 100, H / 2), p2 = projectMain(W / 2 + 100, H / 2);
  assert.ok(Math.abs((p2.x - p1.x) / 200 - projectMain(W / 2, H / 2).s) < 1e-9, 'x spread per world unit == s at that row');
});
