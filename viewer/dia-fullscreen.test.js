import test from 'node:test';
import assert from 'node:assert/strict';
import { diaFullscreenProfile } from './dia-fullscreen.js';

function browser(brand, version = '159.0.8154.59') {
  return { userAgentData: { platform: 'Windows', brands: [{ brand }],
    getHighEntropyValues: async () => ({ fullVersionList: [{ brand: 'Chromium', version }] }) } };
}

test('Dia compatibility is scoped to the observed unbranded engine build', async () => {
  assert.equal((await diaFullscreenProfile(browser('Chromium'))).known, true);
  assert.equal((await diaFullscreenProfile(browser('Chromium', '160.0.0.0'))).known, false);
  for (const name of ['Google Chrome', 'Microsoft Edge', 'Brave', 'Opera', 'Vivaldi']) {
    assert.equal(await diaFullscreenProfile(browser(name)), null);
  }
});
