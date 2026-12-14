import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedEleven, creditsLabel, getSubscription, listSpeechModels, listVoices, setElevenKey } from './eleven.js';

test('ElevenLabs reuses pending requests, keeps last good data and isolates accounts', async t => {
  const storage = {};
  const original = globalThis.chrome;
  globalThis.chrome = { storage: { local: {
    async get(keys) { return Object.fromEntries([keys].flat().map(k => [k, storage[k]])); },
    async set(values) { Object.assign(storage, structuredClone(values)); },
    async remove(keys) { for (const k of [keys].flat()) delete storage[k]; },
  } } };
  t.after(() => { globalThis.chrome = original; });
  let calls = 0, offline = false;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    if (offline) throw new Error('offline');
    if (String(url).includes('voices')) return Response.json({ voices: [
      { voice_id: 'a', name: 'Alex', preview_url: 'private-url', labels: { accent: 'British' } },
    ] });
    if (String(url).includes('models')) return Response.json([{ model_id: 'm', can_do_text_to_speech: true }]);
    return Response.json({ tier: 'creator', character_count: 14, character_limit: 100, payment: 'private' });
  });
  const key = 'test-key';
  await setElevenKey(key);
  await Promise.all([listVoices(key), listVoices(key), listSpeechModels(key), getSubscription(key)]);
  assert.equal(calls, 3);
  const saved = await cachedEleven(key);
  assert.equal(saved.voices[0].labels.accent, 'British');
  assert.equal(saved.models[0].id, 'm');
  assert.match(creditsLabel(saved.account), /86 of 100 credits left/);
  assert.doesNotMatch(JSON.stringify(saved), /private|test-key/);
  offline = true;
  await assert.rejects(listVoices(key), /offline/);
  assert.deepEqual(await cachedEleven(key), saved);
  assert.deepEqual(await cachedEleven('another-key'), {});
  await setElevenKey('');
  assert.deepEqual(storage, {});
});
