// The Windows Dia 1.11.0.971 build reports only Chromium in both UA brand lists.
// Limit that fallback to the observed engine build. Never infer Dia from a
// companion registration, which can belong to a different installed browser.
const affected = new Set(['159.0.8154.59']);

export async function diaFullscreenProfile(nav) {
  const data = nav.userAgentData;
  const ua = nav.userAgent || '';
  const brands = data?.brands || [];
  const named = /\bDia\b/i.test(ua) || brands.some(b => /\bDia\b/i.test(b.brand));
  if (!named && (data?.platform !== 'Windows' || nav.brave ||
      /\b(?:Edg|OPR|Vivaldi|Arc)\//i.test(ua) ||
      brands.some(b => /Google Chrome|Edge|Opera|Brave|Vivaldi|Arc/i.test(b.brand)))) return null;
  let full = [];
  try { full = (await data?.getHighEntropyValues?.(['fullVersionList']))?.fullVersionList || []; }
  catch { /* Some hosts restrict high entropy hints. */ }
  const engine = full.find(b => b.brand === 'Chromium')?.version;
  const diaVersion = full.find(b => /\bDia\b/i.test(b.brand))?.version || ua.match(/\bDia\/([\d.]+)/i)?.[1];
  const identified = named || !!diaVersion;
  const known = affected.has(engine);
  if (!identified && !known && !engine) return null;
  return { key: diaVersion || engine || 'dia', identified, known };
}
