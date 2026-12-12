// Keeps the selected tile and its info pop-up (title, Play button...) in front of
// neighbouring tiles and rows. Works without relying on the site's class names or on real
// DOM focus: it re-checks after focus changes, pointer hovers and every arrow key.
(function () {
  if (window.__tvRaise2) return;
  window.__tvRaise2 = true;

  var Z = '2147483000';
  var raised = [];                 // [{e, prev:{prop:[value,priority]}}]

  function rectOf(e) { return e.getBoundingClientRect(); }
  function area(r) { return Math.max(0, r.width) * Math.max(0, r.height); }
  function overlap(a, b) {
    var w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    var h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return (w > 0 && h > 0) ? w * h : 0;
  }
  function shown(e) {
    var r = rectOf(e);
    if (r.width < 20 || r.height < 20) return false;
    for (var x = e; x && x.nodeType === 1; x = x.parentElement) {
      var cs = getComputedStyle(x);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    }
    return true;
  }

  function put(e, rec, k, v) {
    if (!(k in rec.prev)) rec.prev[k] = [e.style.getPropertyValue(k), e.style.getPropertyPriority(k)];
    e.style.setProperty(k, v, 'important');
  }

  function lowerAll() {
    raised.forEach(function (r) {
      Object.keys(r.prev).forEach(function (k) {
        var p = r.prev[k];
        if (p[0]) r.e.style.setProperty(k, p[0], p[1]); else r.e.style.removeProperty(k);
      });
    });
    raised = [];
  }

  // Already a containing block, so making it position:relative cannot move anything.
  function isCB(cs) {
    return cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' ||
           /transform|filter|perspective/.test(cs.willChange) ||
           /paint|layout|strict|content/.test(cs.contain);
  }

  function raiseChain(t, seen) {
    for (var e = t; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      if (seen.has(e)) continue;
      seen.add(e);
      var cs = getComputedStyle(e), p = e.parentElement;
      var pd = p ? getComputedStyle(p).display : '';
      var rec = { e: e, prev: {} };
      if (cs.position !== 'static' || /flex|grid/.test(pd)) {
        put(e, rec, 'z-index', Z);
      } else if (isCB(cs)) {
        put(e, rec, 'position', 'relative');
        put(e, rec, 'z-index', Z);
      } else {
        continue;
      }
      raised.push(rec);
    }
  }

  // The element the user is on: real focus, else the deepest hovered element.
  function anchor() {
    var a = document.activeElement;
    if (a && a !== document.body && a !== document.documentElement && shown(a)) return a;
    var hov = document.querySelectorAll(':hover');
    for (var i = hov.length - 1; i >= 0; i--) {
      var h = hov[i];
      if (h !== document.body && h !== document.documentElement && h.tagName !== 'HTML') {
        var r = rectOf(h);
        if (r.width < innerWidth * 0.9) return h;
      }
    }
    return null;
  }

  // An info pop-up for the anchor: visible, bigger than the tile, overlapping it, not
  // full-screen, and not one of the anchor's own ancestors.
  function popupFor(a) {
    var ar = rectOf(a), best = null, bestScore = 0;
    var screen = innerWidth * innerHeight;
    document.querySelectorAll('div,section,article,aside,li,a').forEach(function (e) {
      if (e === a || e.contains(a)) return;
      var r = rectOf(e), ea = area(r), ov = overlap(r, ar);
      if (!ov || ea < area(ar) * 1.15 || ea > screen * 0.6 || ea > area(ar) * 8) return;
      if (ov < area(ar) * 0.5) return;
      if (!e.querySelector('button,[role=button],a,svg')) return;   // e.g. the Play button
      if (!shown(e)) return;
      // prefer the outermost element of the pop-up: largest overlap, then largest size
      var score = ov * 10 + ea;
      if (score > bestScore) { bestScore = score; best = e; }
    });
    return best;
  }

  // A visible button (e.g. Play) that something else is drawn over: return the card it
  // belongs to (largest ancestor that is not full-screen and does not contain the cover).
  function coveredCards() {
    var out = [], n = 0, screen = innerWidth * innerHeight;
    var btns = document.querySelectorAll('button,[role=button],a[href]');
    for (var i = 0; i < btns.length && n < 60; i++) {
      var b = btns[i], r = rectOf(b);
      if (r.width < 10 || r.height < 10 || r.bottom <= 0 || r.top >= innerHeight ||
          r.right <= 0 || r.left >= innerWidth) continue;
      n++;
      var t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!t || t === b || b.contains(t) || t.contains(b)) continue;   // not covered
      if (!shown(b)) continue;
      var card = null;
      for (var x = b.parentElement; x && x !== document.body; x = x.parentElement) {
        if (x.contains(t) || area(rectOf(x)) > screen * 0.6) break;
        card = x;
      }
      if (card && out.indexOf(card) < 0) out.push(card);
    }
    return out;
  }

  function raiseNow() {
    var a = anchor();
    lowerAll();
    var seen = new Set();
    if (a) {
      raiseChain(a, seen);
      var pop = popupFor(a);
      if (pop) raiseChain(pop, seen);
    }
    // Works even when the site highlights tiles without real focus or hover.
    coveredCards().forEach(function (c) { raiseChain(c, seen); });
  }

  var timers = [];
  function schedule() {
    timers.forEach(clearTimeout);
    // pop-ups usually animate in: check a few times
    timers = [0, 150, 400, 800].map(function (ms) { return setTimeout(raiseNow, ms); });
  }

  document.addEventListener('focusin', schedule, true);
  document.addEventListener('pointerover', schedule, true);
  document.addEventListener('mouseover', schedule, true);
  document.addEventListener('keyup', function (ev) {
    if (/^Arrow|^Enter$/.test(ev.key)) schedule();
  }, true);
  document.addEventListener('click', schedule, true);
  window.__tvRaiseNow = schedule;   // also called by the app after each arrow key
})();
