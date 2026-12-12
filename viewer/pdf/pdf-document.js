let pdfjs;

export async function loadPdfJs() {
  if (!pdfjs) {
    try { pdfjs = await import('../../lib/pdfjs/pdf.min.mjs'); }
    catch { throw new Error('PDF engine not installed. Run setup.ps1 (Windows) or setup.sh in the extension folder, then reload the extension.'); }
    pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdfjs/pdf.worker.min.mjs');
  }
  return pdfjs;
}

export async function readPdfProperties(pdf) {
  const { PDFDateString } = await loadPdfJs();
  const [result, firstPage] = await Promise.all([
    pdf.getMetadata().catch(() => null),
    pdf.getPage(1).catch(() => null),
  ]);
  const info = result?.info || {};
  const xmp = result?.metadata;
  const title = info.Title || xmp?.get('dc:title');
  const author = info.Author || xmp?.get('dc:creator');
  const language = info.Language || xmp?.get('dc:language');
  const date = (value, fallback) => {
    const parsed = PDFDateString.toDateObject(value);
    if (parsed || typeof fallback !== 'string') return parsed;
    const timestamp = Date.parse(fallback);
    return Number.isFinite(timestamp) ? new Date(timestamp) : fallback;
  };
  const yesNo = (value) => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : '';
  let pageSize;
  if (firstPage) {
    const { width, height } = firstPage.getViewport({ scale: 1 });
    const orientation = width === height ? 'square' : width > height ? 'landscape' : 'portrait';
    pageSize = `${(width / 72).toFixed(2)} × ${(height / 72).toFixed(2)} in (${orientation})`;
  }
  return {
    title, author,
    description: [
      ['Title', title],
      ['Author', author],
      ['Subject', info.Subject || xmp?.get('dc:description')],
      ['Keywords', info.Keywords || xmp?.get('pdf:keywords') || xmp?.get('dc:subject')],
      ['Created on', date(info.CreationDate, xmp?.get('xmp:createdate'))],
      ['Modified on', date(info.ModDate, xmp?.get('xmp:modifydate'))],
      ['Creator', info.Creator || xmp?.get('xmp:creatortool')],
    ],
    advanced: [
      ['PDF producer', info.Producer || xmp?.get('pdf:producer')],
      ['PDF version', info.PDFFormatVersion || xmp?.get('pdf:pdfversion')],
      ['Page count', pdf.numPages],
      ['Page size', pageSize, pdf.numPages > 1 ? 'First page' : ''],
      ['Fast web view', yesNo(info.IsLinearized)],
      ...(language ? [['Language', language]] : []),
      ...(info.EncryptFilterName ? [['Encryption', info.EncryptFilterName]] : []),
      ['Interactive forms', yesNo(info.IsAcroFormPresent || info.IsXFAPresent)],
      ['Digital signatures', yesNo(info.IsSignaturesPresent)],
    ],
    additional: Object.entries(info.Custom || {}),
  };
}

export async function inspectPdf(blob, signal) {
  const lib = await loadPdfJs();
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const task = lib.getDocument({ data, isEvalSupported: false });
  const abort = () => { void task.destroy().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await readPdfProperties(await task.promise);
  } finally {
    signal.removeEventListener('abort', abort);
    if (!task.destroyed) await task.destroy();
  }
}
