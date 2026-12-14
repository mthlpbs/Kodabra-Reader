# Inkwell Reader - downloads the open-source libraries the extension bundles locally.
# (Manifest V3 extensions cannot load remote code, so these must live inside the extension folder.)
# Run from this folder:   powershell -ExecutionPolicy Bypass -File .\setup.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$lib  = Join-Path $root "lib"

$files = @(
  @{ url = "https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.min.mjs";          out = "pdfjs/pdf.min.mjs" },
  @{ url = "https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";   out = "pdfjs/pdf.worker.min.mjs" },
  @{ url = "https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js";            out = "pdf-lib.min.js" },
  @{ url = "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js";                out = "jszip.min.js" },
  @{ url = "https://unpkg.com/libarchive.js@2.0.2/dist/libarchive.js";        out = "libarchive/libarchive.js" },
  @{ url = "https://unpkg.com/libarchive.js@2.0.2/dist/worker-bundle.js";     out = "libarchive/worker-bundle.js" },
  @{ url = "https://unpkg.com/libarchive.js@2.0.2/dist/libarchive.wasm";      out = "libarchive/libarchive.wasm" },
  @{ url = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js"; out = "tesseract/tesseract.min.js" },
  @{ url = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js"; out = "tesseract/worker.min.js" },
  @{ url = "https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0/tesseract-core-lstm.wasm.js"; out = "tesseract/tesseract-core-lstm.wasm.js" },
  @{ url = "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz"; out = "tesseract/eng.traineddata.gz" }
)

foreach ($f in $files) {
  $dest = Join-Path $lib $f.out
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
  Write-Host "Downloading $($f.url)"
  Invoke-WebRequest -Uri $f.url -OutFile $dest -UseBasicParsing
}

# Standard fonts + CJK cmaps for pdf.js (needed for some PDFs to render text correctly)
$extra = @("standard_fonts/FoxitSans.pfb","standard_fonts/FoxitSerif.pfb","standard_fonts/FoxitFixed.pfb",
           "standard_fonts/FoxitSansBold.pfb","standard_fonts/FoxitSerifBold.pfb","standard_fonts/FoxitDingbats.pfb",
           "standard_fonts/FoxitSymbol.pfb","standard_fonts/LiberationSans-Regular.ttf","standard_fonts/LiberationSans-Bold.ttf",
           "standard_fonts/LiberationSans-Italic.ttf","standard_fonts/LiberationSans-BoldItalic.ttf")
foreach ($e in $extra) {
  $dest = Join-Path $lib ("pdfjs/" + $e)
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
  try { Invoke-WebRequest -Uri ("https://unpkg.com/pdfjs-dist@4.10.38/" + $e) -OutFile $dest -UseBasicParsing } catch { Write-Host "  (optional) skipped $e" }
}

Write-Host ""
Write-Host "Done. Now open chrome://extensions (or dia://extensions), enable Developer mode,"
Write-Host "click 'Load unpacked' and select: $root"
