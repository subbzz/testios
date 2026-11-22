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

    /**
     * Brings the focused/hovered tile (and the containers it sits in) in front of
     * neighbouring tiles and rows, so its expanding preview card is not drawn underneath them.
     * Generic: it does not depend on the site's class names. Installed once per document;
     * the listeners survive in-page (single-page-app) navigation.
     */
    private static final String RAISE_FOCUSED_JS =
            "(function(){"
            + "if(window.__tvRaise)return;window.__tvRaise=true;"
            + "var Z='2147483000',raised=[];"
            + "function put(e,k,v,r){r[k]=[e.style.getPropertyValue(k),e.style.getPropertyPriority(k)];"
            + "  e.style.setProperty(k,v,'important');}"
            + "function lower(){raised.forEach(function(r){['z-index','position'].forEach(function(k){"
            + "  if(!r[k])return;if(r[k][0])r.e.style.setProperty(k,r[k][0],r[k][1]);"
            + "  else r.e.style.removeProperty(k);});});raised=[];}"
            // already a containing block (transform etc.), so position:relative cannot shift layout
            + "function isCB(cs){return cs.transform!=='none'||cs.filter!=='none'||cs.perspective!=='none'"
            + "  ||/transform|filter|perspective/.test(cs.willChange)||/paint|layout|strict|content/.test(cs.contain);}"
            + "function raise(t){if(!t||t.nodeType!==1)return;lower();"
            + "  for(var e=t;e&&e!==document.body&&e!==document.documentElement;e=e.parentElement){"
            + "    var cs=getComputedStyle(e),r={e:e},p=e.parentElement,"
            + "      pd=p?getComputedStyle(p).display:'',flexItem=/flex|grid/.test(pd);"
            + "    if(cs.position!=='static'||flexItem){put(e,'z-index',Z,r);raised.push(r);}"
            + "    else if(isCB(cs)){put(e,'position','relative',r);put(e,'z-index',Z,r);raised.push(r);}}}"
            + "document.addEventListener('focusin',function(ev){raise(ev.target);},true);"
            + "document.addEventListener('pointerover',function(ev){raise(ev.target);},true);"
            + "})();";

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
            if (view == top()) showSpinner();
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (view == top()) hideSpinner();          // first content is on screen
            if (isAllowed(Uri.parse(url))) view.evaluateJavascript(RAISE_FOCUSED_JS, null);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view == top()) hideSpinner();
            if (isAllowed(Uri.parse(url))) view.evaluateJavascript(RAISE_FOCUSED_JS, null);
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

    private boolean routeKey(KeyEvent event, String name) {
        final int code = event.getKeyCode();
        int action = event.getAction();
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
                }
            });
            return true;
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
        for (WebView w : stack) w.onResume();
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        saveSession();
        for (WebView w : stack) {
            root.removeView(w);
            w.destroy();
        }
        stack.clear();
        super.onDestroy();
    }
}
