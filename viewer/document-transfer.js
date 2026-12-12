export const isLocalHandoff = (url) => /^http:\/\/127\.0\.0\.1:\d+\/kodabra-(?:file|dir)\//i.test(url);
export const isWebDocument = (url) => /^https?:\/\//i.test(url) && !isLocalHandoff(url);

export async function readDocumentResponse(response, onProgress) {
  const encoding = response.headers.get('content-encoding');
  const length = Number(response.headers.get('content-length'));
  const total = (!encoding || encoding === 'identity') && Number.isSafeInteger(length) && length > 0 ? length : 0;
  onProgress(0, total);
  if (!response.body) return response.arrayBuffer();

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onProgress(received, received <= total ? total : 0);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}
