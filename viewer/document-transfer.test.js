import test from 'node:test';
import assert from 'node:assert/strict';
import { isWebDocument, readDocumentResponse } from './document-transfer.js';

test('treats native file handoffs as local even though they use HTTP', () => {
  for (const url of [
    'file:///C:/Books/test.pdf',
    'blob:https://example.org/file',
    'http://127.0.0.1:59120/kodabra-file/token/0',
    'http://127.0.0.1:59120/kodabra-dir/token/0/test.pdf',
  ]) assert.equal(isWebDocument(url), false);
  assert.equal(isWebDocument('https://example.org/test.pdf'), true);
  assert.equal(isWebDocument('http://localhost:8080/test.pdf'), true);
});

test('reports received bytes and preserves chunk order', async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2));
      controller.enqueue(Uint8Array.of(3));
      controller.close();
    },
  });
  const response = new Response(stream, { headers: { 'Content-Length': '3' } });
  const updates = [];
  const bytes = await readDocumentResponse(response, (...update) => updates.push(update));
  assert.deepEqual(updates, [[0, 3], [2, 3], [3, 3]]);
  assert.deepEqual([...new Uint8Array(bytes)], [1, 2, 3]);
});

test('keeps download progress indeterminate when the body length is unavailable or compressed', async () => {
  for (const headers of [{}, { 'Content-Length': '14', 'Content-Encoding': 'gzip' }]) {
    const response = new Response(Uint8Array.of(1, 2, 3), { headers });
    const updates = [];
    await readDocumentResponse(response, (...update) => updates.push(update));
    assert.deepEqual(updates, [[0, 0], [3, 0]]);
  }
});
