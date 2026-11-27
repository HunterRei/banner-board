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
  });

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
