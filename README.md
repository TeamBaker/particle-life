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
  to nudge (0.05 steps, shift = 0.1), double-click to zero. All matrix values snap to multiples of 0.05.
- **Groups**: rename, recolor, set count (0-1000), or remove (deletes the particles and its matrix
  row/column; destructive, undo by resetting). **Add group** appends a group with 200 particles,
  all cross cells 0 and a mildly negative self cell (-0.1).
- **World**: interaction radius, friction, force strength, plus two optional caps, **Max density** and
  **Max speed**, each with a **no max** checkbox. Both ship as "no max" (off), so the default physics is
  unchanged. Each is a plain number input with no upper limit (type 5000 or 50000 if you like; anything
  non-numeric or below 1 falls back to "no max"). Unticking "no max" enables the typed value; the
  starting values are 40 neighbours (whole numbers) and 100 world units/s.
  - Max density: the most OTHER particles allowed within one interaction radius of a particle. Above it,
    EACH of its neighbours pushes it directly away (pairwise repulsion), so dense knots dissolve from the
    inside instead of only eroding at the surface.
  - Max speed: velocity magnitude is clamped to the cap (direction kept); nothing else changes.
- **Hold to reset**: press and hold ~600 ms without moving on a matrix cell, group count slider, group
  color swatch, world slider or Max density / Max speed number input to reset it to its default (a fill charges, then flashes). Moving more
  than a few pixels cancels the hold and the normal drag takes over. Defaults: matrix cell = the preset's
  value for that pair (user-added groups: cross 0, self -0.1); count = 300 (preset groups) / 200
  (user-added); color = the preset color / the color the group was created with; Radius 70, Friction 5,
  Strength 150; Max density / Max speed = "no max" ticked (their value also returns to 40 / 100).
  Name fields and the number boxes beside sliders are not hold targets. Works while paused. On a color swatch a quick click
  still opens the picker; a hold-reset does not.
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
- Max density (`DENSITY_EDGE_BAND`, `PUSH_MAX`, `PUSH_SOFTEN`): the neighbour count is soft, so it changes
  continuously (a neighbour counts 1 inside `(1-0.1)*radius` and fades linearly to 0 at the radius; it is
  never above the true integer count, so there is exactly no extra force at or below the cap). With
  `rho` the soft count (taken from the PREVIOUS step, so no extra grid pass; frame 1 has no push), every
  neighbour `q` within the radius adds to particle `p` the force
  `PUSH_MAX * ex / (ex + PUSH_SOFTEN) / rho * c` along `(p - q)/|p - q|`, with `ex = rho - cap` and `c` the soft
  membership weight. Summed over ~`rho` neighbours that is `PUSH_MAX * ex / (ex + PUSH_SOFTEN)`: ~linear
  (slope `PUSH_MAX / PUSH_SOFTEN` = 96 force units per excess neighbour) near the cap, so tight knots dissolve, but
  **saturating** at a ceiling of `PUSH_MAX` (480) force units however dense the clump gets (`PUSH_SOFTEN` = 5 is the
  excess at which it is half of that). The pressure is bounded like a real fluid's: an unbounded push pressure-bombed
  big, strongly self-attracting blobs apart and they re-compacted in an undamped boom-reform pulse. Scaled by
  `strength` like any force. Tuned headlessly: at cap 12 the factory steady state is mean ~11, p90 ~13, max ~16;
  one group at self 0.9 x 1000 particles with cap 40 settles at mean rho ~29 with peak |v| ~1360 vs ~3080 cap off.
  It is per pair because one push along the crowd's mean direction cancels at a clump's centre and leaves cores intact.
- Max speed: after the velocity update, `|v|` above the cap is rescaled to the cap.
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
