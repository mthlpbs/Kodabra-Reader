// Pure helpers for Papero scan restoration (Node-testable).

export const PAPERO_DEFAULTS = Object.freeze({
  straighten: true,
  center: true,
  match: true,
  clean: true,
  strength: 100,
  showThrough: true,
  sharpen: 20,
  contrast: 0,
  deyellow: 0,
});

export const ZOOM_STEPS = Object.freeze([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5]);

function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampZoom(zoom) {
  return clampNum(zoom, 0.25, 5, 1);
}

export function parseCustomZoom(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const hasPct = text.endsWith('%');
  const numText = hasPct ? text.slice(0, -1).trim() : text;
  if (!/^\d+(?:\.\d+)?$/.test(numText)) return null;
  const num = Number(numText);
  if (!Number.isFinite(num) || num <= 0) return null;
  const factor = hasPct || num >= 10 ? num / 100 : num;
  return clampZoom(factor);
}

export function normalizeCrop(crop) {
  if (!crop || typeof crop !== 'object') return null;
  const rawX = Number(crop.x);
  const rawY = Number(crop.y);
  const rawW = Number(crop.w);
  const rawH = Number(crop.h);
  if (![rawX, rawY, rawW, rawH].every(Number.isFinite)) return null;
  const x = clampNum(rawX, 0, 0.95, 0);
  const y = clampNum(rawY, 0, 0.95, 0);
  const w = clampNum(rawW, 0.05, 1 - x, 1 - x);
  const h = clampNum(rawH, 0.05, 1 - y, 1 - y);
  if (x <= 0.002 && y <= 0.002 && w >= 0.996 && h >= 0.996) return null;
  return { x, y, w, h };
}

export function hasActiveCrop(crop) {
  return Boolean(normalizeCrop(crop));
}

export function hasManualOverride(override, crop) {
  if (hasActiveCrop(crop)) return true;
  if (!override || typeof override !== 'object') return false;
  const angle = Number(override.angle || 0);
  const shift = Number(override.shift || 0);
  return Math.abs(angle) > 0.001 || Math.abs(shift) > 0.001;
}

export function normalizeRestoreOptions(opts = {}) {
  return {
    straighten: opts.straighten !== undefined ? Boolean(opts.straighten) : PAPERO_DEFAULTS.straighten,
    center: opts.center !== undefined ? Boolean(opts.center) : PAPERO_DEFAULTS.center,
    match: opts.match !== undefined ? Boolean(opts.match) : PAPERO_DEFAULTS.match,
    clean: opts.clean !== undefined ? Boolean(opts.clean) : PAPERO_DEFAULTS.clean,
    showThrough: opts.showThrough !== undefined ? Boolean(opts.showThrough) : PAPERO_DEFAULTS.showThrough,
    strength: Math.round(clampNum(opts.strength, 0, 100, PAPERO_DEFAULTS.strength)),
    sharpen: Math.round(clampNum(opts.sharpen, 0, 100, PAPERO_DEFAULTS.sharpen)),
    contrast: Math.round(clampNum(opts.contrast, 0, 100, PAPERO_DEFAULTS.contrast)),
    deyellow: Math.round(clampNum(opts.deyellow, 0, 100, PAPERO_DEFAULTS.deyellow)),
  };
}

export function fitWorkingSize(width, height, maxEdge = 2048) {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0) || !(h > 0)) throw new Error('Image dimensions must be positive.');
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
  };
}

export function restoredFileName(filename, format = 'pdf') {
  const raw = String(filename || 'scan');
  const base = raw.replace(/\.(pdf|png|jpe?g|webp)$/i, '') || 'scan';
  const ext = format === 'png' ? 'png' : 'pdf';
  return `${base}-restored.${ext}`;
}
