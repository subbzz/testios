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
    v.addEventListener('playing', function () { if (!firstPlayAt) firstPlayAt = Date.now(); });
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
