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
- **World**: interaction radius, friction, force strength, **Density radius**, **Density strength**, an
  optional **Max speed** cap, **Stick** + **Stick radius** and **Attraction radius**. The World section has two tabs under its heading (visibility only; hidden rows keep
  their values, keep applying live and keep persisting):
  - **World** (default on every load): Sim speed, Map scale, Particle count multiplier.
  - **Game dev**: Radius, Friction, Strength, Density radius, Density strength, Max speed, Stick, Stick radius, Attraction radius.
  - Density radius / Density strength: plain number inputs with no upper limit (radius min 1, strength min 0).
    Every pair of particles closer than Density radius pushes apart; Density strength 0 turns the force off
    entirely. The shipped default has it gently ON (strength 0.01, radius 30). It is independent of the
    interaction radius and the matrix. See "Physics" below. A huge radius costs performance by design
    (more neighbour pairs per particle), not a bug; the effective radius tops out at a third of the world
    height (333 units) because the spatial grid needs at least 3 cells per axis.
  - Max speed has a **no max** checkbox (default TICKED = no cap; the stored number 100 only takes over when the
    box is unticked) and, like the above, a plain number input
    with no upper limit; non-numeric or below 1 falls back to the shipped no-max default (value 100). Unticking enables the typed value.
    Velocity magnitude is clamped to the cap (direction kept); nothing else changes.
  - Stick + Stick radius (Game dev): every particle damps the SPEED of any other particle within Stick radius,
    cross-creature and absolute (not per instance, in the lab and the main world). Per pair the speed is
    multiplied by `exp(-stick * (1 - d/R)^2 * dt)`: never reverses or adds energy, exactly 1 at the edge,
    stronger the closer; Stick 0 = off (the untouched code path).
  - Attraction radius (Game dev): a world-level absolute for the influence range of EVERY object field and the
    wheat field. While > 0 it replaces each object's pinned/material reach and the wheat range (positions,
    radii and strengths untouched); 0 = off and every field uses its own reach again. Slider 0..200, hold-to-reset,
    saved like every other world setting.
  - Tap-to-edit (lab only): tapping a creature card in the CREATURES list loads it into the lab, REPLACING the lab's current particles, groups and matrix (no confirm; the old content is discarded). The shape is anchored at the lab centre, each group count = that creature's particle count for the group, and world settings are untouched. Edit normally afterwards; Add creature saves a new entry and leaves the tapped original alone. In Main, cards still drag to place. With a count multiplier other than 1 the lab rescales the loaded counts; keep it at 1 to edit the exact shape.
  - Tapping a creature card also fills the creature-name box with that creature's name, so the next Add creature saves under that name unless you change it.
  - Name collision: Add creature with a name (typed or the auto 'Creature N') already used by a library entry (exact, case-sensitive) does not save; a small dialog asks Replace or Cancel. Replace overwrites that entry in place with the current lab (same id, name and list position, count unchanged; placed main-world copies are untouched). Cancel, outside click or Escape do nothing and the name box keeps its text. Non-colliding names append as before.
  - Sim speed: a slider from 1 to 100 = whole physics steps run per rendered frame. Dragging applies live
    (each extra step costs a full frame of CPU); the number beside it is a plain readout. Values are saved
    and restored like every other world setting; a stored value outside 1..100 is clamped back into range.
  - Map scale (lab only): a slider from 0.25 to 4 (step 0.05, default 1). The lab torus becomes 1600*S x 1000*S:
    particles wrap, spawn and scatter at the scaled size, and the canvas zoom/letterbox and mouse mapping follow it.
    The Main world is always the fixed 1600 x 1000, and creature snapshots keep their raw world-unit offsets, so a creature
    designed at any scale places in Main unchanged. A saved value outside 0.25..4 or non-numeric falls back to 1.
  - Particle count multiplier (lab only): a log-scaled slider from 0.01 to 100 (default 1; 1 sits in the middle of the track, the left half is 0.01-1, the right half 1-100; the number box beside it shows and accepts the true value). Each group's particle count
    becomes max(1, round(base * M)) where base is that group's own count slider (which keeps showing the base; a base of 0 stays 0).
    Applies live while dragging: a lower M removes surplus particles (newest array slots first), a higher M spawns the deficit
    at random positions like any other spawn. There is no ceiling: M = 100 on a 300-count group is 30,000 particles, and it will lag.
    The Main world is not affected. A saved value outside 0.01..100 or non-numeric falls back to 1.
- **Hold to reset**: press and hold ~600 ms without moving on a matrix cell, group count slider, group
  color swatch, world slider or world number input to reset it to its default (a fill charges, then flashes). Moving more
  than a few pixels cancels the hold and the normal drag takes over. Defaults: matrix cell = the preset's
  value for that pair (user-added groups: cross 0, self -0.1); count = 300 (preset groups) / 200
  (user-added); color = the preset color / the color the group was created with; Radius 100, Friction 5,
  Strength 300; Density radius 30, Density strength 0.01; Sim speed 1; Map scale 1; Particle count multiplier 1;
  Max speed = no max (value 100); Stick 0.5, Stick radius 1; Attraction radius 0; Wheat grow speed 1.
  Name fields and the number boxes beside sliders are not hold targets. Works while paused. On a color swatch a quick click
  still opens the picker; a hold-reset does not.
- **Sim**: pause/play (space), re-scatter positions, reset to the shipped preset (also clears saved state).
- Everything applies live and is saved to `localStorage` on every change.

## Default preset

Five groups (Ember, Moss, Tide, Dusk, Sol; 300 each) in a cyclic chase ring: each group is
pulled by its successor (+0.5) and pushed by its predecessor (-0.4), plus self-attraction (+0.5..0.6).
Radius 100, friction 5, strength 300. Self-attraction makes cells; the chase asymmetry makes the
cells crawl, orbit and engulf each other. Within ~15 s it settles into dozens of small cells plus a
few chasing aggregates; it does not collapse into one blob (long headless runs settle without
boom-reform pulsing and without a runaway giant cluster).

## Physics and where the constants live

All constants are in the `CONFIG` block at the top of `public/life.js`; the user-facing
physics constants are the Game dev sliders.

- Force law (`force()` in `life.js`): with `r = distance / radius`, for `r < REPEL_CORE (0.3)` every
  pair repels linearly (-1 at r=0, 0 at r=0.3) regardless of group; beyond that a triangular lobe
  `matrix * (1 - |2r - 1 - 0.3| / 0.7)` out to r=1, then 0. Both joins are exactly 0, so the force is continuous.
- `strength`: acceleration (world units/s^2) at |force| = 1. No other multiplier is applied.
- `friction`: velocity damping rate (1/s), `v *= exp(-friction * dt)`.
- Density force (`densityRadius` R, `densityStrength` S in the World settings): each pair at distance `d < R`
  pushes the two particles apart along `(p - q)` with magnitude `S * (1 - d / R) * (1 + (c_p + c_q) / 2)`: linear
  falloff, exactly 0 at the edge, no jump. `c` is each particle's soft neighbour count inside R: a neighbour
  counts `min(1, 2 * (1 - d / R))`, i.e. fully across the inner half of the radius, fading linearly to 0 over the
  outer half (continuous, no cliff). The count deliberately does not reuse the force's `(1 - d / R)` shape:
  that already weights distance once, and a settled blob holds neighbours near the radius edge, where that
  weight is ~0 and stacking would switch itself off exactly at equilibrium. The `(1 + c)` factor is the
  stacking: the more things share your neighbourhood, the harder every pair pushes. Averaging the two counts makes the
  factor the same from either side, so the pair stays equal and opposite (no momentum drift); one side's count
  alone would not. Counts come from the previous step (one frame stale, no extra grid pass); new or just
  scattered particles and strength 0 count as 0 (base strength). Stacking amplifies the effective strength
  (a settled blob has c ~ 3, so ~4x), and big values go stiff (explicit integration): with R = 40 and one group
  of 1000 at self-attraction 0.9, strengths ~5-20 form a blob that settles, ~30 jitters and >= ~50 is stiff;
  that is the crowded 5-group mix; alone, a single blob settles at 2-10 and its count falls as strength rises (the
  push itself spreads neighbours toward the edge: mean count ~2.5 at S=2, ~0.8 at S=5, ~0.5 at S=10). Scaled by `strength` like any force, independent of the interaction radius and matrix, and
  added to (not instead of) the universal short-range repulsion. R may exceed the interaction radius: the
  neighbour query then uses the larger of the two (so the grid cost grows with R, by design). S = 0 skips it
  entirely. The force is bounded per pair, so a big, strongly self-attracting blob thins out and settles
  instead of the old density cap's boom-reform pulsing.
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

## Wheat (Main world)
- Three wheat objects: **Wheat seed**, **Half grown wheat stem**, **Fully grown wheat stem** (`state.wheat = [{x, y, p}]`, progress `p` 0..2; stage = floor).
  Drag them from the **Wheat** palette (Main tab) onto the world; remove them from the Instances list or **Clear world**. Placed wheat is saved with the world.
- **Main world dev settings** (Main tab only; the World section is Lab-only): **Wheat grow speed** 0..100, default 1 (0 = frozen). Each stage takes
  10 s of sim time at speed 1 (`CONFIG.WHEAT_STAGE_SECONDS`), so a seed is fully grown after 20 s; it scales with Sim speed. Hold the slider to reset to 1.
- **Wheat grid** (Matrix section, under the creature grid): row = colour, columns = Seed / Half / Full. + attracts that colour to that wheat type, - repels
  (same 0.05 grid and popup editor). It is part of the creature: saved with Add creature, copied into placed instances, restored by tap-to-edit.
  It acts only in the Main world (the Lab has no wheat). Force: strength x (1 - d/150), soft core 6, non-solid, scaled by the world Strength like a matrix force.
  While the Game dev **Attraction radius** is > 0 its value replaces the 150 for every stem; 0 = the normal 150. A per-type **Attraction radius** set in the Objects tab beats both when > 0 (per-type > global > 150).

- **Objects tab** (third top-level tab, outside Lab/Main): one row per object type — the three wheat stages for now — each with **Attraction radius**, **Collision radius** and **Break speed** (all persisted, live, hold-to-reset; 0 = follow the normal chain / drawn footprint / unbreakable). Each row draws the stem with both circles visualised (red hit disc, dashed blue field ring). Wheat stays non-solid: the collision circle is the hit/break zone only.
- **Breaking**: a particle inside a stem's collision circle moving at >= that stage's break speed breaks it (any instance's particles, Main world only). Fully grown: the top HUD **Wheat broken** counter +1 and two new seeds spawn at random free spots (kept apart, MAX_WHEAT respected). Seed / half grown: just deleted — no counter, no respawn. The counter persists across reloads; old saves start at 0.
- **Death animation**: the broken stem does not vanish instantly — it becomes a dying body that falls straight down under CONFIG.WHEAT_FALL_GRAVITY (380 px/s²) for CONFIG.WHEAT_CORPSE_TIME (1.1 s of real frame time), toppling smoothly in one fixed per-corpse direction up to CONFIG.WHEAT_CORPSE_TIP (0.6 rad, accelerating ease-in that matches the fall) while its sprite eases out to fully transparent (full opacity for CONFIG.WHEAT_CORPSE_FADE_HOLD 0.35 s, then a smoothstep fade reaching exactly 0 at the deadline), and is removed within a step. No ground, no bounce, no rolling, no walls, no wrap: the plain world-y integration lets it fall off the plane, and the fade finishes the job. In the tilted Main view the corpse pass is clipped to the projected plane polygon, so a dying stem never paints onto the black surround. Particles never interact with a dying stem: corpses are visuals only — no attraction field, cannot be re-broken, never saved, never stranded (their timers run in every mode).
- **Main world 3D look**: the Main canvas draws the 2D world as a plane viewed from a slight angle (CONFIG.MAIN_TILT, mild true perspective — the far/top edge compresses to ~MAIN_TILT_DEPTH of the near edge). Presentation + pointer mapping only: the sim stays 2D, Lab and Objects stay flat. Pure node-testable `projectMain` / `unprojectMain` in life.js; `toWorld` unprojects through them in Main mode so drops and drags land exactly under the cursor; grass is rendered in strips so the plane warps as one surface.
