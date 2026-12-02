// Video quality check. Defines window.__tvStats() -> text, or '' when no video is playing.
// Reports decoded resolution, layout size, and which Widevine DRM levels the app can use.
// Reads no titles, text, account data or network content.
(function () {
  if (window.__tvStats) return;

  var eme = { sw: 'checking…', hw: 'checking…' };
  function probe(robustness, key) {
    if (!navigator.requestMediaKeySystemAccess) { eme[key] = 'no EME support'; return; }
    var cfg = [{
      initDataTypes: ['cenc'],
      videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"', robustness: robustness }]
    }];
    navigator.requestMediaKeySystemAccess('com.widevine.alpha', cfg)
      .then(function () { eme[key] = 'YES'; })
      .catch(function () { eme[key] = 'no'; });
  }
  probe('SW_SECURE_DECODE', 'sw');   // software DRM (Widevine L3)
  probe('HW_SECURE_ALL', 'hw');      // hardware DRM (Widevine L1)

  // ---- playback log (kept in memory, newest 300 lines)
  var t0 = Date.now(), log = [], firstPlayAt = 0, reached1080 = '';
  function L(msg) {
    log.push('[' + ((Date.now() - t0) / 1000).toFixed(1) + 's] ' + msg);
    if (log.length > 300) log.shift();
  }

  // ---- start-up quality experiment (v1.11)
  // Some web players pick their STARTING quality from the browser's Network Information API.
  // Log what the WebView reports, then report a fast connection so playback can start higher.
  // The player still measures real throughput afterwards and adapts down if needed.
  try {
    var nc = navigator.connection;
    if (nc && !window.__tvNetHint) {
      window.__tvNetHint = true;
      L('connection reported by WebView: downlink=' + nc.downlink + 'Mbps effectiveType=' +
        nc.effectiveType + ' rtt=' + nc.rtt + 'ms saveData=' + nc.saveData);
      var proto = Object.getPrototypeOf(nc);
      var hint = { downlink: 50, effectiveType: '4g', rtt: 20, saveData: false, downlinkMax: Infinity };
      Object.keys(hint).forEach(function (k) {
        try { Object.defineProperty(proto, k, { configurable: true, get: function () { return hint[k]; } }); } catch (e) {}
      });
      L('connection now reported to page: downlink=' + nc.downlink + 'Mbps effectiveType=' + nc.effectiveType);
    } else if (!nc) {
      L('connection info: not available in this WebView');
    }
  } catch (e) { L('connection hint failed: ' + e); }

  // ---- quality ladder (v1.12)
  // Log every video level in the DASH manifest. In each video set that has 2+ levels at its
  // top resolution, hide ONLY the highest-bitrate one (it caused dropped frames and a fall
  // back to 480p); the other top-resolution level stays, so full 1080p remains available.
  function isMpd(url) { return /\.mpd(\?|#|$)/i.test(String(url || '')); }

  function filterMpd(text) {
    try {
      var doc = new DOMParser().parseFromString(text, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) { L('ladder: manifest not parseable, left unchanged'); return text; }
      var sets = doc.getElementsByTagName('AdaptationSet'), changed = false;
      for (var i = 0; i < sets.length; i++) {
        var s = sets[i];
        var reps = Array.prototype.slice.call(s.getElementsByTagName('Representation'));
        var isVideo = /video/i.test(s.getAttribute('contentType') || s.getAttribute('mimeType') || '') ||
                      reps.some(function (r) { return /video/i.test(r.getAttribute('mimeType') || '') || r.hasAttribute('height'); });
        if (!isVideo || !reps.length) continue;
        var info = reps.map(function (r) {
          return {
            el: r, id: r.getAttribute('id'),
            bw: +r.getAttribute('bandwidth') || 0,
            w: +(r.getAttribute('width') || s.getAttribute('width') || s.getAttribute('maxWidth')) || 0,
            h: +(r.getAttribute('height') || s.getAttribute('height') || s.getAttribute('maxHeight')) || 0
          };
        }).sort(function (a, b) { return a.bw - b.bw; });
        L('ladder (video set ' + i + '): ' + info.map(function (x) {
          return 'id=' + x.id + ' ' + x.w + 'x' + x.h + ' ' + Math.round(x.bw / 1000) + 'kbps';
        }).join(' | '));
        // "1080p only": keep exactly ONE level per video set at the set's top resolution.
        // Lower resolutions are hidden so the player cannot
        // fall back to a blurry picture. A title without 1080p keeps its own top resolution.
        // v1.15: never pick a level taller than the screen (e.g. 2160p on a 1080p projector):
        // it could not be shown and may be too heavy to decode.
        var screenH = Math.round(screen.height * devicePixelRatio) || 1080;
        var above = info.filter(function (x) { return x.h > screenH; });
        if (above.length) {
          L('ladder: offers above screen ' + screenH + 'p: ' + above.map(function (x) { return x.h + 'p/' + Math.round(x.bw / 1000) + 'kbps'; }).join(', '));
        } else {
          L('ladder: nothing above ' + screenH + 'p offered');
        }
        var fits = info.filter(function (x) { return x.h <= screenH; });
        if (!fits.length) fits = info;                     // nothing fits: fall back to all levels
        var maxH = Math.max.apply(null, fits.map(function (x) { return x.h; }));
        if (!(maxH > 0)) { L('ladder: no resolution info, nothing hidden'); continue; }
        // v1.14 (Siva's choice: "highest first"): keep the HIGHEST-bitrate level at the top
        // resolution (1080p at 4.1 Mbps here). The log's dropped-frame counts show if it plays cleanly.
        var topLevels = fits.filter(function (x) { return x.h === maxH; });
        var keep = topLevels[topLevels.length - 1];                         // highest bitrate at top res
        var hidden = [];
        info.forEach(function (x) {
          if (x !== keep) { x.el.parentNode.removeChild(x.el); hidden.push(x); }
        });
        if (hidden.length) {
          changed = true;
          L('ladder: kept only id=' + keep.id + ' ' + keep.w + 'x' + keep.h + ' ' + Math.round(keep.bw / 1000) +
            'kbps; hid ' + hidden.map(function (x) { return x.h + 'p/' + Math.round(x.bw / 1000) + 'kbps'; }).join(', '));
        } else {
          L('ladder: single level ' + maxH + 'p, nothing hidden');
        }
      }
      return changed ? new XMLSerializer().serializeToString(doc) : text;
    } catch (e) {
      L('ladder: error ' + e + ', manifest left unchanged');
      return text;
    }
  }

  if (window.fetch && !window.__tvFetchWrapped) {
    window.__tvFetchWrapped = true;
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url);
      var p = origFetch(input, init);
      if (!isMpd(url)) return p;
      return p.then(function (resp) {
        if (!resp.ok) return resp;
        return resp.text().then(function (txt) {
          L('manifest received via fetch');
          var out = filterMpd(txt);
          return new Response(out, { status: resp.status, statusText: resp.statusText, headers: resp.headers });
        });
      });
    };
  }

  if (window.XMLHttpRequest && !window.__tvXhrWrapped) {
    window.__tvXhrWrapped = true;
    var XP = XMLHttpRequest.prototype, origOpen = XP.open;
    var dText = Object.getOwnPropertyDescriptor(XP, 'responseText');
    var dResp = Object.getOwnPropertyDescriptor(XP, 'response');
    XP.open = function (method, url) {
      if (isMpd(url) && dText && dResp) {
        var xhr = this, cache = null;
        var filtered = function () {
          if (cache === null) {
            var raw;
            var rt = xhr.responseType;
            if (rt === 'arraybuffer') raw = new TextDecoder().decode(dResp.get.call(xhr));
            else if (rt === '' || rt === 'text') raw = dText.get.call(xhr);
            else return null;                      // other types: leave untouched
            L('manifest received via XHR (' + (rt || 'text') + ')');
            cache = filterMpd(raw);
          }
          return cache;
        };
        Object.defineProperty(xhr, 'responseText', { configurable: true, get: function () {
          if (xhr.readyState !== 4) return dText.get.call(xhr);
          var f = filtered(); return f === null ? dText.get.call(xhr) : f;
        } });
        Object.defineProperty(xhr, 'response', { configurable: true, get: function () {
          if (xhr.readyState !== 4) return dResp.get.call(xhr);
          var f = filtered();
          if (f === null) return dResp.get.call(xhr);
          return xhr.responseType === 'arraybuffer' ? new TextEncoder().encode(f).buffer : f;
        } });
      }
      return origOpen.apply(this, arguments);
    };
  }

  // Record what DRM configuration the site asks for, and whether it was granted.
  if (navigator.requestMediaKeySystemAccess && !navigator.__tvWrapped) {
    var orig = navigator.requestMediaKeySystemAccess.bind(navigator);
    navigator.requestMediaKeySystemAccess = function (ks, cfgs) {
      var asked = [];
      try {
        (cfgs || []).forEach(function (c) {
          (c.videoCapabilities || []).forEach(function (vc) {
            asked.push((vc.robustness || '(none)') + ' ' + (vc.contentType || ''));
          });
        });
      } catch (e) {}
      L('DRM request ' + ks + ' video robustness asked: ' + (asked.join(' | ') || '(none)'));
      return orig(ks, cfgs).then(function (acc) {
        try {
          var got = acc.getConfiguration().videoCapabilities || [];
          L('DRM granted ' + ks + ' robustness: ' + got.map(function (g) { return g.robustness || '(none)'; }).join(' | '));
        } catch (e) { L('DRM granted ' + ks); }
        return acc;
      }, function (err) {
        L('DRM refused ' + ks + ': ' + (err && err.name));
        throw err;
      });
    };
    navigator.__tvWrapped = true;
  }

  // Watch every <video>: resolution changes and a sample every 5 s while playing.
  function watch(v) {
    if (v.__tvWatched) return;
    v.__tvWatched = true;
    var lastW = -1, lastH = -1, lastDropped = 0;
    function res(tag) {
      if (v.videoWidth !== lastW || v.videoHeight !== lastH) {
        lastW = v.videoWidth; lastH = v.videoHeight;
        L(tag + ' resolution now ' + lastW + 'x' + lastH);
        if (lastH >= 1080 && firstPlayAt && !reached1080) {
          reached1080 = ((Date.now() - firstPlayAt) / 1000).toFixed(1);
          L('*** reached 1080p ' + reached1080 + 's after playback started');
        }
      }
    }
    v.addEventListener('playing', function () {
      if (firstPlayAt) return;
      firstPlayAt = Date.now();
      if (v.videoHeight >= 1080 && !reached1080) {
        reached1080 = '0.0';
        L('*** already 1080p when playback started');
      }
    });
    ['loadedmetadata', 'resize'].forEach(function (ev) { v.addEventListener(ev, function () { res(ev); }); });
    ['play', 'pause', 'waiting', 'stalled', 'ended', 'error'].forEach(function (ev) {
      v.addEventListener(ev, function () { L('video ' + ev); });
    });
    setInterval(function () {
      if (!document.contains(v) || v.paused) return;
      res('sample');
      var q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
      var buf = 0;
      try { if (v.buffered.length) buf = v.buffered.end(v.buffered.length - 1) - v.currentTime; } catch (e) {}
      L('playing ' + v.videoWidth + 'x' + v.videoHeight +
        (q ? ' dropped+' + (q.droppedVideoFrames - lastDropped) : '') +
        ' buffer=' + buf.toFixed(1) + 's');
      if (q) lastDropped = q.droppedVideoFrames;
    }, 5000);
  }
  setInterval(function () { document.querySelectorAll('video').forEach(watch); }, 1000);
  L('logging started, layout ' + innerWidth + 'x' + innerHeight + ' scale ' + devicePixelRatio);

  window.__tvLogText = function () { return log.join('\n'); };

  // ---- picture zoom (v1.17): removes black bars that are part of the video picture
  // (films wider than 16:9). Zooms the whole picture in, trimming a little at the sides.
  var ZOOMS = [1, 1.15, 1.33], ZNAMES = ['Normal', 'Zoom 1 (x1.15)', 'Zoom 2 (x1.33)'];
  var zi = 0;
  try { zi = Math.max(0, Math.min(ZOOMS.length - 1, parseInt(localStorage.getItem('__tvZoom') || '0', 10) || 0)); } catch (e) {}
  function applyZoom(v) {
    if (zi === 0) {
      v.style.removeProperty('transform');
      v.style.removeProperty('transform-origin');
    } else {
      v.style.setProperty('transform', 'scale(' + ZOOMS[zi] + ')', 'important');
      v.style.setProperty('transform-origin', 'center center', 'important');
    }
  }
  setInterval(function () { document.querySelectorAll('video').forEach(applyZoom); }, 1000);
  window.__tvZoom = function () {
    zi = (zi + 1) % ZOOMS.length;
    try { localStorage.setItem('__tvZoom', String(zi)); } catch (e) {}
    document.querySelectorAll('video').forEach(applyZoom);
    L('zoom set to ' + ZNAMES[zi]);
    return ZNAMES[zi];
  };

  function mainVideo() {
    var best = null, area = 0;
    document.querySelectorAll('video').forEach(function (v) {
      var r = v.getBoundingClientRect(), a = r.width * r.height;
      if (a > area) { area = a; best = v; }
    });
    return best;
  }

  window.__tvStats = function () {
    var v = mainVideo();
    if (!v) return '';
    var r = v.getBoundingClientRect();
    var q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
    var lines = [
      'Video being decoded: ' + v.videoWidth + ' x ' + v.videoHeight,
      'Player size on page: ' + Math.round(r.width) + ' x ' + Math.round(r.height) + ' web px',
      'Page layout size: ' + innerWidth + ' x ' + innerHeight + ' web px, pixel scale ' + devicePixelRatio,
      'Screen: ' + Math.round(screen.width * devicePixelRatio) + ' x ' + Math.round(screen.height * devicePixelRatio) + ' px',
      'Time to reach 1080p after playback started: ' + (reached1080 ? reached1080 + ' s' : (firstPlayAt ? 'not yet' : 'not started')),
      'Hardware DRM (Widevine L1) available: ' + eme.hw,
      'Software DRM (Widevine L3) available: ' + eme.sw
    ];
    if (q) lines.push('Frames shown / dropped: ' + q.totalVideoFrames + ' / ' + q.droppedVideoFrames);
    return lines.join('\n') + '\n\n--- playback log ---\n' + log.join('\n');
  };
})();
