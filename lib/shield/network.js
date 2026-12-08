// Block known ad and tracker hosts in this reader tab. The rules never apply
// to other tabs. Brave's adblock engine hides the ad markup those hosts draw.

import { TRACKERS } from './domains.js';

const BASE = 3000;
const BATCH = 40;
const TYPES = ['script', 'image', 'xmlhttprequest', 'sub_frame', 'media', 'font', 'object', 'ping', 'websocket', 'stylesheet', 'other'];

let installed = false;

function unique(list) {
  return [...new Set(list.map((host) => host.replace(/^\.+/, '').toLowerCase()).filter(Boolean))];
}

export async function enablePageShield() {
  if (installed || !chrome.declarativeNetRequest?.updateSessionRules) return;
  const tab = await chrome.tabs.getCurrent();
  const tabId = tab?.id;
  if (!tabId) return;
  const hosts = unique(TRACKERS);
  const ids = [];
  const rules = [];
  for (let i = 0; i < hosts.length; i += BATCH) {
    const id = BASE + rules.length;
    ids.push(id);
    rules.push({
      id,
      priority: 2,
      action: { type: 'block' },
      condition: {
        tabIds: [tabId],
        requestDomains: hosts.slice(i, i + BATCH),
        resourceTypes: TYPES,
      },
    });
  }
  const spare = Array.from({ length: 80 }, (_, n) => BASE + n);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: spare,
    addRules: rules,
  });
  installed = true;
}
