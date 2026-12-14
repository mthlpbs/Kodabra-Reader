// One inclusive, one-based range per output. Do not allocate page arrays until export.
export function splitRanges(count, mode, value) {
  const size = Number(value);
  if (mode === 'ranges') {
    const ranges = value.split(',').map(part => {
      const match = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
      if (!match) throw new Error('Separate page ranges with commas, for example 1–3, 5.');
      const start = Number(match[1]), end = Number(match[2] || match[1]);
      if (start < 1 || end < start || end > count) throw new Error('Choose pages from 1 to ' + count + ' in ascending order within each range.');
      return [start, end];
    });
    return ranges;
  }
  const max = mode === 'after' ? count - 1 : count;
  if (!Number.isInteger(size) || size < 1 || size > max) throw new Error('Enter a whole number from 1 to ' + max + '.');
  if (mode === 'after') return [[1, size], [size + 1, count]];
  return Array.from({ length: Math.ceil(count / size) }, (_, i) => [1 + i * size, Math.min(count, (i + 1) * size)]);
}

// Empty means the entire file. Keep the user's order, including repeated pages.
export function mergePageIndices(count, selection = '') {
  const ranges = selection.trim() ? splitRanges(count, 'ranges', selection) : [[1, count]];
  return ranges.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first - 1 + i));
}
