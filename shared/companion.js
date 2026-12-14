const NATIVE_HOST_ID = 'com.kodabra.reader.companion';

export function detectBrowserName() {
  const brands = (navigator.userAgentData?.brands || []).map((b) => String(b?.brand || '')).filter(Boolean);
  const ua = navigator.userAgent || '';
  const all = brands.join(' ') + ' ' + ua;
  if (/\bDia\b/i.test(all)) return 'Dia';
  if (/\bArc\b/i.test(all)) return 'Arc';
  if (/\bEdg\b|Microsoft Edge/i.test(all)) return 'Microsoft Edge';
  if (/\bBrave\b/i.test(all)) return 'Brave';
  if (/\bVivaldi\b/i.test(all)) return 'Vivaldi';
  if (/\bOPR\b|\bOpera\b/i.test(all)) return 'Opera';
  if (brands.some((b) => /Google Chrome/i.test(b))) return 'Google Chrome';
  if (/\bChromium\b/i.test(all)) return 'Chromium';
  if (/\bChrome\b/i.test(ua)) return 'Google Chrome';
  return 'Chromium';
}

export function sendCompanionMessage(payload, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The companion did not respond.')), timeout);
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_ID, payload, (response) => {
        clearTimeout(timer);
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(response || {});
      });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

export const COMPANION_STATUS = 'desktopCompanionStatus';
let companionProbe;

export async function probeCompanion() {
  if (!companionProbe) {
    companionProbe = (async () => {
      try {
        const status = await sendCompanionMessage({ cmd: 'status' });
        if (status.installed) {
          const cached = { ...status, checkedAt: Date.now() };
          void chrome.storage.session?.set({ [COMPANION_STATUS]: cached }).catch(() => {});
        }
        return status;
      } catch (error) {
        void chrome.storage.session?.remove(COMPANION_STATUS).catch(() => {});
        if (/forbidden/i.test(error.message)) {
          throw new Error('Companion access is blocked. Run the latest setup for this browser, then check again.');
        }
        if (/host not found|specified native messaging host/i.test(error.message)) return {};
        throw error;
      } finally {
        companionProbe = null;
      }
    })();
  }
  return companionProbe;
}

export function isWindows() {
  return /^win|\bwindows\b/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');
}

export async function downloadCompanion() {
  // Chromium removes loose .exe files when installing a packed extension.
  const filename = 'KodabraReader-Setup.zip';
  const url = chrome.runtime.getURL('windows-shell/dist/' + filename);
  const response = await fetch(url);
  if (!response.ok) throw new Error('Setup is missing. Update Kodabra Reader and try again.');
  const blob = await response.blob();
  if (await blob.slice(0, 4).text() !== 'PK\x03\x04') {
    throw new Error('The setup archive is damaged. Update Kodabra Reader and try again.');
  }
  // Use a normal browser download from the extension page. Some Chromium
  // variants reject explicit filenames passed to the downloads API.
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}
