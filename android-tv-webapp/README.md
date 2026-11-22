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

## Remote controls

- **Back**: leaves full-screen video, goes back a page, or exits the app.
- **Play/Pause**: toggles the page's video.
- **D-pad / OK**: moves focus and clicks.
