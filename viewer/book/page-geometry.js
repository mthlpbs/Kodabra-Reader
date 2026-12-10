// Pure page geometry calculations for reflowable EPUB page modes (single page and two-page spread).

import { sanitizeZoom, MIN_PANE_SIDE_PX } from '../zoom/zoom-controller.js';

export const PT_TO_PX = 96 / 72; // 1 CSS pt = 4/3 CSS px
export const DEFAULT_MAX_LINE_PT = 720;
export const SINGLE_COL_GAP = 64;
export { MIN_PANE_SIDE_PX };

/**
 * Resolve column count (1 = single page, 2 = two-page spread).
 */
export function computeColumnCount(paneWidth, colsSetting = 'auto') {
  if (colsSetting === '1' || colsSetting === 1) return 1;
  if (colsSetting === '2' || colsSetting === 2) return 2;
  return paneWidth > 1180 ? 2 : 1;
}

/**
 * Layout page size = available pane size ÷ zoom, in layout units.
 * Single page takes full pane width; two-page spread takes half the pane width per page.
 * Both fill the pane's height.
 */
export function computeLayoutPageSize(pane, zoom, cols = 1) {
  const z = sanitizeZoom(zoom);
  const c = cols === 2 ? 2 : 1;
  const paneW = Math.max(MIN_PANE_SIDE_PX, Number(pane?.width) || 0);
  const paneH = Math.max(MIN_PANE_SIDE_PX, Number(pane?.height) || 0);
  const slotW = paneW / c;
  const slotH = paneH;
  const pageW = slotW / z;
  const pageH = slotH / z;
  return {
    zoom: z,
    cols: c,
    paneW,
    paneH,
    slotW,
    slotH,
    pageW,
    pageH,
    spreadW: pageW * c,
    spreadH: pageH,
  };
}

/**
 * Compute full page geometry (margins, max line width, spine lean, CSS multi-column dimensions)
 * for reflowable EPUB page modes.
 */
export function computePageGeometry(pane, zoom, settings = {}, opts = {}) {
  const cols = opts.cols ?? computeColumnCount(Number(pane?.width) || 0, settings.cols);
  const base = computeLayoutPageSize(pane, zoom, cols);
  const { pageW, pageH, spreadW, spreadH } = base;

  const rawMarginX = Number.isFinite(settings.marginX)
    ? settings.marginX
    : (Number.isFinite(settings.margin) ? settings.margin : 56);
  const rawMarginY = Number.isFinite(settings.marginY) ? settings.marginY : 40;
  const maxLinePt = Number.isFinite(settings.maxLinePt) && settings.maxLinePt > 0
    ? settings.maxLinePt
    : DEFAULT_MAX_LINE_PT;
  const bookLayout = Boolean(settings.bookLayout);

  // Preserve exact user margins when room permits; clamp gracefully at extreme zoom-ins so column never collapses.
  const marginX = Math.max(0, Math.min(rawMarginX, Math.max(0, (pageW - 40) / 2)));
  const marginY = Math.max(0, Math.min(rawMarginY, Math.max(0, (pageH - 40) / 2)));

  const maxLinePx = maxLinePt * PT_TO_PX;
  const availW = Math.max(1, pageW - marginX * 2);
  const availH = Math.max(1, pageH - marginY * 2);
  const colW = Math.max(1, Math.min(availW, maxLinePx));
  const colH = Math.max(1, availH);

  // Horizontal leftover space after margins + longest-line cap.
  const slack = Math.max(0, pageW - colW);
  let outerPad = slack / 2;
  let innerPad = slack / 2;

  if (cols === 2 && bookLayout) {
    // Lean slightly toward the center spine (inner margin narrower than outer margin).
    const baseSide = marginX + slack - (pageW - colW) / 2; // symmetric slack is already slack/2
    void baseSide;
    const minInner = Math.min(marginX * 0.65, slack / 2);
    const lean = Math.min(slack * 0.14, Math.max(12, pageW * 0.03));
    innerPad = Math.max(minInner, slack / 2 - lean);
    outerPad = slack - innerPad;
  }

  // In 2-page spread, columnGap between left page's column and right page's column equals 2 * innerPad
  // so left page sits at outerPad..outerPad+colW and right page sits at pageW+innerPad..pageW+innerPad+colW.
  const colGap = cols === 2 ? Math.max(0, innerPad * 2) : SINGLE_COL_GAP;
  const colViewportW = cols === 2 ? colW * 2 + colGap : colW;
  const colStep = colW + colGap;
  const spreadStep = cols * colStep;

  return {
    ...base,
    marginX,
    marginY,
    topPad: marginY,
    bottomPad: marginY,
    outerPad,
    innerPad,
    maxLinePt,
    maxLinePx,
    bookLayout,
    colW,
    colH,
    colGap,
    colViewportW,
    colStep,
    spreadStep,
    fontSize: Number.isFinite(settings.size) ? settings.size : 19,
    lineHeight: Number.isFinite(settings.lh) ? settings.lh : 1.65,
    spreadW,
    spreadH,
  };
}

/**
 * Restore the zoom factor for a newly opened book in a pane so it starts at that pane's current page size.
 * If fitMode is 'width' or 'page', reflowable books stay at 1.0 (pane's own scale).
 * Otherwise derives zoom = slotW / saved.pageW (clamped & sanitized).
 */
export function computePaneZoomFromSavedSize(pane, savedPaneState, cols = 1) {
  if (!savedPaneState) return { zoom: 1, fitMode: 'none' };
  const fitMode = savedPaneState.fitMode === 'width' || savedPaneState.fitMode === 'page'
    ? savedPaneState.fitMode
    : 'none';
  if (fitMode !== 'none') return { zoom: 1, fitMode };

  const c = cols === 2 ? 2 : 1;
  const paneW = Number(pane?.width);
  const savedPageW = Number(savedPaneState.pageW);
  if (Number.isFinite(paneW) && paneW >= MIN_PANE_SIDE_PX && Number.isFinite(savedPageW) && savedPageW > 0) {
    return {
      zoom: sanitizeZoom((paneW / c) / savedPageW),
      fitMode: 'none',
    };
  }
  return {
    zoom: sanitizeZoom(savedPaneState.zoom ?? 1),
    fitMode: 'none',
  };
}
