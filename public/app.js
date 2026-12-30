/* UI, rendering and persistence. Physics lives in life.js. */
(function () {
  'use strict';
  const { CONFIG, Sim, defaultState, addGroup, removeGroup, addObject, labSize, removeObject, addMaterial, removeMaterial, cellTint, sanitizeState, stepsPerFrame, quantizeCell, defaultCount, defaultCell, addCreature, replaceCreature, removeCreature, creatureRadius, makeInstance, inLabTapZone, loadCreatureIntoLab, WHEAT_NAMES, wheatStage, addWheat, growWheat, spawnWheatCorpse, stepWheatCorpses, wheatCorpseScale, projectMain, unprojectMain } = window.Life;

  const $ = (s) => document.querySelector(s);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const icon = (id) => `<svg class="ico"><use href="#i-${id}"/></svg>`;

  // ---- persistence ----------------------------------------------------------
  let storageOk = true;
  function load() {
    try {
      const raw = localStorage.getItem(CONFIG.STORAGE_KEY);
      return raw ? sanitizeState(JSON.parse(raw)) : null;
    } catch (e) { storageOk = false; return null; }
  }
  function save() {
    try { localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(state)); }
    catch (e) { storageOk = false; showStorageNote(); }
  }
  function showStorageNote() {
    const n = $('#storage-note');
    n.hidden = storageOk;
    n.textContent = 'Local storage unavailable: changes will not survive a refresh.';
  }

  let state = load() || defaultState();
  const sim = new Sim(CONFIG);
  sim.setWorldSize(labSize(state).w, labSize(state).h); // the lab torus is scaled by world.mapScale; simMain keeps the fixed CONFIG world
  sim.sync(state.groups, state.world.countMult);
  let paused = false;

  // Second Sim for the main world: instance-isolated, no objects. Only the active mode's sim steps and draws.
  const simMain = new Sim(CONFIG);
  simMain.enableInstances();
  let mainPal = new Int16Array(0), mainColors = []; // per (instance, local group) -> palette index, for batched drawing
  function rebuildMain() {
    const insts = state.main.instances;
    simMain.n = 0;
    simMain.setInstances(insts);
    insts.forEach((it, k) => simMain.placeInstance(k, it));
    refreshPalette();
  }
  function refreshPalette() {
    const insts = state.main.instances;
    mainColors = []; mainPal = new Int16Array(insts.length * CONFIG.MAX_GROUPS);
    insts.forEach((it, k) => it.groups.forEach((g, t) => {
      let ci = mainColors.indexOf(g.color);
      if (ci < 0) { ci = mainColors.length; mainColors.push(g.color); }
      mainPal[k * CONFIG.MAX_GROUPS + t] = ci;
    }));
  }
  const isMain = () => state.mode === 'main';
  const isObjects = () => state.mode === 'objects';
  // Size of the world on screen: the fixed CONFIG world in Main, the scaled lab world in the lab.
  const worldDims = () => (isMain() ? { w: CONFIG.WORLD_W, h: CONFIG.WORLD_H } : labSize(state));
  let hudMsg = '', hudMsgT = 0;
  function flash(msg) { hudMsg = msg; hudMsgT = performance.now() + 2500; }

  // ---- hold-to-reset ----------------------------------------------------------
  /**
   * Press and hold (CONFIG.HOLD_MS) without moving more than CONFIG.HOLD_MOVE_PX on `el` to call
   * reset(). Moving further cancels, so normal drag/scrub is untouched. `fill` is the overlay
   * element used for the charge progress + reset flash. Returns {fired}: true from the moment a
   * hold resets until the pointer is released, so callers can ignore stray jitter in that window.
   * Listens on window for move/up so it works even when the control captures the pointer.
   */
  function holdToReset(el, fill, reset, { onRelease } = {}) {
    const hold = { fired: false };
    fill.style.setProperty('--hold-ms', CONFIG.HOLD_MS + 'ms');
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const x0 = e.clientX, y0 = e.clientY;
      hold.fired = false;
      fill.classList.remove('flash');
      void fill.offsetWidth; // restart the CSS animation if a previous hold just ended
      fill.classList.add('charging');
      const timer = setTimeout(() => {
        hold.fired = true;
        fill.classList.remove('charging');
        fill.classList.add('flash');
        reset();
      }, CONFIG.HOLD_MS);
      const move = (m) => {
        if (Math.hypot(m.clientX - x0, m.clientY - y0) > CONFIG.HOLD_MOVE_PX) { clearTimeout(timer); fill.classList.remove('charging'); }
      };
      const end = (u) => {
        clearTimeout(timer);
        fill.classList.remove('charging');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        const fired = hold.fired;
        hold.fired = false;
        if (onRelease) onRelease(u, fired);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    });
    fill.addEventListener('animationend', (e) => { if (e.animationName === 'holdflash') fill.classList.remove('flash'); });
    return hold;
  }

  // ---- reusable slider + number pair -----------------------------------------
  function sliderPair({ label, min, max, step, value, onInput, getDefault, onReset, log }) {
    const wrap = document.createElement('div');
    wrap.className = 'ctl';
    const lab = label ? `<label>${label}</label>` : '';
    wrap.innerHTML = `${lab}<span class="holdhost"><input type="range" min="${log ? 0 : min}" max="${log ? 1 : max}" step="${log ? 0.0001 : step}"><span class="hold-fill"></span></span><input type="number" min="${min}" max="${max}" step="${step}">`;
    const [range, num] = wrap.querySelectorAll('input');
    // log: the range is a 0..1 track mapped to min..max logarithmically; num and onInput always carry the true value.
    const toTrack = log ? (v) => Life.valueToTrack(v, min, max) : (v) => v;
    const fromTrack = log ? (p) => Life.trackToValue(p, min, max) : (p) => p;
    range.value = toTrack(value); num.value = value;
    if (getDefault) {
      holdToReset(range, wrap.querySelector('.hold-fill'), () => {
        const d = getDefault(); // the number box mirrors the slider; it is not a hold target itself
        range.value = toTrack(d); num.value = d;
        onInput(+d);
        if (onReset) onReset();
      });
    }
    range.addEventListener('input', () => { const v = fromTrack(+range.value); num.value = v; onInput(v); });
    num.addEventListener('input', () => {
      if (num.value === '' || !Number.isFinite(+num.value)) return; // mid-typing, ignore
      const v = clamp(+num.value, min, max);
      range.value = toTrack(v); onInput(v);
    });
    num.addEventListener('blur', () => { num.value = fromTrack(+range.value); }); // snap display back into range
    wrap.range = range; wrap.num = num;
    return wrap;
  }

  // ---- world controls ---------------------------------------------------------
  function buildWorld() {
    const host = $('#world-controls');
    host.innerHTML = '';
    const defs = [['radius', 'Radius'], ['friction', 'Friction'], ['strength', 'Strength']];
    for (const [key, label] of defs) {
      const lim = CONFIG.WORLD_LIMITS[key];
      host.appendChild(sliderPair({
        label, min: lim.min, max: lim.max, step: lim.step, value: state.world[key],
        onInput: (v) => { state.world[key] = v; save(); },
        getDefault: () => defaultState().world[key],
      }));
    }
    // Density force: two plain number inputs (no max attribute, no clamp: any value may be typed). Strength 0 = off.
    for (const [key, label, min] of [['densityRadius', 'Density radius', 1], ['densityStrength', 'Density strength', 0]]) {
      const pair = document.createElement('div');
      pair.className = 'ctl capctl';
      pair.innerHTML = `<label>${label}</label><span class="holdhost"><input type="number" min="${min}" step="any"><span class="hold-fill"></span></span>`;
      const host2 = pair.querySelector('.holdhost'), num = host2.firstChild;
      num.value = state.world[key];
      holdToReset(host2, host2.querySelector('.hold-fill'), () => {
        state.world[key] = num.value = defaultState().world[key]; save();
      });
      num.addEventListener('input', () => {
        if (num.value === '' || !Number.isFinite(+num.value) || +num.value < min) return; // mid-typing, ignore
        state.world[key] = +num.value; save();
      });
      // Leaving the box with garbage restores the shipped value, same as sanitizeState.
      num.addEventListener('blur', () => {
        if (num.value !== '' && Number.isFinite(+num.value) && +num.value >= min) return;
        state.world[key] = num.value = defaultState().world[key]; save();
      });
      host.appendChild(pair);
    }
    // Sim speed: range slider, 1..100 whole physics steps per rendered frame. Takes effect live while
    // dragging; the number beside it is a plain readout. Hold ~600 ms to reset to 1.
    {
      const key = 'simSpeed', lim = CONFIG.WORLD_LIMITS.simSpeed;
      const pair = document.createElement('div');
      pair.className = 'ctl';
      pair.innerHTML = `<label>Sim speed</label><span class="holdhost"><input type="range" min="${lim.min}" max="${lim.max}" step="${lim.step}" aria-label="Sim speed"><span class="hold-fill"></span></span><output></output>`;
      const range = pair.querySelector('input'), out = pair.querySelector('output');
      range.value = state.world[key]; // state comes from sanitizeState, so it is already inside [min, max]
      out.value = range.value; // the readout mirrors the thumb's actual value
      holdToReset(range, pair.querySelector('.hold-fill'), () => {
        state.world[key] = defaultState().world[key];
        range.value = state.world[key]; out.value = range.value; save();
      });
      range.addEventListener('input', () => { state.world[key] = +range.value; out.value = range.value; save(); });
      host.appendChild(pair);
    }
    // Lab-only settings: map scale (lab torus = 1600*S x 1000*S) and particle count multiplier (every lab group's
    // count = max(1, round(base*M))). Both apply live while dragging and hold-to-reset to 1; neither touches Main.
    for (const [key, label, onChange, log] of [
      ['mapScale', 'Map scale', () => { const d = labSize(state); sim.setWorldSize(d.w, d.h); buildObjects(); }],
      ['countMult', 'Particle count multiplier', () => { sim.sync(state.groups, state.world.countMult); }, true],
    ]) {
      const lim = CONFIG.WORLD_LIMITS[key];
      host.appendChild(sliderPair({
        label, min: lim.min, max: lim.max, step: lim.step, value: state.world[key],
        onInput: (v) => { state.world[key] = v; onChange(); save(); },
        getDefault: () => defaultState().world[key], log,
      }));
    }
    // Max speed: a plain number input plus a "no max" checkbox. While "no max" is on the cap is disabled
    // in the sim, so the input is greyed out; unticking it enables the typed value.
    const caps = [['maxSpeed', 'noMaxSpeed', 'Max speed']];
    for (const [key, flag, label] of caps) {
      const pair = document.createElement('div');
      pair.className = 'ctl capctl';
      pair.innerHTML = `<label>${label}</label><span class="holdhost"><input type="number" min="1" step="any"><span class="hold-fill"></span></span><label class="nomax"><input type="checkbox"><span>no max</span></label>`;
      const host2 = pair.querySelector('.holdhost');
      const num = host2.firstChild, cb = pair.querySelector('.nomax input');
      num.value = state.world[key];
      function sync() { cb.checked = state.world[flag]; pair.classList.toggle('off', cb.checked); num.disabled = cb.checked; }
      // Hold listens on the wrapper, not the input: a disabled input (the shipped "no max" state) gets no
      // pointer events, but a hold-reset must still work there.
      holdToReset(host2, host2.querySelector('.hold-fill'), () => {
        state.world[key] = num.value = defaultState().world[key];
        state.world[flag] = defaultState().world[flag]; sync(); save(); // owner default (2026-12-29): NO max speed (checkbox on)
      });
      num.addEventListener('input', () => {
        if (num.value === '' || !Number.isFinite(+num.value) || +num.value < 1) return; // mid-typing, ignore
        state.world[key] = +num.value; save();
      });
      // Leaving the box with garbage falls back to the shipped "no max" state, same as sanitizeState.
      num.addEventListener('blur', () => {
        if (num.value !== '' && Number.isFinite(+num.value) && +num.value >= 1) return;
        state.world[key] = num.value = defaultState().world[key];
        state.world[flag] = true; sync(); save();
      });
      cb.addEventListener('change', () => { state.world[flag] = cb.checked; sync(); save(); });
      sync();
      host.appendChild(pair);
    }
    // Stick + Stick radius: game-dev-tab sliders (absolute world settings: they damp all creatures, not per-instance),
    // hold-to-reset like the other rows.
    for (const key of ['stick', 'stickRadius']) {
      const lim = CONFIG.WORLD_LIMITS[key];
      host.appendChild(sliderPair({
        label: key === 'stick' ? 'Stick' : 'Stick radius', min: lim.min, max: lim.max, step: lim.step, value: state.world[key],
        onInput: (v) => { state.world[key] = v; save(); },
        getDefault: () => defaultState().world[key],
      }));
    }
    // Attraction radius: Game-dev-tab slider (same pattern as Stick: an absolute for the whole world, not per object).
    // While > 0 it overrides the influence radius of EVERY object field and every wheat stem; 0 = off.
    {
      const lim = CONFIG.WORLD_LIMITS.attractionRadius;
      host.appendChild(sliderPair({
        label: 'Attraction radius', min: lim.min, max: lim.max, step: lim.step, value: state.world.attractionRadius,
        onInput: (v) => { state.world.attractionRadius = v; save(); },
        getDefault: () => defaultState().world.attractionRadius,
      }));
    }
    // Tag rows by tab (append order above): 0-4 + max speed + stick x2 + attraction radius = Game dev, sim speed / map scale / count mult = World.
    const rows = [...host.children], worldRows = new Set([5, 6, 7]);
    rows.forEach((r, i) => { r.dataset.wtab = worldRows.has(i) ? 'world' : 'game'; });
    applyWorldTab();
  }

  // Main world dev settings (own section, shown in Main only: the World section above is Lab-only). Wheat grow speed:
  // stages per WHEAT_STAGE_SECONDS of sim time, 0 = frozen; live while dragging; hold to reset to the default.
  function buildMainDev() {
    const host = $('#main-dev-controls'), lim = CONFIG.WORLD_LIMITS.wheatGrow;
    host.innerHTML = '';
    host.appendChild(sliderPair({
      label: 'Wheat grow speed', min: lim.min, max: lim.max, step: lim.step, value: state.world.wheatGrow,
      onInput: (v) => { state.world.wheatGrow = v; save(); },
      getDefault: () => defaultState().world.wheatGrow,
    }));
  }

  // ---- Objects tab: one row per OBJECT TYPE (today exactly the three wheat stages) ----
  // Rows are generated from the type list so future object types appear automatically. Each row: three persisted,
  // live, hold-to-reset values (0 = off: attraction follows the global Attraction radius then WHEAT_RANGE;
  // collision radius the stage's drawn footprint; break speed 0 = unbreakable) plus a preview canvas drawing the
  // stage's stem with BOTH radii: the collision disc (solid red) and the attraction ring (dashed blue).
  function buildObjectTypes() {
    const host = $('#object-types');
    host.innerHTML = '';
    WHEAT_NAMES.forEach((nm, stage) => {
      const t = state.objectStats[stage] || (state.objectStats[stage] = { attractionRadius: 0, collisionRadius: 0, breakSpeed: 0 });
      const row = document.createElement('div');
      row.className = 'object otype';
      row.innerHTML = `<div class="otype-head"><canvas class="otype-prev" width="150" height="96"></canvas><span class="otype-name"></span></div><div class="obj-nums"></div>`;
      row.querySelector('.otype-name').textContent = nm;
      const prev = row.querySelector('.otype-prev');
      const redraw = () => drawTypePreview(prev, stage, t);
      const nums = row.querySelector('.obj-nums');
      nums.appendChild(makeNumField('Attraction radius', { min: 0, get: () => t.attractionRadius, put: (v) => { t.attractionRadius = v; redraw(); }, def: () => 0 }).lab);
      nums.appendChild(makeNumField('Collision radius', { min: 0, get: () => t.collisionRadius, put: (v) => { t.collisionRadius = v; redraw(); }, def: () => 0 }).lab);
      nums.appendChild(makeNumField('Break speed', { min: 0, get: () => t.breakSpeed, put: (v) => { t.breakSpeed = v; redraw(); }, def: () => 0 }).lab);
      redraw();
      host.appendChild(row);
    });
  }
  function drawTypePreview(cv, stage, t) {
    const g = cv.getContext('2d'), W = cv.width, H = cv.height;
    const hit = +t.collisionRadius > 0 ? +t.collisionRadius : CONFIG.WHEAT_HIT_RADIUS[stage];
    const attr = +t.attractionRadius > 0 ? +t.attractionRadius
      : state.world.attractionRadius > 0 ? state.world.attractionRadius : CONFIG.WHEAT_RANGE;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#0d1016'; g.fillRect(0, 0, W, H);
    // Two labelled panels, each to its own scale: the collision (hit) disc around the real plant on the left,
    // the attraction ring on the right. One shared scale cannot keep a 5-unit seed readable next to a
    // 150..2000 field (the ring would fall entirely outside the canvas), so each radius gets a fitted view
    // and the captions carry the exact numbers. Red solid = hit zone, blue dashed = attraction field.
    const mid = W / 2 + 2, cy = H - 12;
    g.strokeStyle = '#2a303c'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(mid + 0.5, 2); g.lineTo(mid + 0.5, H - 2); g.stroke();
    g.font = '9px ui-monospace, monospace'; g.textAlign = 'center'; g.fillStyle = '#8089a0';
    const rHit = Math.max(hit, 8), cx1 = (mid - 8) / 2;
    const scH = Math.min((mid - 10) / (2 * rHit), (H - 22) / (2 * rHit));
    g.beginPath(); g.arc(cx1, cy, hit * scH, 0, 6.2832); // collision = hit zone (solid red disc)
    g.fillStyle = 'rgba(240, 85, 85, .15)'; g.fill();
    g.strokeStyle = 'rgba(240, 85, 85, .85)'; g.lineWidth = 1.2; g.stroke();
    g.save(); g.translate(cx1, cy); g.scale(scH, scH); drawWheat(g, 0, 0, stage, 1); g.restore();
    g.fillText('hit ' + hit, cx1, 11);
    const cx2 = mid + (W - mid) / 2, rAttr = Math.max(attr, 8);
    const scF = Math.min((W - mid - 10) / (2 * rAttr), (H - 22) / (2 * rAttr));
    g.beginPath(); g.arc(cx2, cy, attr * scF, 0, 6.2832); // attraction field (dashed blue ring)
    g.setLineDash([4, 3]); g.strokeStyle = 'rgba(106, 166, 255, .85)'; g.lineWidth = 1; g.stroke(); g.setLineDash([]);
    g.beginPath(); g.arc(cx2, cy, 1.5, 0, 6.2832); g.fillStyle = 'rgba(106, 166, 255, .9)'; g.fill(); // the stem
    g.fillText('field ' + attr, cx2, 11);
  }

  // World section sub-tabs: visibility only. Rows stay in the DOM, keep values, keep applying live.
  let worldTab = 'world';
  function applyWorldTab() {
    for (const r of document.querySelectorAll('#world-controls > [data-wtab]')) r.style.display = r.dataset.wtab === worldTab ? '' : 'none';
    for (const [id, t] of [['#wtab-world', 'world'], ['#wtab-game', 'game']]) {
      $(id).classList.toggle('sel', worldTab === t); $(id).setAttribute('aria-selected', String(worldTab === t));
    }
  }
  $('#wtab-world').addEventListener('click', () => { worldTab = 'world'; applyWorldTab(); });
  $('#wtab-game').addEventListener('click', () => { worldTab = 'game'; applyWorldTab(); });

  // ---- groups -----------------------------------------------------------------
  function buildGroups() {
    const host = $('#groups');
    host.innerHTML = '';
    if (!state.groups.length) {
      host.innerHTML = '<div class="empty">No groups. Add one.</div>';
    }
    state.groups.forEach((g, i) => {
      const row = document.createElement('div');
      row.className = 'group';
      row.innerHTML = `<span class="holdhost sw-host"><input type="color" aria-label="Color"><span class="hold-fill"></span></span><input type="text" maxlength="24" aria-label="Name"><button type="button" class="rm" title="Remove group" aria-label="Remove group">${icon('close')}</button>`;
      const [color, name] = row.querySelectorAll('input');
      const rm = row.querySelector('.rm');
      color.value = g.color;
      name.value = g.name;
      color.addEventListener('input', () => { g.color = color.value; save(); buildMatrix(); });
      // The native picker opens on click, and cancelling pointerdown does not stop that click. So block
      // pointer-driven clicks (detail > 0) outright, then reopen the picker ourselves on a quick release;
      // a completed hold-reset releases without opening it. Keyboard activation (detail 0) is untouched.
      color.addEventListener('click', (e) => { if (e.detail > 0) e.preventDefault(); });
      color.addEventListener('pointerdown', (e) => { e.preventDefault(); color.focus(); });
      holdToReset(color, row.querySelector('.hold-fill'), () => {
        g.color = color.value = g.defColor;
        save(); buildMatrix();
      }, { onRelease: (u, fired) => { if (!fired && u.type === 'pointerup' && u.target === color) color.click(); } });
      name.addEventListener('input', () => { g.name = name.value; save(); buildMatrix(); refreshObjectLabels(); });
      rm.addEventListener('click', () => {
        // Keep sim and model in lockstep: same index removed from both.
        sim.removeGroup(i);
        removeGroup(state, i);
        save(); buildGroups(); buildMatrix(); buildMaterials(); buildObjects(); updateAddButton();
      });
      row.appendChild(sliderPair({
        min: 0, max: CONFIG.MAX_COUNT, step: 1, value: g.count,
        onInput: (v) => { g.count = Math.round(v); save(); },
        getDefault: () => defaultCount(g),
      }));
      host.appendChild(row);
    });
  }

  function updateAddButton() {
    $('#btn-add').disabled = state.groups.length >= CONFIG.MAX_GROUPS;
  }

  // ---- matrix -----------------------------------------------------------------
  function paintCell(cell, v) {
    const a = Math.abs(v);
    const rgb = v > 0 ? 'var(--pull)' : 'var(--push)';
    cell.style.background = a < 0.005 ? '#1a1e27' : `rgba(${rgb}, ${0.1 + 0.2 * a})`;
    const fill = cell.firstChild;
    fill.style.background = `rgba(${rgb}, ${0.35 + 0.5 * a})`;
    fill.style.left = (v >= 0 ? 50 : 50 + v * 50) + '%';
    fill.style.width = a * 50 + '%';
    cell.lastChild.textContent = (v > 0.004 ? '+' : v < -0.004 ? '-' : '') + a.toFixed(2);
    cell.setAttribute('aria-valuenow', v.toFixed(2));
  }

  function makeCell(a, b) {
    const cell = document.createElement('div');
    cell.className = 'cell' + (a === b ? ' diag' : '');
    cell.tabIndex = 0;
    cell.setAttribute('role', 'slider');
    cell.setAttribute('aria-valuemin', '-1');
    cell.setAttribute('aria-valuemax', '1');
    cell.setAttribute('aria-label', `${state.groups[a].name} affected by ${state.groups[b].name}`);
    cell.title = cell.getAttribute('aria-label');
        // order matters: paintCell uses firstChild (bar) and lastChild (label)
    cell.innerHTML = '<div class="fill"></div><div class="hold-fill"></div><div class="val"></div>';

    const set = (v) => {
      v = quantizeCell(v); // 0.05 grid; also makes exact neutral easy to hit
      state.matrix[a][b] = v;
      paintCell(cell, v);
      save();
    };
    const fromX = (e) => {
      const r = cell.getBoundingClientRect();
      set(((e.clientX - r.left) / r.width) * 2 - 1);
    };

    // Hold without moving = back to the factory value for this pair.
    const hold = holdToReset(cell, cell.querySelector('.hold-fill'), () => set(defaultCell(state.groups, a, b)));

    // Shift-drag = fine relative scrub, for values the 52px absolute mapping can't hit.
    let fine = null;
    cell.addEventListener('pointerdown', (e) => {
      cell.setPointerCapture(e.pointerId);
      cell.focus();
      if (e.shiftKey) fine = { x: e.clientX, v: state.matrix[a][b] };
      else { fine = null; fromX(e); }
      e.preventDefault();
    });
    cell.addEventListener('pointermove', (e) => {
      if (!cell.hasPointerCapture(e.pointerId) || hold.fired) return; // after a hold-reset, jitter must not undo it
      if (e.shiftKey) {
        if (!fine) fine = { x: e.clientX, v: state.matrix[a][b] };
        set(fine.v + (e.clientX - fine.x) / 400);
      } else { fine = null; fromX(e); }
    });
    cell.addEventListener('dblclick', () => set(0));
    cell.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.05;
      const cur = state.matrix[a][b];
      let v = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = cur + step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = cur - step;
      else if (e.key === '0' || e.key === 'Delete') v = 0;
      if (v === null) return;
      e.preventDefault();
      set(v);
    });
    paintCell(cell, state.matrix[a][b]);
    return cell;
  }

  // Matrix = grid of square cells (row = affected, column = affecting). Click a square -> popup slider.
  let pop = null; // {el, opener}
  function closePop() {
    if (!pop) return;
    pop.el.remove(); pop.opener.classList.remove('open'); pop = null;
  }
  function paintSq(sq, v) {
    sq.style.background = cellTint(v);
    sq.firstChild.textContent = (v < -0.004 ? '-' : '') + Math.abs(v).toFixed(2);
    sq.classList.toggle('bright', Math.abs(v) > 0.5);
  }
  // Value popup for any grid square: title text plus get/put/getDefault closures (the creature grid and the wheat grid share it).
  function openPop(sq, title, get, put, getDefault) {
    if (pop && pop.opener === sq) { closePop(); return; }
    closePop();
    const el = document.createElement('div');
    el.className = 'mpop';
    el.setAttribute('role', 'dialog');
    el.innerHTML = '<div class="mpop-head"><span class="mpop-title"></span><b class="mpop-val"></b><button type="button" class="mpop-x" aria-label="Close">' + icon('close') + '</button></div>';
    el.querySelector('.mpop-title').textContent = title;
    const valEl = el.querySelector('.mpop-val');
    const showVal = (v) => { valEl.textContent = (v > 0.004 ? '+' : v < -0.004 ? '-' : '') + Math.abs(v).toFixed(2); };
    showVal(get());
    el.insertBefore(makeValueCell({
      label: title, get,
      put: (v) => { put(v); paintSq(sq, v); showVal(v); },
      getDefault,
    }), null);
    el.querySelector('.mpop-x').addEventListener('click', closePop);
    document.body.appendChild(el);
    const r = sq.getBoundingClientRect(), pw = el.offsetWidth, ph = el.offsetHeight;
    el.style.left = clamp(r.left + r.width / 2 - pw / 2, 4, Math.max(4, window.innerWidth - pw - 4)) + 'px';
    el.style.top = (r.bottom + 6 + ph > window.innerHeight ? Math.max(4, r.top - ph - 6) : r.bottom + 6) + 'px';
    sq.classList.add('open');
    pop = { el, opener: sq };
  }
  document.addEventListener('pointerdown', (e) => {
    if (pop && !pop.el.contains(e.target) && (pop.strict || !pop.opener.contains(e.target))) closePop();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pop) { closePop(); } });

  function buildMatrix() {
    closePop();
    const host = $('#matrix');
    const n = state.groups.length;
    host.innerHTML = '';
    if (!n) { host.style.display = 'block'; host.innerHTML = '<div class="empty">Empty.</div>'; return; }
    host.style.display = 'grid';
    host.style.gridTemplateColumns = `26px repeat(${n}, 46px)`;
    host.appendChild(document.createElement('div')); // corner
    state.groups.forEach((g) => host.appendChild(swatch(g, true)));
    for (let a = 0; a < n; a++) {
      host.appendChild(swatch(state.groups[a], false));
      for (let b = 0; b < n; b++) {
        const sq = document.createElement('button');
        sq.type = 'button';
        sq.className = 'sq' + (a === b ? ' diag' : '');
        const lbl = `${state.groups[a].name} affected by ${state.groups[b].name}`;
        sq.title = lbl; sq.setAttribute('aria-label', lbl);
        sq.innerHTML = '<span></span>';
        paintSq(sq, state.matrix[a][b]);
        sq.addEventListener('click', () => openPop(sq, lbl, () => state.matrix[a][b], (v) => { state.matrix[a][b] = v; }, () => defaultCell(state.groups, a, b)));
        host.appendChild(sq);
      }
    }
    buildWheatMatrix();
  }
  // Second forces grid, right below the first: row = this creature's colour (affected), column = a wheat object type
  // (seed / half grown stem / fully grown stem). +1 pulls the colour toward that object, -1 pushes it away. Stored per
  // creature (state.wheatMatrix -> snapshot -> placed instance) and only acts in the Main world, where the wheat lives.
  function buildWheatMatrix() {
    const host = $('#wheat-matrix'), n = state.groups.length;
    host.innerHTML = '';
    if (!n) { host.style.display = 'block'; host.innerHTML = '<div class="empty">Empty.</div>'; return; }
    host.style.display = 'grid';
    host.style.gridTemplateColumns = '26px repeat(3, 46px)';
    host.appendChild(document.createElement('div'));
    WHEAT_NAMES.forEach((nm, s) => {
      const h = document.createElement('div');
      h.className = 'hdr col'; h.title = nm;
      h.innerHTML = '<span class="sw"></span><span class="nm"></span>';
      h.firstChild.style.background = WHEAT_COLORS[s];
      h.lastChild.textContent = ['Seed', 'Half', 'Full'][s];
      host.appendChild(h);
    });
    for (let a = 0; a < n; a++) {
      host.appendChild(swatch(state.groups[a], false));
      for (let s = 0; s < 3; s++) {
        const sq = document.createElement('button');
        sq.type = 'button';
        sq.className = 'sq';
        const lbl = `${state.groups[a].name} affected by ${WHEAT_NAMES[s]}`;
        sq.title = lbl; sq.setAttribute('aria-label', lbl);
        sq.innerHTML = '<span></span>';
        paintSq(sq, state.wheatMatrix[a][s]);
        sq.addEventListener('click', () => openPop(sq, lbl, () => state.wheatMatrix[a][s], (v) => { state.wheatMatrix[a][s] = v; }, () => 0));
        host.appendChild(sq);
      }
    }
  }
  const WHEAT_COLORS = ['#8a5a2b', '#7cc04a', '#e2b33c']; // seed / half stem / full stem
  function swatch(g, col) {
    const h = document.createElement('div');
    h.className = 'hdr' + (col ? ' col' : '');
    h.title = g.name;
    h.innerHTML = '<span class="sw"></span><span class="nm"></span>';
    h.firstChild.style.background = g.color;
    if (col) h.lastChild.textContent = g.name.slice(0, 5);
    return h;
  }

  // ---- objects ----------------------------------------------------------------
  // Same slider cell behaviour as the matrix (drag, 0.05 grid, arrow keys, shift-fine, dblclick/0/Delete zero,
  // hold-to-reset), but bound to an arbitrary get/set pair. Hold-reset default for object strengths is 0.
  function makeValueCell({ label, get, put, getDefault }) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    cell.tabIndex = 0;
    cell.setAttribute('role', 'slider');
    cell.setAttribute('aria-valuemin', '-1');
    cell.setAttribute('aria-valuemax', '1');
    cell.setAttribute('aria-label', label);
    cell.title = label;
    cell.innerHTML = '<div class="fill"></div><div class="hold-fill"></div><div class="val"></div>';
    const set = (v) => { v = quantizeCell(v); put(v); paintCell(cell, v); save(); };
    const fromX = (e) => { const r = cell.getBoundingClientRect(); set(((e.clientX - r.left) / r.width) * 2 - 1); };
    const hold = holdToReset(cell, cell.querySelector('.hold-fill'), () => set(getDefault()));
    let fine = null;
    cell.addEventListener('pointerdown', (e) => {
      cell.setPointerCapture(e.pointerId);
      cell.focus();
      if (e.shiftKey) fine = { x: e.clientX, v: get() };
      else { fine = null; fromX(e); }
      e.preventDefault();
    });
    cell.addEventListener('pointermove', (e) => {
      if (!cell.hasPointerCapture(e.pointerId) || hold.fired) return;
      if (e.shiftKey) {
        if (!fine) fine = { x: e.clientX, v: get() };
        set(fine.v + (e.clientX - fine.x) / 400);
      } else { fine = null; fromX(e); }
    });
    cell.addEventListener('dblclick', () => set(0));
    cell.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.05;
      let v = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = get() + step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = get() - step;
      else if (e.key === '0' || e.key === 'Delete') v = 0;
      if (v === null) return;
      e.preventDefault();
      set(v);
    });
    paintCell(cell, get());
    return cell;
  }

  // Plain number input with hold-to-reset, shared by the material/object "Strength x" and "Reach" fields.
  // get() -> current number, put(v) stores it, min = smallest valid value, def = hold-reset/blur-garbage value.
  // onClear (optional): blur with an EMPTY box runs this instead of put(def()) - used by the object
  // Reach field so clearing it returns the object to following its material.
  function makeNumField(label, { min, get, put, def, onClear }) {
    const lab = document.createElement('label');
    lab.innerHTML = `${label}<span class="holdhost"><input type="number" min="${min}" step="any"><span class="hold-fill"></span></span>`;
    const host = lab.querySelector('.holdhost'), num = host.firstChild;
    num.value = get();
    holdToReset(host, host.querySelector('.hold-fill'), () => { put(def()); num.value = get(); save(); });
    num.addEventListener('input', () => {
      if (num.value === '' || !Number.isFinite(+num.value) || +num.value < min) return; // mid-typing, ignore
      put(+num.value); save();
    });
    num.addEventListener('blur', () => {
      if (num.value === '' && onClear) onClear();
      else if (num.value === '' || !Number.isFinite(+num.value) || +num.value < min) put(def());
      num.value = get(); save();
    });
    return { lab, num };
  }

  function buildMaterials() {
    const host = $('#materials');
    host.innerHTML = '';
    state.materials.forEach((m, mi) => {
      const row = document.createElement('div');
      row.className = 'object material';
      row.innerHTML = `<div class="mat-head"><input type="color" aria-label="Material color"><span class="mat-name">Material ${mi + 1}</span><button type="button" class="rm" title="Remove material" aria-label="Remove material">${icon('close')}</button></div><div class="mat-nums"></div><div class="obj-cells"></div>`;
      const color = row.querySelector('input[type=color]');
      color.value = m.color;
      color.addEventListener('input', () => { m.color = color.value; save(); buildObjects(); });
      row.querySelector('.rm').addEventListener('click', () => {
        if (!removeMaterial(state, mi)) return; // last material is protected
        save(); buildMaterials(); buildObjects();
      });
      row.querySelector('.rm').disabled = state.materials.length <= 1;
      const nums = row.querySelector('.mat-nums');
      nums.appendChild(makeNumField('Strength x', { min: 0, get: () => m.strengthMult, put: (v) => { m.strengthMult = v; }, def: () => 1 }).lab);
      nums.appendChild(makeNumField('Reach', { min: 1, get: () => m.reach, put: (v) => { m.reach = v; buildObjects(); }, def: () => CONFIG.DEFAULT_OBJECT_RANGE }).lab);
      const cells = row.querySelector('.obj-cells');
      state.groups.forEach((g, gi) => {
        const wrap = document.createElement('div');
        wrap.className = 'obj-cell';
        const lab = document.createElement('span');
        lab.textContent = g.name; lab.title = g.name; lab.dataset.group = gi;
        wrap.appendChild(lab);
        wrap.appendChild(makeValueCell({
          label: `${g.name} attracted to material ${mi + 1}`,
          get: () => m.strengths[gi], put: (v) => { m.strengths[gi] = v; }, getDefault: () => 0,
        }));
        cells.appendChild(wrap);
      });
      host.appendChild(row);
    });
  }

  function buildObjects() {
    const host = $('#objects');
    host.innerHTML = '';
    if (!state.objects.length) host.innerHTML = '<div class="empty">No objects.</div>';
    state.objects.forEach((o, oi) => {
      const row = document.createElement('div');
      row.className = 'object';
      row.innerHTML = `<div class="obj-head"><label>X<input type="number" step="any" data-k="x"></label><label>Y<input type="number" step="any" data-k="y"></label><label>Size<input type="number" step="any" data-k="radius"></label><button type="button" class="rm" title="Remove object" aria-label="Remove object">${icon('close')}</button></div><div class="chips" role="radiogroup" aria-label="Material"></div><div class="obj-nums"></div>`;
      const lims = { x: [0, labSize(state).w], y: [0, labSize(state).h], radius: [1, Infinity] };
      row.querySelectorAll('input[type=number]').forEach((inp) => {
        const k = inp.dataset.k, [lo, hi] = lims[k];
        inp.min = lo; if (hi !== Infinity) inp.max = hi;
        inp.value = o[k];
        inp.addEventListener('input', () => {
          if (inp.value === '' || !Number.isFinite(+inp.value)) return; // mid-typing, ignore
          o[k] = clamp(+inp.value, lo, hi); save();
        });
        inp.addEventListener('blur', () => { if (inp.value === '' || !Number.isFinite(+inp.value)) o[k] = k === 'radius' ? CONFIG.DEFAULT_OBJECT_RADIUS : o[k]; inp.value = o[k]; save(); });
      });
      row.querySelector('.rm').addEventListener('click', () => { removeObject(state, oi); save(); buildObjects(); });
      const chips = row.querySelector('.chips');
      state.materials.forEach((m, mi) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip' + (o.mat === mi ? ' sel' : '');
        chip.style.background = m.color;
        chip.title = chip.ariaLabel = `Material ${mi + 1}`;
        chip.setAttribute('role', 'radio'); chip.setAttribute('aria-checked', String(o.mat === mi));
        chip.addEventListener('click', () => { o.mat = mi; save(); buildObjects(); });
        chips.appendChild(chip);
      });
      const nums = row.querySelector('.obj-nums');
      nums.appendChild(makeNumField('Strength x', { min: 0, get: () => o.strengthMult, put: (v) => { o.strengthMult = v; }, def: () => 1 }).lab);
      // Reach: dimmed + "auto" while following the material; typing pins it; "x" returns to following.
      const mat = state.materials[o.mat];
      const rf = makeNumField('Reach', {
        min: 1,
        get: () => (o.reach != null ? o.reach : mat ? mat.reach : CONFIG.DEFAULT_OBJECT_RANGE),
        put: (v) => { o.reach = v; rf.lab.classList.remove('auto'); useMat.hidden = false; },
        def: () => CONFIG.DEFAULT_OBJECT_RANGE,
        onClear: () => { o.reach = null; rf.lab.classList.add('auto'); useMat.hidden = true; },
      });
      const useMat = document.createElement('button');
      useMat.type = 'button'; useMat.className = 'usemat'; useMat.textContent = 'use material';
      useMat.title = 'Follow the material reach';
      useMat.addEventListener('click', () => { o.reach = null; save(); buildObjects(); });
      rf.lab.appendChild(useMat);
      const tag = document.createElement('span'); tag.className = 'autotag'; tag.textContent = 'auto';
      rf.lab.appendChild(tag);
      rf.lab.classList.toggle('auto', o.reach == null); useMat.hidden = o.reach == null;
      nums.appendChild(rf.lab);
      host.appendChild(row);
    });
  }
  function refreshObjectLabels() {
    document.querySelectorAll('#materials .obj-cell > span').forEach((s) => { s.textContent = s.title = state.groups[+s.dataset.group].name; });
  }

  // ---- buttons ----------------------------------------------------------------
  function setPaused(p) {
    paused = p;
    $('#btn-pause').innerHTML = `${icon(p ? 'play' : 'pause')}<span>${p ? 'Play' : 'Pause'}</span>`;
    hudState();
  }
  function hudState() { $('#hud-state').textContent = performance.now() < hudMsgT ? hudMsg : paused ? 'paused' : ''; }
  $('#btn-pause').addEventListener('click', () => setPaused(!paused));
  $('#btn-scatter').addEventListener('click', () => sim.scatter());
  $('#btn-add').addEventListener('click', () => {
    if (addGroup(state) < 0) return;
    save(); buildGroups(); buildMatrix(); buildMaterials(); buildObjects(); updateAddButton();
  });
  $('#btn-add-material').addEventListener('click', () => {
    if (addMaterial(state) < 0) return;
    save(); buildMaterials(); buildObjects();
  });
  $('#btn-add-object').addEventListener('click', () => {
    const had = state.materials.length;
    addObject(state);
    save(); if (state.materials.length !== had) buildMaterials(); buildObjects();
  });
  $('#btn-reset').addEventListener('click', () => {
    try { localStorage.removeItem(CONFIG.STORAGE_KEY); } catch (e) { /* nothing stored anyway */ }
    const keep = { creatures: state.creatures, creatureNextId: state.creatureNextId, main: state.main, mainNextId: state.mainNextId, wheat: state.wheat };
    state = Object.assign(defaultState(), keep); // the lab reset must not wipe saved creatures / placed instances
    sim.n = 0; sim.setWorldSize(labSize(state).w, labSize(state).h); sim.sync(state.groups, state.world.countMult); // fresh particles for fresh preset
    buildAll();
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !/^(INPUT|TEXTAREA|BUTTON)$/.test(document.activeElement.tagName) && !document.activeElement.classList.contains('cell')) {
      e.preventDefault(); setPaused(!paused);
    }
  });

  function buildAll() { buildWorld(); buildMainDev(); buildObjectTypes(); buildGroups(); buildMatrix(); buildMaterials(); buildObjects(); updateAddButton(); buildCreatures(); buildInstances(); buildWheatPalette(); applyMode(); }

  // ---- rendering --------------------------------------------------------------
  const canvas = $('#world');
  const ctx = canvas.getContext('2d');
  let cssW = 1, cssH = 1, dpr = 1;
  function resize() {
    dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    cssW = r.width; cssH = r.height;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  function draw() {
    if (isMain()) { drawMain(); return; }
    const { w: W, h: H } = labSize(state);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Letterbox: the world has a fixed aspect so physics never depends on window size.
    const scale = Math.min(cssW / W, cssH / H) * dpr;
    const ox = (canvas.width - W * scale) / 2, oy = (canvas.height - H * scale) / 2;
    ctx.setTransform(scale, 0, 0, scale, ox, oy);
    ctx.fillStyle = '#080a0e';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#1b2029';
    ctx.lineWidth = 1 / scale * dpr;
    ctx.strokeRect(0, 0, W, H);

    // Static objects: under the particles.
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    for (const o of state.objects) {
      const om = state.materials && state.materials[o.mat];
      ctx.fillStyle = om ? om.color : CONFIG.DEFAULT_MATERIAL_COLOR;
      ctx.beginPath();
      ctx.arc(o.x, o.y, o.radius, 0, 6.2832);
      ctx.fill();
      ctx.stroke();
    }
    if (hoverObj >= 0 && state.objects[hoverObj]) {
      const o = state.objects[hoverObj];
      ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath(); ctx.arc(o.x, o.y, o.radius, 0, 6.2832); ctx.stroke();
    }

    const { x, y, type, n } = sim;
    const R = CONFIG.DOT_RADIUS;
    for (let g = 0; g < state.groups.length; g++) {
      ctx.fillStyle = state.groups[g].color;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        if (type[i] !== g) continue;
        ctx.moveTo(x[i] + R, y[i]);
        ctx.arc(x[i], y[i], R, 0, 6.2832);
      }
      ctx.fill();
    }
  }

  // ---- object manipulation (editor-only; objects stay static to the sim) ----------------
  // One transform shared by draw() and hit-testing so they cannot drift (CSS px, letterboxed).
  function viewT() {
    const d = worldDims();
    const sc = Math.min(cssW / d.w, cssH / d.h);
    return { sc, ox: (cssW - d.w * sc) / 2, oy: (cssH - d.h * sc) / 2 };
  }
  // Main-world view: the flat 2D world is PRESENTED as a plane leaned back CONFIG.MAIN_TILT degrees
  // from top-down (the sim stays 2D - this transform touches drawing and pointer mapping only).
  // The projected world is a trapezoid (near bottom edge widest); mainView() letterboxes its bounding
  // box into the canvas exactly like viewT() does for the flat views. Every Main draw and toWorld()
  // share this, so they cannot drift.
  function mainView() {
    const a = projectMain(0, 0), b = projectMain(CONFIG.WORLD_W, 0), c = projectMain(0, CONFIG.WORLD_H), d = projectMain(CONFIG.WORLD_W, CONFIG.WORLD_H);
    const x0 = Math.min(a.x, c.x), x1 = Math.max(b.x, d.x), y0 = Math.min(a.y, b.y), y1 = Math.max(c.y, d.y);
    const zoom = Math.min(cssW / (x1 - x0), cssH / (y1 - y0)); // CSS px per projected unit
    return { zoom, ox: (cssW - (x1 - x0) * zoom) / 2 - x0 * zoom, oy: (cssH - (y1 - y0) * zoom) / 2 - y0 * zoom };
  }
  function toWorld(e) {
    const r = canvas.getBoundingClientRect();
    if (isMain()) { // unproject through the exact same projection the Main view draws with
      const v = mainView();
      const p = unprojectMain((e.clientX - r.left - v.ox) / v.zoom, (e.clientY - r.top - v.oy) / v.zoom);
      return { x: p.x, y: p.y, sc: v.zoom * projectMain(p.x, p.y).s }; // sc = local CSS px per world unit (px-slop hit tests)
    }
    const t = viewT();
    return { x: (e.clientX - r.left - t.ox) / t.sc, y: (e.clientY - r.top - t.oy) / t.sc, sc: t.sc };
  }
  function pickObject(p) {
    const slop = 4 / p.sc; // ~4 css px
    for (let i = state.objects.length - 1; i >= 0; i--) { // topmost (last drawn) wins
      const o = state.objects[i];
      if (Math.hypot(p.x - o.x, p.y - o.y) <= o.radius + slop) return i;
    }
    return -1;
  }
  function syncObjInputs(oi) {
    const row = $('#objects').children[oi], o = state.objects[oi];
    if (!row || !o) return;
    for (const k of ['x', 'y', 'radius']) { const inp = row.querySelector(`input[data-k="${k}"]`); if (inp) inp.value = o[k]; }
  }
  let hoverObj = -1, dragObj = -1, dragDx = 0, dragDy = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isMain()) return;
    const p = toWorld(e), i = pickObject(p);
    if (i < 0) return;
    dragObj = i; dragDx = state.objects[i].x - p.x; dragDy = state.objects[i].y - p.y;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (isMain()) return;
    const p = toWorld(e);
    if (dragObj >= 0) {
      const o = state.objects[dragObj];
      if (!o) { dragObj = -1; return; }
      const d = labSize(state); o.x = clamp(p.x + dragDx, 0, d.w); o.y = clamp(p.y + dragDy, 0, d.h);
      syncObjInputs(dragObj);
      return;
    }
    hoverObj = pickObject(p);
    canvas.style.cursor = hoverObj >= 0 ? 'move' : '';
  });
  const endDrag = (e) => {
    if (dragObj < 0) return;
    dragObj = -1; save();
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    hoverObj = pickObject(toWorld(e)); canvas.style.cursor = hoverObj >= 0 ? 'move' : '';
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { if (dragObj < 0) { hoverObj = -1; canvas.style.cursor = ''; } });
  canvas.addEventListener('wheel', (e) => {
    if (isMain() || dragObj >= 0) return; // main world: wheel does nothing; resizing is locked while an object is being moved
    const i = pickObject(toWorld(e));
    if (i < 0) return;
    e.preventDefault();
    const o = state.objects[i];
    o.radius = Math.max(1, Math.round(o.radius * Math.exp(-Math.sign(e.deltaY) * 0.06) * 10) / 10);
    syncObjInputs(i); save();
  }, { passive: false });

  // ---- dying wheat (broken stems): app-side corpses = a sprite glued to a physics ball ----
  // A corpse is purely a visual: it is not wheat (no attraction field, cannot be re-broken), it is
  // never saved (a reload mid-fall simply loses it), and its timer runs on real frame dt in EVERY
  // mode, so it always finishes and vanishes on schedule - never stranded half-shrunken. The ball's
  // radius is the stage's effective collision radius (per-type override else the drawn footprint) -
  // the same disc that defined the hit zone; it bounces on the world's bottom-edge ground and shoves
  // particles aside via the sim's static-disc response (pushParticlesCircle).
  const corpses = [];
  function spawnCorpsesFrom(simM) { // consume the sim's per-step break records (spawn at the break instant)
    for (const b of simM.broken || []) {
      const t = state.objectStats && state.objectStats[b.stage];
      spawnWheatCorpse(corpses, b.x, b.y, b.stage, t && +t.collisionRadius > 0 ? +t.collisionRadius : CONFIG.WHEAT_HIT_RADIUS[b.stage]);
    }
    simM.broken.length = 0;
  }

  // ---- main loop --------------------------------------------------------------
  let last = performance.now(), fpsFrames = 0, fpsT = last, wheatDirty = false, wheatSaveT = last, hudBroken = -1, hudBrokenShown = null;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = (now - last) / 1000;
    last = now;
    if (isObjects()) {
      // Objects tab: a settings page outside both maps. Neither world steps or draws, so switching there -
      // and back - leaves both worlds exactly as they were. The HUD counter stays visible.
    } else if (isMain()) {
      if (!paused) for (let s = stepsPerFrame(state.world.simSpeed); s > 0; s--) { simMain.step(dt, state); if (growWheat(state, dt)) wheatDirty = true; } // world constants shared with the lab; instances carry their own matrices
      spawnCorpsesFrom(simMain); // stems broken THIS step start falling now (counter/seeds already fired in-step)
      if (wheatDirty || (state.wheat.length && now - wheatSaveT > 3000)) { wheatDirty = false; wheatSaveT = now; save(); buildInstances(); } // persist growth (stage changes at once, progress every ~3 s)
    } else {
      sim.sync(state.groups, state.world.countMult); // applies count edits (and the lab multiplier) even while paused
      if (!paused) for (let s = stepsPerFrame(state.world.simSpeed); s > 0; s--) sim.step(dt, state); // Sim clamps dt to [MIN_DT, MAX_DT]
    }
    // Dying wheat corpses tick on real frame time in EVERY mode (Lab/Objects/backgrounded tab just
    // burns their timers), so a corpse always finishes and disappears on schedule - never stranded.
    if (corpses.length) stepWheatCorpses(corpses, dt);
    // Each corpse ball shoves particles out of its way with the sim's static-disc response (Main
    // world only: corpses belong to simMain, and the ball never reacts - one-way push).
    if (isMain() && corpses.length) for (const c of corpses) simMain.pushParticlesCircle(c.x, c.y, c.r);
    if (!isObjects()) draw();
    // Wheat broken counter (sim bumps state.wheatBroken in the same step as the break): live every frame.
    // Shown on the Main world and Objects tab (0 included); hidden on the Lab, where no wheat lives.
    const wb = state.wheatBroken | 0, shown = isMain() || isObjects();
    if (wb !== hudBroken || shown !== hudBrokenShown) {
      hudBroken = wb; hudBrokenShown = shown;
      $('#hud-broken').textContent = shown ? 'Wheat broken: ' + wb : '';
    }
    fpsFrames++;
    if (now - fpsT >= 500) {
      $('#hud-fps').textContent = Math.round((fpsFrames * 1000) / (now - fpsT)) + ' fps';
      $('#hud-count').textContent = (isMain() ? simMain.n : sim.n) + ' particles';
      $('#btn-add-creature').disabled = sim.n === 0;
      fpsFrames = 0; fpsT = now; hudState();
    }
  }

  // ---- creatures + main world ---------------------------------------------------------
  function setMode(m) {
    if (m === state.mode) return;
    cancelDrags();
    state.mode = m;
    closePop();
    // Entering Main rebuilds the instance sim only when it has never been built: otherwise the placed
    // particles keep their exact positions and velocities, so Objects (and Lab) round-trips resume
    // precisely where the world left off.
    if (m === 'main' && simMain.instM.length === 0 && state.main.instances.length) rebuildMain();
    if (m === 'objects') buildObjectTypes();
    applyMode(); buildCreatures(); save();
  }
  function applyMode() {
    const objs = isObjects();
    document.body.classList.toggle('mode-main', isMain());
    document.body.classList.toggle('mode-objects', objs);
    const sel = (id, on) => { $(id).classList.toggle('sel', on); $(id).setAttribute('aria-selected', String(on)); };
    sel('#tab-lab', !isMain() && !objs); sel('#tab-main', isMain()); sel('#tab-objects', objs);
    if (isMain() && simMain.instM.length === 0 && state.main.instances.length) rebuildMain();
    canvas.style.cursor = '';
  }
  $('#tab-lab').addEventListener('click', () => setMode('lab'));
  $('#tab-main').addEventListener('click', () => setMode('main'));
  $('#tab-objects').addEventListener('click', () => setMode('objects'));

  function addCreatureFromUi() {
    const inp = $('#creature-name');
    const name = (inp.value.trim() || 'Creature ' + (state.creatureNextId || 1)).slice(0, 24);
    const hit = state.creatures.find((c) => c.name === name);
    if (hit) { askReplaceCreature(hit); return; }
    const c = addCreature(state, sim, name);
    if (!c) { flash('no particles to save'); hudState(); return; }
    inp.value = '';
    save(); buildCreatures();
  }
  // Name collision: small dialog (same pop machinery) - Replace overwrites the entry in place, Cancel/outside/Escape do nothing.
  function askReplaceCreature(hit) {
    closePop();
    const opener = $('#btn-add-creature');
    const el = document.createElement('div');
    el.className = 'mpop cpop';
    el.setAttribute('role', 'dialog');
    el.innerHTML = '<div class="mpop-head"><span class="mpop-title"></span></div><div class="cpop-btns"><button type="button" class="cpop-replace">Replace</button><button type="button" class="cpop-cancel">Cancel</button></div>';
    el.querySelector('.mpop-title').textContent = 'A creature named "' + hit.name + '" already exists.';
    el.querySelector('.cpop-cancel').addEventListener('click', closePop);
    el.querySelector('.cpop-replace').addEventListener('click', () => {
      closePop();
      if (!replaceCreature(state, sim, hit.id)) { flash('no particles to save'); hudState(); return; }
      $('#creature-name').value = '';
      save(); buildCreatures();
    });
    document.body.appendChild(el);
    const r = opener.getBoundingClientRect(), pw = el.offsetWidth, ph = el.offsetHeight;
    el.style.left = clamp(r.left + r.width / 2 - pw / 2, 4, Math.max(4, window.innerWidth - pw - 4)) + 'px';
    el.style.top = (r.bottom + 6 + ph > window.innerHeight ? Math.max(4, r.top - ph - 6) : r.bottom + 6) + 'px';
    opener.classList.add('open');
    pop = { el, opener };
  }
  $('#btn-add-creature').addEventListener('click', addCreatureFromUi);
  $('#creature-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') addCreatureFromUi(); e.stopPropagation(); });
  $('#creature-name').placeholder = 'Creature name';

  // Lab tap on a library card: confirm, then load that creature into the lab (Replace) or do nothing (Cancel/outside/Escape).
  function askLoadCreature(c, card) {
    closePop();
    const el = document.createElement('div');
    el.className = 'mpop cpop';
    el.setAttribute('role', 'dialog');
    el.innerHTML = '<div class="mpop-head"><span class="mpop-title"></span></div><div class="cpop-btns"><button type="button" class="cpop-replace">Replace</button><button type="button" class="cpop-cancel">Cancel</button></div>';
    el.querySelector('.mpop-title').textContent = 'Replace the current lab with "' + c.name + '"?';
    el.querySelector('.cpop-cancel').addEventListener('click', closePop);
    el.querySelector('.cpop-replace').addEventListener('click', () => {
      closePop();
      loadCreatureIntoLab(state, sim, c); save(); buildGroups(); buildMatrix(); buildMaterials(); buildObjects(); updateAddButton();
      $('#creature-name').value = c.name;
    });
    document.body.appendChild(el);
    const r = card.getBoundingClientRect(), pw = el.offsetWidth, ph = el.offsetHeight;
    el.style.left = clamp(r.left, 4, Math.max(4, window.innerWidth - pw - 4)) + 'px';
    el.style.top = (r.bottom + 6 + ph > window.innerHeight ? Math.max(4, r.top - ph - 6) : r.bottom + 6) + 'px';
    card.classList.add('open');
    pop = { el, opener: card, strict: true };
  }

  function buildCreatures() {
    const host = $('#creatures');
    host.innerHTML = '';
    if (!state.creatures.length) host.innerHTML = '<div class="empty">No creatures saved.</div>';
    for (const c of state.creatures) {
      const card = document.createElement('div');
      card.className = 'ccard' + (isMain() ? ' draggable' : '');
      card.innerHTML = '<span class="dots"></span><span class="cn"></span><span class="cc"></span>' + `<button type="button" class="rm sm" title="Delete creature (placed copies stay)" aria-label="Delete creature">${icon('close')}</button>`;
      card.querySelector('.cn').textContent = c.name;
      card.querySelector('.cc').textContent = c.cells.length + ' particles';
      for (const g of c.groups) { const d = document.createElement('i'); d.style.background = g.color; card.querySelector('.dots').appendChild(d); }
      card.querySelector('.rm').addEventListener('click', () => { removeCreature(state, c.id); save(); buildCreatures(); });
      card.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target.closest('.rm')) return;
        if (!isMain()) { // lab: tap on the LEFT part of the card asks before replacing the lab's content; elsewhere nothing happens
          const r = card.getBoundingClientRect();
          if (inLabTapZone(e.clientX - r.left, r.width)) askLoadCreature(c, card);
          e.preventDefault(); return;
        }
        startLibraryDrag(c, e); e.preventDefault();
      });
      host.appendChild(card);
    }
  }
  function buildInstances() {
    const host = $('#instances');
    host.innerHTML = '';
    const insts = state.main.instances;
    if (!insts.length && !state.wheat.length) host.innerHTML = '<div class="empty">Nothing placed.</div>';
    insts.forEach((it, k) => {
      const row = document.createElement('div');
      row.className = 'irow';
      row.innerHTML = `<span class="cn"></span><span class="cc"></span><button type="button" class="rm sm" title="Remove" aria-label="Remove instance">${icon('close')}</button>`;
      row.querySelector('.cn').textContent = it.name;
      row.querySelector('.cc').textContent = it.cells.length + ' particles';
      row.querySelector('.rm').addEventListener('click', () => {
        simMain.removeInstanceAt(k); insts.splice(k, 1); simMain.setInstances(insts); refreshPalette();
        save(); buildInstances();
      });
      host.appendChild(row);
    });
    state.wheat.forEach((w, k) => {
      const row = document.createElement('div');
      row.className = 'irow';
      row.innerHTML = `<span class="cn"></span><span class="cc"></span><button type="button" class="rm sm" title="Remove" aria-label="Remove wheat">${icon('close')}</button>`;
      row.querySelector('.cn').textContent = WHEAT_NAMES[wheatStage(w)];
      row.querySelector('.cc').textContent = 'wheat';
      row.querySelector('.rm').addEventListener('click', () => { state.wheat.splice(k, 1); save(); buildInstances(); });
      host.appendChild(row);
    });
  }
  // Wheat palette (Main): drag a card onto the world to plant that wheat object (same drag as a creature card).
  function buildWheatPalette() {
    const host = $('#wheat-palette');
    host.innerHTML = '';
    WHEAT_NAMES.forEach((nm, stage) => {
      const card = document.createElement('div');
      card.className = 'ccard draggable';
      card.innerHTML = '<span class="dots"><i></i></span><span class="cn"></span>';
      card.firstChild.firstChild.style.background = WHEAT_COLORS[stage];
      card.querySelector('.cn').textContent = nm;
      card.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; startLibraryDrag(null, e, stage); e.preventDefault(); });
      host.appendChild(card);
    });
  }
  $('#btn-clear-main').addEventListener('click', () => {
    state.main.instances.length = 0; state.wheat.length = 0; simMain.n = 0; simMain.setInstances([]); refreshPalette();
    save(); buildInstances();
  });

  // Drag & drop with pointer events: library card -> canvas (ghost + live preview), and canvas particles -> move an instance.
  let libDrag = null, dropPreview = null, instDrag = null, ghost = null;
  function overWorld(e) {
    const r = canvas.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return null;
    const p = toWorld(e);
    const d = worldDims(); return p.x >= 0 && p.x <= d.w && p.y >= 0 && p.y <= d.h ? p : null;
  }
  function startLibraryDrag(c, e, wheatStage) { // c = creature, or null with wheatStage (0..2) to plant a wheat object
    cancelDrags();
    libDrag = { c, wheat: c ? -1 : wheatStage };
    ghost = document.createElement('div');
    ghost.id = 'drag-ghost';
    const d = c ? Math.max(20, creatureRadius(c) * 2 * viewT().sc + 8) : 24;
    ghost.style.width = ghost.style.height = d + 'px';
    document.body.appendChild(ghost);
    moveLibraryDrag(e);
    window.addEventListener('pointermove', moveLibraryDrag);
    window.addEventListener('pointerup', endLibraryDrag);
    window.addEventListener('pointercancel', cancelDrags);
  }
  function moveLibraryDrag(e) {
    if (!libDrag) return;
    ghost.style.left = e.clientX + 'px'; ghost.style.top = e.clientY + 'px';
    const p = overWorld(e);
    dropPreview = p ? { c: libDrag.c, wheat: libDrag.wheat, x: p.x, y: p.y } : null;
    ghost.style.opacity = p ? '0.35' : '1';
  }
  function endLibraryDrag(e) {
    if (!libDrag) return;
    const p = overWorld(e), c = libDrag.c, wheatKind = libDrag.wheat;
    cancelDrags();
    if (!p) return; // released elsewhere: cancel
    if (!c) {
      if (!addWheat(state, p.x, p.y, wheatKind)) { flash('too much wheat'); hudState(); return; }
      save(); buildInstances(); return;
    }
    if (simMain.n + c.cells.length > simMain.x.length) { flash('world is full'); hudState(); return; }
    const inst = makeInstance(state, c, p.x, p.y);
    simMain.setInstances(state.main.instances);
    simMain.placeInstance(state.main.instances.length - 1, inst);
    refreshPalette();
    save(); buildInstances();
  }
  function cancelDrags() {
    window.removeEventListener('pointermove', moveLibraryDrag);
    window.removeEventListener('pointerup', endLibraryDrag);
    window.removeEventListener('pointercancel', cancelDrags);
    if (ghost) ghost.remove();
    ghost = null; libDrag = null; dropPreview = null;
    if (instDrag) { instDrag = null; save(); }
  }
  const GRAB_SLOP = 15; // world units
  canvas.addEventListener('pointerdown', (e) => {
    if (!isMain() || e.button !== 0) return;
    const p = toWorld(e), k = simMain.pickInstance(p.x, p.y, GRAB_SLOP);
    if (k < 0) return;
    instDrag = { k, x: p.x, y: p.y };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!isMain()) return;
    const p = toWorld(e);
    if (instDrag) {
      const dx = p.x - instDrag.x, dy = p.y - instDrag.y;
      instDrag.x = p.x; instDrag.y = p.y;
      simMain.moveInstance(instDrag.k, dx, dy);
      const it = state.main.instances[instDrag.k], W = CONFIG.WORLD_W, H = CONFIG.WORLD_H;
      it.x = (((it.x + dx) % W) + W) % W; it.y = (((it.y + dy) % H) + H) % H;
      return;
    }
    canvas.style.cursor = simMain.pickInstance(p.x, p.y, GRAB_SLOP) >= 0 ? 'grab' : '';
  });
  const endInstDrag = (e) => {
    if (!instDrag) return;
    instDrag = null; save();
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = '';
  };
  canvas.addEventListener('pointerup', endInstDrag);
  canvas.addEventListener('pointercancel', endInstDrag);

  // Grass: rendered once into an offscreen canvas at world size, then just blitted each frame.
  let grass = null;
  function makeGrass() {
    const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    let seed = 1234567;
    const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#3f7d34'); grad.addColorStop(1, '#2f6a2b');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 70; i++) { // darker patches
      const x = rnd() * W, y = rnd() * H, r = 40 + rnd() * 110;
      const rg = g.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, 'rgba(20,60,22,0.28)'); rg.addColorStop(1, 'rgba(20,60,22,0)');
      g.fillStyle = rg; g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    const shades = ['#2b5e27', '#4b9140', '#5aa84a', '#356f30'];
    g.lineWidth = 1.2; g.lineCap = 'round';
    for (let i = 0; i < 9000; i++) {
      const x = rnd() * W, y = rnd() * H, len = 3 + rnd() * 5, lean = (rnd() - 0.5) * 4;
      g.strokeStyle = shades[(rnd() * shades.length) | 0];
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + lean, y - len); g.stroke();
    }
    return cv;
  }

  // Wheat objects, drawn in world units with (x, y) at the foot of the plant. Three clearly different looks:
  // seed = a small brown grain on the soil, half grown = a short green stem with two leaves, full = a tall golden stem with a grain ear.
  // g is the target context (the main canvas in the world, a preview canvas in the Objects tab).
  function drawWheat(g, x, y, stage, alpha) {
    g.save();
    g.globalAlpha = alpha; g.lineCap = 'round'; g.lineJoin = 'round';
    if (stage === 0) {
      g.fillStyle = '#8a5a2b'; g.strokeStyle = '#3b2412'; g.lineWidth = 1.5;
      g.beginPath(); g.ellipse(x, y, 5, 3, -0.5, 0, 6.2832); g.fill(); g.stroke();
      g.strokeStyle = '#c9985a'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x - 2.5, y + 0.3); g.lineTo(x + 2, y - 1.4); g.stroke();
    } else if (stage === 1) {
      g.strokeStyle = '#7cc04a'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - 22); g.stroke();
      g.fillStyle = '#8fd45a'; g.strokeStyle = '#3f7d34'; g.lineWidth = 1;
      for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(x, y - 10); g.quadraticCurveTo(x + sd * 12, y - 20, x + sd * 14, y - 8); g.quadraticCurveTo(x + sd * 5, y - 12, x, y - 10); g.fill(); g.stroke(); }
    } else {
      g.strokeStyle = '#c99a2e'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - 50); g.stroke();
      g.fillStyle = '#d8b64a'; g.strokeStyle = '#8a6a1c'; g.lineWidth = 1;
      for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(x, y - 14); g.quadraticCurveTo(x + sd * 14, y - 26, x + sd * 16, y - 12); g.quadraticCurveTo(x + sd * 6, y - 16, x, y - 14); g.fill(); g.stroke(); }
      g.fillStyle = '#f0cf5a';
      for (let k = 0; k < 5; k++) for (const sd of [-1, 1]) { g.beginPath(); g.ellipse(x + sd * 3.2, y - 56 + k * 5.5 - (sd > 0 ? 2.5 : 0) + 3, 2.2, 4.2, sd * 0.5, 0, 6.2832); g.fill(); g.stroke(); }
      g.beginPath(); g.ellipse(x, y - 60, 2.2, 4.4, 0, 0, 6.2832); g.fill(); g.stroke();
      g.strokeStyle = '#8a6a1c'; g.lineWidth = 0.8;
      for (let k = 0; k < 4; k++) for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(x + sd * 3, y - 62 + k * 5.5); g.lineTo(x + sd * 7, y - 74 + k * 5.5); g.stroke(); }
    }
    g.restore();
  }

  // Main-world drawing: everything goes through the SAME tilted-plane projection (Life.projectMain),
  // so grass, particles, wheat, corpses and previews read as one 3D-leaning surface. The sim itself
  // stays 2D - this is presentation + pointer mapping only. 1500+ particles stay batch-drawn: each
  // one is projected once per frame into a scratch cache (centre + depth-scaled radius), then drawn
  // as plain arcs in one path per colour; only the few entities take per-entity transforms.
  const _pj = { x: 0, y: 0, s: 0 }; // shared projection scratch: no per-particle allocation
  let projX = new Float64Array(0), projY = new Float64Array(0), projR = new Float64Array(0); // device-px cache, reused by both batched passes
  function drawMain() {
    const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const v = mainView(), k = v.zoom * dpr; // k = device px per projected unit
    const oxDev = v.ox * dpr, oyDev = v.oy * dpr;
    if (!grass) grass = makeGrass();
    // Grass: horizontal strips, each drawn at its own depth scale so the image warps with the plane
    // (standard technique for perspective on a 2D canvas). Every strip is clipped to its exact
    // projected trapezoid - trimming the per-strip scale overshoot at the slanted side edges - and
    // drawn with overlap so pixel rounding cannot open seams between strips.
    const N = 96, sh = H / N;
    for (let i = 0; i < N; i++) {
      const y0 = i * sh, y1 = y0 + sh;
      const p0 = projectMain(0, y0), p1 = projectMain(0, y1);
      const L0 = oxDev + p0.x * k, T0 = oyDev + p0.y * k, L1 = oxDev + p1.x * k, T1 = oyDev + p1.y * k;
      const R0 = oxDev + projectMain(W, y0).x * k, R1 = oxDev + projectMain(W, y1).x * k;
      const sb = p1.s * k, dv = (T1 - T0) / sh; // draw at the strip's nearer scale: covers the trapezoid, clip trims
      const eh = Math.max(1, Math.ceil(dv)); // anti-seam overlap, device px
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(L0, T0 - eh); ctx.lineTo(R0, T0 - eh); ctx.lineTo(R1, T1 + eh); ctx.lineTo(L1, T1 + eh);
      ctx.closePath();
      ctx.clip();
      ctx.setTransform(sb, 0, 0, dv, canvas.width / 2 - (W / 2) * sb, T0 - y0 * dv);
      ctx.drawImage(grass, 0, y0 - 1, W, sh + 2, 0, y0 - 1, W, sh + 2);
      ctx.restore();
    }
    const { x, y, type, inst, n } = simMain, R = CONFIG.DOT_RADIUS, MG = CONFIG.MAX_GROUPS;
    if (projX.length < n) {
      projX = new Float64Array(n + 512); projY = new Float64Array(n + 512); projR = new Float64Array(n + 512);
    }
    for (let i = 0; i < n; i++) { // one projection per particle per frame; both batched passes reuse it
      projectMain(x[i], y[i], _pj);
      projX[i] = oxDev + _pj.x * k;
      projY[i] = oyDev + _pj.y * k;
      projR[i] = R * _pj.s * k; // depth-scaled radius, no per-particle save/restore/transform
    }
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; // dark halo so every colour reads on grass
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const rr = projR[i] + k; ctx.moveTo(projX[i] + rr, projY[i]); ctx.arc(projX[i], projY[i], rr, 0, 6.2832); }
    ctx.fill();
    for (let c = 0; c < mainColors.length; c++) {
      ctx.fillStyle = mainColors[c];
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        if (mainPal[inst[i] * MG + type[i]] !== c) continue;
        ctx.moveTo(projX[i] + projR[i], projY[i]); ctx.arc(projX[i], projY[i], projR[i], 0, 6.2832);
      }
      ctx.fill();
    }
    // Few entities (wheat, corpses, previews): project the anchor, then draw in world units at the
    // local depth scale, so they sit ON the same tilted plane as everything else.
    const entity = (wx, wy, draw) => {
      projectMain(wx, wy, _pj);
      ctx.save();
      ctx.setTransform(_pj.s * k, 0, 0, _pj.s * k, oxDev + _pj.x * k, oyDev + _pj.y * k);
      draw();
      ctx.restore();
    };
    for (const w of state.wheat) entity(w.x, w.y, () => drawWheat(ctx, 0, 0, wheatStage(w), 1));
    for (const c of corpses) { // dying wheat: the sprite rides its physics ball, rotated by the roll
      const s = wheatCorpseScale(c);
      if (s <= 0) continue;
      entity(c.x, c.y, () => { ctx.scale(s, s); ctx.rotate(c.angle); drawWheat(ctx, 0, 0, c.stage, 1); });
    }
    if (dropPreview && !dropPreview.c) entity(dropPreview.x, dropPreview.y, () => drawWheat(ctx, 0, 0, dropPreview.wheat, 0.6));
    if (dropPreview && dropPreview.c) { // live preview of the creature at the cursor (projected like everything else)
      const { c, x: px, y: py } = dropPreview;
      projectMain(px, py, _pj);
      const px0 = oxDev + _pj.x * k, py0 = oyDev + _pj.y * k, cs = _pj.s * k;
      ctx.globalAlpha = 0.6;
      for (const kk of c.cells) {
        ctx.fillStyle = c.groups[kk.t].color;
        ctx.beginPath(); ctx.arc(px0 + kk.dx * cs, py0 + kk.dy * cs, R * _pj.s * k, 0, 6.2832); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  // test/diagnostic hook, harmless in normal use
  window.__particleLife = { get state() { return state; }, sim, simMain };

  buildAll();
  if (isMain()) rebuildMain();
  showStorageNote();
  save(); // persist the sanitized/default state immediately
  requestAnimationFrame(frame);
})();
