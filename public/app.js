/* UI, rendering and persistence. Physics lives in life.js. */
(function () {
  'use strict';
  const { CONFIG, Sim, defaultState, addGroup, removeGroup, sanitizeState, quantizeCell, defaultCount, defaultCell } = window.Life;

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
  sim.sync(state.groups);
  let paused = false;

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
  function sliderPair({ label, min, max, step, value, onInput, getDefault, onReset }) {
    const wrap = document.createElement('div');
    wrap.className = 'ctl';
    const lab = label ? `<label>${label}</label>` : '';
    wrap.innerHTML = `${lab}<span class="holdhost"><input type="range" min="${min}" max="${max}" step="${step}"><span class="hold-fill"></span></span><input type="number" min="${min}" max="${max}" step="${step}">`;
    const [range, num] = wrap.querySelectorAll('input');
    range.value = num.value = value;
    if (getDefault) {
      holdToReset(range, wrap.querySelector('.hold-fill'), () => {
        range.value = num.value = getDefault(); // the number box mirrors the slider; it is not a hold target itself
        onInput(+range.value);
        if (onReset) onReset();
      });
    }
    range.addEventListener('input', () => { num.value = range.value; onInput(+range.value); });
    num.addEventListener('input', () => {
      if (num.value === '' || !Number.isFinite(+num.value)) return; // mid-typing, ignore
      const v = clamp(+num.value, min, max);
      range.value = v; onInput(v);
    });
    num.addEventListener('blur', () => { num.value = range.value; }); // snap display back into range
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
        state.world[flag] = true; sync(); save(); // shipped default of a cap is "no max" ON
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
  }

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
      name.addEventListener('input', () => { g.name = name.value; save(); buildMatrix(); });
      rm.addEventListener('click', () => {
        // Keep sim and model in lockstep: same index removed from both.
        sim.removeGroup(i);
        removeGroup(state, i);
        save(); buildGroups(); buildMatrix(); updateAddButton();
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

  function buildMatrix() {
    const host = $('#matrix');
    const n = state.groups.length;
    host.innerHTML = '';
    if (!n) { host.style.display = 'block'; host.innerHTML = '<div class="empty">Empty.</div>'; return; }
    host.style.display = 'grid';
    host.style.gridTemplateColumns = `22px repeat(${n}, 52px)`;
    host.appendChild(document.createElement('div')); // corner
    state.groups.forEach((g) => host.appendChild(swatch(g)));
    for (let a = 0; a < n; a++) {
      host.appendChild(swatch(state.groups[a]));
      for (let b = 0; b < n; b++) host.appendChild(makeCell(a, b));
    }
  }
  function swatch(g) {
    const h = document.createElement('div');
    h.className = 'hdr';
    h.title = g.name;
    h.innerHTML = '<span class="sw"></span>';
    h.firstChild.style.background = g.color;
    return h;
  }

  // ---- buttons ----------------------------------------------------------------
  function setPaused(p) {
    paused = p;
    $('#btn-pause').innerHTML = `${icon(p ? 'play' : 'pause')}<span>${p ? 'Play' : 'Pause'}</span>`;
    $('#hud-state').textContent = p ? 'paused' : '';
  }
  $('#btn-pause').addEventListener('click', () => setPaused(!paused));
  $('#btn-scatter').addEventListener('click', () => sim.scatter());
  $('#btn-add').addEventListener('click', () => {
    if (addGroup(state) < 0) return;
    save(); buildGroups(); buildMatrix(); updateAddButton();
  });
  $('#btn-reset').addEventListener('click', () => {
    try { localStorage.removeItem(CONFIG.STORAGE_KEY); } catch (e) { /* nothing stored anyway */ }
    state = defaultState();
    sim.n = 0; sim.sync(state.groups); // fresh particles for fresh preset
    buildAll();
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !/^(INPUT|TEXTAREA|BUTTON)$/.test(document.activeElement.tagName) && !document.activeElement.classList.contains('cell')) {
      e.preventDefault(); setPaused(!paused);
    }
  });

  function buildAll() { buildWorld(); buildGroups(); buildMatrix(); updateAddButton(); }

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
    const W = CONFIG.WORLD_W, H = CONFIG.WORLD_H;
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

  // ---- main loop --------------------------------------------------------------
  let last = performance.now(), fpsFrames = 0, fpsT = last;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = (now - last) / 1000;
    last = now;
    sim.sync(state.groups); // applies count edits even while paused
    if (!paused) sim.step(dt, state); // Sim clamps dt to [MIN_DT, MAX_DT]
    draw();
    fpsFrames++;
    if (now - fpsT >= 500) {
      $('#hud-fps').textContent = Math.round((fpsFrames * 1000) / (now - fpsT)) + ' fps';
      $('#hud-count').textContent = sim.n + ' particles';
      fpsFrames = 0; fpsT = now;
    }
  }

  // test/diagnostic hook, harmless in normal use
  window.__particleLife = { get state() { return state; }, sim };

  buildAll();
  showStorageNote();
  save(); // persist the sanitized/default state immediately
  requestAnimationFrame(frame);
})();
