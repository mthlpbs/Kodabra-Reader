/** Local formats Chromium can display as a top-level page for the reader host. */
export function canKeepLocalAddress(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'file:' && /\.(?:pdf|txt)$/i.test(url.pathname);
  } catch {
    return false;
  }
}
