// The bundled single-threaded codecs run in a worker so page-size captures stay responsive.
self.onmessage = async ({ data: { format, pixels, width, height } }) => {
  try {
    const base = `../../lib/image-codecs/${format}`;
    const [{ default: create }, { defaultOptions }] = await Promise.all([
      import(`${base}/${format}_enc.js`), import(`${base}/meta.js`),
    ]);
    const codec = await create();
    const options = format === 'avif' ? { ...defaultOptions, quality: 90, speed: 7 } : { ...defaultOptions, quality: 90, effort: 4 };
    const bytes = codec.encode(new Uint8Array(pixels), width, height, options);
    if (!bytes?.length) throw new Error('Encoder produced no image');
    const result = bytes.slice().buffer;
    self.postMessage({ result }, [result]);
  } catch (error) { self.postMessage({ error: error.message }); }
};
