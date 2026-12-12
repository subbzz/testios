package com.siva.tvweb;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Read-ahead for numbered media segments (".../seg-123.m4s?...").
 *
 * When the player requests segment N, segments N+1..N+AHEAD of the same track are downloaded
 * in parallel into a disk cache; when the player later asks for one of them it is served
 * immediately. This adds extra buffer beyond the player's own and uses several connections,
 * which helps over long-distance routes. Plain Java (no Android types) so it can be tested
 * on a desktop JVM.
 *
 * Safety: never changes what is requested (same URL, query and headers as the player's own
 * request, plus the page's cookies), only fetches hosts the caller allows, never serves a
 * non-200 response, and switches itself off for a track if prefetches are refused.
 */
public class SegmentPrefetcher {

    public interface Log { void log(String line); }

    /** What to hand back to the WebView for a cache hit. */
    public static final class Hit {
        public final String mimeType;
        public final Map<String, String> headers;
        public final InputStream body;
        Hit(String mimeType, Map<String, String> headers, InputStream body) {
            this.mimeType = mimeType; this.headers = headers; this.body = body;
        }
    }

    private static final Pattern SEG = Pattern.compile("^(.*/seg-)(\\d+)(\\.m4s)(\\?.*)?$");

    private final int ahead;
    private final long maxCacheBytes;
    private final long waitForInFlightMs;
    private final File dir;
    private final Log log;
    private final ExecutorService pool;

    private static final class Entry {
        volatile Future<?> job;
        volatile File file;           // set when complete and status 200
        volatile int status;          // HTTP status (0 = not done)
        volatile String mime;
        volatile Map<String, String> headers;
        volatile long size;
    }

    /** key: track template (URL with segment number removed) + "#" + number */
    private final ConcurrentHashMap<String, Entry> cache = new ConcurrentHashMap<>();
    /** tracks where prefetching was refused by the server (e.g. per-segment tokens) */
    private final ConcurrentHashMap<String, Integer> refused = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Integer> lastRequested = new ConcurrentHashMap<>();
    /** tracks where at least one pre-download succeeded; until then only 1 segment is tried */
    private final java.util.Set<String> confirmed = ConcurrentHashMap.newKeySet();

    private final AtomicInteger hits = new AtomicInteger(), misses = new AtomicInteger(),
            fetched = new AtomicInteger(), failed = new AtomicInteger();
    private final AtomicLong cachedBytes = new AtomicLong();

    public SegmentPrefetcher(File dir, int ahead, int threads, long maxCacheBytes,
                             long waitForInFlightMs, Log log) {
        this.dir = dir;
        this.ahead = ahead;
        this.maxCacheBytes = maxCacheBytes;
        this.waitForInFlightMs = waitForInFlightMs;
        this.log = log;
        this.pool = Executors.newFixedThreadPool(threads);
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }

    public String stats() {
        return String.format(Locale.US,
                "read-ahead: served-from-store=%d, fetched-normally=%d, pre-downloaded=%d, failed=%d, store=%.1fMB",
                hits.get(), misses.get(), fetched.get(), failed.get(), cachedBytes.get() / 1048576.0);
    }

    /**
     * Called for every request. Returns a Hit to serve from the store, or null to let the
     * WebView fetch it normally. Either way it schedules read-ahead for the following segments.
     *
     * @param url            full request URL
     * @param requestHeaders the player's request headers (copied onto read-ahead requests)
     * @param cookies        cookies for this URL from the WebView's cookie store, or null
     */
    public Hit onRequest(String url, Map<String, String> requestHeaders, String cookies) {
        Matcher m = SEG.matcher(url);
        if (!m.matches()) return null;
        if (hasRange(requestHeaders)) return null;          // partial requests: leave alone
        String query = m.group(4) == null ? "" : m.group(4);
        // track = path without segment number AND without query, so a per-segment token in the
        // query does not make every segment look like a new track
        String track = m.group(1) + "{n}" + m.group(3);
        String template = track + query;
        int n;
        try { n = Integer.parseInt(m.group(2)); } catch (NumberFormatException e) { return null; }

        Integer prev = lastRequested.put(track, n);
        if (prev != null && (n < prev - 1 || n > prev + ahead + 1)) {
            dropTrack(track);                               // the viewer skipped: start afresh
            log.log("read-ahead: jump " + prev + " -> " + n + ", restarting");
        }
        evictBefore(track, n - 1);

        Hit hit = null;
        Integer refusals = refused.get(track);
        if (refusals == null || refusals < 3) {
            hit = take(track, n);
            int depth = confirmed.contains(track) ? ahead : 1;   // probe gently first
            for (int k = 1; k <= depth; k++) schedule(track, template, n + k, requestHeaders, cookies);
        }
        if (hit != null) hits.incrementAndGet(); else misses.incrementAndGet();
        return hit;
    }

    private static boolean hasRange(Map<String, String> h) {
        if (h == null) return false;
        for (String k : h.keySet()) if ("range".equalsIgnoreCase(k)) return true;
        return false;
    }

    private Hit take(String template, int n) {
        String key = template + "#" + n;
        Entry e = cache.get(key);
        if (e == null) return null;
        if (e.file == null && e.job != null && e.status == 0) {
            try { e.job.get(waitForInFlightMs, TimeUnit.MILLISECONDS); }
            catch (Exception ignored) { /* timeout or failure: fall back to normal fetch */ }
        }
        cache.remove(key);
        if (e.file == null || e.status != 200) return null;
        final File f = e.file;
        cachedBytes.addAndGet(-e.size);
        try {
            InputStream in = new FilterInputStream(new FileInputStream(f)) {
                @Override public void close() throws IOException {
                    super.close();
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            };
            return new Hit(e.mime, e.headers, in);
        } catch (IOException ex) {
            return null;
        }
    }

    private void schedule(final String track, final String template, final int n,
                          final Map<String, String> reqHeaders, final String cookies) {
        Integer refusals = refused.get(track);
        if (refusals != null && refusals >= 3) return;      // server refuses: stay switched off
        final String key = track + "#" + n;
        if (cache.containsKey(key)) return;
        if (cachedBytes.get() > maxCacheBytes) return;            // store full: try again later
        final Entry e = new Entry();
        if (cache.putIfAbsent(key, e) != null) return;
        final String url = template.replace("{n}", Integer.toString(n));
        e.job = pool.submit(() -> download(track, n, url, reqHeaders, cookies, e));
    }

    private void download(String track, int n, String url, Map<String, String> reqHeaders,
                          String cookies, Entry e) {
        HttpURLConnection c = null;
        File out = new File(dir, Integer.toHexString(track.hashCode()) + "-" + n + ".seg");
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(10000);
            c.setReadTimeout(20000);
            c.setInstanceFollowRedirects(true);
            if (reqHeaders != null) {
                for (Map.Entry<String, String> h : reqHeaders.entrySet()) {
                    String k = h.getKey();
                    if (k == null || "range".equalsIgnoreCase(k) || "cookie".equalsIgnoreCase(k)) continue;
                    c.setRequestProperty(k, h.getValue());
                }
            }
            if (cookies != null && !cookies.isEmpty()) c.setRequestProperty("Cookie", cookies);
            int code = c.getResponseCode();
            e.status = code;
            if (code != 200) {
                failed.incrementAndGet();
                if (code == 401 || code == 403) {
                    int r = refused.merge(track, 1, Integer::sum);
                    if (r == 3) log.log("read-ahead: server refused pre-downloads (HTTP " + code
                            + "); switched off for this track");
                } else if (code != 404) {
                    log.log("read-ahead: seg-" + n + " HTTP " + code);
                }
                return;
            }
            Map<String, String> headers = new HashMap<>();
            for (Map.Entry<String, java.util.List<String>> h : c.getHeaderFields().entrySet()) {
                if (h.getKey() == null || h.getValue() == null || h.getValue().isEmpty()) continue;
                String k = h.getKey().toLowerCase(Locale.US);
                if (k.equals("content-length") || k.equals("transfer-encoding")
                        || k.equals("content-encoding") || k.equals("connection")) continue;
                headers.put(h.getKey(), h.getValue().get(0));
            }
            long size = 0;
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[65536];
                int r;
                while ((r = in.read(buf)) > 0) { os.write(buf, 0, r); size += r; }
            }
            String ct = c.getContentType();
            e.mime = ct == null ? "video/mp4" : ct.split(";")[0].trim();
            e.headers = headers;
            e.size = size;
            cachedBytes.addAndGet(size);
            e.file = out;
            fetched.incrementAndGet();
            if (confirmed.add(track)) log.log("read-ahead: server accepts pre-downloads, reading " + ahead + " segments ahead");
            if (!cache.containsKey(track + "#" + n)) {      // evicted while downloading
                cachedBytes.addAndGet(-size);
                e.file = null;
                //noinspection ResultOfMethodCallIgnored
                out.delete();
            }
        } catch (IOException ex) {
            failed.incrementAndGet();
            e.status = -1;
            //noinspection ResultOfMethodCallIgnored
            out.delete();
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private void evictBefore(String template, int keepFrom) {
        String prefix = template + "#";
        for (Iterator<Map.Entry<String, Entry>> it = cache.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<String, Entry> me = it.next();
            if (!me.getKey().startsWith(prefix)) continue;
            int n;
            try { n = Integer.parseInt(me.getKey().substring(prefix.length())); }
            catch (NumberFormatException ex) { continue; }
            if (n < keepFrom) { discard(me.getValue()); it.remove(); }
        }
    }

    private void dropTrack(String template) {
        String prefix = template + "#";
        for (Iterator<Map.Entry<String, Entry>> it = cache.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<String, Entry> me = it.next();
            if (me.getKey().startsWith(prefix)) { discard(me.getValue()); it.remove(); }
        }
    }

    private void discard(Entry e) {
        if (e.job != null && e.file == null) e.job.cancel(true);
        if (e.file != null) {
            cachedBytes.addAndGet(-e.size);
            //noinspection ResultOfMethodCallIgnored
            e.file.delete();
        }
    }

    public void shutdown() {
        pool.shutdownNow();
        for (Entry e : cache.values()) discard(e);
        cache.clear();
    }
}
