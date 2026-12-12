# Region Switch (Chrome extension)

A switch for Chrome on your PC. When it's **ON**, only the sites you list (by default `hotstar.com` and `jiohotstar.com`, including sub-domains such as their video servers) go through **your own proxy server in another country**. Every other site keeps using your normal connection.

## Important

- **You need a proxy server in India.** This extension is the switch; it doesn't provide a server. Use a VPN or proxy service you trust that offers India **HTTPS or HTTP proxy** access, or your own server there. Avoid free proxies, because they can read or alter your traffic.
- **SOCKS5 proxies can't use a password in Chrome.** That's a Chrome limitation. With a password-protected proxy, use HTTPS (preferred) or HTTP.
- **It fails safe.** If the proxy can't be reached, the listed sites **fail to load** instead of quietly using your Australian connection, and the badge shows **ERR**.
- **Privacy.** Settings, including the proxy password, are stored only in this Chrome profile on this PC. The extension sends nothing anywhere, except when you press **Check location**, which asks `ipinfo.io` (routed through the proxy) which country you appear to be in.
- **Terms of use.** Streaming services generally restrict content to your account's region, and using a VPN may be against their terms.
- **PC only.** This affects Chrome on this PC, not the Chromecast. For the Chromecast, route its traffic at your firewall instead.

## Install

1. Unzip `region-switch.zip` into a folder you'll keep (e.g. `Documents/region-switch`).
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder.
5. Pin it: click the puzzle-piece icon, then the pin next to **Region Switch**.

## Use

1. Click the **Region Switch** icon and open **Proxy settings**.
2. Enter the type, server, port and (if needed) username and password from your India proxy provider. Press **Save**.
3. Flip the switch **ON**. The badge shows **IN**.
4. Reload the JioHotstar tab.
5. Optionally press **Check location** to confirm you appear in India.
6. Flip it **OFF** to go back to your normal connection, then reload the tab.

## Files

- `manifest.json`: extension definition (Manifest V3)
- `background.js`: sets Chrome's proxy rules (only listed sites), supplies the proxy password, and shows the badge
- `popup.html` / `popup.js`: the on/off switch and settings
- `icons/`: generic globe icon
