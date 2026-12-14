// Pure EPUB CSS sanitization & scoping helpers (DOM-free for Node testing).

const ABS_FONT_SIZE_RE = /(?:^|[\s0-9.])(?:px|pt|pc|in|cm|mm|q)\b|\b(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large)\b/i;

export function readerStyleValue(property, value) {
  if (property !== 'font-size') return value;
  const trimmed = String(value ?? '').trim();
  if (!trimmed || ABS_FONT_SIZE_RE.test(trimmed)) return '';
  // Scale `rem` relative to the reader's chosen text size rather than `:root` 13px.
  return trimmed.replace(/(\d*\.?\d+)\s*rem\b/gi, '$1em');
}
