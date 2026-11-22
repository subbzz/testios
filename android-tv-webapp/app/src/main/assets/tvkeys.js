// Remote-control helper injected into allow-listed pages.
// window.__tvKey(name) -> true if the key was handled here, false to pass it to the page.
// name: 'up' | 'down' | 'left' | 'right' | 'ok' | 'back'
(function () {
  if (window.__tvKey) return;

  var IDLE_EXIT_MS = 12000;          // leave menu mode after this long without a key press
  var menu = null;                   // {cur: Element, timer: id} while menu mode is active
  var SEL = 'button,[role=button],[role=menuitem],[role=menuitemradio],[role=option],' +
            '[role=radio],[role=tab],[role=checkbox],[role=switch],a[href],input,select,' +
            '[tabindex]:not([tabindex="-1"])';

  function rectOf(e) { return e.getBoundingClientRect(); }

  function visible(e) {
    var r = rectOf(e);
    if (r.width < 8 || r.height < 8) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    for (var x = e; x && x.nodeType === 1; x = x.parentElement) {
      var cs = getComputedStyle(x);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    }
    return true;
  }

  function mainVideo() {
    var vs = document.querySelectorAll('video');
    for (var i = 0; i < vs.length; i++) {
      var r = rectOf(vs[i]);
      if (r.width >= innerWidth * 0.5 && r.height >= innerHeight * 0.4) return vs[i];
    }
    return null;
  }

  // Player controls usually appear on mouse movement: simulate it so they show.
  function wake() {
    var v = mainVideo();
    var targets = [document, document.body];
    if (v) { targets.push(v); if (v.parentElement) targets.push(v.parentElement); }
    targets.forEach(function (t) {
      ['pointermove', 'mousemove'].forEach(function (type) {
        try {
          t.dispatchEvent(new MouseEvent(type, {
            bubbles: true, clientX: innerWidth / 2, clientY: innerHeight / 2 }));
        } catch (e) {}
      });
    });
  }

  function candidates() {
    var set = new Set();
    document.querySelectorAll(SEL).forEach(function (e) { set.add(e); });
    // Plain elements made clickable by CSS (cursor: pointer) — keep only the outermost one.
    document.querySelectorAll('div,span,li,svg,img,p').forEach(function (e) {
      if (getComputedStyle(e).cursor === 'pointer') set.add(e);
    });
    var v = mainVideo();
    var list = [];
    set.forEach(function (e) {
      if (e === v || e.tagName === 'VIDEO' || !visible(e)) return;
      var r = rectOf(e);
      if (r.width > innerWidth * 0.8 && r.height > innerHeight * 0.6) return;   // full-screen overlays
      list.push(e);
    });
    return list.filter(function (e) {
      for (var p = e.parentElement; p; p = p.parentElement) if (list.indexOf(p) >= 0) return false;
      return true;
    });
  }

  function center(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

  function highlight(e) {
    if (menu.cur && menu.cur !== e) unmark(menu.cur);
    menu.cur = e;
    if (!e) return;
    if (!e.__tvOutline) {
      e.__tvOutline = [e.style.getPropertyValue('outline'), e.style.getPropertyValue('outline-offset'),
                       e.style.getPropertyValue('box-shadow')];
    }
    e.style.setProperty('outline', '3px solid #ffffff', 'important');
    e.style.setProperty('outline-offset', '2px', 'important');
    e.style.setProperty('box-shadow', '0 0 0 6px rgba(0,0,0,0.6)', 'important');
    try { e.focus({ preventScroll: true }); } catch (x) {}
    try { e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (x) {}
  }

  function unmark(e) {
    if (!e || !e.__tvOutline) return;
    var o = e.__tvOutline;
    ['outline', 'outline-offset', 'box-shadow'].forEach(function (k, i) {
      if (o[i]) e.style.setProperty(k, o[i]); else e.style.removeProperty(k);
    });
    e.__tvOutline = null;
  }

  function exitMenu() {
    if (!menu) return;
    clearTimeout(menu.timer);
    unmark(menu.cur);
    menu = null;
  }

  function touch() {
    clearTimeout(menu.timer);
    menu.timer = setTimeout(exitMenu, IDLE_EXIT_MS);
  }

  // Top-left-most item in the top 35% of the screen, else the top-most item anywhere.
  function firstTopItem(list) {
    var top = list.filter(function (e) { return rectOf(e).top < innerHeight * 0.35; });
    var pool = top.length ? top : list;
    pool.sort(function (a, b) {
      var ra = rectOf(a), rb = rectOf(b);
      return (Math.abs(ra.top - rb.top) > 20) ? ra.top - rb.top : ra.left - rb.left;
    });
    return pool[0] || null;
  }

  function nearest(from, dir, list) {
    var a = center(rectOf(from)), best = null, bestScore = Infinity;
    list.forEach(function (e) {
      if (e === from) return;
      var b = center(rectOf(e)), dx = b.x - a.x, dy = b.y - a.y, main, side;
      if (dir === 'left')  { if (dx > -4) return; main = -dx; side = Math.abs(dy); }
      if (dir === 'right') { if (dx < 4)  return; main = dx;  side = Math.abs(dy); }
      if (dir === 'up')    { if (dy > -4) return; main = -dy; side = Math.abs(dx); }
      if (dir === 'down')  { if (dy < 4)  return; main = dy;  side = Math.abs(dx); }
      var score = main + side * 2;
      if (score < bestScore) { bestScore = score; best = e; }
    });
    return best;
  }

  var SKIP_RE = /^\s*skip(\s+(intro|introduction|recap|credits|opening|song))?\s*$/i;
  function clickSkip() {
    var els = document.querySelectorAll('button,[role=button],a,div,span');
    for (var i = els.length - 1; i >= 0; i--) {
      var e = els[i], t = (e.getAttribute('aria-label') || e.innerText || '').trim();
      if (t.length <= 30 && SKIP_RE.test(t) && visible(e)) {
        (e.closest('button,[role=button],a') || e).click();
        return true;
      }
    }
    return false;
  }

  window.__tvKey = function (k) {
    if (menu) {
      if (menu.cur && !document.contains(menu.cur)) menu.cur = null;
      wake(); touch();
      var list = candidates();
      if (k === 'back') { exitMenu(); return true; }
      if (k === 'ok') {
        if (menu.cur) {
          var r = rectOf(menu.cur), pos = center(r);
          menu.cur.click();
          // A panel (e.g. audio/subtitles) may open: re-select the closest item afterwards.
          setTimeout(function () {
            if (!menu) return;
            if (menu.cur && document.contains(menu.cur) && visible(menu.cur)) return;
            var l = candidates(), best = null, bd = Infinity;
            l.forEach(function (e) {
              var c = center(rectOf(e)), d = Math.hypot(c.x - pos.x, c.y - pos.y);
              if (d < bd) { bd = d; best = e; }
            });
            highlight(best);
          }, 350);
        }
        return true;
      }
      if (!menu.cur || list.indexOf(menu.cur) < 0) { highlight(firstTopItem(list)); return true; }
      var next = nearest(menu.cur, k, list);
      if (next) { highlight(next); return true; }
      if (k === 'down') { exitMenu(); return true; }   // nothing further down: back to the movie
      return true;                                      // stay put at the edge
    }

    var v = mainVideo();
    if (k === 'up' && v) {
      // Enter menu mode instead of letting the player change the volume.
      menu = { cur: null, timer: 0 };
      wake(); touch();
      setTimeout(function () {                          // give the controls time to appear
        if (menu && !menu.cur) highlight(firstTopItem(candidates()));
      }, 250);
      return true;
    }
    if (k === 'down') return clickSkip();
    if (k === 'ok' && v) {
      // During a movie (outside menu mode) OK = play/pause, whatever control has page focus
      // (otherwise Enter would press e.g. a focused mute button).
      try { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); } catch (x) {}
      if (v.paused) { var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); } else { v.pause(); }
      wake();                                         // show the controls so the state is visible
      return true;
    }
    return false;
  };
})();
