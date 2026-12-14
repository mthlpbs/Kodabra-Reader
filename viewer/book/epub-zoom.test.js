import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PT_TO_PX,
  DEFAULT_MAX_LINE_PT,
  computeColumnCount,
  computeLayoutPageSize,
  computePageGeometry,
  computePaneZoomFromSavedSize,
} from './page-geometry.js';
import {
  paginateBlocks,
  findPageForAnchor,
  pageText,
  paginateFixedDocument,
  PaginationSession,
  RESIZE_DEBOUNCE_MS,
} from './epub-paginator.js';
import { ZoomController, ZOOM_PRESETS } from '../zoom/zoom-controller.js';

function makeSampleChapterBlocks(numParagraphs = 24) {
  const sentence = 'Kodabra Reader reflows text cleanly across layout pages when zoomed. ';
  const blocks = [];
  let off = 0;
  for (let i = 0; i < numParagraphs; i++) {
    const text = `Paragraph ${i + 1}: ` + sentence.repeat(5);
    blocks.push({
      block: i,
      tag: 'P',
      text,
      blockStartOff: off,
      fontScale: 1,
      marginTopEm: 0,
      marginBottomEm: 0.6,
      isImage: false,
      imgW: 0,
      imgH: 0,
    });
    off += text.length;
  }
  return blocks;
}

describe('EPUB page-mode zoom, geometry, anchors & pagination', () => {
  it('computes layout page size = pane / zoom and never produces NaN', () => {
    const pane = { width: 1000, height: 800 };
    const single200 = computeLayoutPageSize(pane, 2, 1);
    assert.equal(single200.pageW, 500);
    assert.equal(single200.pageH, 800 / 2);

    const spread100 = computeLayoutPageSize({ width: 1400, height: 800 }, 1, 2);
    assert.equal(spread100.slotW, 700);
    assert.equal(spread100.pageW, 700);
    assert.equal(spread100.pageH, 800);

    const bad = computePageGeometry(pane, Number.NaN, { marginX: 56, marginY: 40 });
    assert.equal(Number.isFinite(bad.pageW), true);
    assert.equal(Number.isFinite(bad.colW), true);
    assert.equal(bad.zoom, 0.25);
  });

  it('caps column width at 720 pt, centers wide pages, and leans columns toward spine in book layout', () => {
    const widePane = { width: 1600, height: 900 };
    const gSingle = computePageGeometry(widePane, 0.5, {
      marginX: 56,
      marginY: 40,
      maxLinePt: DEFAULT_MAX_LINE_PT,
      bookLayout: false,
    }, { cols: 1 });

    // pageW = 1600 / 0.5 = 3200; maxLinePx = 720 * (96/72) = 960
    assert.equal(gSingle.maxLinePx, 720 * PT_TO_PX);
    assert.equal(gSingle.colW, 960);
    // Centered: outerPad === innerPad
    assert.equal(gSingle.outerPad, gSingle.innerPad);
    assert.equal(gSingle.outerPad, (3200 - 960) / 2);

    const gSpreadBook = computePageGeometry({ width: 2400, height: 900 }, 1, {
      marginX: 56,
      marginY: 40,
      maxLinePt: 720,
      bookLayout: true,
    }, { cols: 2 });

    assert.equal(gSpreadBook.cols, 2);
    assert.equal(gSpreadBook.colW, 960);
    // Leans toward spine: outer margin > inner margin
    assert.ok(gSpreadBook.outerPad > gSpreadBook.innerPad);
    assert.ok(Math.abs(gSpreadBook.outerPad + gSpreadBook.colW + gSpreadBook.innerPad - gSpreadBook.pageW) < 1e-6);
  });

  it('zooming an EPUB in page mode changes page count while keeping the anchor text on screen', () => {
    const blocks = makeSampleChapterBlocks(30);
    const pane = { width: 1000, height: 800 };
    const settings = { size: 19, lh: 1.65, marginX: 56, marginY: 40, maxLinePt: 720, cols: '1' };

    const g100 = computePageGeometry(pane, 1.0, settings);
    const lay100 = paginateBlocks(blocks, g100);

    // Anchor on a middle paragraph
    const anchor = { ch: 0, block: 12, offset: 25, off: blocks[12].blockStartOff + 25 };
    const loc100 = findPageForAnchor(lay100.pages, anchor, 1);
    const anchorSnippet = blocks[12].text.slice(20, 45);
    assert.ok(pageText(lay100.pages[loc100.pageIndex]).includes(anchorSnippet));

    // Zoom in to 200% -> smaller layout page -> more pages, anchor text still on screen
    const g200 = computePageGeometry(pane, 2.0, settings);
    const lay200 = paginateBlocks(blocks, g200);
    assert.ok(lay200.pageCount > lay100.pageCount, `Expected 200% (${lay200.pageCount}) > 100% (${lay100.pageCount})`);
    const loc200 = findPageForAnchor(lay200.pages, anchor, 1);
    assert.ok(pageText(lay200.pages[loc200.pageIndex]).includes(anchorSnippet));

    // Zoom out to 50% -> larger layout page -> fewer pages, anchor text still on screen
    const g50 = computePageGeometry(pane, 0.5, settings);
    const lay50 = paginateBlocks(blocks, g50);
    assert.ok(lay50.pageCount < lay100.pageCount, `Expected 50% (${lay50.pageCount}) < 100% (${lay100.pageCount})`);
    const loc50 = findPageForAnchor(lay50.pages, anchor, 1);
    assert.ok(pageText(lay50.pages[loc50.pageIndex]).includes(anchorSnippet));

    // Returning to 100% reuses the stored anchor and lands on the exact same page
    const locBack = findPageForAnchor(lay100.pages, anchor, 1);
    assert.equal(locBack.pageIndex, loc100.pageIndex);
  });

  it('works in two-page spread mode and updates spread count on zoom', () => {
    const blocks = makeSampleChapterBlocks(30);
    const pane = { width: 1400, height: 800 };
    const cols = computeColumnCount(pane.width, 'auto');
    assert.equal(cols, 2);

    const settings = { size: 19, lh: 1.65, marginX: 48, marginY: 40, maxLinePt: 720, cols: 'auto' };
    const lay100 = paginateBlocks(blocks, computePageGeometry(pane, 1.0, settings, { cols }));
    const lay150 = paginateBlocks(blocks, computePageGeometry(pane, 1.5, settings, { cols }));

    assert.ok(lay150.pageCount > lay100.pageCount);
    assert.ok(lay150.spreadCount >= lay100.spreadCount);

    const anchor = { ch: 0, block: 15, offset: 10, off: blocks[15].blockStartOff + 10 };
    const loc150 = findPageForAnchor(lay150.pages, anchor, 2);
    const spreadStart = loc150.spreadIndex * 2;
    const spreadText = pageText(lay150.pages[spreadStart]) + (lay150.pages[spreadStart + 1] ? pageText(lay150.pages[spreadStart + 1]) : '');
    assert.ok(spreadText.includes(blocks[15].text.slice(5, 30)));
  });

  it('debounces pane resizes (300 ms) and keeps old pages active until off-thread pagination finishes', async () => {
    const blocks = makeSampleChapterBlocks(12);
    let currentTime = 0;
    let timerId = 1;
    const timers = new Map();

    const resolvers = [];
    const session = new PaginationSession({
      debounceMs: RESIZE_DEBOUNCE_MS,
      scheduleTimeout: (fn, ms) => {
        const id = timerId++;
        timers.set(id, { fn, at: currentTime + ms });
        return id;
      },
      cancelTimeout: (id) => timers.delete(id),
      runPagination: (payload) => new Promise((resolve) => {
        resolvers.push({ payload, resolve });
      }),
    });

    const initial = paginateBlocks(blocks, computePageGeometry({ width: 1000, height: 800 }, 1, {}));
    session.setInitialLayout(initial);

    let swapCount = 0;
    // Rapid resize events: only the last one after 300 ms quiet should trigger pagination
    session.scheduleResize(() => ({ blocks, spec: computePageGeometry({ width: 900, height: 800 }, 1, {}), anchor: { ch: 0, block: 0, offset: 0 } }), () => swapCount++);
    currentTime = 150;
    session.scheduleResize(() => ({ blocks, spec: computePageGeometry({ width: 800, height: 800 }, 1, {}), anchor: { ch: 0, block: 0, offset: 0 } }), () => swapCount++);

    assert.equal(resolvers.length, 0);
    // Advance past 300 ms from the second resize (150 + 300 = 450)
    currentTime = 450;
    for (const [id, t] of [...timers.entries()]) {
      if (t.at <= currentTime) {
        timers.delete(id);
        t.fn();
      }
    }
    assert.equal(resolvers.length, 1);
    // Old pages remain active while async off-thread job is in flight
    assert.equal(session.activeLayout, initial);
    assert.equal(swapCount, 0);

    // Finish async worker job -> swaps atomically
    const nextRes = paginateBlocks(blocks, resolvers[0].payload.spec);
    resolvers[0].resolve(nextRes);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(session.activeLayout, nextRes);
    assert.equal(swapCount, 1);
  });

  it('starts the next book opened in a pane at that pane’s current page size', () => {
    const paneA = { width: 1000, height: 800 };
    const sizeAt125 = computeLayoutPageSize(paneA, 1.25, 1);
    const savedState = { pageW: sizeAt125.pageW, pageH: sizeAt125.pageH, zoom: 1.25, fitMode: 'none' };

    // Same pane -> restores 1.25
    const restoredSame = computePaneZoomFromSavedSize(paneA, savedState, 1);
    assert.equal(restoredSame.zoom, 1.25);

    // Wider pane -> starts at the same layout pageW (800px) -> zoom = 1200 / 800 = 1.5
    const restoredWider = computePaneZoomFromSavedSize({ width: 1200, height: 800 }, savedState, 1);
    assert.equal(restoredWider.zoom, 1.5);
  });

  it('PDF and fixed-layout EPUB keep the exact same page count at every zoom', () => {
    const pages = Array.from({ length: 14 }, (_, i) => ({ pageIndex: i, width: 612, height: 792 }));
    const ctrl = new ZoomController({ initialZoom: 1, reducedMotion: true });

    for (const preset of ZOOM_PRESETS) {
      ctrl.setZoom(preset);
      const res = paginateFixedDocument(pages, ctrl.rendered);
      assert.equal(res.pageCount, 14);
      assert.equal(res.scale, preset);
    }
  });

  it('paginates a large 500-paragraph chapter in O(N) time without multi-second lag', () => {
    const blocks = makeSampleChapterBlocks(500);
    const geom = computePageGeometry({ width: 1000, height: 800 }, 1.25, { marginX: 56, marginY: 40 });
    const t0 = performance.now();
    const res = paginateBlocks(blocks, geom);
    const elapsed = performance.now() - t0;

    assert.ok(res.pageCount > 20);
    assert.ok(elapsed < 250, `Expected < 250 ms for 500 paragraphs, took ${elapsed.toFixed(1)} ms`);
  });
});
