// Region Switch — background service worker.
// When ON, a PAC script sends ONLY the listed domains (and the optional IP-check host)
// through the configured proxy; every other site connects directly.
// If the proxy is unreachable, listed domains fail instead of silently going direct,
// so you never think you are "in India" when you are not.

const DEFAULTS = {
  enabled: false,
  scheme: 'HTTPS',              // HTTPS | HTTP | SOCKS5
  host: '',
  port: 0,
  username: '',
  password: '',
  domains: ['hotstar.com', 'jiohotstar.com'],
  label: 'IN'
};
const IP_CHECK_HOST = 'ipinfo.io';  // used only when you press "Check location"

async function getState() {
  const s = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...s };
}

function cleanDomain(d) {
  return String(d || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '').replace(/^\./, '');
}

function buildPac(s) {
  const proxyType = s.scheme === 'SOCKS5' ? 'SOCKS5' : (s.scheme === 'HTTPS' ? 'HTTPS' : 'PROXY');
  const target = `${proxyType} ${s.host}:${Number(s.port)}`;
  const domains = s.domains.map(cleanDomain).filter(Boolean).concat([IP_CHECK_HOST]);
  return `
    var DOMAINS = ${JSON.stringify(domains)};
    function FindProxyForURL(url, host) {
      host = host.toLowerCase();
      for (var i = 0; i < DOMAINS.length; i++) {
        var d = DOMAINS[i];
        if (host === d || dnsDomainIs(host, '.' + d)) return ${JSON.stringify(target)};
      }
      return 'DIRECT';
    }`;
}

function valid(s) {
  return s.host && /^[a-z0-9.\-]+$/i.test(s.host) && Number(s.port) > 0 && Number(s.port) < 65536;
}

async function apply() {
  const s = await getState();
  if (s.enabled && valid(s)) {
    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: buildPac(s), mandatory: true } },
      scope: 'regular'
    });
    await chrome.action.setBadgeText({ text: s.label || 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#1a7f37' });
    await chrome.action.setTitle({ title: `Region Switch: ON (${s.label}) via ${s.host}:${s.port}` });
  } else {
    await chrome.proxy.settings.clear({ scope: 'regular' });
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: 'Region Switch: OFF (direct)' });
    if (s.enabled && !valid(s)) await chrome.storage.local.set({ enabled: false });
  }
}

// Proxy sign-in (HTTPS/HTTP proxies). Chrome does not support passwords for SOCKS5 proxies.
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy) { callback({}); return; }
    getState().then(s => {
      if (s.enabled && s.username && details.challenger &&
          details.challenger.host === s.host && Number(details.challenger.port) === Number(s.port)) {
        callback({ authCredentials: { username: s.username, password: s.password } });
      } else {
        callback({});
      }
    });
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);

chrome.proxy.onProxyError.addListener(async () => {
  const s = await getState();
  if (s.enabled) {
    await chrome.action.setBadgeText({ text: 'ERR' });
    await chrome.action.setBadgeBackgroundColor({ color: '#cf222e' });
    await chrome.action.setTitle({ title: 'Region Switch: proxy error — check the proxy settings' });
  }
});

chrome.runtime.onInstalled.addListener(apply);
chrome.runtime.onStartup.addListener(apply);
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local') apply(); });
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === 'apply') { apply().then(() => reply({ ok: true })); return true; }
  return false;
});
