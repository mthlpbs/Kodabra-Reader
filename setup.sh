#!/usr/bin/env sh
# Inkwell Reader - downloads bundled libraries (macOS / Linux). Run: sh setup.sh
set -e
cd "$(dirname "$0")"
dl() { mkdir -p "lib/$(dirname "$2")"; echo "Downloading $1"; curl -fsSL "$1" -o "lib/$2"; }
dl https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.min.mjs        pdfjs/pdf.min.mjs
dl https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs pdfjs/pdf.worker.min.mjs
dl https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js          pdf-lib.min.js
dl https://unpkg.com/jszip@3.10.1/dist/jszip.min.js              jszip.min.js
dl https://unpkg.com/libarchive.js@2.0.2/dist/libarchive.js      libarchive/libarchive.js
dl https://unpkg.com/libarchive.js@2.0.2/dist/worker-bundle.js   libarchive/worker-bundle.js
dl https://unpkg.com/libarchive.js@2.0.2/dist/libarchive.wasm    libarchive/libarchive.wasm
dl https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js tesseract/tesseract.min.js
dl https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js tesseract/worker.min.js
dl https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0/tesseract-core-lstm.wasm.js tesseract/tesseract-core-lstm.wasm.js
dl https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz tesseract/eng.traineddata.gz
for f in FoxitSans.pfb FoxitSerif.pfb FoxitFixed.pfb FoxitSansBold.pfb FoxitSerifBold.pfb FoxitDingbats.pfb FoxitSymbol.pfb \
         LiberationSans-Regular.ttf LiberationSans-Bold.ttf LiberationSans-Italic.ttf LiberationSans-BoldItalic.ttf; do
  dl "https://unpkg.com/pdfjs-dist@4.10.38/standard_fonts/$f" "pdfjs/standard_fonts/$f" || true
done
echo "Done. Load this folder via chrome://extensions > Developer mode > Load unpacked."
