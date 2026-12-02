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
      'Hardware DRM (Widevine L1) available: ' + eme.hw,
      'Software DRM (Widevine L3) available: ' + eme.sw
    ];
    if (q) lines.push('Frames shown / dropped: ' + q.totalVideoFrames + ' / ' + q.droppedVideoFrames);
    return lines.join('\n');
  };
})();
