/* UI, rendering and persistence. Physics lives in life.js. */
(function () {
  'use strict';
  const { CONFIG, Sim, defaultState, addGroup, removeGroup, sanitizeState } = window.Life;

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

  // ---- reusable slider + number pair -----------------------------------------
  function sliderPair({ label, min, max, step, value, onInput }) {
    const wrap = document.createElement('div');
    wrap.className = 'ctl';
    const lab = label ? `<label>${label}</label>` : '';
    wrap.innerHTML = `${lab}<input type="range" min="${min}" max="${max}" step="${step}"><input type="number" min="${min}" max="${max}" step="${step}">`;
    const [range, num] = wrap.querySelectorAll('input');
    range.value = num.value = value;
    range.addEventListener('input', () => { num.value = range.value; onInput(+range.value); });
    num.addEventListener('input', () => {
      if (num.value === '' || !Number.isFinite(+num.value)) return; // mid-typing, ignore
      const v = clamp(+num.value, min, max);
      range.value = v; onInput(v);
    });
    num.addEventListener('blur', () => { num.value = range.value; }); // snap display back into range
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
      }));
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
      row.innerHTML = `<input type="color" aria-label="Color"><input type="text" maxlength="24" aria-label="Name"><button type="button" class="rm" title="Remove group" aria-label="Remove group">${icon('close')}</button>`;
      const [color, name] = row.querySelectorAll('input');
      const rm = row.querySelector('.rm');
      color.value = g.color;
      name.value = g.name;
      color.addEventListener('input', () => { g.color = color.value; save(); buildMatrix(); });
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
    cell.innerHTML = '<div class="fill"></div><div class="val"></div>';

    const set = (v) => {
      v = Math.round(clamp(v, -1, 1) * 100) / 100;
      if (Math.abs(v) < 0.04) v = 0; // dead-zone so an exact neutral is easy to hit
      if (v === 0) v = 0; // normalise -0
      state.matrix[a][b] = v;
      paintCell(cell, v);
      save();
    };
    const fromX = (e) => {
      const r = cell.getBoundingClientRect();
      set(((e.clientX - r.left) / r.width) * 2 - 1);
    };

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
      if (!cell.hasPointerCapture(e.pointerId)) return;
      if (e.shiftKey) {
        if (!fine) fine = { x: e.clientX, v: state.matrix[a][b] };
        set(fine.v + (e.clientX - fine.x) / 400);
      } else { fine = null; fromX(e); }
    });
    cell.addEventListener('dblclick', () => set(0));
    cell.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.01;
      const cur = state.matrix[a][b];
      let v = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = cur + step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = cur - step;
      else if (e.key === '0' || e.key === 'Delete') v = 0;
      if (v === null) return;
      e.preventDefault();
      // keyboard bypasses the dead-zone so small values stay reachable
      v = Math.round(clamp(v, -1, 1) * 100) / 100 || 0;
      state.matrix[a][b] = v; paintCell(cell, v); save();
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
