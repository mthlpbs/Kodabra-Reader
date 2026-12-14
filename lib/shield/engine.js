// Brave adblock-rust, running in the service worker. Filter lists are the same
// ones Brave ships: EasyList, EasyPrivacy, and Brave's unbreak exceptions.

const LISTS = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  'https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-unbreak.txt',
  'https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-specific.txt',
];
const MAX_AGE = 5 * 24 * 60 * 60 * 1000;
let enginePromise = null;

async function cachedText(url) {
  const cache = await caches.open('kodabra-shield');
  const hit = await cache.match(url);
  const fresh = hit && Date.now() - Date.parse(hit.headers.get('x-kodabra-fetched') || 0) < MAX_AGE;
  if (fresh) return hit.text();
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const body = await res.text();
    const headers = new Headers({ 'content-type': 'text/plain', 'x-kodabra-fetched': String(Date.now()) });
    await cache.put(url, new Response(body, { headers }));
    return body;
  } catch (err) {
    if (hit) return hit.text();
    throw err;
  }
}

async function build() {
  const { default: init, Shield } = await import('./pkg/kodabra_shield.js');
  await init();
  const parts = [];
  for (const url of LISTS) {
    try { parts.push(await cachedText(url)); }
    catch (err) { console.warn('shield list failed', url, err); }
  }
  if (!parts.length) throw new Error('No filter lists available');
  return Shield.parse(parts.join('\n'));
}

function engine() {
  if (!enginePromise) {
    enginePromise = build().catch((err) => {
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}

export function warmShield() {
  engine().catch((err) => console.warn('shield', err));
}

export async function cosmeticCss(url) {
  const shield = await engine();
  return shield.cosmetic_css(url) || '';
}

export async function genericCss(url, classes, ids) {
  const shield = await engine();
  return shield.hidden_css(url, classes || '', ids || '') || '';
}

export async function filterUrls(page, lines) {
  const shield = await engine();
  const blocked = [];
  for (const line of String(lines || '').split('\n')) {
    const space = line.indexOf(' ');
    if (space < 1) continue;
    const kind = line.slice(0, space);
    const url = line.slice(space + 1);
    if (url && shield.blocked(url, page, kind)) blocked.push(url);
  }
  return blocked.join('\n');
}
