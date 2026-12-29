# Particle Life

An emergent-behavior toy: colored particles on a dark canvas form cells, orbiters and chasing
snakes purely from an attraction/repulsion matrix you edit live. Vanilla JS + canvas, no
dependencies, works offline.

## Run

```
node server.js          # http://127.0.0.1:8086/
node --test             # unit tests (zero deps)
```

`PORT` and `HOST` env vars override the defaults (port 8086; host 127.0.0.1, use `HOST=0.0.0.0`
to share on your LAN). The server is a static file server for `public/` only. Port 8084 is not touched.

## Using it

- **Matrix**: row = the group being affected, column = the group exerting the force. +1 pull
  (green), -1 push (red), 0 neutral. It is asymmetric: (A,B) and (B,A) are independent, and that
  asymmetry is what makes chasing. Click/drag a cell to set it, shift-drag to fine-scrub, arrow keys
  to nudge (shift = 0.1 steps), double-click to zero. Values within +-0.04 of zero snap to 0 when dragging.
- **Groups**: rename, recolor, set count (0-1000), or remove (deletes the particles and its matrix
  row/column; destructive, undo by resetting). **Add group** appends a group with 200 particles,
  all cross cells 0 and a mildly negative self cell (-0.1).
- **World**: interaction radius, friction, force strength.
- **Sim**: pause/play (space), re-scatter positions, reset to the shipped preset (also clears saved state).
- Everything applies live and is saved to `localStorage` on every change.

## Default preset

Five groups (Ember, Moss, Tide, Dusk, Sol; 300 each) in a cyclic chase ring: each group is
pulled by its successor (+0.5) and pushed by its predecessor (-0.4), plus self-attraction (+0.5..0.6).
Radius 70, friction 5, strength 150. Self-attraction makes cells; the chase asymmetry makes the
cells crawl, orbit and engulf each other. Within ~15 s it settles into dozens of small cells plus a
few chasing aggregates; it does not collapse into one blob (largest cluster stays well under 40% of
particles over 2-minute headless runs on 3 seeds).

## Physics and where the constants live

All constants are in the `CONFIG` block at the top of `public/life.js`; the three user-facing
physics constants are the World sliders.

- Force law (`force()` in `life.js`): with `r = distance / radius`, for `r < REPEL_CORE (0.3)` every
  pair repels linearly (-1 at r=0, 0 at r=0.3) regardless of group; beyond that a triangular lobe
  `matrix * (1 - |2r - 1 - 0.3| / 0.7)` out to r=1, then 0. Both joins are exactly 0, so the force is continuous.
- `strength`: acceleration (world units/s^2) at |force| = 1. No other multiplier is applied.
- `friction`: velocity damping rate (1/s), `v *= exp(-friction * dt)`.
- Timestep: one step per frame with `dt` = real frame time clamped to `[MIN_DT, MAX_DT]` = `[1/240, 1/30]` s,
  so a backgrounded tab cannot cause an explosive step.
- World: fixed 1600 x 1000 torus (`WORLD_W/H`) with minimum-image wraparound; the canvas letterboxes it.
- Neighbor search: uniform spatial hash with cell size >= radius, rebuilt every step.
  Measured here (Node 22, one core, physics only, settled clustered state): about 11 ms/step at 5000 particles
  and about 35 ms at 12000. Rendering is extra; slower machines may drop below 60 fps at the top end.

## Layout

```
server.js           static server, port 8086
public/index.html   page + inline SVG icon sprite
public/style.css
public/life.js      CONFIG, force law, model helpers, spatial hash, Sim (browser global + CommonJS)
public/app.js       UI, canvas rendering, persistence
test/life.test.js   node --test
```
