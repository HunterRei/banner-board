// @ts-check
(function () {
  const vscode = acquireVsCodeApi();
  const saved = vscode.getState() || {};

  const state = {
    base: '',
    banners: /** @type {{name:string,width:number,height:number}[]} */ ([]),
    specs: /** @type {Record<string, any>} */ ({}),
    maxDurationSec: 30,
    hidden: new Set(saved.hidden || []),
    zoom: saved.zoom || '1',
    bg: saved.bg || 'editor',
    showSpecs: !!saved.showSpecs,
    showConsole: !!saved.showConsole,
    bounds: /** @type {Record<string, any>} */ ({}),
    logs: /** @type {Record<string, {level:string,text:string,source:string,t:number}[]>} */ ({}),
    autoReload: true,
    paused: false,
    clockStart: performance.now(),
    clockOffset: 0, // seconds, when paused
    info: /** @type {Record<string, {gsap:boolean, cssAnimations:number, duration:number}>} */ ({}),
  };

  const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
  const board = $('board'), chips = $('chips'), scrub = $('scrub'), time = $('time');
  const playpause = $('playpause'), zoomSel = $('zoom'), autoReload = $('autoreload');
  zoomSel.value = state.zoom;

  const persist = () => vscode.setState({ hidden: [...state.hidden], zoom: state.zoom, bg: state.bg, showSpecs: state.showSpecs, showConsole: state.showConsole });
  const esc = (/** @type {string} */ s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] || c));

  // ---------- rendering ----------

  function scale() {
    if (state.zoom !== 'fit') return Number(state.zoom);
    const visible = state.banners.filter((b) => !state.hidden.has(b.name));
    if (!visible.length) return 1;
    const availH = window.innerHeight - document.querySelector('.toolbar').offsetHeight - 70;
    const availW = board.clientWidth - 32;
    const maxH = Math.max(...visible.map((b) => b.height));
    const maxW = Math.max(...visible.map((b) => b.width));
    return Math.max(0.1, Math.min(availH / maxH, availW / maxW, 2));
  }

  function render() {
    chips.innerHTML = '';
    for (const b of state.banners) {
      const chip = document.createElement('button');
      chip.className = 'chip' + (state.hidden.has(b.name) ? ' off' : '');
      chip.textContent = b.name;
      chip.title = 'Show/hide';
      chip.onclick = () => {
        state.hidden.has(b.name) ? state.hidden.delete(b.name) : state.hidden.add(b.name);
        persist();
        render();
      };
      chips.appendChild(chip);
    }

    // keep existing iframes alive so toggling a size doesn't reload the others
    board.querySelector('.empty')?.remove();
    const existing = new Map([...board.querySelectorAll('.tile')].map((t) => [t.dataset.name, t]));
    const s = scale();
    const order = [];
    for (const b of state.banners) {
      let tile = existing.get(b.name);
      existing.delete(b.name);
      if (!tile) tile = createTile(b);
      tile.hidden = state.hidden.has(b.name);
      const wrap = tile.querySelector('.frame');
      wrap.style.width = b.width * s + 'px';
      wrap.style.height = b.height * s + 'px';
      tile.querySelector('iframe').style.transform = `scale(${s})`;
      order.push(tile);
    }
    existing.forEach((t) => t.remove());
    // Only move tiles whose position changed: re-inserting an iframe reloads it.
    order.forEach((t, i) => {
      if (board.children[i] !== t) board.insertBefore(t, board.children[i] || null);
    });
    if (!state.banners.length) {
      board.innerHTML = '<p class="empty">No size folders found (expected e.g. <code>300x250/index.html</code>).</p>';
    }
    renderSpecs();
  }

  function createTile(b) {
    const tile = document.createElement('section');
    tile.className = 'tile';
    tile.dataset.name = b.name;
    tile.innerHTML = `
      <div class="tile-head">
        <span class="label">${esc(b.name)}</span>
        <span class="badge" hidden></span>
        <button class="spec-badge" data-act="spec" title="Spec checks"></button>
        <button class="console-badge" data-act="console" title="Console output for this banner" hidden></button>
        <span class="spacer"></span>
        <button data-act="reload" title="Reload this banner">↻</button>
        <button data-act="reveal" title="Reveal in Explorer">⌖</button>
        <button data-act="open" title="Open in external browser">↗</button>
      </div>
      <div class="frame"><iframe scrolling="no" width="${b.width}" height="${b.height}"></iframe></div>
      <div class="console" hidden>
        <div class="console-head"><span>Console · ${esc(b.name)}</span><button data-act="clear" title="Clear">Clear</button></div>
        <ol class="console-list"></ol>
      </div>
      <ul class="spec" hidden></ul>`;
    tile.querySelector('iframe').src = url(b.name);
    tile.querySelector('.tile-head').addEventListener('click', (e) => {
      const act = /** @type {HTMLElement} */ (e.target).closest('[data-act]')?.getAttribute('data-act');
      if (act === 'reload') reload([b.name]);
      if (act === 'open') vscode.postMessage({ type: 'openExternal', name: b.name });
      if (act === 'reveal') vscode.postMessage({ type: 'revealFolder', name: b.name });
      if (act === 'console') {
        const c = tile.querySelector('.console');
        c.hidden = !c.hidden;
        if (!c.hidden) scrollConsole(tile);
      }
      if (act === 'spec') {
        const ul = tile.querySelector('.spec');
        ul.hidden = !ul.hidden;
      }
    });
    tile.querySelector('.console-head').addEventListener('click', (e) => {
      if (/** @type {HTMLElement} */ (e.target).closest('[data-act="clear"]')) {
        state.logs[b.name] = [];
        renderConsole(b.name);
      }
    });
    if (state.showSpecs) tile.querySelector('.spec').hidden = false;
    if (state.showConsole) tile.querySelector('.console').hidden = false;
    return tile;
  }

  /** Server-side checks + the GSAP duration check (only known once the banner has run). */
  function checksFor(name) {
    const checks = [...(state.specs[name]?.checks || [])];
    const info = state.info[name];
    if (info?.gsap) {
      const ok = info.duration <= state.maxDurationSec;
      checks.splice(1, 0, {
        id: 'duration',
        label: `Animation ${info.duration.toFixed(1)}s / ${state.maxDurationSec}s`,
        status: ok ? 'ok' : 'warn',
      });
    }
    const b = state.bounds[name];
    if (b) {
      const fmt = (items) => {
        const shown = items.slice(0, 5).map((x) => `${x.el} → ${Object.entries(x.o).map(([k, v]) => `${k} +${v}px`).join(', ')}`);
        return shown.join(' · ') + (items.length > 5 ? ` · and ${items.length - 5} more` : '');
      };
      checks.push(
        b.end.length
          ? { id: 'bounds', label: `${b.end.length === 1 ? '1 element overflows' : b.end.length + ' elements overflow'} ${b.size.replace('x', '×')} at end frame`, status: 'warn', detail: fmt(b.end) }
          : { id: 'bounds', label: `Fits inside ${b.size.replace('x', '×')}`, status: 'ok' },
      );
      if (b.during.length) {
        checks.push({ id: 'bounds-anim', label: `${b.during.length === 1 ? '1 element overflows' : b.during.length + ' elements overflow'} only while animating`, status: 'info', detail: fmt(b.during) });
      }
      if (b.scroll) {
        checks.push({
          id: 'scroll',
          label: `Page scrolls (${b.scroll.w}×${b.scroll.h})`,
          status: 'warn',
          detail: 'Content is larger than the banner and html/body don\'t hide overflow, so ad slots may show scrollbars.',
        });
      }
    } else if (state.info[name]) {
      checks.push({ id: 'bounds', label: 'Checking fit…', status: 'info', detail: 'Measured when the animation finishes.' });
    }
    return checks;
  }

  function renderSpecs() {
    let warnSizes = 0;
    for (const tile of board.querySelectorAll('.tile')) {
      const checks = checksFor(tile.dataset.name);
      const warns = checks.filter((c) => c.status === 'warn').length;
      if (warns && !state.hidden.has(tile.dataset.name)) warnSizes++;
      const badge = tile.querySelector('.spec-badge');
      badge.textContent = warns ? `⚠ ${warns}` : '✓';
      badge.classList.toggle('warn', !!warns);
      tile.querySelector('.spec').innerHTML = checks
        .map((c) => `<li class="${c.status}"><span class="icon">${c.status === 'ok' ? '✓' : c.status === 'warn' ? '⚠' : '•'}</span><span><b>${esc(c.label)}</b>${c.detail ? `<small>${esc(c.detail)}</small>` : ''}</span></li>`)
        .join('');
    }
    const summary = $('specsummary');
    summary.textContent = warnSizes ? `⚠ ${warnSizes}` : '';
    summary.className = warnSizes ? 'warn' : '';
    $('specs').setAttribute('aria-pressed', String(state.showSpecs));
  }

  // ---------- console ----------

  const tileEl = (name) => board.querySelector(`.tile[data-name="${CSS.escape(name)}"]`);
  const scrollConsole = (tile) => { const l = tile.querySelector('.console-list'); l.scrollTop = l.scrollHeight; };

  function renderConsole(name) {
    const tile = tileEl(name);
    if (!tile) return;
    const logs = state.logs[name] || [];
    const errors = logs.filter((l) => l.level === 'error').length;
    const warns = logs.filter((l) => l.level === 'warn').length;

    const badge = tile.querySelector('.console-badge');
    badge.hidden = !logs.length;
    badge.className = 'console-badge' + (errors ? ' error' : warns ? ' warn' : '');
    badge.textContent = errors ? `✖ ${errors}` : warns ? `⚠ ${warns}` : `›_ ${logs.length}`;
    badge.title = `${errors} error(s), ${warns} warning(s), ${logs.length} message(s)`;

    const list = tile.querySelector('.console-list');
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 8;
    list.innerHTML = logs.length
      ? logs.map((l) => `<li class="${l.level}"><span class="t">${l.t.toFixed(2)}s</span><span class="msg">${esc(l.text)}${l.source ? `<small>${esc(l.source)}</small>` : ''}</span></li>`).join('')
      : '<li class="empty">No output since last load</li>';
    if (atBottom) scrollConsole(tile);
    renderConsoleSummary();
  }

  function renderConsoleSummary() {
    let errors = 0;
    for (const [name, logs] of Object.entries(state.logs)) {
      if (!state.hidden.has(name)) errors += logs.filter((l) => l.level === 'error').length;
    }
    const s = $('consolesummary');
    s.textContent = errors ? `✖ ${errors}` : '';
    s.className = errors ? 'error' : '';
    $('console').setAttribute('aria-pressed', String(state.showConsole));
  }

  const url = (name) => `${state.base}/${encodeURIComponent(name)}/?v=${Date.now()}`;

  function frames() {
    return [...board.querySelectorAll('.tile')].map((t) => ({ name: t.dataset.name, iframe: t.querySelector('iframe'), tile: t }));
  }

  // ---------- controls ----------

  function reload(names) {
    for (const f of frames()) {
      if (!names || names.includes(f.name)) {
        state.logs[f.name] = []; // fresh run, fresh console
        renderConsole(f.name);
        f.iframe.src = url(f.name);
      }
    }
  }

  function command(cmd, extra) {
    for (const f of frames()) {
      f.iframe.contentWindow?.postMessage({ __bannerBoardCmd: true, cmd, ...extra }, '*');
    }
  }

  function now() {
    return state.paused ? state.clockOffset : (performance.now() - state.clockStart) / 1000;
  }

  function setPaused(p) {
    if (p && !state.paused) state.clockOffset = now();
    if (!p && state.paused) state.clockStart = performance.now() - state.clockOffset * 1000;
    state.paused = p;
    playpause.textContent = p ? '▶ Play' : '❚❚ Pause';
  }

  function replayAll() {
    setPaused(false);
    state.clockStart = performance.now();
    reload(null);
  }

  function togglePause() {
    const p = !state.paused;
    setPaused(p);
    command(p ? 'pause' : 'play');
  }

  function seek(t) {
    t = Math.max(0, Math.min(t, Number(scrub.max)));
    setPaused(true);
    state.clockOffset = t;
    command('seek', { t });
  }

  function setBg(bg) {
    state.bg = bg;
    document.body.dataset.bg = bg;
    document.querySelectorAll('#bg button').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-bg') === bg)));
    persist();
  }

  $('replay').onclick = replayAll;
  playpause.onclick = togglePause;
  scrub.oninput = () => seek(Number(scrub.value));
  zoomSel.onchange = () => { state.zoom = zoomSel.value; persist(); render(); };
  autoReload.onchange = () => { state.autoReload = autoReload.checked; };
  $('bg').onclick = (e) => { const bg = e.target.closest('button')?.getAttribute('data-bg'); if (bg) setBg(bg); };
  $('specs').onclick = () => {
    state.showSpecs = !state.showSpecs;
    board.querySelectorAll('.spec').forEach((ul) => (ul.hidden = !state.showSpecs));
    persist();
    renderSpecs();
  };
  $('console').onclick = () => {
    state.showConsole = !state.showConsole;
    board.querySelectorAll('.tile').forEach((t) => {
      t.querySelector('.console').hidden = !state.showConsole;
      if (state.showConsole) scrollConsole(t);
    });
    persist();
    renderConsoleSummary();
  };
  $('shots').onclick = () => vscode.postMessage({ type: 'screenshots' });
  $('zips').onclick = () => vscode.postMessage({ type: 'exportZips' });
  $('optimize').onclick = () => vscode.postMessage({ type: 'optimize' });
  $('devtools').onclick = () => vscode.postMessage({ type: 'devtools' });
  window.addEventListener('resize', () => state.zoom === 'fit' && render());
  setBg(state.bg);

  window.addEventListener('keydown', (e) => {
    if (/** @type {HTMLElement} */ (e.target).tagName === 'SELECT') return;
    if (e.key === ' ') { e.preventDefault(); togglePause(); }
    else if (e.key === 'r' || e.key === 'R') replayAll();
    else if (e.key === 'ArrowRight') seek(now() + (e.shiftKey ? 1 : 0.1));
    else if (e.key === 'ArrowLeft') seek(now() - (e.shiftKey ? 1 : 0.1));
  });

  (function tick() {
    const t = Math.min(now(), Number(scrub.max));
    if (document.activeElement !== scrub) scrub.value = String(t);
    time.textContent = `${t.toFixed(2)}s / ${Number(scrub.max).toFixed(1)}s`;
    requestAnimationFrame(tick);
  })();

  // ---------- messages ----------

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d) return;

    // from a banner iframe (injected helper)
    if (d.__bannerBoard) {
      const f = frames().find((f) => f.iframe.contentWindow === e.source);
      if (!f) return;
      if (d.type === 'loadstart') {
        state.logs[f.name] = []; // any (re)load starts a fresh console
        delete state.bounds[f.name];
        renderConsole(f.name);
        renderSpecs();
        return;
      }
      if (d.type === 'bounds') {
        state.bounds[f.name] = d;
        renderSpecs();
        return;
      }
      if (d.type === 'log') {
        const logs = (state.logs[f.name] ||= []);
        logs.push({ level: d.level, text: d.text, source: d.source, t: d.t });
        if (logs.length > 300) logs.splice(0, logs.length - 300);
        renderConsole(f.name);
        return;
      }
      if (d.type !== 'info') return;
      state.info[f.name] = d;
      const badge = f.tile.querySelector('.badge');
      badge.textContent = d.gsap ? `GSAP ${d.duration.toFixed(1)}s` : d.gsap2 ? 'GSAP 2 · no scrub' : d.cssAnimations ? 'CSS anim' : 'no GSAP';
      badge.title = d.gsap2 ? 'GSAP 2 (TweenMax/TweenLite) detected. Preview, replay, console, specs and screenshots work; pause and scrub need GSAP 3.' : '';
      badge.hidden = false;
      badge.classList.toggle('muted', !d.gsap);
      const max = Math.max(1, ...Object.values(state.info).map((i) => i.duration || 0));
      scrub.max = String(Math.ceil(max * 10) / 10);
      renderSpecs();
      return;
    }

    // from the extension
    switch (d.type) {
      case 'init':
        state.base = d.base;
        state.banners = d.banners;
        state.autoReload = d.autoReload;
        state.maxDurationSec = d.maxDurationSec;
        state.specs = Object.fromEntries((d.specs || []).map((s) => [s.name, s]));
        autoReload.checked = d.autoReload;
        render();
        break;
      case 'fileChanged':
        if (state.autoReload) {
          if (!d.names) state.clockStart = performance.now();
          reload(d.names);
        }
        break;
      case 'busy':
        $('shots').disabled = $('zips').disabled = $('optimize').disabled = !!d.what;
        $('optimize').textContent = d.what === 'optimize' ? '🗜 Optimizing…' : '🗜 Optimize PNGs';
        $('shots').textContent = d.what === 'screenshots' ? '📷 Capturing…' : '📷 Screenshots';
        $('zips').textContent = d.what === 'zips' ? '⇩ Zipping…' : '⇩ Export zips';
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
