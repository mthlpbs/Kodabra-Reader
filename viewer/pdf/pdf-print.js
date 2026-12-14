// Keep the PDF alive through print preview, including browsers where print()
// returns before the dialog closes. The reader also aborts on document change.
export async function printPdfFrame(bytes, signal) {
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  frame.title = 'PDF print preview';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;inset:0;width:1px;height:1px;opacity:0;border:0;pointer-events:none';
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener('abort', dispose);
    frame.remove();
    URL.revokeObjectURL(url);
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    let timer, cancel;
    await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => reject(new Error('PDF preview timed out')), 15000);
      frame.onload = resolve;
      frame.onerror = () => reject(new Error('PDF preview unavailable'));
      frame.src = url;
      document.body.append(frame);
    }).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      frame.onload = frame.onerror = null;
    });
    signal.throwIfAborted();
    if (frame.contentDocument?.contentType !== 'application/pdf') throw new Error('PDF viewer unavailable');
    const target = frame.contentWindow;
    target.addEventListener('afterprint', dispose, { once: true });
    target.print();
  } catch (err) {
    dispose();
    throw err;
  }
}

// Compatibility path for disabled native PDF viewers and already-unlocked PDFs.
// Render a bounded number of pages at once, preserving order regardless of timing.
export async function printPdfImages(pdf, annotationMode, signal) {
  const root = document.getElementById('print-root');
  const images = Array.from({ length: pdf.numPages }, () => new Image());
  const urls = [];
  let next = 0;
  async function renderPages() {
    const canvas = document.createElement('canvas');
    try {
      while (next < images.length) {
        signal.throwIfAborted();
        const index = next++;
        const page = await pdf.getPage(index + 1);
        const viewport = page.getViewport({ scale: 2 });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport, annotationMode, intent: 'print' }).promise;
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .92));
        if (!blob) throw new Error('Could not prepare page ' + (index + 1));
        const url = URL.createObjectURL(blob);
        urls.push(url);
        images[index].src = url;
        await images[index].decode();
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  try {
    const results = await Promise.allSettled(Array.from({ length: Math.min(3, pdf.numPages) }, renderPages));
    const error = results.find(result => result.status === 'rejected');
    if (error) throw error.reason;
    signal.throwIfAborted();
    root.replaceChildren(...images);
    window.print();
  } finally {
    for (const image of images) image.remove();
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
