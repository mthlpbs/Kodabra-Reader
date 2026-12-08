# kodabra Reader — PDF Editor & eBook Reader (Chrome / Dia / Edge extension, Manifest V3)

## Install (2 minutes)
1. **Download the bundled libraries** (Manifest V3 forbids loading code from the internet, so they must sit inside the folder):
   - Windows: right-click `setup.ps1` → *Run with PowerShell*  (or `powershell -ExecutionPolicy Bypass -File .\setup.ps1`)
   - macOS / Linux: `sh setup.sh`
2. Open `chrome://extensions` (Dia: `dia://extensions`, Edge: `edge://extensions`) → turn on **Developer mode** → **Load unpacked** → pick this folder.
3. Optional: in the extension's **Details**, enable **Allow access to file URLs** so local `file://` PDFs/books open in kodabra automatically.

Libraries fetched by setup: pdf.js 4.10.38 (rendering/text), pdf-lib 1.17.1 (saving edits), Tesseract.js 6.0.1 (offline English text recognition), JSZip 3.10.1 (EPUB/CBZ/FB2.zip), libarchive.js 2.0.2 (CBR/CB7). MOBI, FB2 and TXT are parsed by kodabra's own code.

## Features
**On any web page** – select text → floating toolbar *or* right-click → **kodabra ▸ Read aloud / Dictionary / Translate (Google)**. The card shows Google web-translate results (auto-detect, 80+ languages, transliteration, alternatives), a dictionary (phonetics, audio, definitions, examples, synonyms) and lets you listen to source or translation.

**PDF editor**
- **Citations and cross-references** – click reference text in Select Text mode to preview bibliography entries or jump to figures, tables, captions, sections, and footnotes. The return capsule takes you back to your reading position and dismisses itself four pages from the destination
- Fast lazy rendering, fit width/page/auto zoom, Ctrl+wheel zoom, two-page view, night mode, presentation-friendly fullscreen
- Thumbnails (drag to reorder, multi-select, rotate, delete, extract), outline/bookmarks, full-text search with hit highlighting, clickable links
- Annotate: highlight / underline / strikethrough text, freehand pen, rectangle, ellipse, line, arrow, text boxes (fonts, size, bold/italic), sticky-note comments, images, **signatures** (draw / type / upload, saved for reuse), **stamps**, whiteout/redact, eraser
- **Edit** – press **E** and click a paragraph or diagram label to edit it. The reader recognizes outlined English labels offline. Right-click a graphic to change its properties or use **Replace flattened label…** to replace a label manually
- **Copy graphics and tables** – box-select vector shapes in Edit or Select Text mode, or click a ruled table border to select the whole table. Right-click to copy the selection or page as SVG, PNG, AVIF, JPEG XL, or WebP. Tables can also be copied as Markdown. In Edit, drag a table's outer handles to resize its grid and contents together
  - PNG is also available to paste targets that lack support for the selected raster format. The exact AVIF, JPEG XL, or WebP is included as clipboard data. Whole-page SVG wraps the rendered page in an SVG image
- Fill **PDF forms** (text, checkbox, radio, dropdown) and optionally flatten
- Pages: insert blank, merge/insert other PDFs (or drag-drop a PDF onto the viewer), rotate, delete, reorder, extract
- Undo/redo (Ctrl+Z / Ctrl+Y), unsaved edits auto-kept as a draft, **Save** (Ctrl+S) writes a real PDF via pdf-lib, Print (Ctrl+P), export notes to Markdown
- Read aloud from any page with auto page-follow

**eBook reader (EPUB, MOBI/PRC, FB2/FB2.zip, TXT/MD)**
- Paged (1 or 2 columns) or continuous-scroll layout, themes (light/sepia/dark/black), 8 fonts, size, line spacing, margins, justify/left, indented paragraphs, publisher styles toggle
- Table of contents, bookmarks, multi-color highlights & underlines with notes, export highlights, full-book search, footnote pop-ups, progress slider, time-left estimate, remembers your position
- **Listen** mode: reads paragraph by paragraph with live highlighting, turns pages and continues to the next chapter
- Keyboard, mouse-wheel, swipe and click-zone navigation

**Comics (CBZ, CBR, CB7)** – single, two-page spread (cover alone, wide-spread detection) and vertical webtoon mode, fit height/width/original, Ctrl+wheel zoom, right-to-left manga mode, page strip, save/copy page.

**Library** – recently opened files with covers and progress; reopen with one click.

## Shortcuts
| | |
|---|---|
| Ctrl+O | Open file |
| Alt+Shift+R | Open kodabra (global) |
| F4 | Sidebar |
| V H P R O L A T E N I S W X | PDF tools: select, pan, pen, rect, ellipse, line, arrow, text, edit text, note, image, signature, whiteout, eraser |
| Alt+H | Highlight tool |
| Del / Ctrl+D | Delete / duplicate annotation |
| ← → Space | Turn pages (books, comics) · B bookmark · Ctrl +/- font size |

## Notes & limits
- Encrypted/DRM-protected EPUB/MOBI/AZW can't be opened. MOBI files using HUFF/CDIC compression and pure KF8/AZW3 aren't supported (convert with Calibre).
- "Edit existing text" overlays the replacement on the original paragraph. PDF pages keep their fixed layout.
- Text in non-Latin scripts added to PDFs is embedded as an image (standard PDF fonts only cover Latin).
- Google web translate uses the public `translate.googleapis.com` endpoint (no API key); dictionary uses dictionaryapi.dev with Google's dictionary data as fallback.
- The toolbar icon is `icons/mark.png`. Format badges (PDF, EPUB, MOBI, FB2, CBZ, CBR, and MD for a future reader) live in `icons/formats/`.
