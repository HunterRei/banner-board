/* Injected into every banner served by Banner Board (first script in <head>).
 * - Forwards console output, runtime errors and failed asset loads to the board.
 * - Lets the board pause / play / scrub GSAP 3 timelines and CSS/Web animations.
 * Does nothing when the banner is opened outside the board. */
(function () {
  if (window.parent === window) return;

  // ---------- console capture ----------

  var loadStart = performance.now();
  try { window.parent.postMessage({ __bannerBoard: true, type: 'loadstart' }, '*'); } catch (e) { /* ignore */ }

  // Strip the local server origin and cache-busting query from URLs in messages and stacks.
  function clean(text) {
    return String(text).split(location.origin).join('').replace(/\?v=\d+/g, '');
  }
  var sent = 0, MAX = 500; // per page load, so a log inside a tick loop can't flood the board

  function describe(v) {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return v.stack || (v.name + ': ' + v.message);
    if (v instanceof Element) {
      return '<' + v.tagName.toLowerCase() + (v.id ? '#' + v.id : '') +
        (typeof v.className === 'string' && v.className.trim() ? '.' + v.className.trim().split(/\s+/).join('.') : '') + '>';
    }
    if (typeof v === 'function') return 'ƒ ' + (v.name || 'anonymous') + '()';
    if (v === undefined) return 'undefined';
    try {
      var s = JSON.stringify(v);
      return s && s.length > 500 ? s.slice(0, 500) + '…' : String(s);
    } catch (e) {
      return String(v);
    }
  }

  function log(level, text, source) {
    if (sent >= MAX) return;
    sent++;
    if (sent === MAX) { level = 'warn'; text = 'Banner Board: log limit (' + MAX + ') reached, further output dropped'; source = ''; }
    try {
      window.parent.postMessage({
        __bannerBoard: true, type: 'log', level: level, text: clean(text), source: clean(source || ''),
        t: (performance.now() - loadStart) / 1000,
      }, '*');
    } catch (e) { /* ignore */ }
  }

  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      log(level === 'info' || level === 'debug' ? 'log' : level, Array.prototype.map.call(arguments, describe).join(' '));
      return original.apply(console, arguments);
    };
  });

  var host = location.origin + location.pathname.replace(/[^/]*$/, '');
  function short(url) { return String(url || '').replace(host, '').replace(location.origin + '/', '/'); }

  // Capture phase: resource errors (img/script/link) don't bubble to window.
  window.addEventListener('error', function (e) {
    var el = e.target;
    if (el && el !== window && (el.src || el.href)) {
      log('error', 'Failed to load ' + el.tagName.toLowerCase() + ': ' + short(el.src || el.href));
    } else {
      log('error', (e.error && e.error.stack) || e.message || 'Unknown error',
        e.filename ? (short(e.filename).replace(/\?.*$/, '') || 'index.html') + ':' + e.lineno + ':' + e.colno : '');
    }
  }, true);

  window.addEventListener('unhandledrejection', function (e) {
    log('error', 'Unhandled promise rejection: ' + describe(e.reason));
  });

  var root = null; // exported GSAP root timeline, created lazily on first control command
  var t0 = 0;      // global time the banner's first tween started at

  function gsap() { return window.gsap; }

  function children() {
    var g = gsap();
    if (!g) return [];
    return (root || g.globalTimeline).getChildren(false, true, true);
  }

  // Length of the banner's animation in seconds (infinite repeats are capped at one pass).
  function span() {
    var kids = children();
    if (!kids.length) return 0;
    var start = root ? t0 : Infinity, end = 0;
    kids.forEach(function (k) {
      var d = k.totalDuration();
      if (!isFinite(d) || d > 600) d = k.duration();
      if (!root) start = Math.min(start, k.startTime());
      end = Math.max(end, k.startTime() + d);
    });
    return Math.max(0, Math.min(end - start, 120));
  }

  function ensureRoot() {
    if (root) return root;
    var g = gsap();
    if (!g || !g.exportRoot) return null;
    var kids = g.globalTimeline.getChildren(false, true, true);
    if (!kids.length) return null;
    t0 = Math.min.apply(null, kids.map(function (k) { return k.startTime(); }));
    // exportRoot keeps each child's global start time, so root.time(t0 + t) == "t seconds into the banner".
    root = g.exportRoot();
    return root;
  }

  function webAnimations() {
    return document.getAnimations ? document.getAnimations() : [];
  }

  function post(type, data) {
    var msg = { __bannerBoard: true, type: type };
    for (var k in data) msg[k] = data[k];
    window.parent.postMessage(msg, '*');
  }

  function report() {
    post('info', {
      gsap: !!gsap(),
      gsap2: !gsap() && !!(window.TweenMax || window.TweenLite || window.TimelineMax || window.TimelineLite),
      cssAnimations: webAnimations().length,
      duration: span(),
    });
  }

  window.addEventListener('load', function () {
    setTimeout(report, 300);
    setTimeout(report, 1500); // catch timelines built after a delay
    startBoundsCheck();
  });

  // ---------- bounds check ----------
  // Finds visible elements rendering outside the banner (the iframe viewport). Elements clipped by an
  // overflow:hidden ancestor only count for the part that's actually visible, so off-canvas
  // animation starts and long ISI content inside a scroll container don't trigger it.
  // Sampled through the animation; the end frame is what matters.

  var TOL = 0.5;

  function describeEl(el) {
    var cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls;
  }

  function clips(cs, axis) {
    var v = axis === 'x' ? cs.overflowX : cs.overflowY;
    return v !== 'visible';
  }

  // Visible part of rect after clipping by overflow ancestors (html/body excluded: their overflow applies to the viewport).
  function visibleRect(el, rect) {
    var r = { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom };
    for (var n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      var cs = getComputedStyle(n);
      var cx = clips(cs, 'x'), cy = clips(cs, 'y');
      if (cx || cy) {
        var c = n.getBoundingClientRect();
        if (cx) { r.l = Math.max(r.l, c.left); r.r = Math.min(r.r, c.right); }
        if (cy) { r.t = Math.max(r.t, c.top); r.b = Math.min(r.b, c.bottom); }
        if (r.r <= r.l || r.b <= r.t) return null; // fully clipped
      }
    }
    return r;
  }

  function isShown(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      var cs = getComputedStyle(n);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) return false;
    }
    return true;
  }

  function measureBounds() {
    var W = window.innerWidth, H = window.innerHeight, out = [], flagged = [];
    var els = document.body ? document.body.getElementsByTagName('*') : [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (/^(SCRIPT|STYLE|LINK|META|NOSCRIPT|BR)$/.test(el.tagName)) continue;
      var rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.left >= -TOL && rect.top >= -TOL && rect.right <= W + TOL && rect.bottom <= H + TOL) continue; // fast path
      // children of an element already flagged would just repeat it
      var dup = false;
      for (var f = 0; f < flagged.length; f++) if (flagged[f].contains(el)) { dup = true; break; }
      if (dup) continue;
      var r = visibleRect(el, rect);
      if (!r) continue;
      var o = { left: -r.l, top: -r.t, right: r.r - W, bottom: r.b - H };
      if (o.left <= TOL && o.top <= TOL && o.right <= TOL && o.bottom <= TOL) continue;
      if (!isShown(el)) continue;
      flagged.push(el);
      out.push({ node: el, el: describeEl(el), o: o });
    }
    return out;
  }

  function pageScrolls() {
    var W = window.innerWidth, H = window.innerHeight, de = document.documentElement;
    var h = getComputedStyle(de), b = document.body ? getComputedStyle(document.body) : h;
    var hidden = function (axis) {
      var hv = axis === 'x' ? h.overflowX : h.overflowY, bv = axis === 'x' ? b.overflowX : b.overflowY;
      return /hidden|clip/.test(hv) || (hv === 'visible' && /hidden|clip/.test(bv));
    };
    var sx = de.scrollWidth > W + TOL && !hidden('x');
    var sy = de.scrollHeight > H + TOL && !hidden('y');
    return sx || sy ? { w: de.scrollWidth, h: de.scrollHeight } : null;
  }

  function round(o) {
    var r = {};
    for (var k in o) if (o[k] > TOL) r[k] = Math.round(o[k]);
    return r;
  }

  var boundsTimer = null;
  function startBoundsCheck() {
    var during = new Map(); // element -> max overflow seen
    var started = performance.now();
    var sample = function () {
      measureBounds().forEach(function (x) {
        var prev = during.get(x.node);
        if (!prev) during.set(x.node, { el: x.el, o: x.o });
        else for (var k in x.o) prev.o[k] = Math.max(prev.o[k], x.o[k]);
      });
    };
    clearInterval(boundsTimer);
    boundsTimer = setInterval(sample, 250);
    sample();

    // End frame: after the GSAP timeline finishes (known by ~1.5s), at least 1.5s after load, at most 60s.
    setTimeout(function () {
      var wait = Math.min(Math.max(span() * 1000 + 300 - (performance.now() - started), 0), 60000);
      setTimeout(function () {
        clearInterval(boundsTimer);
        var end = measureBounds();
        end.forEach(function (x) { during.delete(x.node); });
        post('bounds', {
          end: end.map(function (x) { return { el: x.el, o: round(x.o) }; }),
          during: Array.from(during.values()).map(function (x) { return { el: x.el, o: round(x.o) }; }),
          scroll: pageScrolls(),
          size: window.innerWidth + 'x' + window.innerHeight,
        });
      }, wait);
    }, 1500);
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || !d.__bannerBoardCmd) return;
    var tl;
    switch (d.cmd) {
      case 'pause':
        tl = ensureRoot();
        if (tl) tl.pause();
        webAnimations().forEach(function (a) { a.pause(); });
        break;
      case 'play':
        tl = ensureRoot();
        if (tl) tl.play();
        webAnimations().forEach(function (a) { a.play(); });
        break;
      case 'seek':
        tl = ensureRoot();
        if (tl) { tl.pause(); tl.time(t0 + d.t, false); }
        webAnimations().forEach(function (a) { a.pause(); a.currentTime = d.t * 1000; });
        break;
      case 'info':
        report();
        break;
    }
  });
})();
