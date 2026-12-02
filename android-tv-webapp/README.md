# TV Web Viewer (Android TV WebView app)

A full-screen Android TV app that opens `https://www.hotstar.com/in` in a WebView. It is meant to be sideloaded for personal use on a **Chromecast with Google TV** or a **Google TV Streamer**.

## Which devices it runs on

| Device | Runs this APK? |
|---|---|
| Chromecast with Google TV (HD / 4K), Google TV Streamer | Yes. They run Android TV OS and can sideload APKs |
| Classic Chromecast dongles (1st–3rd gen, Ultra) | **No.** They are cast receivers and can't install Android apps |

## Limitations to know first

1. **There is an official app.** JioHotstar has an official Google TV / Android TV app on the Play Store, and its phone app supports casting. That is the supported way to watch, and it usually plays at higher quality than a website.
2. **Playback in a WebView is not guaranteed.** The site may detect the WebView, block it, or limit DRM-protected video (Widevine). A WebView usually gets only Widevine L3, so even when video plays, the resolution may be capped.
3. **The remote works poorly.** The website is built for a mouse and touch, not a TV remote. Arrow keys move focus to some degree, but some controls may be hard to reach. A Bluetooth keyboard or mouse, or a phone remote app, helps.
4. **Terms of service.** Check that using the site this way is allowed by the JioHotstar terms of service.
5. This app does **not** use the Hotstar or JioHotstar name or logo, to avoid trademark problems. The banner is a generic gold star inside a circle.

## Security design

- HTTPS only: no plain HTTP, and only the system's trusted certificates (user-installed CAs are ignored).
- Page navigation is allowed only to `*.hotstar.com` and `*.jiohotstar.com`. All other sites are blocked. Edit `ALLOWED_HOST_SUFFIXES` in `MainActivity.java` if sign-in needs another domain.
- The DRM (Widevine) permission is granted only to those domains. Camera, microphone and all other permissions are denied.
- No file or content access, no pop-up windows, Safe Browsing on, `allowBackup=false`.
- The app collects no analytics or telemetry. Cookies stay in the app's private storage.

## Build

You need Android Studio (or the Android SDK with platform 35 and JDK 17+).

```bash
./gradlew assembleDebug
```

The APK is created at `app/build/outputs/apk/debug/app-debug.apk`.

## Install on Chromecast with Google TV

1. On the TV, go to **Settings → System → About** and press **Android TV OS build** 7 times to turn on Developer options.
2. Go to **Settings → System → Developer options** and turn on **USB debugging** / **Network debugging**. Note the TV's IP address under **Settings → Network & Internet**.
3. From a computer on the same Wi-Fi network, run these:

```bash
adb connect <TV_IP>:5555
```

```bash
adb install app/build/outputs/apk/debug/app-debug.apk
```

4. Accept the debugging prompt on the TV. "TV Web Viewer" then appears under **Apps**.

## Remote controls (v1.1)

- **Back**: one press goes back exactly one step. It leaves full-screen video first, then goes back a page, then closes a pop-up page. On the first page, press Back twice within 2 seconds to exit.
- **Up (during a movie)**: opens player menu mode. A white highlight goes on the top menu (Audio & Subtitles and so on). Arrows move it, **OK** selects, and **Back** (or Down from the bottom item) returns to the movie. It leaves the menu automatically after 12 s without a key press.
- **OK / centre (during a movie)**: play / pause. In player menu mode, it selects the highlighted item instead.
- **Down**: presses "Skip Intro / Recap / Credits" when that button is on screen. Otherwise it behaves normally.
- **Hold Down (about 2 s, during a movie)**: picture zoom: Normal / ×1.15 / ×1.33.
- **Play/Pause**: toggles the page's video.
- **Home**: closes the app completely. The next launch reopens the last page, still signed in.
- **D-pad / OK**: moves focus and clicks.

## Version history

- **1.18 (versionCode 19)**: during a movie, Down is never passed to JioHotstar's player (which used it as volume down). Down only presses Skip Intro, and holding it changes the zoom.
- **1.17 (versionCode 18)**: picture zoom. During a movie, hold Down for about 2 s to cycle Normal → Zoom 1 (×1.15) → Zoom 2 (×1.33) to remove black bars that are part of wide films. The choice is remembered.
- **1.16 (versionCode 17)**: read-ahead. When the player requests video piece N, the app pre-downloads the next 24 pieces (~1.5 minutes) in parallel into temporary storage (max 200 MB) and hands them over instantly when asked. This absorbs slow patches on the international route without lowering quality (1080p at 4.1 Mbps only). If the server refuses pre-downloads, it stops after 3 attempts and playback carries on as normal.
- **1.15 (versionCode 16)**: levels taller than the screen (e.g. 4K on a 1080p projector) are never chosen, and the log says whether any were offered. The "time to reach 1080p" line is fixed. The log is saved only when leaving the app or holding OK (no more 15-second saves).
- **1.14 (versionCode 15)**: 1080p only, at the highest bitrate. The player is offered just the highest-bitrate level at the top resolution (1080p at 4.1 Mbps on JioHotstar), to test whether the Chromecast plays it cleanly. Dropped frames are shown in the log.
- **1.13 (versionCode 14)**: 1080p only. In each video set, the player is offered just one level: the lowest-bitrate level at the top resolution (1080p at 2.2 Mbps on JioHotstar), so it can't fall back to a blurry picture. Titles without 1080p keep their own top resolution. Audio and subtitles are untouched.
- **1.12 (versionCode 13)**: the quality ladder (resolution and bitrate of every level) is read from the video manifest and logged. Where there are two or more levels at the top resolution, only the highest-bitrate one is hidden, because it caused dropped frames and a fall back to 480p. Full 1080p remains, and the speed hint is kept.
- **1.11 (versionCode 12)**: start-up quality experiment. The page is told the connection is fast (50 Mbps, 4G-class), so players that use this hint can start at a higher quality. The log records the original value and the time to reach 1080p.
- **1.10 (versionCode 11)**: the playback log is saved automatically every 15 s while the app is open, and again when you leave it, so no button press is needed. Holding OK is also detected by time held rather than key-repeat count.
- **1.9 (versionCode 10)**: video quality check and playback log. During a movie, hold OK for about 2 s to see the decoded resolution, page scale and available Widevine levels. A full log is saved to `files/playback-log.txt`: resolution changes, the DRM level the site requested and was granted, and the paths of video file requests (no query strings or tokens). Read it with `adb shell run-as com.siva.tvweb cat files/playback-log.txt`.
- **1.8 (versionCode 9)**: stronger fix for tile info pop-ups hidden behind neighbouring tiles. It no longer needs real focus or hover, rechecks after every arrow key and OK, and brings any covered card with a Play button to the front. Holding OK for about 2 s saves a layout-only diagnostic report.
- **1.7 (versionCode 8)**: when OK opens a panel (such as audio/subtitle languages), the highlight moves into it, starting on the current selection. Arrows stay inside the panel, and Up/Down stay in the same column. Back closes the panel and returns to the top menu. List items that are plain text are now recognised.
- **1.6 (versionCode 7)**: during a movie (outside menu mode), OK / centre always plays or pauses, instead of pressing whichever player button had focus (such as mute).
- **1.5 (versionCode 6)**: player menu mode. During a movie, Up shows the controls and highlights the top menu (no volume change). The arrows move the highlight, OK selects and Back leaves the menu. Works inside panels such as Audio & Subtitles.
- **1.4 (versionCode 5)**: a loading spinner shows while a page loads. The app closes itself when it leaves the screen (Home button, switching apps, screensaver) instead of running in the background. Sign-in and the last page are kept.
- **1.3 (versionCode 4)**: the remote's Down arrow presses an on-screen "Skip Intro / Recap / Credits" button when one is showing. Otherwise Down works as normal.
- **1.2 (versionCode 3)**: the focused or hovered movie tile, and the containers it sits in, are brought to the front, so its preview card is no longer hidden behind neighbouring tiles or rows.
- **1.1 (versionCode 2)**: pop-ups open as a new page stacked on top instead of being blocked. Back is handled once per press. The last page reopens on the next launch. Cookies are saved to disk more often. If the web page process crashes, the app reloads instead of crashing. The blocked-site message now shows the blocked host.
- **1.0 (versionCode 1)**: first release.

## Layout diagnostic report

If a tile's info pop-up is still hidden, open it so it shows wrongly, then **hold OK for about 2 seconds** until "Layout report saved" appears. Read the report with:

```bash
adb shell run-as com.siva.tvweb cat files/layout-report.txt
```

The report holds only layout data: element types, class names, sizes and layering CSS. It contains no text, titles, links, images, cookies or account data. It stays in the app's private storage and is never sent anywhere.

## Upgrading in place (keeps your sign-in)

Android keeps an app's data, including WebView cookies and storage, during an upgrade only when the new APK has the **same package name** (`com.siva.tvweb`), is signed with the **same key**, and has a **higher versionCode**. Use `adb install -r` and **don't uninstall first**, because uninstalling deletes the sign-in data.

Keep a copy of the signing key that built the installed APK. Without it, no future version can upgrade in place.
