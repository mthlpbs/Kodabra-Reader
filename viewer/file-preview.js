// These static covers already include the format badge. The Windows provider
// embeds the same locked PDF asset, never a rendered page from the document.
export function filePreview(format, locked = false) {
  const kind = format === 'pdf' && locked ? 'pdf-locked' : format;
  if (!['txt', 'md', 'pdf-locked'].includes(kind)) return '';
  return chrome.runtime.getURL('icons/file-types/png/' + kind + '-preview.png');
}

export function previewFor(item) {
  return filePreview(item.format) || item.cover || '';
}

export function isFilePreview(src) {
  return !!src && (src === filePreview('pdf', true) || src === filePreview('txt') || src === filePreview('md'));
}
