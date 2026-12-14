// ElevenLabs text to speech. The API key stays in chrome.storage.local and is not synced.

const KEY = 'elevenLabsKey';

/** Drop spaces, line breaks, and a copied "xi-api-key:" label. Those make a real key look invalid. */
export function cleanKey(key) {
  const value = String(key || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .replace(/^["']+|["']+$/g, '');
  return value.replace(/^xi-api-key[:=]/i, '');
}

export async function getElevenKey() {
  const r = await chrome.storage.local.get(KEY);
  const value = cleanKey(r[KEY]);
  if (r[KEY] && value !== r[KEY]) await chrome.storage.local.set({ [KEY]: value });
  return value;
}

export async function setElevenKey(key) {
  const value = cleanKey(key);
  if (value !== await getElevenKey()) await chrome.storage.local.remove(Object.values(cacheKeys));
  if (value) await chrome.storage.local.set({ [KEY]: value });
  else await chrome.storage.local.remove(KEY);
}

export function voiceLabel(v) {
  const accent = v?.labels?.accent;
  const gender = v?.labels?.gender;
  const extra = [accent, gender].filter(Boolean).join(', ');
  return extra ? `${v.name} · ${extra}` : (v?.name || 'Voice');
}

/** Voices that share an accent, gender, or use with the one that is selected. */
export function relatedVoices(voices, voiceId) {
  const cur = (voices || []).find((v) => v.voice_id === voiceId);
  if (!cur) return [];
  const g = cur.labels?.gender || '';
  const a = cur.labels?.accent || '';
  const use = cur.labels?.use_case || '';
  return voices.filter((v) => v.voice_id !== voiceId && (
    (g && v.labels?.gender === g) || (a && v.labels?.accent === a) || (use && v.labels?.use_case === use)
  ));
}

async function apiFailure(res) {
  let status = '';
  let message = '';
  try {
    const data = await res.json();
    const detail = data?.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      status = String(detail.status || '');
      message = String(detail.message || '');
    } else if (typeof detail === 'string') message = detail;
  } catch { /* the body is not JSON */ }
  const permission = /permission ([a-z0-9_]+)/i.exec(message)?.[1] || '';
  let code = 'http';
  if (status === 'missing_permissions' || permission) code = 'permission';
  else if (status === 'quota_exceeded' || /quota|credit limit|character limit/i.test(`${status} ${message}`)) code = 'quota';
  else if (res.status === 401 || status === 'invalid_api_key') code = 'auth';
  else if (res.status === 429) code = 'busy';
  return { code, permission, message };
}

function fail(_res, failure, overrides) {
  const err = new Error(overrides[failure.code] || failure.message || 'ElevenLabs could not complete that request.');
  err.code = failure.code;
  err.permission = failure.permission;
  return err;
}

const headersFor = (key) => ({ 'xi-api-key': cleanKey(key), Accept: 'application/json' });

export function isFreePlan(sub) {
  const tier = String(sub?.tier || '').toLowerCase();
  const status = String(sub?.status || '').toLowerCase();
  return tier === 'free' || status === 'free';
}

export function creditsLeft(sub) {
  const limit = Number(sub?.character_limit);
  const used = Number(sub?.character_count);
  if (!Number.isFinite(limit) || !Number.isFinite(used)) return null;
  return Math.max(0, limit - used);
}

function resetDate(sub) {
  const unix = Number(sub?.next_character_count_reset_unix) || 0;
  if (!unix) return null;
  const date = new Date(unix * 1000);
  return date.getTime() > Date.now() ? date : null;
}

export function resetDue(sub) {
  const unix = Number(sub?.next_character_count_reset_unix) || 0;
  return !!unix && unix * 1000 <= Date.now() && creditsLeft(sub) <= 0;
}

function when(sub) {
  const date = resetDate(sub);
  return date ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
}

export function creditsLabel(sub) {
  if (!sub) return '';
  const left = creditsLeft(sub);
  if (left == null) return '';
  const limit = Math.max(0, Number(sub.character_limit) || 0);
  const fmt = (n) => Math.round(n).toLocaleString();
  if (left <= 0 && isFreePlan(sub)) {
    const day = when(sub);
    return day
      ? `Monthly limit reached. ElevenLabs resumes on ${day}.`
      : 'Monthly limit reached. ElevenLabs resumes after the allowance resets.';
  }
  const day = when(sub);
  return day ? `${fmt(left)} of ${fmt(limit)} credits left · resets ${day}` : `${fmt(left)} of ${fmt(limit)} credits left`;
}

export function creditCost(text, multiplier = 1) {
  const factor = Number(multiplier) > 0 ? Number(multiplier) : 1;
  return String(text || '').length * factor;
}

/** Why a free plan cannot speak this text, or an empty string when it can. */
export function limitReason(sub, text, multiplier = 1) {
  if (!isFreePlan(sub)) return '';
  const left = creditsLeft(sub);
  if (left == null) return '';
  if (left <= 0) return creditsLabel(sub);
  if (left < creditCost(text, multiplier)) return `Not enough credits for the next sentence. ${creditsLabel(sub)}`;
  return '';
}

/** Drop voices a free plan is not allowed to use. Keep the full list if the filter would remove every voice. */
export function voicesForPlan(voices, sub) {
  const list = voices || [];
  if (!isFreePlan(sub)) return list;
  const allowed = list.filter((v) => {
    const tiers = v?.available_for_tiers;
    if (!Array.isArray(tiers) || !tiers.length) return true;
    return tiers.some((t) => String(t).toLowerCase() === 'free');
  });
  return allowed.length ? allowed : list;
}

// Separate records let playback update the balance without rewriting the voice
// catalog. A fingerprint prevents late responses being used by another account.
const cacheKeys = { account: 'elevenBalance', voices: 'elevenVoices', models: 'elevenModels' };
const requests = new Map();
async function fingerprint(key) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(cleanKey(key)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function cachedEleven(key) {
  if (!key) return {};
  try {
    const [id, saved] = await Promise.all([fingerprint(key), chrome.storage.local.get(Object.values(cacheKeys))]);
    const result = {};
    for (const [kind, name] of Object.entries(cacheKeys)) {
      if (saved[name]?.id === id) result[kind] = saved[name].value;
    }
    return result;
  } catch { return {}; }
}

function cachedRequest(kind, load) {
  return async key => {
    const token = kind + ':' + cleanKey(key);
    if (!requests.has(token)) {
      const request = load(key).then(async value => {
        try {
          const id = await fingerprint(key);
          if (cleanKey(key) === await getElevenKey()) {
            await chrome.storage.local.set({ [cacheKeys[kind]]: { id, value } });
          }
        } catch { /* A storage failure must not disable speech. */ }
        return value;
      }).finally(() => requests.delete(token));
      requests.set(token, request);
    }
    return requests.get(token);
  };
}

export const getSubscription = cachedRequest('account', async key => {
  const res = await fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: headersFor(key) });
  if (!res.ok) {
    throw fail(res, await apiFailure(res), {
      permission: 'Turn on User: Read for this key to show remaining credits.',
      auth: 'ElevenLabs rejected that API key.',
    });
  }
  const { tier, status, character_count, character_limit, next_character_count_reset_unix } = await res.json();
  return { tier, status, character_count, character_limit, next_character_count_reset_unix };
});

/** Speech models this key is allowed to use. */
export const listSpeechModels = cachedRequest('models', async key => {
  const res = await fetch('https://api.elevenlabs.io/v1/models', { headers: headersFor(key) });
  if (!res.ok) {
    throw fail(res, await apiFailure(res), {
      permission: 'Turn on Models: Read for this key to list the models a free account can use.',
      auth: 'ElevenLabs rejected that API key.',
    });
  }
  const data = await res.json();
  return (Array.isArray(data) ? data : [])
    .filter((m) => m?.model_id && m.can_do_text_to_speech && !m.requires_alpha_access)
    .map((m) => ({
      id: m.model_id,
      name: m.name || m.model_id,
      cost: (Number(m.model_rates?.character_cost_multiplier) || Number(m.token_cost_factor) || 1) * (Number(m.model_rates?.cost_discount_multiplier) || 1),
      max: Number(m.maximum_text_length_per_request) || 2500,
    }));
});

export const listVoices = cachedRequest('voices', async key => {
  const voices = [];
  let token = '';
  for (let page = 0; page < 4; page++) {
    const url = new URL('https://api.elevenlabs.io/v2/voices');
    url.searchParams.set('page_size', '100');
    url.searchParams.set('include_total_count', 'false');
    if (token) url.searchParams.set('next_page_token', token);
    const res = await fetch(url, { headers: headersFor(key) });
    if (!res.ok) {
      throw fail(res, await apiFailure(res), {
        permission: 'The key is saved, but it cannot list voices. Edit it and turn on Voices: Read and Text to Speech.',
        auth: 'ElevenLabs rejected that API key. Paste the whole key, and make sure Voices: Read and Text to Speech are turned on.',
        busy: 'ElevenLabs is busy or the quota is used up. Try again shortly.',
      });
    }
    const data = await res.json();
    voices.push(...(data.voices || []));
    if (!data.has_more || !data.next_page_token) break;
    token = data.next_page_token;
  }
  return voices.filter(v => v.voice_id && v.name).map(({ voice_id, name, labels, available_for_tiers }) => ({
    voice_id, name, available_for_tiers,
    labels: { accent: labels?.accent, gender: labels?.gender, use_case: labels?.use_case },
  }));
});

export async function synthesize(key, voiceId, text, { speed = 1, stability = 0.5, similarity = 0.75, model = 'eleven_flash_v2_5', max = 2500 } = {}) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': cleanKey(key), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: String(text || '').slice(0, Math.min(5000, Math.max(1, max || 2500))),
      model_id: model || 'eleven_flash_v2_5',
      voice_settings: {
        stability: Math.min(1, Math.max(0, stability)),
        similarity_boost: Math.min(1, Math.max(0, similarity)),
        speed: Math.min(1.2, Math.max(0.7, speed)),
      },
    }),
  });
  if (!res.ok) {
    throw fail(res, await apiFailure(res), {
      permission: 'This key is not allowed to use text to speech. Edit it and turn on Text to Speech.',
      auth: 'ElevenLabs rejected that API key. Check it in the extension settings.',
      quota: 'Monthly ElevenLabs limit reached.',
      busy: 'ElevenLabs is busy or the quota is used up. Try again shortly.',
    });
  }
  const billed = Number(res.headers.get('character-cost'));
  return { audio: await res.arrayBuffer(), cost: Number.isFinite(billed) ? billed : null };
}
