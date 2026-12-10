// Pure GitHub-Flavored Markdown table formatting helpers (DOM-free).

export function cleanCellText(text) {
  return String(text ?? '')
    .replace(/\r?\n/g, '<br>')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/(?:\s*<br>\s*)+/g, '<br>')
    .replace(/^(?:<br>)+|(?:<br>)+$/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .trim();
}

/**
 * Serialize a rectangular 2D array of strings into a GitHub-Flavored Markdown table.
 */
export function tableGridToMarkdown(grid) {
  if (!Array.isArray(grid) || !grid.length) return '';
  const width = Math.max(0, ...grid.map((row) => (Array.isArray(row) ? row.length : 0)));
  if (width === 0) return '';

  const rows = grid.map((row) => {
    const out = [];
    for (let c = 0; c < width; c++) {
      out.push(cleanCellText(row?.[c] ?? ''));
    }
    return out;
  });

  const sep = Array.from({ length: width }, () => '---');
  const lines = [rows[0], sep, ...rows.slice(1)];
  return lines.map((row) => `| ${row.join(' | ')} |`).join('\n');
}
