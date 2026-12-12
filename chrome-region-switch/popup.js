const $ = id => document.getElementById(id);
const DEFAULTS = { enabled:false, scheme:'HTTPS', host:'', port:0, username:'', password:'',
                   domains:['hotstar.com','jiohotstar.com'], label:'IN' };

function say(text, cls) { const m = $('msg'); m.textContent = text || ''; m.className = cls || ''; }

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  $('enabled').checked = !!s.enabled;
  $('scheme').value = s.scheme; $('host').value = s.host; $('port').value = s.port || '';
  $('username').value = s.username; $('password').value = s.password;
  $('domains').value = s.domains.join('\n'); $('label').value = s.label;
  showStatus(s);
  if (!s.host) $('settings').open = true;
}

function showStatus(s) {
  const st = $('status');
  if (s.enabled) { st.textContent = `ON — ${s.label || 'proxy'} via ${s.host}:${s.port}`; st.className = 'status on'; }
  else { st.textContent = 'OFF — direct'; st.className = 'status off'; }
}

$('save').addEventListener('click', async () => {
  const port = parseInt($('port').value, 10);
  const host = $('host').value.trim();
  if (!host || !/^[a-z0-9.\-]+$/i.test(host)) return say('Enter the proxy server name or IP.', 'err');
  if (!(port > 0 && port < 65536)) return say('Enter a port between 1 and 65535.', 'err');
  const domains = $('domains').value.split(/\s+/).map(d => d.trim()).filter(Boolean);
  if (!domains.length) return say('List at least one site to route.', 'err');
  await chrome.storage.local.set({
    scheme: $('scheme').value, host, port, username: $('username').value,
    password: $('password').value, domains, label: ($('label').value || 'IN').slice(0, 4)
  });
  await chrome.runtime.sendMessage({ type: 'apply' });
  say('Saved.', 'on');
  load();
});

$('enabled').addEventListener('change', async e => {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  if (e.target.checked && !s.host) {
    e.target.checked = false; $('settings').open = true;
    return say('Add your proxy settings first, then switch on.', 'err');
  }
  await chrome.storage.local.set({ enabled: e.target.checked });
  await chrome.runtime.sendMessage({ type: 'apply' });
  say(e.target.checked ? 'Switched ON. Reload the JioHotstar tab.' : 'Switched OFF. Reload the JioHotstar tab.', '');
  load();
});

// Asks ipinfo.io (routed the same way as your listed sites while ON) which country you appear from.
$('check').addEventListener('click', async () => {
  $('where').textContent = 'Checking…';
  try {
    const r = await fetch('https://ipinfo.io/json', { cache: 'no-store' });
    const j = await r.json();
    $('where').textContent = `Seen from: ${j.country || '?'}${j.city ? ' (' + j.city + ')' : ''}`;
  } catch (err) {
    $('where').textContent = 'Could not reach the proxy / check service.';
  }
});

load();
