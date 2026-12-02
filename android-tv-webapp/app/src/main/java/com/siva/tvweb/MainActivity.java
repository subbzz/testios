package com.siva.tvweb;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.List;

/**
 * Full-screen WebView wrapper for Android TV (Chromecast with Google TV, Google TV Streamer).
 *
 * v1.1:
 *  - Session persistence: cookies + web storage are kept in the app's private WebView
 *    profile (unchanged from v1.0, so an in-place upgrade keeps your sign-in). Cookies are
 *    flushed to disk on pause/stop, and the last page is reopened on the next launch.
 *  - Back: one press = one page back (handled once per key press, on key-up).
 *    Inside a pop-up, Back goes back within the pop-up, then closes it.
 *    On the first page, Back asks for a second press before exiting.
 *  - Pop-ups (window.open / target=_blank) open as a new full-screen page stacked on top,
 *    instead of being blocked.
 *
 * Security posture (unchanged):
 *  - HTTPS only (network_security_config.xml), no file/content access.
 *  - Top-level navigation restricted to ALLOWED_HOST_SUFFIXES.
 *  - DRM (Widevine) permission granted only to allow-listed origins.
 */
public class MainActivity extends Activity {

    private static final String START_URL = "https://www.hotstar.com/in";

    /** Hosts (and sub-domains) pages may navigate to. Add sign-in domains here if needed. */
    private static final String[] ALLOWED_HOST_SUFFIXES = {
            "hotstar.com",
            "jiohotstar.com",
    };

    private static final String PREFS = "tvweb";
    private static final String KEY_LAST_URL = "last_url";
    private static final long EXIT_CONFIRM_MS = 2000;


    private FrameLayout root;
    /** index 0 = main page; higher = pop-up pages stacked on top. */
    private final List<WebView> stack = new ArrayList<>();

    private View customView;                       // full-screen video view
    private WebChromeClient.CustomViewCallback customViewCallback;
    private long lastBackAtFirstPage = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        setContentView(root);

        // Loading spinner, centred, shown until the first page is visible.
        spinner = new ProgressBar(this, null, android.R.attr.progressBarStyleLarge);
        spinner.setIndeterminate(true);
        spinner.setIndeterminateTintList(ColorStateList.valueOf(0xFFFFFFFF));
        spinner.setFocusable(false);
        root.addView(spinner, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        tvKeysJs = readAsset("tvkeys.js");
        // Read ahead up to 24 segments (~1.5 min at 4 s each) with 4 parallel connections,
        // max 200 MB of temporary storage, cleared on exit.
        prefetcher = new SegmentPrefetcher(new java.io.File(getCacheDir(), "readahead"),
                24, 4, 200L * 1024 * 1024, 15000, this::netLog);
        raiseJs = readAsset("raise.js");
        diagJs = readAsset("diag.js");
        statsJs = readAsset("stats.js");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);

        WebView main = newWebView();
        pushWebView(main);

        showSpinner();
        if (savedInstanceState != null && main.restoreState(savedInstanceState) != null) {
            // restored back/forward history after the system recreated the activity
        } else {
            main.loadUrl(lastUrlOrStart());
        }
    }

    /** Remote-control helper script (assets/tvkeys.js), injected on demand. */
    private String tvKeysJs = "";
    /** Keeps the selected tile / info pop-up in front (assets/raise.js). */
    private String raiseJs = "";
    /** Layout-only diagnostic report (assets/diag.js). */
    private String diagJs = "";
    /** Video quality check (assets/stats.js). */
    private String statsJs = "";

    // ---- network part of the playback log (paths of media requests only)
    private static final java.util.regex.Pattern MEDIA_PATH = java.util.regex.Pattern.compile(
            "\\.(m3u8|mpd|m4s|m4v|m4a|mp4|ts|cmfv|cmfa|vtt)$|manifest|playlist|licen[cs]e|widevine|/drm");
    private static final int NET_LOG_MAX = 400;
    private final java.util.ArrayDeque<String> netLogLines = new java.util.ArrayDeque<>();
    private final long startedAt = SystemClock.elapsedRealtime();

    // ---- read-ahead (v1.16)
    private SegmentPrefetcher prefetcher;
    /** origin of the page (e.g. https://www.hotstar.com), used for CORS on served segments */
    private volatile String pageOrigin;

    private void rememberOrigin(String url) {
        try {
            Uri u = Uri.parse(url);
            if (u.getScheme() != null && u.getHost() != null && isAllowed(u)) {
                pageOrigin = u.getScheme() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "");
            }
        } catch (Exception ignored) { }
    }

    private void netLog(String line) {
        String stamped = String.format(java.util.Locale.US, "[%.1fs] %s",
                (SystemClock.elapsedRealtime() - startedAt) / 1000.0, line);
        synchronized (netLogLines) {
            netLogLines.addLast(stamped);
            while (netLogLines.size() > NET_LOG_MAX) netLogLines.removeFirst();
        }
    }

    private String netLogText() {
        synchronized (netLogLines) {
            return String.join("\n", netLogLines);
        }
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (IOException e) {
            return "window.__tvKey=window.__tvKey||function(){return false;};";
        }
    }

    // ---------------------------------------------------------------- WebView setup

    @SuppressLint("SetJavaScriptEnabled")
    private WebView newWebView() {
        WebView wv = new WebView(this);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);                 // required by the site
        s.setDomStorageEnabled(true);                 // localStorage: keeps the login session
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(true);            // route pop-ups to onCreateWindow
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setSafeBrowsingEnabled(true);

        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true);
        wv.setFocusable(true);
        wv.setFocusableInTouchMode(true);
        wv.setBackgroundColor(0xFF000000);
        wv.setWebViewClient(new Client());
        wv.setWebChromeClient(new Chrome());
        return wv;
    }

    private void pushWebView(WebView wv) {
        stack.add(wv);
        root.addView(wv, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        wv.requestFocus();
    }

    private void popWebView(WebView wv) {
        if (stack.size() <= 1 || !stack.contains(wv)) return;   // never close the main page
        stack.remove(wv);
        root.removeView(wv);
        wv.stopLoading();
        wv.destroy();
        hideSpinner();
        top().requestFocus();
    }

    private WebView top() {
        return stack.get(stack.size() - 1);
    }

    // ---------------------------------------------------------------- loading spinner

    private static final long SPINNER_MAX_MS = 30000;   // never spin forever
    private ProgressBar spinner;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable spinnerTimeout = this::hideSpinner;

    private void showSpinner() {
        spinner.setVisibility(View.VISIBLE);
        spinner.bringToFront();                       // keep it above the page
        ui.removeCallbacks(spinnerTimeout);
        ui.postDelayed(spinnerTimeout, SPINNER_MAX_MS);
    }

    private void hideSpinner() {
        ui.removeCallbacks(spinnerTimeout);
        spinner.setVisibility(View.GONE);
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isAllowed(uri)) return false;
            Toast.makeText(MainActivity.this,
                    getString(R.string.blocked_host) + ": " + uri.getHost(),
                    Toast.LENGTH_LONG).show();
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            rememberOrigin(url);
            if (view == top()) showSpinner();
        }

        /**
         * Playback log only: records the PATH (no query string, so no tokens) of video
         * manifest / segment / licence requests. Never changes or blocks the request.
         */
        @Override
        public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            String path = u.getPath() == null ? "" : u.getPath();
            String lower = path.toLowerCase();
            if (MEDIA_PATH.matcher(lower).find()) {
                if (path.length() > 160) path = "…" + path.substring(path.length() - 160);
                netLog(request.getMethod() + " " + u.getHost() + path);
            }
            // v1.16 read-ahead: serve numbered video/audio segments from the local store when
            // they were pre-downloaded; otherwise the WebView fetches them as normal.
            if (prefetcher != null && "GET".equalsIgnoreCase(request.getMethod()) && isAllowed(u)) {
                String url = u.toString();
                SegmentPrefetcher.Hit hit = prefetcher.onRequest(url, request.getRequestHeaders(),
                        CookieManager.getInstance().getCookie(url));
                if (hit != null) {
                    java.util.Map<String, String> h = new java.util.HashMap<>(hit.headers);
                    boolean hasAcao = false;
                    for (String k : h.keySet()) if ("access-control-allow-origin".equalsIgnoreCase(k)) hasAcao = true;
                    if (!hasAcao) {
                        String origin = null;
                        for (java.util.Map.Entry<String, String> e : request.getRequestHeaders().entrySet()) {
                            if ("origin".equalsIgnoreCase(e.getKey())) origin = e.getValue();
                        }
                        if (origin == null) origin = pageOrigin;
                        if (origin != null) h.put("Access-Control-Allow-Origin", origin);
                    }
                    return new android.webkit.WebResourceResponse(hit.mimeType, null, 200, "OK", h, hit.body);
                }
            }
            return null;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (view == top()) hideSpinner();          // first content is on screen
            if (isAllowed(Uri.parse(url))) view.evaluateJavascript(statsJs, null);
            if (isAllowed(Uri.parse(url))) view.evaluateJavascript(raiseJs, null);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view == top()) hideSpinner();
            if (isAllowed(Uri.parse(url))) {
                view.evaluateJavascript(raiseJs, null);
                view.evaluateJavascript(statsJs, null);
            }
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                if (view == top()) hideSpinner();
                Toast.makeText(MainActivity.this, R.string.load_error, Toast.LENGTH_LONG).show();
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Renderer crashed or was killed for memory: rebuild instead of crashing the app.
            boolean wasMain = !stack.isEmpty() && stack.get(0) == view;
            if (wasMain) {
                for (WebView w : new ArrayList<>(stack)) {
                    root.removeView(w);
                    w.destroy();
                }
                stack.clear();
                WebView fresh = newWebView();
                pushWebView(fresh);
                fresh.loadUrl(lastUrlOrStart());
            } else {
                popWebView(view);
            }
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            if (view == top() && newProgress >= 100) hideSpinner();
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            // Pop-up: open as a new full-screen page on top. The child keeps window.opener,
            // so sign-in pop-ups can hand the result back to the main page.
            WebView child = newWebView();
            pushWebView(child);
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(child);
            resultMsg.sendToTarget();
            return true;
        }

        @Override
        public void onCloseWindow(WebView window) {
            popWebView(window);                       // page called window.close()
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            String[] res = request.getResources();
            boolean drmOnly = res.length == 1
                    && PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(res[0]);
            if (drmOnly && isAllowed(request.getOrigin())) {
                request.grant(res);
            } else {
                request.deny();
            }
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) {
                callback.onCustomViewHidden();
                return;
            }
            customView = view;
            customViewCallback = callback;
            root.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            view.requestFocus();
        }

        @Override
        public void onHideCustomView() {
            exitFullscreen();
        }
    }

    // ---------------------------------------------------------------- helpers

    private static boolean isAllowed(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (host == null) return false;
        host = host.toLowerCase();
        for (String suffix : ALLOWED_HOST_SUFFIXES) {
            if (host.equals(suffix) || host.endsWith("." + suffix)) return true;
        }
        return false;
    }

    private String lastUrlOrStart() {
        String last = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_LAST_URL, null);
        return (last != null && isAllowed(Uri.parse(last))) ? last : START_URL;
    }

    private void saveSession() {
        if (!stack.isEmpty()) {
            String url = stack.get(0).getUrl();
            if (url != null && isAllowed(Uri.parse(url))) {
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_LAST_URL, url).apply();
            }
        }
        CookieManager.getInstance().flush();
    }

    private void exitFullscreen() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
        top().requestFocus();
    }

    /** One Back press = exactly one step. */
    private void handleBack() {
        if (customView != null) {                     // 1. leave full-screen video
            exitFullscreen();
            return;
        }
        WebView wv = top();
        if (wv.canGoBack()) {                         // 2. one page back in current page/pop-up
            wv.goBack();
            return;
        }
        if (stack.size() > 1) {                       // 3. close the pop-up page
            popWebView(wv);
            return;
        }
        long now = SystemClock.uptimeMillis();        // 4. confirm before leaving the app
        if (now - lastBackAtFirstPage < EXIT_CONFIRM_MS) {
            finish();
        } else {
            lastBackAtFirstPage = now;
            Toast.makeText(this, R.string.press_back_again, Toast.LENGTH_SHORT).show();
        }
    }

    // ---------------------------------------------------------------- keys

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE) {
            // Intercept before the WebView sees it; act once, on key-up, ignoring auto-repeat.
            // The page helper gets first go (e.g. leave the player menu), else normal Back.
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) {
                top().evaluateJavascript(keyCall("back"), result -> {
                    if (!"true".equals(result)) handleBack();
                });
            }
            return true;
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN
                && (code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || code == KeyEvent.KEYCODE_MEDIA_PLAY
                || code == KeyEvent.KEYCODE_MEDIA_PAUSE)) {
            top().evaluateJavascript(
                    "(function(){var v=document.querySelector('video');if(v){v.paused?v.play():v.pause();}})()",
                    null);
            return true;
        }
        String name = keyName(code);
        if (name != null) {
            return routeKey(event, name);
        }
        return super.dispatchKeyEvent(event);
    }

    /**
     * Saves a layout-only report (no text, titles, links or account data; see assets/diag.js)
     * to the app's private storage. Read it with:
     *   adb shell run-as com.siva.tvweb cat files/layout-report.txt
     */
    // ---- playback log: saved when the app leaves the screen (onPause) or on holding OK.
    //      (v1.10-v1.14 also saved every 15 s; the periodic task is no longer scheduled.)
    private static final long AUTO_LOG_MS = 15000;
    private final Runnable autoLog = new Runnable() {
        @Override
        public void run() {
            savePlaybackLog(null);
            ui.postDelayed(this, AUTO_LOG_MS);
        }
    };

    /** Writes files/playback-log.txt; then hands the on-screen summary to {@code done}. */
    private void savePlaybackLog(java.util.function.Consumer<String> done) {
        if (stack.isEmpty()) return;
        String call = statsJs + "\n;(window.__tvStats() || ('NO_VIDEO_IN_MAIN_PAGE iframes='"
                + " + document.querySelectorAll('iframe').length"
                + " + ' videos=' + document.querySelectorAll('video').length"
                + " + '\\n--- playback log ---\\n' + (window.__tvLogText ? window.__tvLogText() : '')))";
        top().evaluateJavascript(call, result -> {
            String text = decodeJsString(result);
            String full = "App " + BuildConfig.VERSION_NAME + "\n" + text
                    + "\n\n" + (prefetcher != null ? prefetcher.stats() : "read-ahead: off")
                    + "\n\n--- video file requests (paths only, no query strings) ---\n" + netLogText();
            boolean saved = writePrivateFile("playback-log.txt", full);
            if (done != null) {
                int cut = text.indexOf("\n--- playback log ---");
                done.accept((cut > 0 ? text.substring(0, cut).trim() : text)
                        + (saved ? "\n\n" + getString(R.string.playback_log_saved) : ""));
            }
        });
    }

    private void showVideoStatsOrReport() {
        savePlaybackLog(summary -> new android.app.AlertDialog.Builder(this)
                .setTitle(R.string.video_stats_title)
                .setMessage(summary)
                .setPositiveButton(android.R.string.ok, null)
                .show());
        saveLayoutReport();
    }

    private static String decodeJsString(String result) {
        if (result == null || "null".equals(result)) return "";
        try {
            return new org.json.JSONArray("[" + result + "]").getString(0);
        } catch (Exception e) {
            return result;
        }
    }

    private boolean writePrivateFile(String name, String text) {
        try (java.io.FileOutputStream out = openFileOutput(name, MODE_PRIVATE)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private void saveLayoutReport() {
        top().evaluateJavascript(diagJs, result -> {
            String text;
            try {
                text = new org.json.JSONArray("[" + result + "]").getString(0);
            } catch (Exception e) {
                text = String.valueOf(result);
            }
            try (java.io.FileOutputStream out = openFileOutput("layout-report.txt", MODE_PRIVATE)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
                Toast.makeText(this, R.string.report_saved, Toast.LENGTH_LONG).show();
            } catch (IOException e) {
                Toast.makeText(this, R.string.report_failed, Toast.LENGTH_LONG).show();
            }
        });
    }

    private static String keyName(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_UP: return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "right";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER: return "ok";
            default: return null;
        }
    }

    private String keyCall(String name) {
        return tvKeysJs + "\n;window.__tvKey('" + name + "')";
    }

    // ---- Arrow/OK keys: offered to the page helper (assets/tvkeys.js) first.
    //      Helper handles: player menu mode (Up during a movie), Skip Intro (Down).
    //      Anything it does not handle is delivered to the page unchanged.

    /** Per key: 0 = waiting for the helper, 1 = handled by helper (swallow), 2 = pass to page. */
    private final Map<Integer, Integer> keyMode = new HashMap<>();
    private final Map<Integer, KeyEvent> pendingUp = new HashMap<>();

    private long downDownAt = 0;
    private boolean downLongDone = false;
    private long okDownAt = 0;
    private boolean okLongDone = false;

    private boolean routeKey(KeyEvent event, String name) {
        final int code = event.getKeyCode();
        int action = event.getAction();
        if ("ok".equals(name) && action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
            okDownAt = event.getDownTime();
            okLongDone = false;
        }
        if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
            keyMode.put(code, 0);
            pendingUp.remove(code);
            final KeyEvent down = new KeyEvent(event);
            top().evaluateJavascript(keyCall(name), result -> {
                if ("true".equals(result)) {
                    keyMode.put(code, 1);
                    pendingUp.remove(code);
                } else {
                    keyMode.put(code, 2);
                    super.dispatchKeyEvent(down);
                    KeyEvent up = pendingUp.remove(code);
                    if (up != null) super.dispatchKeyEvent(up);
                    // The page may have moved its highlight or opened a tile's details:
                    // bring the selected tile / pop-up to the front.
                    top().evaluateJavascript(raiseJs + "\n;window.__tvRaiseNow&&window.__tvRaiseNow()", null);
                }
            });
            return true;
        }
        // Hold OK for about 2 seconds: during a movie show the video quality check,
        // otherwise save the layout-only diagnostic report.
        if ("ok".equals(name) && action == KeyEvent.ACTION_DOWN) {
            if (event.getRepeatCount() == 0) {
                okDownAt = event.getDownTime();
                okLongDone = false;
            } else if (!okLongDone && event.getEventTime() - okDownAt >= 1800) {
                okLongDone = true;                    // once per press, whatever the repeat rate
                showVideoStatsOrReport();
            }
        }
        // Hold Down for about 2 seconds: cycle picture zoom (Normal / x1.15 / x1.33).
        if ("down".equals(name) && action == KeyEvent.ACTION_DOWN) {
            if (event.getRepeatCount() == 0) {
                downDownAt = event.getDownTime();
                downLongDone = false;
            } else if (!downLongDone && event.getEventTime() - downDownAt >= 1800) {
                downLongDone = true;
                top().evaluateJavascript(statsJs + "\n;window.__tvZoom ? window.__tvZoom() : ''", result -> {
                    String label = decodeJsString(result);
                    if (!label.isEmpty()) {
                        Toast.makeText(this, getString(R.string.zoom_label, label), Toast.LENGTH_SHORT).show();
                    }
                });
            }
        }
        Integer mode = keyMode.get(code);
        if (mode == null) return super.dispatchKeyEvent(event);
        if (mode == 0) {                              // helper has not answered yet
            if (action == KeyEvent.ACTION_UP) pendingUp.put(code, new KeyEvent(event));
            return true;
        }
        if (mode == 1) return true;                   // handled: swallow repeats and key-up
        return super.dispatchKeyEvent(event);         // pass through (repeats, key-up)
    }

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (!stack.isEmpty()) stack.get(0).saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        ui.removeCallbacks(autoLog);
        savePlaybackLog(null);
        for (WebView w : stack) w.onPause();
        saveSession();
    }

    @Override
    protected void onStop() {
        super.onStop();
        saveSession();
        // App is no longer on screen (Home, another app, screensaver): close it instead of
        // leaving it running in the background. Sign-in and last page are already saved.
        if (!isChangingConfigurations() && !isFinishing()) {
            finishAndRemoveTask();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        ui.removeCallbacks(autoLog);   // v1.15: no periodic saving; saved on leave / hold OK
        for (WebView w : stack) w.onResume();
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        if (prefetcher != null) prefetcher.shutdown();
        saveSession();
        for (WebView w : stack) {
            root.removeView(w);
            w.destroy();
        }
        stack.clear();
        super.onDestroy();
    }
}
