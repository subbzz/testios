// Remote-control helper injected into allow-listed pages.
// window.__tvKey(name) -> true if the key was handled here, false to pass it to the page.
// name: 'up' | 'down' | 'left' | 'right' | 'ok' | 'back'
(function () {
  if (window.__tvKey) return;

  var IDLE_EXIT_MS = 12000;   // leave menu mode after this long without a key press
  var PANEL_WAIT_MS = 400;    // time for a panel to appear after OK
  // menu: {cur, timer, panel, opener} while player menu mode is active
  //   panel  = element of a panel opened with OK (audio/subtitles list); arrows stay inside it
  //   opener = the control that opened it (highlight returns here on Back)
  var menu = null;
  var SEL = 'button,[role=button],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],' +
            '[role=option],[role=radio],[role=tab],[role=checkbox],[role=switch],[role=link],' +
            'a[href],input,select,label,[onclick],[aria-checked],[aria-selected],' +
            '[tabindex]:not([tabindex="-1"])';
  var CONTAINERS = 'div,ul,ol,li,section,aside,nav,[role]';

  function rectOf(e) { return e.getBoundingClientRect(); }
  function center(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

  function onScreen(r) {
    return r.width >= 8 && r.height >= 8 && r.bottom > 0 && r.right > 0 &&
           r.top < innerHeight && r.left < innerWidth;
  }

  function visible(e) {
    if (!onScreen(rectOf(e))) return false;
    for (var x = e; x && x.nodeType === 1; x = x.parentElement) {
      var cs = getComputedStyle(x);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    }
    return true;
  }

  // Cheap per-element check (no ancestor walk) used for "what just appeared" snapshots.
  function selfShown(e) {
    if (!onScreen(rectOf(e))) return false;
    var cs = getComputedStyle(e);
    return cs.visibility !== 'hidden' && parseFloat(cs.opacity) >= 0.05;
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

  function isBig(r) { return r.width > innerWidth * 0.8 && r.height > innerHeight * 0.6; }

  // Short visible text items with no element children carrying text: list entries such as
  // "English", "Hindi" that the site makes clickable only through script.
  function textItems(root) {
    var out = [];
    root.querySelectorAll('*').forEach(function (e) {
      var t = (e.innerText || '').trim();
      if (!t || t.length > 40 || t.indexOf('\n') >= 0) return;
      for (var c = e.firstElementChild; c; c = c.nextElementSibling) {
        if ((c.innerText || '').trim() === t) return;            // a child holds the same text
      }
      out.push(e);
    });
    return out;
  }

  function candidates(scope) {
    var root = scope || document;
    var v = mainVideo();
    var set = new Set(), semantic = new Set();
    root.querySelectorAll(SEL).forEach(function (e) { set.add(e); semantic.add(e); });
    root.querySelectorAll('div,span,li,svg,img,p').forEach(function (e) {
      if (getComputedStyle(e).cursor === 'pointer') set.add(e);
    });
    if (scope) textItems(scope).forEach(function (e) { set.add(e); });
    var list = [];
    set.forEach(function (e) {
      if (e === scope || e === v || e.tagName === 'VIDEO') return;
      if (isBig(rectOf(e)) || !visible(e)) return;
      list.push(e);
    });
    // Drop a container that holds a semantic control (prefer the inner controls), and drop
    // anything nested inside another kept item (e.g. icon/text inside a button).
    list = list.filter(function (e) {
      for (var i = 0; i < list.length; i++) {
        var o = list[i];
        if (o !== e && semantic.has(o) && e.contains(o)) return false;
      }
      return true;
    });
    return list.filter(function (e) {
      for (var p = e.parentElement; p && p !== scope; p = p.parentElement) {
        if (list.indexOf(p) >= 0) return false;
      }
      return true;
    });
  }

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

  function readingOrder(list) {
    return list.slice().sort(function (a, b) {
      var ra = rectOf(a), rb = rectOf(b);
      return (Math.abs(ra.top - rb.top) > 20) ? ra.top - rb.top : ra.left - rb.left;
    });
  }

  // Top-left-most item in the top 35% of the screen, else the top-most item anywhere.
  function firstTopItem(list) {
    var top = list.filter(function (e) { return rectOf(e).top < innerHeight * 0.35; });
    return readingOrder(top.length ? top : list)[0] || null;
  }

  // In a panel start on the option marked as selected, else the first item.
  function firstPanelItem(list) {
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-selected') === 'true' ||
          e.querySelector('[aria-checked=true],[aria-selected=true]')) return e;
    }
    for (var j = 0; j < list.length; j++) {
      if (/(^|[\s_-])(selected|active|checked)([\s_-]|$)/i.test(String(list[j].className))) return list[j];
    }
    return readingOrder(list)[0] || null;
  }

  // Up/Down: only items overlapping horizontally (same column), so a short column does not
  // jump diagonally into its neighbour. Outside panels, fall back to any item if none overlap.
  function nearest(from, dir, list, strict) {
    if (dir === 'up' || dir === 'down') {
      var fr = rectOf(from);
      var col = list.filter(function (e) {
        var r = rectOf(e);
        return r.left < fr.right - 2 && r.right > fr.left + 2;
      });
      var hit = pick(from, dir, col);
      if (hit || strict) return hit;
    }
    return pick(from, dir, list);
  }

  function pick(from, dir, list) {
    var a = center(rectOf(from)), best = null, bestScore = Infinity;
    list.forEach(function (e) {
      if (e === from || e.contains(from) || from.contains(e)) return;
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

  function snapshot() {
    var s = new Set();
    document.querySelectorAll(CONTAINERS).forEach(function (e) { if (selfShown(e)) s.add(e); });
    return s;
  }

  // Largest element that became visible since `before` (top-level among the new ones).
  function newPanel(before) {
    var fresh = [];
    document.querySelectorAll(CONTAINERS).forEach(function (e) {
      if (!before.has(e) && selfShown(e) && visible(e) && !isBig(rectOf(e))) fresh.push(e);
    });
    fresh = fresh.filter(function (e) {
      for (var p = e.parentElement; p; p = p.parentElement) if (fresh.indexOf(p) >= 0) return false;
      return true;
    });
    var best = null, area = 0;
    fresh.forEach(function (e) {
      var r = rectOf(e), a = r.width * r.height;
      if (a > area && candidates(e).length > 0) { area = a; best = e; }
    });
    return best;
  }

  function panelOpen() {
    return menu && menu.panel && document.contains(menu.panel) && visible(menu.panel);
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

  function closePanel() {
    var opener = menu.opener;
    try {
      ['keydown', 'keyup'].forEach(function (type) {
        document.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      });
    } catch (x) {}
    var panel = menu.panel;
    menu.panel = null; menu.opener = null;
    setTimeout(function () {
      // If Escape did not close it, press the control that opened it (usually a toggle).
      if (panel && document.contains(panel) && visible(panel) && opener && document.contains(opener)) opener.click();
    }, 150);
    if (opener && document.contains(opener)) highlight(opener);
  }

  window.__tvKey = function (k) {
    if (menu) {
      if (menu.cur && !document.contains(menu.cur)) menu.cur = null;
      if (menu.panel && !panelOpen()) { menu.panel = null; }  // panel closed by the site
      wake(); touch();
      var scope = menu.panel || null;
      var list = candidates(scope);

      if (k === 'back') {
        if (menu.panel) { closePanel(); return true; }
        exitMenu(); return true;
      }

      if (k === 'ok') {
        var target = menu.cur;
        if (!target) return true;
        var before = snapshot();
        var pos = center(rectOf(target));
        target.click();
        setTimeout(function () {
          if (!menu) return;
          if (!menu.panel) {
            var p = newPanel(before);
            if (p) {                                     // a panel opened: move into it
              menu.panel = p; menu.opener = target;
              highlight(firstPanelItem(candidates(p)));
              return;
            }
          }
          if (menu.cur && document.contains(menu.cur) && visible(menu.cur)) return;
          var l = candidates(menu.panel && panelOpen() ? menu.panel : null), best = null, bd = Infinity;
          l.forEach(function (e) {
            var c = center(rectOf(e)), d = Math.hypot(c.x - pos.x, c.y - pos.y);
            if (d < bd) { bd = d; best = e; }
          });
          highlight(best);
        }, PANEL_WAIT_MS);
        return true;
      }

      if (!menu.cur || list.indexOf(menu.cur) < 0) {
        highlight(scope ? firstPanelItem(list) : firstTopItem(list));
        return true;
      }
      var next = nearest(menu.cur, k, list, !!scope);
      if (next) { highlight(next); return true; }
      if (k === 'down' && !scope) { exitMenu(); return true; }   // nothing below: back to movie
      return true;                                              // stay put at the edge
    }

    var v = mainVideo();
    if (k === 'up' && v) {
      // Enter menu mode instead of letting the player change the volume.
      menu = { cur: null, timer: 0, panel: null, opener: null };
      wake(); touch();
      setTimeout(function () {                                  // give the controls time to appear
        if (menu && !menu.cur) highlight(firstTopItem(candidates(null)));
      }, 250);
      return true;
    }
    if (k === 'down') {
      // During a movie never pass Down to the player (it would lower the volume); Down only
      // presses Skip Intro when shown, and holding it changes the picture zoom (handled by the app).
      if (clickSkip()) return true;
      return !!v;
    }
    if (k === 'ok' && v) {
      // During a movie (outside menu mode) OK = play/pause, whatever control has page focus
      // (otherwise Enter would press e.g. a focused mute button).
      try { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); } catch (x) {}
      if (v.paused) { var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); } else { v.pause(); }
      wake();
      return true;
    }
    return false;
  };
})();
