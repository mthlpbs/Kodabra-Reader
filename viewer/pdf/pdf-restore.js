import { h, ib, modal, showMenu, hideMenu, toast, downloadBlob, icon } from '../util.js';
import { loadPdfJs } from './pdf-document.js';
import {
  PAPERO_DEFAULTS,
  ZOOM_STEPS,
  clampZoom,
  parseCustomZoom,
  normalizeCrop,
  hasActiveCrop,
  hasManualOverride,
  normalizeRestoreOptions,
  fitWorkingSize,
  restoredFileName,
} from './pdf-restore-core.js';

export {
  PAPERO_DEFAULTS,
  normalizeRestoreOptions,
  fitWorkingSize,
  restoredFileName,
  clampZoom,
  parseCustomZoom,
  normalizeCrop,
  hasActiveCrop,
  hasManualOverride,
};

const MAX_EDGE = 2048;
const THUMB_MAX_H = 140;
const VIEW_MODES = ['compare', 'split', 'single'];
const VIEW_META = [
  { mode: 'compare', icon: 'pages', label: 'Side by side' },
  { mode: 'split', icon: 'split', label: 'Split slider' },
  { mode: 'single', icon: 'fit-p', label: 'Restored only' },
];
const CROP_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const SPLIT_HANDLE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/></svg>';

let paperoPromise = null;
export function loadPapero() {
  if (window.Papero) return Promise.resolve(window.Papero);
  if (!paperoPromise) {
    paperoPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = chrome.runtime.getURL('lib/papero/engine.js');
      script.onload = () => {
        if (window.Papero) resolve(window.Papero);
        else reject(new Error('Papero engine failed to initialize.'));
      };
      script.onerror = () => {
        paperoPromise = null;
        reject(new Error('Could not load the scan restoration engine.'));
      };
      document.head.append(script);
    });
  }
  return paperoPromise;
}

function makeWhiteCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  return { canvas, ctx };
}

function releaseCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function cropCanvas(src, crop) {
  const norm = normalizeCrop(crop);
  if (!norm) return src;
  const sx = Math.max(0, Math.round(norm.x * src.width));
  const sy = Math.max(0, Math.round(norm.y * src.height));
  const sw = Math.max(1, Math.min(src.width - sx, Math.round(norm.w * src.width)));
  const sh = Math.max(1, Math.min(src.height - sy, Math.round(norm.h * src.height)));
  const { canvas, ctx } = makeWhiteCanvas(sw, sh);
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode restored page image.'));
    }, type, quality);
  });
}

function canvasToThumbUrl(sourceCanvas) {
  const scale = Math.min(1, THUMB_MAX_H / Math.max(1, sourceCanvas.height));
  const w = Math.max(1, Math.round(sourceCanvas.width * scale));
  const hgt = Math.max(1, Math.round(sourceCanvas.height * scale));
  const { canvas, ctx } = makeWhiteCanvas(w, hgt);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, w, hgt);
  const url = canvas.toDataURL('image/jpeg', 0.72);
  releaseCanvas(canvas);
  return url;
}

async function renderImageToCanvas(file, maxEdge = MAX_EDGE) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const { width, height } = fitWorkingSize(img.naturalWidth, img.naturalHeight, maxEdge);
    const { canvas, ctx } = makeWhiteCanvas(width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const pageW = (img.naturalWidth / 150) * 72;
    const pageH = (img.naturalHeight / 150) * 72;
    return { canvas, pageW, pageH };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function renderPdfPageToCanvas(pdf, pageNum, maxEdge = MAX_EDGE) {
  const page = await pdf.getPage(pageNum);
  const baseVp = page.getViewport({ scale: 1 });
  const { scale } = fitWorkingSize(baseVp.width, baseVp.height, maxEdge);
  const targetScale = maxEdge <= THUMB_MAX_H * 2
    ? scale
    : Math.min(2.5, scale === 1 ? Math.min(2.5, maxEdge / Math.max(baseVp.width, baseVp.height)) : scale);
  const vp = page.getViewport({ scale: targetScale });
  const { canvas, ctx } = makeWhiteCanvas(Math.max(1, Math.round(vp.width)), Math.max(1, Math.round(vp.height)));
  await page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' }).promise;
  page.cleanup?.();
  return { canvas, pageW: baseVp.width, pageH: baseVp.height };
}

async function loadRestoreSource(files) {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const imgs = files.filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name) || /^image\/(png|jpeg|webp)$/i.test(f.type));
  if (pdfs.length && imgs.length) {
    throw new Error('Choose either one PDF or one or more images.');
  }
  if (pdfs.length > 1) {
    throw new Error('Choose just one PDF at a time to restore.');
  }
  if (!pdfs.length && !imgs.length) {
    throw new Error('Choose a PDF, PNG, JPEG, or WebP file.');
  }
  if (pdfs.length) {
    const file = pdfs[0];
    const data = new Uint8Array(await file.arrayBuffer());
    const check = await window.PDFLib.PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false })
      .catch(() => { throw new Error(`Could not read ${file.name}. Choose a valid PDF.`); });
    if (check.isEncrypted) return { encryptedFile: file };
    const pdfjs = await loadPdfJs();
    const pdfTask = pdfjs.getDocument({ data, isEvalSupported: false });
    const pdfDoc = await pdfTask.promise;
    return {
      sourceKind: 'pdf',
      pdfTask,
      pdfDoc,
      imageFiles: [],
      sourceName: file.name,
      pageCount: pdfDoc.numPages,
    };
  }
  return {
    sourceKind: 'images',
    pdfTask: null,
    pdfDoc: null,
    imageFiles: imgs,
    sourceName: imgs.length === 1 ? imgs[0].name : `${imgs[0].name} (+${imgs.length - 1})`,
    pageCount: imgs.length,
  };
}

function switchRow(label, checked, onChange) {
  let state = Boolean(checked);
  const btn = h('button', {
    type: 'button',
    class: 'switch' + (state ? ' on' : ''),
    role: 'switch',
    'aria-checked': String(state),
    'aria-label': label,
    onclick: () => {
      state = !state;
      btn.classList.toggle('on', state);
      btn.setAttribute('aria-checked', String(state));
      onChange(state);
    },
  });
  return {
    el: h('div', { class: 'pf-row restore-switch-row', onclick: (e) => { if (e.target !== btn) btn.click(); } },
      h('span', {}, label),
      btn,
    ),
    setChecked(v) {
      state = Boolean(v);
      btn.classList.toggle('on', state);
      btn.setAttribute('aria-checked', String(state));
    },
  };
}

function rangeRow(label, min, max, step, value, unit, onInput, { onDragStart, onDragEnd } = {}) {
  const output = h('output', {}, `${value}${unit}`);
  const input = h('input', {
    type: 'range',
    min,
    max,
    step,
    value,
    oninput: () => {
      output.textContent = `${input.value}${unit}`;
      onInput(Number(input.value));
    },
  });
  if (onDragStart) {
    input.addEventListener('pointerdown', onDragStart);
    input.addEventListener('focus', onDragStart);
  }
  if (onDragEnd) {
    input.addEventListener('pointerup', onDragEnd);
    input.addEventListener('pointercancel', onDragEnd);
    input.addEventListener('blur', onDragEnd);
  }
  return {
    el: h('label', { class: 'restore-range' },
      h('span', { class: 'restore-range-head' }, h('span', {}, label), output),
      input,
    ),
    input,
    setValue(v) {
      input.value = String(v);
      output.textContent = `${v}${unit}`;
    },
  };
}

function encryptedAlert(file, onClose, onSwitchToDecrypt) {
  return h('span', {},
    `${file.name} is password-protected. `,
    onSwitchToDecrypt ? h('button', {
      type: 'button',
      class: 'pdf-inline-link',
      onclick: () => {
        onClose();
        onSwitchToDecrypt(file);
      },
    }, 'Open in Decrypt PDF') : null,
  );
}

/** Standard Kodabra popup to pick or drop a PDF or page images before opening the editor. */
export function showRestoreDialog(_app, _dialogHelper, onSwitchToDecrypt) {
  let busy = false;
  const picker = h('input', {
    hidden: true,
    type: 'file',
    multiple: true,
    accept: '.pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp',
  });
  const drop = h('button', {
    type: 'button',
    class: 'pdf-choose empty',
    onclick: () => picker.click(),
  },
    h('span', { html: icon('folder') }),
    h('strong', {}, 'Choose a PDF or images'),
    h('small', {}, 'PDF, PNG, JPEG, or WebP · or drop files here'),
  );
  const message = h('div', { role: 'alert' });
  const body = h('div', { class: 'pdf-action' },
    h('div', { class: 'hint' }, 'Straighten pages, soften shadows, and even out margins locally. Your originals stay unchanged.'),
    picker,
    drop,
    message,
  );

  const { el } = modal({
    title: 'Restore scans',
    body,
    width: 520,
    actions: [{ label: 'Cancel', cls: 'ghost' }],
  });
  const overlay = el.parentElement;
  el.classList.add('pdf-workshop');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Restore scans');

  const closeModal = () => overlay.remove();

  async function accept(files) {
    if (busy || !files.length) return;
    busy = true;
    drop.disabled = true;
    message.textContent = `Opening ${files[0].name}…`;
    try {
      const loaded = await loadRestoreSource(files);
      if (!el.isConnected) {
        if (loaded.pdfTask) void loaded.pdfTask.destroy().catch(() => {});
        return;
      }
      if (loaded.encryptedFile) {
        message.replaceChildren(encryptedAlert(loaded.encryptedFile, closeModal, onSwitchToDecrypt));
        return;
      }
      closeModal();
      openRestoreEditor(loaded, onSwitchToDecrypt);
    } catch (error) {
      message.textContent = error?.message || 'Could not open this file.';
    } finally {
      busy = false;
      drop.disabled = false;
    }
  }

  picker.onchange = () => { void accept([...picker.files]); picker.value = ''; };
  for (const event of ['dragenter', 'dragover', 'drop']) {
    overlay.addEventListener(event, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (event === 'drop') void accept([...e.dataTransfer.files]);
    });
  }
  drop.focus({ preventScroll: true });
}

/** Kodabra-native full-workspace scan restoration editor. */
function openRestoreEditor(initial, onSwitchToDecrypt) {
  document.querySelector('.restore-studio')?.remove();
  const prevFocus = document.activeElement;

  let destroyed = false;
  let sourceKind = initial.sourceKind;
  let pdfDoc = initial.pdfDoc;
  let pdfTask = initial.pdfTask;
  let imageFiles = initial.imageFiles;
  let sourceName = initial.sourceName;
  let pageCount = initial.pageCount;
  let currentIndex = 0;
  let viewMode = 'compare';
  let prevViewBeforeCrop = 'compare';
  let splitPct = 50;
  let gridOpen = false;
  let panelOpen = false;
  let cropMode = false;
  let draftCrop = { x: 0, y: 0, w: 1, h: 1 };
  let outputFormat = 'pdf';
  let busy = false;
  let previewSeq = 0;
  let previewTimer = 0;
  let thumbSeq = 0;
  let options = normalizeRestoreOptions(PAPERO_DEFAULTS);
  let analyses = [];
  let overrides = [];
  let crops = [];
  let thumbUrls = [];
  let previewOriginal = null;
  let previewPageIndex = -1;
  let uncroppedRestored = null;
  let previewRestored = null;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let dragDepth = 0;
  let docAspect = 0.72;

  const picker = h('input', {
    hidden: true,
    type: 'file',
    multiple: true,
    accept: '.pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp',
  });

  // --- Kodabra-native Topbar ---
  const backBtn = ib('left', 'Back to Library', closeStudio, { 'aria-label': 'Back to Library' });
  const gridBtn = ib('grid', 'All pages', () => setGridOpen(!gridOpen), {
    'aria-label': 'All pages',
    'aria-pressed': 'false',
    hidden: pageCount <= 1,
  });
  const docTitle = h('span', {}, sourceName);
  const docSub = h('span', { class: 'doc-subtitle' }, '');
  const titleWrap = h('div', { class: 'doc-title', title: sourceName }, docTitle, docSub);

  const viewButtons = VIEW_META.map(({ mode, icon: ic, label }) => ib(ic, label, () => setViewMode(mode), {
    'aria-label': label,
    'aria-pressed': String(mode === viewMode),
    class: 'ib' + (mode === viewMode ? ' on' : ''),
  }));
  const viewsGroup = h('div', { class: 'group', role: 'group', 'aria-label': 'Comparison view' }, viewButtons);

  const zoomOutBtn = ib('zoom-out', 'Zoom out', () => stepZoom(-1), { 'aria-label': 'Zoom out' });
  const zoomLabelBtn = h('button', {
    type: 'button',
    class: 'zoom-val',
    title: 'Zoom presets (double-click for custom)',
    onclick: (e) => openZoomMenu(e.currentTarget),
    ondblclick: () => editCustomZoom(),
  }, '100%');
  const zoomInBtn = ib('zoom-in', 'Zoom in', () => stepZoom(1), { 'aria-label': 'Zoom in' });
  const zoomGroup = h('div', { class: 'group', role: 'group', 'aria-label': 'Zoom' }, zoomOutBtn, zoomLabelBtn, zoomInBtn);

  const cropBtn = ib('crop', 'Crop page', () => (cropMode ? exitCropMode(false) : enterCropMode()), {
    'aria-label': 'Crop page',
    'aria-pressed': 'false',
  });
  const openAnotherBtn = ib('folder', 'Open another PDF or images', () => picker.click(), { 'aria-label': 'Open another PDF or images' });
  const adjustBtn = h('button', {
    type: 'button',
    class: 'btn restore-btn-adjust',
    'aria-expanded': 'false',
    'aria-controls': 'restore-adjust-drawer',
    html: `${icon('settings')}<span>Adjust</span>`,
    onclick: () => setPanelOpen(!panelOpen),
  });
  const exportLabel = h('span', {}, 'Save PDF');
  const exportBtn = h('button', {
    type: 'button',
    class: 'btn primary',
    html: icon('download'),
    onclick: () => { void runExport(); },
  }, exportLabel);

  const topbar = h('header', { class: 'restore-topbar' },
    h('div', { class: 'tb-left' }, backBtn, gridBtn, titleWrap),
    h('div', { class: 'tb-center' }, viewsGroup, h('span', { class: 'sep', 'aria-hidden': 'true' }), zoomGroup, h('span', { class: 'sep', 'aria-hidden': 'true' }), cropBtn),
    h('div', { class: 'tb-right' }, openAnotherBtn, adjustBtn, exportBtn),
  );

  // --- Crop Overlay (mounted inside afterPaper while cropMode is active) ---
  const cropBox = h('div', { class: 'restore-crop-box' },
    h('div', { class: 'restore-crop-grid', 'aria-hidden': 'true' }),
    ...CROP_HANDLES.map((dir) => h('div', { class: `restore-crop-h ${dir}`, 'data-dir': dir })),
  );
  const cropLayer = h('div', { class: 'restore-crop-layer', hidden: true }, cropBox);

  const cropSizeReadout = h('span', { class: 'restore-crop-size' }, '100% × 100%');
  const cropApplyAllBtn = h('button', {
    type: 'button',
    class: 'btn',
    hidden: pageCount <= 1,
    onclick: () => exitCropMode(true, true),
  }, 'Apply to all');
  const cropBar = h('div', { class: 'restore-crop-bar', hidden: true, role: 'toolbar', 'aria-label': 'Crop controls' },
    cropSizeReadout,
    h('button', { type: 'button', class: 'btn ghost', onclick: () => { draftCrop = { x: 0, y: 0, w: 1, h: 1 }; paintCropBox(); } }, 'Reset'),
    h('button', { type: 'button', class: 'btn ghost', onclick: () => exitCropMode(false) }, 'Cancel'),
    cropApplyAllBtn,
    h('button', { type: 'button', class: 'btn primary', onclick: () => exitCropMode(true, false) }, 'Apply'),
  );

  // --- Stage ---
  const beforeSheet = h('div', { class: 'restore-sheet' });
  const afterSheet = h('div', { class: 'restore-sheet' });
  const beforePaper = h('div', { class: 'restore-paper' },
    h('div', { class: 'restore-label' }, 'Original'),
    beforeSheet,
  );
  const afterPaper = h('div', { class: 'restore-paper' },
    h('div', { class: 'restore-label' }, 'Restored'),
    afterSheet,
    cropLayer,
  );

  // --- Reliable Pointer-Captured Split Slider ---
  const handle = h('div', {
    class: 'restore-handle',
    role: 'slider',
    tabindex: '0',
    'aria-label': 'Original and restored divider position',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '50',
  },
    h('i', { 'aria-hidden': 'true' }),
    h('span', { 'aria-hidden': 'true', html: SPLIT_HANDLE_SVG }),
  );
  const splitOverlay = h('div', { class: 'restore-split-overlay' }, handle);

  const spread = h('div', {
    class: 'restore-spread',
    'data-mode': viewMode,
    'data-ready': 'false',
    style: { '--split': '50%', '--page-aspect': String(docAspect) },
  }, beforePaper, afterPaper, splitOverlay);

  const stageNote = h('div', { class: 'restore-stage-busy', hidden: true }, 'Restoring…');
  const stageFrame = h('div', { class: 'restore-frame' }, spread, stageNote);
  const stage = h('div', { class: 'restore-stage', 'data-compare': 'true', 'data-zoomed': 'false' }, stageFrame, cropBar);

  function setSplitPercent(pct) {
    splitPct = Math.max(0, Math.min(100, Number(pct)));
    spread.style.setProperty('--split', `${splitPct.toFixed(2)}%`);
    handle.setAttribute('aria-valuenow', String(Math.round(splitPct)));
  }

  let splitDragId = null;
  const updateSplitFromEvent = (e) => {
    const r = splitOverlay.getBoundingClientRect();
    if (!r.width) return;
    setSplitPercent(((e.clientX - r.left) / r.width) * 100);
  };
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    splitDragId = e.pointerId;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-drag');
    updateSplitFromEvent(e);
  });
  handle.addEventListener('pointermove', (e) => {
    if (splitDragId !== e.pointerId) return;
    e.preventDefault();
    updateSplitFromEvent(e);
  });
  const endSplitDrag = (e) => {
    if (splitDragId !== e.pointerId) return;
    splitDragId = null;
    handle.classList.remove('is-drag');
  };
  handle.addEventListener('pointerup', endSplitDrag);
  handle.addEventListener('pointercancel', endSplitDrag);
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); setSplitPercent(splitPct - step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); setSplitPercent(splitPct + step); }
    else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); setSplitPercent(0); }
    else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); setSplitPercent(100); }
  });

  // --- Grid View ---
  const gridView = h('div', { class: 'restore-grid', hidden: true, 'aria-label': 'All pages' });

  // --- Bottom Filmstrip Statusbar ---
  const prevBtn = ib('left', 'Previous page', () => goToPage(currentIndex - 1), { 'aria-label': 'Previous page' });
  const nextBtn = ib('right', 'Next page', () => goToPage(currentIndex + 1), { 'aria-label': 'Next page' });
  const strip = h('div', { class: 'restore-strip', role: 'list', 'aria-label': 'Pages' });
  const statusbar = h('footer', { class: 'restore-statusbar', hidden: pageCount <= 1 }, prevBtn, strip, nextBtn);

  // --- Slide-Over Adjust Drawer (hidden by default) ---
  const showGuides = () => { spread.dataset.guides = 'true'; };
  const hideGuides = () => { delete spread.dataset.guides; };

  const sldAngle = rangeRow('Angle', -10, 10, 0.1, 0, '°', (v) => {
    overrides[currentIndex] = { ...(overrides[currentIndex] || {}), angle: v };
    updateThumbDots(currentIndex);
    schedulePreview();
  }, { onDragStart: showGuides, onDragEnd: hideGuides });

  const sldShift = rangeRow('Horizontal shift', -15, 15, 0.5, 0, '%', (v) => {
    overrides[currentIndex] = { ...(overrides[currentIndex] || {}), shift: v };
    updateThumbDots(currentIndex);
    schedulePreview();
  }, { onDragStart: showGuides, onDragEnd: hideGuides });

  const drawerCropResetBtn = h('button', {
    type: 'button',
    class: 'btn ghost restore-reset',
    hidden: true,
    onclick: () => clearPageCrop(currentIndex),
  }, 'Reset crop');
  const drawerCropBtn = h('button', {
    type: 'button',
    class: 'btn',
    html: `${icon('crop')}<span>Crop page</span>`,
    onclick: () => enterCropMode(),
  });

  const swStraighten = switchRow('Straighten', options.straighten, (v) => {
    options = normalizeRestoreOptions({ ...options, straighten: v });
    schedulePreview();
  });
  const swCenter = switchRow('Center margins', options.center, (v) => {
    options = normalizeRestoreOptions({ ...options, center: v });
    schedulePreview();
  });
  const swMatch = switchRow('Match margins across pages', options.match, (v) => {
    options = normalizeRestoreOptions({ ...options, match: v });
  });
  const swClean = switchRow('Clean shadows', options.clean, (v) => {
    options = normalizeRestoreOptions({ ...options, clean: v });
    sldStrength.input.disabled = !v;
    schedulePreview();
  });
  const swShowThrough = switchRow('Reduce show-through', options.showThrough, (v) => {
    options = normalizeRestoreOptions({ ...options, showThrough: v });
    schedulePreview();
  });

  const sldStrength = rangeRow('Cleanup strength', 0, 100, 1, options.strength, '%', (v) => {
    options = normalizeRestoreOptions({ ...options, strength: v });
    schedulePreview();
  });
  const sldContrast = rangeRow('Contrast', 0, 100, 1, options.contrast, '%', (v) => {
    options = normalizeRestoreOptions({ ...options, contrast: v });
    schedulePreview();
  });
  const sldDeyellow = rangeRow('Reduce yellowing', 0, 100, 1, options.deyellow, '%', (v) => {
    options = normalizeRestoreOptions({ ...options, deyellow: v });
    schedulePreview();
  });
  const sldSharpen = rangeRow('Sharpen', 0, 100, 1, options.sharpen, '%', (v) => {
    options = normalizeRestoreOptions({ ...options, sharpen: v });
    schedulePreview();
  });

  const btnFmtPdf = h('button', { type: 'button', 'aria-pressed': 'true', onclick: () => setFormat('pdf') }, 'PDF');
  const btnFmtPng = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => setFormat('png') }, 'PNG image');
  const formatSection = h('section', { class: 'restore-sec', hidden: !(sourceKind === 'images' && pageCount === 1) },
    h('div', { class: 'restore-sec-head' }, h('h3', {}, 'Export as')),
    h('div', { class: 'pdf-choices', role: 'group', 'aria-label': 'Output format' }, btnFmtPdf, btnFmtPng),
  );

  const drawerAlert = h('div', { class: 'restore-alert', role: 'alert', hidden: true });

  const drawer = h('aside', { class: 'restore-drawer', id: 'restore-adjust-drawer', 'aria-label': 'Adjustments' },
    h('header', { class: 'restore-drawer-head' },
      h('h2', {}, 'Adjust'),
      ib('x', 'Close adjustments', () => setPanelOpen(false), { 'aria-label': 'Close adjustments' }),
    ),
    h('div', { class: 'restore-drawer-body' },
      drawerAlert,
      h('section', { class: 'restore-sec' },
        h('div', { class: 'restore-sec-head' },
          h('h3', {}, 'This page'),
          h('button', {
            type: 'button',
            class: 'btn ghost restore-reset',
            onclick: () => resetPageAdjustments(currentIndex),
          }, 'Reset'),
        ),
        sldAngle.el,
        sldShift.el,
        h('div', { class: 'restore-crop-actions' }, drawerCropBtn, drawerCropResetBtn),
      ),
      h('section', { class: 'restore-sec' },
        h('div', { class: 'restore-sec-head' },
          h('h3', {}, 'Page layout'),
          h('button', {
            type: 'button',
            class: 'btn ghost restore-reset',
            onclick: () => {
              options = normalizeRestoreOptions({
                ...options,
                straighten: PAPERO_DEFAULTS.straighten,
                center: PAPERO_DEFAULTS.center,
                match: PAPERO_DEFAULTS.match,
              });
              swStraighten.setChecked(options.straighten);
              swCenter.setChecked(options.center);
              swMatch.setChecked(options.match);
              schedulePreview();
            },
          }, 'Reset'),
        ),
        swStraighten.el,
        swCenter.el,
        swMatch.el,
      ),
      h('section', { class: 'restore-sec' },
        h('div', { class: 'restore-sec-head' },
          h('h3', {}, 'Cleanup & tone'),
          h('button', {
            type: 'button',
            class: 'btn ghost restore-reset',
            onclick: () => {
              options = normalizeRestoreOptions({
                ...options,
                clean: PAPERO_DEFAULTS.clean,
                showThrough: PAPERO_DEFAULTS.showThrough,
                strength: PAPERO_DEFAULTS.strength,
                contrast: PAPERO_DEFAULTS.contrast,
                deyellow: PAPERO_DEFAULTS.deyellow,
                sharpen: PAPERO_DEFAULTS.sharpen,
              });
              swClean.setChecked(options.clean);
              swShowThrough.setChecked(options.showThrough);
              sldStrength.input.disabled = !options.clean;
              sldStrength.setValue(options.strength);
              sldContrast.setValue(options.contrast);
              sldDeyellow.setValue(options.deyellow);
              sldSharpen.setValue(options.sharpen);
              schedulePreview();
            },
          }, 'Reset'),
        ),
        swClean.el,
        swShowThrough.el,
        sldStrength.el,
        sldContrast.el,
        sldDeyellow.el,
        sldSharpen.el,
      ),
      formatSection,
    ),
  );

  const dropOverlay = h('div', { class: 'home-drop-overlay restore-drop-overlay', 'aria-hidden': 'true' },
    h('div', { class: 'home-drop-card' },
      h('span', { html: icon('folder') }),
      h('strong', {}, 'Drop to restore'),
      h('span', {}, 'PDF, PNG, JPEG, or WebP'),
    ),
  );

  const workspace = h('div', { class: 'restore-workspace' }, stage, gridView, statusbar);
  const body = h('div', { class: 'restore-body' }, workspace, drawer);
  const studio = h('section', {
    class: 'restore-studio',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Restore scans',
    'data-panel': 'false',
    'data-drag': 'false',
    'data-crop': 'false',
  }, picker, topbar, body, dropOverlay);

  // --- Helpers ---
  function setAlert(content) {
    if (!content) {
      drawerAlert.hidden = true;
      drawerAlert.replaceChildren();
      return;
    }
    drawerAlert.hidden = false;
    drawerAlert.replaceChildren(content);
    if (!panelOpen) setPanelOpen(true);
  }

  function updateSubtitle() {
    const analysis = analyses[currentIndex];
    const cropped = hasActiveCrop(crops[currentIndex]);
    const parts = [];
    if (pageCount > 1) parts.push(`Page ${currentIndex + 1} of ${pageCount}`);
    if (cropMode) parts.push('Cropping');
    else if (cropped) parts.push('Cropped');
    else if (hasManualOverride(overrides[currentIndex])) parts.push('Adjusted');
    else if (analysis?.review) parts.push('Check alignment');
    else if (analysis) parts.push('Auto-restored');
    else parts.push(sourceKind === 'pdf' ? `${pageCount} ${pageCount === 1 ? 'page' : 'pages'}` : `${pageCount} ${pageCount === 1 ? 'image' : 'images'}`);
    docSub.textContent = parts.join(' · ');
    cropBtn.classList.toggle('has-crop', cropped && !cropMode);
    drawerCropResetBtn.hidden = !cropped;
  }

  function setViewMode(mode) {
    if (!VIEW_MODES.includes(mode)) return;
    if (cropMode) exitCropMode(false);
    viewMode = mode;
    const idx = VIEW_MODES.indexOf(mode);
    viewButtons.forEach((btn, i) => {
      btn.classList.toggle('on', i === idx);
      btn.setAttribute('aria-pressed', String(i === idx));
    });
    spread.dataset.mode = mode;
    stage.dataset.compare = String(mode === 'compare');
    setZoom(1);
  }

  function setPanelOpen(on) {
    panelOpen = Boolean(on);
    studio.dataset.panel = String(panelOpen);
    adjustBtn.classList.toggle('on', panelOpen);
    adjustBtn.setAttribute('aria-expanded', String(panelOpen));
  }

  function setGridOpen(on) {
    if (cropMode) exitCropMode(false);
    gridOpen = Boolean(on) && pageCount > 1;
    stage.hidden = gridOpen;
    gridView.hidden = !gridOpen;
    statusbar.hidden = gridOpen || pageCount <= 1;
    gridBtn.classList.toggle('on', gridOpen);
    gridBtn.setAttribute('aria-pressed', String(gridOpen));
    viewsGroup.hidden = gridOpen;
    zoomGroup.hidden = gridOpen;
    cropBtn.hidden = gridOpen;
    if (gridOpen) {
      gridView.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }

  function setFormat(fmt) {
    outputFormat = fmt === 'png' ? 'png' : 'pdf';
    btnFmtPdf.setAttribute('aria-pressed', String(outputFormat === 'pdf'));
    btnFmtPng.setAttribute('aria-pressed', String(outputFormat === 'png'));
    exportLabel.textContent = outputFormat === 'png' ? 'Save PNG' : 'Save PDF';
  }

  // --- Custom Zoom ---
  function applyZoomTransform() {
    const transform = Math.abs(zoom - 1) < 0.001 && panX === 0 && panY === 0
      ? ''
      : `translate(${panX}px, ${panY}px) scale(${zoom})`;
    for (const sheet of [beforeSheet, afterSheet]) {
      const c = sheet.firstElementChild;
      if (c) c.style.transform = transform;
    }
    stage.dataset.zoomed = String(zoom > 1.001);
    zoomLabelBtn.textContent = `${Math.round(zoom * 100)}%`;
    zoomOutBtn.disabled = zoom <= 0.251;
    zoomInBtn.disabled = zoom >= 4.999;
  }

  function setZoom(next) {
    zoom = clampZoom(next);
    if (zoom <= 1) {
      panX = 0;
      panY = 0;
    }
    applyZoomTransform();
  }

  function stepZoom(dir) {
    if (dir > 0) {
      const next = ZOOM_STEPS.find((s) => s > zoom + 0.01) ?? 5;
      setZoom(next);
    } else {
      const next = [...ZOOM_STEPS].reverse().find((s) => s < zoom - 0.01) ?? 0.25;
      setZoom(next);
    }
  }

  function editCustomZoom() {
    if (zoomGroup.querySelector('.restore-zoom-input')) return;
    const input = h('input', {
      type: 'text',
      class: 'inp restore-zoom-input',
      value: String(Math.round(zoom * 100)),
      'aria-label': 'Custom zoom percentage (25 to 500)',
      inputmode: 'decimal',
    });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit) {
        const parsed = parseCustomZoom(input.value);
        if (parsed == null) toast('Enter a zoom percentage between 25% and 500%.');
        else setZoom(parsed);
      }
      input.replaceWith(zoomLabelBtn);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    zoomLabelBtn.replaceWith(input);
    input.focus();
    input.select();
  }

  function openZoomMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    const presets = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
    const items = [
      { icon: 'fit-p', label: 'Fit page (100%)', kbd: 'Ctrl+0', on: Math.abs(zoom - 1) < 0.005, run: () => setZoom(1) },
      '-',
      ...presets.map((z) => ({
        icon: 'search',
        label: `${Math.round(z * 100)}%`,
        on: Math.abs(zoom - z) < 0.005,
        run: () => setZoom(z),
      })),
      '-',
      { icon: 'edit', label: 'Custom zoom…', run: () => editCustomZoom() },
    ];
    const menu = showMenu(r.left, r.bottom + 6, items);
    menu?.classList.add('pdf-zoom-menu');
  }

  // Ctrl/Cmd + Wheel smooth zoom
  stage.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey) || cropMode) return;
    e.preventDefault();
    const next = zoom * Math.exp(-e.deltaY * 0.0025);
    setZoom(next);
  }, { passive: false });

  // --- Free Crop Tool ---
  function paintCropBox() {
    cropBox.style.left = `${(draftCrop.x * 100).toFixed(2)}%`;
    cropBox.style.top = `${(draftCrop.y * 100).toFixed(2)}%`;
    cropBox.style.width = `${(draftCrop.w * 100).toFixed(2)}%`;
    cropBox.style.height = `${(draftCrop.h * 100).toFixed(2)}%`;
    cropSizeReadout.textContent = `${Math.round(draftCrop.w * 100)}% × ${Math.round(draftCrop.h * 100)}%`;
  }

  function applyDisplayedRestored() {
    if (!uncroppedRestored) return;
    if (cropMode) {
      if (previewRestored && previewRestored !== uncroppedRestored) releaseCanvas(previewRestored);
      previewRestored = uncroppedRestored;
      afterSheet.replaceChildren(uncroppedRestored);
      docAspect = uncroppedRestored.width / uncroppedRestored.height;
    } else {
      const next = hasActiveCrop(crops[currentIndex])
        ? cropCanvas(uncroppedRestored, crops[currentIndex])
        : uncroppedRestored;
      if (previewRestored && previewRestored !== uncroppedRestored && previewRestored !== next) {
        releaseCanvas(previewRestored);
      }
      previewRestored = next;
      afterSheet.replaceChildren(next);
      docAspect = next.width / next.height;
      paintThumb(currentIndex, canvasToThumbUrl(next), docAspect);
    }
    spread.style.setProperty('--page-aspect', String(docAspect));
    spread.dataset.ready = 'true';
    applyZoomTransform();
    updateThumbDots(currentIndex);
    updateSubtitle();
  }

  function enterCropMode() {
    if (!uncroppedRestored || cropMode) return;
    if (gridOpen) setGridOpen(false);
    prevViewBeforeCrop = viewMode;
    cropMode = true;
    studio.dataset.crop = 'true';
    spread.dataset.mode = 'single';
    stage.dataset.compare = 'false';
    setZoom(1);
    cropBtn.classList.add('on');
    cropBtn.setAttribute('aria-pressed', 'true');
    cropLayer.hidden = false;
    cropBar.hidden = false;
    cropApplyAllBtn.hidden = pageCount <= 1;
    const existing = normalizeCrop(crops[currentIndex]);
    draftCrop = existing ? { ...existing } : { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
    applyDisplayedRestored();
    paintCropBox();
  }

  function exitCropMode(commit, applyAll = false) {
    if (!cropMode) return;
    cropMode = false;
    studio.dataset.crop = 'false';
    cropLayer.hidden = true;
    cropBar.hidden = true;
    cropBtn.classList.remove('on');
    cropBtn.setAttribute('aria-pressed', 'false');
    if (commit) {
      const norm = normalizeCrop(draftCrop);
      if (applyAll) {
        for (let i = 0; i < pageCount; i++) {
          crops[i] = norm ? { ...norm } : null;
          updateThumbDots(i);
        }
        toast(norm ? 'Applied crop to all pages.' : 'Cleared crop on all pages.');
      } else {
        crops[currentIndex] = norm;
      }
    }
    spread.dataset.mode = prevViewBeforeCrop;
    stage.dataset.compare = String(prevViewBeforeCrop === 'compare');
    applyDisplayedRestored();
  }

  function clearPageCrop(index) {
    crops[index] = null;
    updateThumbDots(index);
    if (index === currentIndex) applyDisplayedRestored();
    toast(`Cleared crop on page ${index + 1}.`);
  }

  function resetPageAdjustments(index) {
    delete overrides[index];
    crops[index] = null;
    updateThumbDots(index);
    if (index === currentIndex) {
      syncManualControls();
      schedulePreview();
    }
    toast(`Reset adjustments for page ${index + 1}.`);
  }

  // Interactive crop drag / resize / draw-new
  let cropDrag = null;
  cropLayer.addEventListener('pointerdown', (e) => {
    if (!cropMode || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    const r = cropLayer.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const px = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const py = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    const handleEl = e.target.closest('.restore-crop-h');
    const insideBox = e.target.closest('.restore-crop-box');
    const mode = handleEl ? handleEl.dataset.dir : insideBox ? 'move' : 'draw';
    cropDrag = { id: e.pointerId, mode, sx: px, sy: py, start: { ...draftCrop }, rect: r };
    cropLayer.setPointerCapture(e.pointerId);
  });
  cropLayer.addEventListener('pointermove', (e) => {
    if (!cropDrag || e.pointerId !== cropDrag.id) return;
    const { rect, sx, sy, start, mode } = cropDrag;
    const px = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const py = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const dx = px - sx;
    const dy = py - sy;
    const minS = 0.05;
    if (mode === 'draw') {
      const x = Math.min(sx, px);
      const y = Math.min(sy, py);
      draftCrop = { x, y, w: Math.max(minS, Math.abs(dx)), h: Math.max(minS, Math.abs(dy)) };
      draftCrop.w = Math.min(draftCrop.w, 1 - draftCrop.x);
      draftCrop.h = Math.min(draftCrop.h, 1 - draftCrop.y);
    } else if (mode === 'move') {
      draftCrop = {
        x: Math.max(0, Math.min(1 - start.w, start.x + dx)),
        y: Math.max(0, Math.min(1 - start.h, start.y + dy)),
        w: start.w,
        h: start.h,
      };
    } else {
      let left = start.x;
      let right = start.x + start.w;
      let top = start.y;
      let bottom = start.y + start.h;
      if (mode.includes('w')) left = Math.max(0, Math.min(right - minS, start.x + dx));
      if (mode.includes('e')) right = Math.min(1, Math.max(left + minS, start.x + start.w + dx));
      if (mode.includes('n')) top = Math.max(0, Math.min(bottom - minS, start.y + dy));
      if (mode.includes('s')) bottom = Math.min(1, Math.max(top + minS, start.y + start.h + dy));
      draftCrop = { x: left, y: top, w: right - left, h: bottom - top };
    }
    paintCropBox();
  });
  const endCropDrag = (e) => {
    if (!cropDrag || e.pointerId !== cropDrag.id) return;
    cropDrag = null;
  };
  cropLayer.addEventListener('pointerup', endCropDrag);
  cropLayer.addEventListener('pointercancel', endCropDrag);

  function syncManualControls() {
    const ov = overrides[currentIndex] || {};
    sldAngle.setValue(ov.angle ?? 0);
    sldShift.setValue(ov.shift ?? 0);
  }

  function goToPage(index) {
    if (!pageCount || index < 0 || index >= pageCount) return;
    if (cropMode) exitCropMode(false);
    currentIndex = index;
    if (gridOpen) setGridOpen(false);
    setZoom(1);
    syncManualControls();
    updateActiveThumb();
    updateSubtitle();
    void renderPreview();
  }

  // --- Pointer Zoom & Pan (never steals split handle or crop layer) ---
  let panState = null;
  stageFrame.addEventListener('pointerdown', (e) => {
    if (cropMode || e.button !== 0 || !e.isPrimary) return;
    if (e.target.closest('.restore-handle, .restore-crop-layer, .restore-crop-bar, button, input')) return;
    if (!e.target.closest('.restore-sheet')) return;
    panState = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: panX, oy: panY, moved: false };
    stageFrame.setPointerCapture(e.pointerId);
  });
  stageFrame.addEventListener('pointermove', (e) => {
    if (!panState || e.pointerId !== panState.id) return;
    const dx = e.clientX - panState.sx;
    const dy = e.clientY - panState.sy;
    if (!panState.moved && Math.hypot(dx, dy) < 4) return;
    panState.moved = true;
    if (zoom > 1.001) {
      panX = panState.ox + dx;
      panY = panState.oy + dy;
      applyZoomTransform();
    }
  });
  const endPan = (e) => {
    if (!panState || e.pointerId !== panState.id) return;
    const wasMoved = panState.moved;
    panState = null;
    if (!wasMoved) setZoom(Math.abs(zoom - 1) > 0.01 ? 1 : 2);
  };
  stageFrame.addEventListener('pointerup', endPan);
  stageFrame.addEventListener('pointercancel', endPan);

  // --- Copy / Save Single Page ---
  async function copyCurrentPage() {
    if (!previewRestored) return;
    try {
      const blob = await canvasToBlob(previewRestored, 'image/png');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast('Copied restored page to clipboard.');
    } catch {
      toast('Could not copy page image.');
    }
  }

  async function saveCurrentPagePng() {
    if (!previewRestored) return;
    try {
      const blob = await canvasToBlob(previewRestored, 'image/png');
      const base = String(sourceName || 'scan').replace(/\.(pdf|png|jpe?g|webp)$/i, '');
      const name = pageCount > 1 ? `${base}-page-${currentIndex + 1}-restored.png` : `${base}-restored.png`;
      downloadBlob(blob, name);
      toast('Saved ' + name);
    } catch {
      toast('Could not save page image.');
    }
  }

  // --- Context Menu ---
  studio.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const thumbBtn = e.target.closest?.('button[data-page-idx]');
    if (thumbBtn) {
      const idx = Number(thumbBtn.dataset.pageIdx);
      const edited = hasManualOverride(overrides[idx], crops[idx]);
      showMenu(e.clientX, e.clientY, [
        ...(idx !== currentIndex ? [{ icon: 'pages', label: `Go to page ${idx + 1}`, run: () => goToPage(idx) }] : []),
        { icon: 'crop', label: `Crop page ${idx + 1}`, run: () => { if (idx !== currentIndex) goToPage(idx); setTimeout(() => enterCropMode(), 80); } },
        ...(edited ? ['-', { icon: 'rotate', label: `Reset page ${idx + 1} adjustments`, run: () => resetPageAdjustments(idx) }] : []),
      ]);
      return;
    }
    if (!e.target.closest('.restore-stage')) return;
    const hasEdit = hasManualOverride(overrides[currentIndex], crops[currentIndex]);
    const hasCrop = hasActiveCrop(crops[currentIndex]);
    showMenu(e.clientX, e.clientY, [
      ...VIEW_META.map(({ mode, icon: ic, label }) => ({
        icon: ic,
        label,
        on: !cropMode && viewMode === mode,
        run: () => setViewMode(mode),
      })),
      '-',
      cropMode
        ? { icon: 'x', label: 'Cancel crop', run: () => exitCropMode(false) }
        : { icon: 'crop', label: 'Crop page', run: () => enterCropMode() },
      ...(hasCrop && !cropMode ? [{ icon: 'rotate', label: 'Reset crop', run: () => clearPageCrop(currentIndex) }] : []),
      { icon: 'settings', label: 'Adjustments', on: panelOpen, run: () => setPanelOpen(!panelOpen) },
      ...(hasEdit ? [{ icon: 'rotate', label: 'Reset page adjustments', run: () => resetPageAdjustments(currentIndex) }] : []),
      '-',
      { icon: 'zoom-in', label: 'Zoom in', run: () => stepZoom(1) },
      { icon: 'zoom-out', label: 'Zoom out', run: () => stepZoom(-1) },
      { icon: 'edit', label: 'Custom zoom…', run: () => editCustomZoom() },
      ...(Math.abs(zoom - 1) > 0.005 ? [{ icon: 'fit-p', label: 'Reset zoom (100%)', kbd: 'Ctrl+0', run: () => setZoom(1) }] : []),
      ...(pageCount > 1 ? [
        '-',
        ...(currentIndex > 0 ? [{ icon: 'left', label: 'Previous page', run: () => goToPage(currentIndex - 1) }] : []),
        ...(currentIndex < pageCount - 1 ? [{ icon: 'right', label: 'Next page', run: () => goToPage(currentIndex + 1) }] : []),
        { icon: 'grid', label: 'All pages', run: () => setGridOpen(true) },
      ] : []),
      '-',
      { icon: 'copy', label: 'Copy restored page', run: () => { void copyCurrentPage(); } },
      { icon: 'image', label: 'Save page as PNG', run: () => { void saveCurrentPagePng(); } },
      { icon: 'download', label: 'Save restored PDF', run: () => { void runExport(); } },
    ]);
  });

  // --- Thumbnails (Strip + Grid) ---
  function buildThumbShells() {
    strip.replaceChildren();
    gridView.replaceChildren();
    for (let i = 0; i < pageCount; i++) {
      strip.append(h('button', {
        type: 'button',
        role: 'listitem',
        'data-page-idx': i,
        'aria-label': `Page ${i + 1}`,
        onclick: () => goToPage(i),
      }, h('span', { 'data-placeholder': 'true' }), h('small', {}, String(i + 1))));

      gridView.append(h('button', {
        type: 'button',
        'data-page-idx': i,
        'aria-label': `Page ${i + 1}`,
        onclick: () => goToPage(i),
      }, h('span', { 'data-placeholder': 'true' }), h('small', {}, `Page ${i + 1}`)));
    }
    updateActiveThumb();
  }

  function updateThumbDots(index) {
    const edited = hasManualOverride(overrides[index], crops[index]);
    for (const host of [strip, gridView]) {
      const box = host.querySelector(`[data-page-idx="${index}"] > span`);
      if (box) box.dataset.edited = edited ? 'true' : 'false';
    }
  }

  function updateActiveThumb() {
    prevBtn.disabled = currentIndex <= 0;
    nextBtn.disabled = currentIndex >= pageCount - 1;
    for (const host of [strip, gridView]) {
      for (const btn of host.querySelectorAll('button[data-page-idx]')) {
        const active = Number(btn.dataset.pageIdx) === currentIndex;
        if (active) btn.setAttribute('aria-current', 'true');
        else btn.removeAttribute('aria-current');
      }
    }
    strip.querySelector(`[data-page-idx="${currentIndex}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }

  function paintThumb(index, url, aspect) {
    thumbUrls[index] = url;
    for (const host of [strip, gridView]) {
      const box = host.querySelector(`[data-page-idx="${index}"] > span`);
      if (!box) continue;
      delete box.dataset.placeholder;
      if (aspect) box.style.setProperty('--thumb-aspect', String(aspect));
      let img = box.querySelector('img');
      if (!img) {
        img = document.createElement('img');
        img.alt = '';
        img.draggable = false;
        box.prepend(img);
      }
      img.src = url;
    }
  }

  async function populateThumbnails() {
    const seq = ++thumbSeq;
    for (let i = 0; i < pageCount; i++) {
      if (destroyed || seq !== thumbSeq) return;
      if (thumbUrls[i]) continue;
      try {
        const src = await renderSourcePage(i, THUMB_MAX_H * 2);
        if (destroyed || seq !== thumbSeq) {
          releaseCanvas(src.canvas);
          return;
        }
        const url = canvasToThumbUrl(src.canvas);
        const aspect = src.canvas.width / src.canvas.height;
        releaseCanvas(src.canvas);
        paintThumb(i, url, aspect);
      } catch { /* skip broken thumbnail quietly */ }
      await new Promise((r) => setTimeout(r, 12));
    }
  }

  // --- Preview & Engine ---
  async function renderSourcePage(index, maxEdge = MAX_EDGE) {
    if (sourceKind === 'pdf') return renderPdfPageToCanvas(pdfDoc, index + 1, maxEdge);
    return renderImageToCanvas(imageFiles[index], maxEdge);
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { void renderPreview(); }, 70);
  }

  async function renderPreview() {
    if (destroyed || !pageCount) return;
    const seq = ++previewSeq;
    stageNote.hidden = false;
    setAlert('');
    try {
      const Papero = await loadPapero();
      if (destroyed || seq !== previewSeq) return;
      let sourceCanvas = previewOriginal;
      let ownsSource = false;
      if (!sourceCanvas || previewPageIndex !== currentIndex) {
        const src = await renderSourcePage(currentIndex);
        sourceCanvas = src.canvas;
        ownsSource = true;
      }
      if (destroyed || seq !== previewSeq) {
        if (ownsSource) releaseCanvas(sourceCanvas);
        return;
      }
      if (!analyses[currentIndex]) {
        analyses[currentIndex] = Papero.analyzePage(sourceCanvas);
      }
      const analysis = analyses[currentIndex];
      const layout = Papero.register([analysis])[0];
      const restored = Papero.restore(sourceCanvas, analysis, options, overrides[currentIndex] || {}, layout);
      if (ownsSource) {
        releaseCanvas(previewOriginal);
        previewOriginal = sourceCanvas;
        previewPageIndex = currentIndex;
        beforeSheet.replaceChildren(sourceCanvas);
      }
      if (previewRestored && previewRestored !== uncroppedRestored) releaseCanvas(previewRestored);
      releaseCanvas(uncroppedRestored);
      uncroppedRestored = restored;
      previewRestored = null;
      applyDisplayedRestored();
    } catch (error) {
      if (!destroyed && seq === previewSeq) setAlert(error?.message || 'Could not preview this page.');
    } finally {
      if (!destroyed && seq === previewSeq) stageNote.hidden = true;
    }
  }

  // --- Export ---
  async function runExport() {
    if (busy || !pageCount) return;
    if (cropMode) exitCropMode(true, false);
    busy = true;
    exportBtn.disabled = true;
    openAnotherBtn.disabled = true;
    setAlert('');
    const originalCaption = exportLabel.textContent;
    try {
      const Papero = await loadPapero();
      if (sourceKind === 'images' && pageCount === 1 && outputFormat === 'png') {
        exportLabel.textContent = 'Restoring…';
        const { canvas } = await renderSourcePage(0);
        try {
          const analysis = analyses[0] || Papero.analyzePage(canvas);
          analyses[0] = analysis;
          const layout = Papero.register([analysis])[0];
          const restored = Papero.restore(canvas, analysis, options, overrides[0] || {}, layout);
          const finalCanvas = crops[0] ? cropCanvas(restored, crops[0]) : restored;
          try {
            const blob = await canvasToBlob(finalCanvas, 'image/png');
            const outName = restoredFileName(sourceName, 'png');
            downloadBlob(blob, outName);
            toast('Saved restored image: ' + outName);
          } finally {
            if (finalCanvas !== restored) releaseCanvas(finalCanvas);
            releaseCanvas(restored);
          }
        } finally {
          releaseCanvas(canvas);
        }
        return;
      }

      const sizes = [];
      const pageDims = [];
      const cached = [];
      for (let i = 0; i < pageCount; i++) {
        if (destroyed) return;
        exportLabel.textContent = `Analyzing ${i + 1} / ${pageCount}…`;
        const { canvas, pageW, pageH } = await renderSourcePage(i);
        pageDims[i] = { pageW, pageH };
        sizes[i] = { width: canvas.width, height: canvas.height };
        if (!analyses[i]) analyses[i] = Papero.analyzePage(canvas);
        cached[i] = analyses[i];
        releaseCanvas(canvas);
        if (i % 2 === 0) await new Promise((r) => setTimeout(r, 0));
      }

      const layouts = options.match && pageCount > 1
        ? Papero.register(cached, sizes)
        : cached.map((m) => Papero.register([m])[0]);

      const outDoc = await window.PDFLib.PDFDocument.create();
      for (let i = 0; i < pageCount; i++) {
        if (destroyed) return;
        exportLabel.textContent = `Restoring ${i + 1} / ${pageCount}…`;
        const { canvas } = await renderSourcePage(i);
        let restored = null;
        let finalCanvas = null;
        try {
          restored = Papero.restore(canvas, cached[i], options, overrides[i] || {}, layouts[i]);
          const crop = normalizeCrop(crops[i]);
          finalCanvas = crop ? cropCanvas(restored, crop) : restored;
          const jpegBlob = await canvasToBlob(finalCanvas, 'image/jpeg', 0.92);
          const embedded = await outDoc.embedJpg(new Uint8Array(await jpegBlob.arrayBuffer()));
          const { pageW } = pageDims[i];
          const outW = crop ? pageW * crop.w : pageW;
          const outH = outW / (finalCanvas.width / finalCanvas.height);
          const outPage = outDoc.addPage([outW, outH]);
          outPage.drawImage(embedded, { x: 0, y: 0, width: outW, height: outH });
        } finally {
          if (finalCanvas && finalCanvas !== restored) releaseCanvas(finalCanvas);
          releaseCanvas(restored);
          releaseCanvas(canvas);
        }
        if (i % 2 === 0) await new Promise((r) => setTimeout(r, 0));
      }

      exportLabel.textContent = 'Saving PDF…';
      const outBytes = await outDoc.save();
      const outName = restoredFileName(sourceName, 'pdf');
      downloadBlob(new Blob([outBytes], { type: 'application/pdf' }), outName);
      toast('Saved restored PDF: ' + outName);
    } catch (error) {
      setAlert(error?.message || 'Could not export restored document.');
    } finally {
      busy = false;
      exportBtn.disabled = false;
      openAnotherBtn.disabled = false;
      exportLabel.textContent = originalCaption;
    }
  }

  // --- Replace source while already inside the editor ---
  async function replaceSource(files) {
    if (busy || !files.length) return;
    openAnotherBtn.disabled = true;
    try {
      const loaded = await loadRestoreSource(files);
      if (destroyed) {
        if (loaded.pdfTask) void loaded.pdfTask.destroy().catch(() => {});
        return;
      }
      if (loaded.encryptedFile) {
        setAlert(encryptedAlert(loaded.encryptedFile, closeStudio, onSwitchToDecrypt));
        return;
      }
      if (cropMode) exitCropMode(false);
      cleanupSource();
      sourceKind = loaded.sourceKind;
      pdfDoc = loaded.pdfDoc;
      pdfTask = loaded.pdfTask;
      imageFiles = loaded.imageFiles;
      sourceName = loaded.sourceName;
      pageCount = loaded.pageCount;
      currentIndex = 0;
      analyses = [];
      overrides = [];
      crops = [];
      thumbUrls = [];
      docTitle.textContent = sourceName;
      titleWrap.title = sourceName;
      gridBtn.hidden = pageCount <= 1;
      swMatch.el.hidden = pageCount <= 1;
      const singleImage = sourceKind === 'images' && pageCount === 1;
      formatSection.hidden = !singleImage;
      setFormat(singleImage ? outputFormat : 'pdf');
      setGridOpen(false);
      setViewMode('compare');
      setSplitPercent(50);
      spread.dataset.ready = 'false';
      syncManualControls();
      buildThumbShells();
      updateSubtitle();
      void renderPreview();
      if (pageCount > 1) void populateThumbnails();
    } catch (error) {
      setAlert(error?.message || 'Could not open this file.');
    } finally {
      openAnotherBtn.disabled = false;
    }
  }

  function cleanupSource() {
    ++thumbSeq;
    ++previewSeq;
    clearTimeout(previewTimer);
    if (previewRestored && previewRestored !== uncroppedRestored) releaseCanvas(previewRestored);
    releaseCanvas(uncroppedRestored);
    releaseCanvas(previewOriginal);
    previewOriginal = null;
    previewPageIndex = -1;
    uncroppedRestored = null;
    previewRestored = null;
    beforeSheet.replaceChildren();
    afterSheet.replaceChildren();
    if (pdfTask) {
      void pdfTask.destroy().catch(() => {});
      pdfTask = null;
    }
    pdfDoc = null;
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hideMenu();
      if (cropMode) return exitCropMode(false);
      if (panelOpen) return setPanelOpen(false);
      if (gridOpen) return setGridOpen(false);
      return closeStudio();
    }
    if (e.target.closest?.('input, textarea, select')) return;
    if (cropMode && e.key === 'Enter') {
      e.preventDefault();
      return exitCropMode(true, false);
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      return setZoom(1);
    }
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      return stepZoom(1);
    }
    if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      return stepZoom(-1);
    }
    if (e.key === 'ArrowLeft' && currentIndex > 0) {
      e.preventDefault();
      goToPage(currentIndex - 1);
    } else if (e.key === 'ArrowRight' && currentIndex < pageCount - 1) {
      e.preventDefault();
      goToPage(currentIndex + 1);
    }
  }

  function closeStudio() {
    if (destroyed) return;
    destroyed = true;
    hideMenu();
    cleanupSource();
    removeEventListener('keydown', onKeyDown, true);
    studio.remove();
    prevFocus?.focus?.({ preventScroll: true });
  }

  picker.onchange = () => { void replaceSource([...picker.files]); picker.value = ''; };
  studio.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    studio.dataset.drag = 'true';
  });
  studio.addEventListener('dragover', (e) => e.preventDefault());
  studio.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) studio.dataset.drag = 'false';
  });
  studio.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    studio.dataset.drag = 'false';
    void replaceSource([...e.dataTransfer.files]);
  });

  // Boot editor
  swMatch.el.hidden = pageCount <= 1;
  buildThumbShells();
  updateSubtitle();
  addEventListener('keydown', onKeyDown, true);
  document.body.append(studio);
  void renderPreview();
  if (pageCount > 1) void populateThumbnails();
  backBtn.focus({ preventScroll: true });
}
