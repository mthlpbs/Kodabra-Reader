import { getSettings, setSettings } from '../shared/settings.js';
import { isWindows, downloadCompanion, probeCompanion } from '../shared/companion.js';

const $ = id => document.getElementById(id);
const dark = matchMedia('(prefers-color-scheme: dark)');
const windows = isWindows();
let selected;
let saving = Promise.resolve();
const reader = chrome.runtime.getURL('viewer/viewer.html');
const themes = [
  ['adaptive', 'System', 'linear-gradient(105deg,#fafbfe 50%,#343743 50%)', '#8594ad'],
  ['light', 'Light', '#fff', '#212633'],
  ['sepia', 'Sepia', '#efd6b5', '#573921'],
  ['parchment', 'Parchment', '#f9f2e4', '#534533'],
  ['dark', 'Dark', '#363843', '#fff'],
  ['black', 'Black', '#101114', '#fff'],
];

function save(patch) {
  saving = saving.then(() => setSettings(patch)).catch(() => {
    $('error').textContent = 'Could not save that preference. Try changing it again.';
  });
}

function preview() {
  document.documentElement.dataset.palette = selected === 'adaptive' ? (dark.matches ? 'dark' : 'light') : selected;
  for (const button of $('themes').children) button.setAttribute('aria-pressed', String(button.value === selected));
}

function refreshAccess() {
  $('access').hidden = !$('autoOpenPdf').checked;
  if ($('access').hidden) return;
  chrome.extension.isAllowedFileSchemeAccess(allowed => {
    $('details').hidden = allowed;
    $('accessText').textContent = allowed ? 'File access is enabled in this browser.' :
      'Turn on “Allow access to file URLs” in extension details. Setup will resume here automatically.';
  });
}

let checking = false;
let connected = false;
let retryUntil = 0;
let retryTimer;
function scheduleCheck() {
  clearTimeout(retryTimer);
  if (!connected && !document.hidden && !$('desktop').hidden && Date.now() < retryUntil) {
    retryTimer = setTimeout(refreshDesktop, 3000);
  }
}

async function refreshDesktop() {
  if ($('desktop').hidden) return;
  refreshAccess();
  if (!windows || checking) return;
  checking = true;
  $('refresh').disabled = true;
  try {
    const status = await probeCompanion();
    // The host reports the Explorer launch target. Chromium's brand can differ
    // from that target even when the current browser is connected.
    connected = !!status.installed;
    $('actions').hidden = connected;
    if (connected) {
      retryUntil = 0;
      $('status').textContent = status.browser
        ? 'Connected. File Explorer opens documents in ' + status.browser + '.'
        : 'Desktop Companion is connected.';
    } else {
      $('status').textContent = retryUntil
        ? 'Waiting for setup. Extract KodabraReader-Setup.zip and run KodabraReader-Setup.exe.'
        : 'Run the installer and select this browser.';
    }
  } catch (error) {
    connected = false;
    $('status').textContent = error.message || 'Could not check the connection. Try again after setup.';
    $('actions').hidden = false;
  } finally {
    checking = false;
    $('refresh').disabled = false;
    scheduleCheck();
  }
}

function showDesktop(active) {
  history.replaceState(null, '', active ? '#desktop' : location.pathname);
  $('desktop').hidden = !active;
  $('preferences').hidden = active;
  $('back').hidden = !active;
  $('skip').hidden = active;
  $('step').textContent = active ? '2 of 2' : '1 of 2';
  $('next').firstChild.data = active ? 'Open library ' : 'Continue ';
  $(active ? 'desktop' : 'preferences').querySelector('h1').focus();
  void refreshDesktop();
}

async function finish() {
  await saving;
  location.replace(reader);
}
$('next').onclick = () => $('desktop').hidden ? showDesktop(true) : finish();
$('skip').onclick = finish;
$('back').onclick = () => showDesktop(false);
$('refresh').onclick = refreshDesktop;
$('details').onclick = async () => {
  $('details').disabled = true;
  try {
    await saving;
    if (await chrome.extension.isAllowedFileSchemeAccess()) return refreshAccess();
    const setup = await chrome.tabs.getCurrent();
    const details = await chrome.tabs.create({
      url: 'chrome://extensions/?id=' + chrome.runtime.id,
      openerTabId: setup.id, windowId: setup.windowId,
    });
    await chrome.storage.local.set({ pendingFileAccess: {
      setupId: setup.id, detailsId: details.id, expires: Date.now() + 300000,
    } });
  } catch {
    $('accessText').textContent = 'Open your browser’s extensions, choose Kodabra Reader, then enable “Allow access to file URLs”.';
  } finally {
    $('details').disabled = false;
  }
};
if (windows) {
  $('install').onclick = async () => {
    $('install').disabled = true;
    try {
      await downloadCompanion();
      if (!connected) {
        retryUntil = Date.now() + 120000;
        $('status').textContent = 'Extract KodabraReader-Setup.zip and run KodabraReader-Setup.exe. We’ll check automatically.';
        scheduleCheck();
      }
    } catch {
      $('status').textContent = 'The download could not start. Please try again.';
    } finally {
      $('install').disabled = false;
    }
  };
} else {
  $('companionText').textContent = 'Desktop Companion is currently available only on Windows. You can use the browser reader and library on this device.';
}
window.addEventListener('focus', refreshDesktop);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(retryTimer);
  else void refreshDesktop();
});
dark.addEventListener('change', preview);

const settings = await getSettings();
selected = settings.pageTheme;
for (const [id, name, swatch, color] of themes) {
  const button = document.createElement('button');
  button.value = id;
  const sample = document.createElement('b');
  sample.setAttribute('aria-hidden', 'true');
  sample.textContent = 'Aa';
  button.style.setProperty('--swatch', swatch);
  button.style.setProperty('--type', color);
  button.append(sample, name);
  button.onclick = () => {
    selected = id;
    preview();
    save({ pageTheme: id, syncThemeWithPage: true });
  };
  $('themes').append(button);
}
preview();
for (const key of ['autoOpenOnline', 'autoOpenPdf', 'readingBreaks']) {
  $(key).checked = Boolean(settings[key]);
  $(key).onchange = () => save({ [key]: $(key).checked });
}
$('next').disabled = false;
if (location.hash === '#desktop') showDesktop(true);
