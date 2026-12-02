// Layout-only diagnostic for the "pop-up hidden under tiles" problem.
// Records element types, class names and layering-related CSS only.
// It records NO text, titles, links, image sources, input values, cookies or storage.
(function () {
  function short(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
  function desc(e) {
    if (!e || e.nodeType !== 1) return String(e);
    var cs = getComputedStyle(e), r = e.getBoundingClientRect();
    return [
      e.tagName.toLowerCase() + (e.id ? '#' + short(e.id, 30) : '') +
        (e.className && typeof e.className === 'string' ? '.' + short(e.className.trim().replace(/\s+/g, '.'), 80) : ''),
      'role=' + (e.getAttribute('role') || '-'),
      'rect=' + [r.left, r.top, r.width, r.height].map(Math.round).join(','),
      'pos=' + cs.position, 'z=' + cs.zIndex, 'disp=' + cs.display,
      'tf=' + (cs.transform === 'none' ? 'none' : 'yes'), 'op=' + cs.opacity,
      'ovf=' + cs.overflowX + '/' + cs.overflowY, 'iso=' + cs.isolation,
      'contain=' + cs.contain, 'wc=' + cs.willChange, 'filter=' + (cs.filter === 'none' ? 'none' : 'yes'),
      'inl-z=' + (e.style.zIndex || '-')
    ].join(' ');
  }
  function chain(e) {
    var out = [];
    for (var x = e; x && x.nodeType === 1; x = x.parentElement) out.push('  ' + desc(x));
    return out.join('\n');
  }
  var lines = [];
  lines.push('viewport=' + innerWidth + 'x' + innerHeight + ' scrollY=' + Math.round(scrollY));
  lines.push('path=' + location.pathname.split('/').slice(0, 3).join('/'));
  var a = document.activeElement;
  lines.push('\n[activeElement chain]\n' + chain(a));
  var hov = document.querySelectorAll(':hover');
  lines.push('\n[deepest :hover chain]\n' + (hov.length ? chain(hov[hov.length - 1]) : '  none'));
  // Elements with "focus/hover/active/selected"-like classes (site's own highlight)
  var marked = [];
  document.querySelectorAll('[class]').forEach(function (e) {
    var c = typeof e.className === 'string' ? e.className : '';
    if (/focus|hover|active|selected|expanded|popover|preview|tooltip|modal|card/i.test(c)) {
      var r = e.getBoundingClientRect();
      if (r.width > 20 && r.height > 20 && r.bottom > 0 && r.top < innerHeight) marked.push(e);
    }
  });
  lines.push('\n[highlight-like classes, first 25]');
  marked.slice(0, 25).forEach(function (e) { lines.push('  ' + desc(e)); });
  // What is on top at a grid of points across the screen
  lines.push('\n[top element at screen points]');
  [0.2, 0.4, 0.6, 0.8].forEach(function (fy) {
    [0.15, 0.35, 0.55, 0.75].forEach(function (fx) {
      var x = Math.round(innerWidth * fx), y = Math.round(innerHeight * fy);
      var t = document.elementFromPoint(x, y);
      lines.push('  @' + x + ',' + y + ' -> ' + (t ? desc(t) : 'none'));
    });
  });
  // Every button-like element currently visible, with its chain owner on top check
  lines.push('\n[visible button-like elements (first 15) and whether they are on top]');
  var n = 0;
  document.querySelectorAll('button,[role=button]').forEach(function (b) {
    if (n >= 15) return;
    var r = b.getBoundingClientRect();
    if (r.width < 10 || r.height < 10 || r.bottom < 0 || r.top > innerHeight) return;
    n++;
    var t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    lines.push('  ' + desc(b) + '  onTop=' + (t === b || b.contains(t)));
    if (t && t !== b && !b.contains(t)) lines.push('    covered by: ' + desc(t) + '\n' + chain(t).split('\n').slice(0, 8).join('\n'));
  });
  return lines.join('\n');
})()
