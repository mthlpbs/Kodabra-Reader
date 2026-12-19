# Developer build script: compiles kodabra-open.exe, kodabra-thumb.dll, hybrid .ico files,
# and bundles everything into the standalone GUI installer windows-shell/dist/KodabraReader-Setup.exe.
$ErrorActionPreference = "Stop"

$shellRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $shellRoot
$openDir   = Join-Path $shellRoot "kodabra-open"
$thumbDir  = Join-Path $shellRoot "kodabra-thumb"
$setupDir  = Join-Path $shellRoot "kodabra-setup"
$buildDir  = Join-Path $shellRoot "build"
$iconsOut  = Join-Path $buildDir "icons"
$distDir   = Join-Path $shellRoot "dist"

New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path $iconsOut | Out-Null
New-Item -ItemType Directory -Force -Path $distDir  | Out-Null

# 1. Generate badges_data.h from icons/formats/*.png (upper-left thumbnail overlays)
Write-Host "Embedding format badge PNGs into badges_data.h..."
$badgeSpecs = @(
  @{ file = "pdf.png";  sym = "kBadgePdf" },
  @{ file = "epub.png"; sym = "kBadgeEpub" },
  @{ file = "cbz.png";  sym = "kBadgeCbz" },
  @{ file = "mobi.png"; sym = "kBadgeMobi" },
  @{ file = "fb2.png";  sym = "kBadgeFb2" },
  @{ file = "cbr.png";  sym = "kBadgeCbr" },
  @{ file = "md.png";   sym = "kBadgeMd" },
  @{ file = "..\file-types\png\pdf-locked-preview.png"; sym = "kLockedPdf" }
)

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine("#pragma once")
[void]$sb.AppendLine("#include <cstddef>")
[void]$sb.AppendLine("#include <cstdint>")
[void]$sb.AppendLine("")
[void]$sb.AppendLine("namespace kodabra_thumb {")

foreach ($spec in $badgeSpecs) {
  $pngPath = Join-Path $repoRoot ("icons\formats\" + $spec.file)
  if (-not (Test-Path $pngPath)) {
    throw "Missing badge PNG: $pngPath"
  }
  $bytes = [System.IO.File]::ReadAllBytes($pngPath)
  [void]$sb.AppendLine("inline constexpr uint8_t $($spec.sym)[] = {")
  $line = New-Object System.Text.StringBuilder
  [void]$line.Append("  ")
  for ($i = 0; $i -lt $bytes.Length; $i++) {
    [void]$line.Append(("0x{0:x2}" -f $bytes[$i]))
    if ($i + 1 -lt $bytes.Length) {
      [void]$line.Append(",")
      if (($i + 1) % 16 -eq 0) {
        [void]$sb.AppendLine($line.ToString())
        $line.Clear() | Out-Null
        [void]$line.Append("  ")
      } else {
        [void]$line.Append(" ")
      }
    }
  }
  if ($line.Length -gt 2) { [void]$sb.AppendLine($line.ToString()) }
  [void]$sb.AppendLine("};")
  [void]$sb.AppendLine("inline constexpr size_t $($spec.sym)Len = sizeof($($spec.sym));")
  [void]$sb.AppendLine("")
}
[void]$sb.AppendLine("} // namespace kodabra_thumb")

$badgesHeader = Join-Path $thumbDir "badges_data.h"
[System.IO.File]::WriteAllText($badgesHeader, $sb.ToString(), [System.Text.Encoding]::ASCII)

# 2. Locate MSVC vcvars64.bat
$vcvars = $null
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path $vswhere) {
  $vsPath = (& $vswhere -latest -products * -property installationPath | Select-Object -First 1)
  if ($vsPath) {
    $cand = Join-Path $vsPath "VC\Auxiliary\Build\vcvars64.bat"
    if (Test-Path $cand) { $vcvars = $cand }
  }
}
if (-not $vcvars) {
  foreach ($cand in @(
    "C:\BuildTools\Orbit\VC\Auxiliary\Build\vcvars64.bat",
    "C:\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
    "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
    "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
  )) {
    if (Test-Path $cand) { $vcvars = $cand; break }
  }
}
if (-not $vcvars) {
  throw "Could not find vcvars64.bat (Visual Studio / MSVC Build Tools)."
}
Write-Host "Using MSVC environment: $vcvars"

# 3. Build hybrid .ico files:
#    - kodabra.ico from icons/icon128.png (all sizes)
#    - Format .ico files: small/medium sizes (16..64) from icons/formats/<fmt>.png (Explorer Home/Recent & Details/List views),
#                         large sizes (96, 128, 256) from icons/file-types/png/<fmt>-512x640.png (full document SVG icon fallback)
Add-Type -AssemblyName System.Drawing

function Write-IcoFromSpecs {
  param(
    [string]$IcoPath,
    [array]$FrameSpecs # @{ size = int; path = string }
  )
  $frames = New-Object System.Collections.Generic.List[byte[]]
  foreach ($spec in $FrameSpecs) {
    $sz = [int]$spec.size
    $srcImg = [System.Drawing.Image]::FromFile($spec.path)
    try {
      $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
          $g.Clear([System.Drawing.Color]::Transparent)
          $g.InterpolationMode  = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $g.SmoothingMode      = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
          $g.PixelOffsetMode    = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
          $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
          $scale = [Math]::Min($sz / [double]$srcImg.Width, $sz / [double]$srcImg.Height)
          $dw = [int][Math]::Max(1, [Math]::Round($srcImg.Width * $scale))
          $dh = [int][Math]::Max(1, [Math]::Round($srcImg.Height * $scale))
          $dx = [int][Math]::Floor(($sz - $dw) / 2.0)
          $dy = [int][Math]::Floor(($sz - $dh) / 2.0)
          $g.DrawImage($srcImg, $dx, $dy, $dw, $dh)
        } finally { $g.Dispose() }
        $ms = New-Object System.IO.MemoryStream
        try {
          $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
          $frames.Add($ms.ToArray())
        } finally { $ms.Dispose() }
      } finally { $bmp.Dispose() }
    } finally { $srcImg.Dispose() }
  }

  $fs = [System.IO.File]::Create($IcoPath)
  $bw = New-Object System.IO.BinaryWriter($fs)
  try {
    $bw.Write([uint16]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]$FrameSpecs.Count)
    $offset = 6 + (16 * $FrameSpecs.Count)
    for ($i = 0; $i -lt $FrameSpecs.Count; $i++) {
      $sz = [int]$FrameSpecs[$i].size
      $data = $frames[$i]
      $dimByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
      $bw.Write($dimByte)
      $bw.Write($dimByte)
      $bw.Write([byte]0)
      $bw.Write([byte]0)
      $bw.Write([uint16]1)
      $bw.Write([uint16]32)
      $bw.Write([uint32]$data.Length)
      $bw.Write([uint32]$offset)
      $offset += $data.Length
    }
    foreach ($data in $frames) { $bw.Write($data) }
  } finally {
    $bw.Dispose()
    $fs.Dispose()
  }
}

Write-Host "Generating hybrid multi-size .ico files..."
$appPng = Join-Path $repoRoot "icons\icon128.png"
Copy-Item -Force $appPng (Join-Path $buildDir "icon128.png")
$appSpecs = @(16, 20, 24, 32, 48, 64, 96, 128, 256) | ForEach-Object { @{ size = $_; path = $appPng } }
Write-IcoFromSpecs -IcoPath (Join-Path $iconsOut "kodabra.ico") -FrameSpecs $appSpecs

foreach ($fmt in @("pdf", "epub", "mobi", "fb2", "cbz", "cbr", "md", "txt")) {
  $smallPng = Join-Path $repoRoot "icons\formats\$fmt.png"
  $largePng = Join-Path $repoRoot "icons\file-types\png\$fmt-512x640.png"
  if (-not (Test-Path $smallPng)) { throw "Missing small format badge PNG: $smallPng" }
  if (-not (Test-Path $largePng)) { throw "Missing large document icon PNG: $largePng" }
  $specs = @()
  foreach ($sz in @(16, 20, 24, 32, 40, 48, 64)) {
    $specs += @{ size = $sz; path = $smallPng }
  }
  foreach ($sz in @(96, 128, 256)) {
    $specs += @{ size = $sz; path = $largePng }
  }
  Write-IcoFromSpecs -IcoPath (Join-Path $iconsOut "$fmt.ico") -FrameSpecs $specs
}

# 4. Compile Win32 icon + version + manifest resource for kodabra-open.exe ("Kodabra Reader" in Windows Open with)
$manifestPath = Join-Path $buildDir "kodabra_app.manifest"
$manifestContent = @"
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0" xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">
  <assemblyIdentity version="1.0.0.0" processorArchitecture="amd64" name="MHLLabs.KodabraReader" type="win32"/>
  <description>Kodabra Reader</description>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <asmv3:application>
    <asmv3:windowsSettings xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">
      <dpiAwareness>PerMonitorV2</dpiAwareness>
    </asmv3:windowsSettings>
  </asmv3:application>
</assembly>
"@
[System.IO.File]::WriteAllText($manifestPath, $manifestContent, (New-Object System.Text.UTF8Encoding($false)))

$appRc = Join-Path $buildDir "kodabra_open.rc"
$appRcContent = @"
#include <winver.h>
1 ICON "icons\\kodabra.ico"
1 24 "kodabra_app.manifest"

VS_VERSION_INFO VERSIONINFO
 FILEVERSION 1,0,0,0
 PRODUCTVERSION 1,0,0,0
 FILEFLAGSMASK 0x3fL
 FILEFLAGS 0x0L
 FILEOS 0x40004L
 FILETYPE 0x1L
 FILESUBTYPE 0x0L
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904b0"
        BEGIN
            VALUE "CompanyName", "MHL Labs"
            VALUE "FileDescription", "Kodabra Reader"
            VALUE "FileVersion", "1.0.0.0"
            VALUE "InternalName", "kodabra-open.exe"
            VALUE "OriginalFilename", "kodabra-open.exe"
            VALUE "ProductName", "Kodabra Reader"
            VALUE "ProductVersion", "1.0.0.0"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x409, 1200
    END
END
"@
[System.IO.File]::WriteAllText($appRc, $appRcContent, [System.Text.Encoding]::ASCII)
$rcBat = Join-Path $buildDir "run_rc.cmd"
$rcBatContent = @"
@echo off
call "$vcvars" >nul
if errorlevel 1 exit /b 1
rc.exe /nologo /i build /fo build\kodabra_open.res build\kodabra_open.rc
if errorlevel 1 exit /b 1
"@
[System.IO.File]::WriteAllText($rcBat, $rcBatContent, [System.Text.Encoding]::ASCII)
Push-Location $shellRoot
try {
  & cmd.exe /c "`"$rcBat`""
  if ($LASTEXITCODE -ne 0) { throw "rc.exe failed for kodabra_open.rc" }
} finally {
  Pop-Location
}

# 5. Test & build kodabra-open.exe (static CRT, zero crates.io dependencies)
Write-Host "Running kodabra-open unit tests..."
$prevRustFlags = $env:RUSTFLAGS
Push-Location $openDir
try {
  $env:RUSTFLAGS = "-C target-feature=+crt-static"
  cargo test --offline
  if ($LASTEXITCODE -ne 0) { throw "cargo test --offline failed" }
  Write-Host "Building kodabra-open.exe (release, static CRT)..."
  cargo clean --release -p kodabra-open
  $env:RUSTFLAGS = "-C target-feature=+crt-static -C link-arg=..\build\kodabra_open.res"
  cargo build --release --offline
  if ($LASTEXITCODE -ne 0) { throw "cargo build --release --offline failed" }
} finally {
  $env:RUSTFLAGS = $prevRustFlags
  Pop-Location
}

$builtOpen = Join-Path $openDir "target\release\kodabra-open.exe"
Copy-Item -Force $builtOpen (Join-Path $buildDir "kodabra-open.exe")

function Sign-KodabraBinary {
  param([string]$TargetPath)
  $pfx = $env:KODABRA_SIGN_PFX
  $thumb = $env:KODABRA_SIGN_THUMBPRINT
  if ([string]::IsNullOrWhiteSpace($pfx) -and [string]::IsNullOrWhiteSpace($thumb)) {
    return
  }
  $signtool = Get-Command "signtool.exe" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
  if (-not $signtool) {
    $kitsRoot = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
    if (Test-Path $kitsRoot) {
      $signtool = Get-ChildItem -Path $kitsRoot -Filter "signtool.exe" -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\x64\\' } |
        Sort-Object FullName -Descending |
        Select-Object -First 1 -ExpandProperty FullName
    }
  }
  if (-not $signtool) {
    throw "KODABRA_SIGN_* is set, but signtool.exe was not found."
  }
  $argsList = @("sign", "/fd", "SHA256", "/tr", "http://timestamp.digicert.com", "/td", "SHA256")
  if (-not [string]::IsNullOrWhiteSpace($pfx)) {
    $argsList += @("/f", $pfx)
    if (-not [string]::IsNullOrWhiteSpace($env:KODABRA_SIGN_PASSWORD)) {
      $argsList += @("/p", $env:KODABRA_SIGN_PASSWORD)
    }
  } else {
    $argsList += @("/sha1", $thumb)
  }
  $argsList += $TargetPath
  & $signtool @argsList
  if ($LASTEXITCODE -ne 0) {
    throw "signtool failed for $TargetPath"
  }
}

Sign-KodabraBinary (Join-Path $buildDir "kodabra-open.exe")

# 6. Compile kodabra-thumb.dll & test_thumb.exe (/MT static CRT)
$objDir = Join-Path $buildDir "obj"
New-Item -ItemType Directory -Force -Path $objDir | Out-Null

$thumbRc = Join-Path $buildDir "kodabra_thumb.rc"
$thumbRcContent = @"
#include <winver.h>

VS_VERSION_INFO VERSIONINFO
 FILEVERSION 1,0,0,0
 PRODUCTVERSION 1,0,0,0
 FILEFLAGSMASK 0x3fL
 FILEFLAGS 0x0L
 FILEOS 0x40004L
 FILETYPE 0x2L
 FILESUBTYPE 0x0L
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904b0"
        BEGIN
            VALUE "CompanyName", "MHL Labs"
            VALUE "FileDescription", "Kodabra Reader Thumbnail Provider"
            VALUE "FileVersion", "1.0.0.0"
            VALUE "InternalName", "kodabra-thumb.dll"
            VALUE "OriginalFilename", "kodabra-thumb.dll"
            VALUE "ProductName", "Kodabra Reader"
            VALUE "ProductVersion", "1.0.0.0"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x409, 1200
    END
END
"@
[System.IO.File]::WriteAllText($thumbRc, $thumbRcContent, [System.Text.Encoding]::ASCII)

$thumbLibs   = "ole32.lib oleaut32.lib windowscodecs.lib gdi32.lib shlwapi.lib shcore.lib runtimeobject.lib"
$thumbCflags = "/nologo /utf-8 /std:c++20 /O2 /MT /EHsc /W3 /DUNICODE /D_UNICODE /DNOMINMAX /Fobuild\obj\"
$bat    = Join-Path $buildDir "run_msvc.cmd"
$batContent = @"
@echo off
call "$vcvars" >nul
if errorlevel 1 exit /b 1
rc.exe /nologo /i build /fo build\kodabra_thumb.res build\kodabra_thumb.rc
if errorlevel 1 exit /b 1
cl $thumbCflags /LD kodabra-thumb\thumb_render.cpp kodabra-thumb\dllmain.cpp build\kodabra_thumb.res /Febuild\kodabra-thumb.dll /link /DEF:kodabra-thumb\kodabra_thumb.def $thumbLibs
if errorlevel 1 exit /b 1
cl $thumbCflags kodabra-thumb\thumb_render.cpp kodabra-thumb\test_thumb.cpp /Febuild\test_thumb.exe /link $thumbLibs
if errorlevel 1 exit /b 1
"@
[System.IO.File]::WriteAllText($bat, $batContent, [System.Text.Encoding]::ASCII)

Write-Host "Compiling kodabra-thumb.dll & test_thumb.exe..."
Push-Location $shellRoot
try {
  & cmd.exe /c "`"$bat`""
  if ($LASTEXITCODE -ne 0) { throw "MSVC build failed for kodabra-thumb" }
} finally {
  Pop-Location
}

$outTest = Join-Path $buildDir "test_thumb.exe"
& $outTest
if ($LASTEXITCODE -ne 0) { throw "test_thumb.exe failed" }

Sign-KodabraBinary (Join-Path $buildDir "kodabra-thumb.dll")

# 7. Pack Deflate payload.zip + bundle into standalone KodabraReader-Setup.exe (/MT static CRT + Fluent GUI + RT_MANIFEST)
$stageDir   = Join-Path $buildDir "payload_stage"
$stageIcons = Join-Path $stageDir "icons"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path $stageIcons | Out-Null
Copy-Item -Force (Join-Path $buildDir "kodabra-open.exe")  (Join-Path $stageDir "kodabra-open.exe")
Copy-Item -Force (Join-Path $buildDir "kodabra-thumb.dll") (Join-Path $stageDir "kodabra-thumb.dll")
Copy-Item -Force (Join-Path $iconsOut "*.ico")             $stageIcons

$payloadZip = Join-Path $buildDir "payload.zip"
if (Test-Path $payloadZip) { Remove-Item -Force $payloadZip }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$setupRc = Join-Path $buildDir "kodabra_setup.rc"
$setupVersion = (Get-Content -Raw (Join-Path $repoRoot 'manifest.json') | ConvertFrom-Json).version
$setupVersionNumbers = $setupVersion.Replace('.', ',')
$setupRcContent = @"
#include <winver.h>
1 ICON "icons\\kodabra.ico"
1 24 "kodabra_app.manifest"
101 RCDATA "payload.zip"
103 RCDATA "icon128.png"

VS_VERSION_INFO VERSIONINFO
 FILEVERSION $setupVersionNumbers
 PRODUCTVERSION $setupVersionNumbers
 FILEFLAGSMASK 0x3fL
 FILEFLAGS 0x0L
 FILEOS 0x40004L
 FILETYPE 0x1L
 FILESUBTYPE 0x0L
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904b0"
        BEGIN
            VALUE "CompanyName", "MHL Labs"
            VALUE "FileDescription", "Kodabra Reader Setup"
            VALUE "FileVersion", "$setupVersion"
            VALUE "InternalName", "KodabraReader-$setupVersion.exe"
            VALUE "OriginalFilename", "KodabraReader-$setupVersion.exe"
            VALUE "ProductName", "Kodabra Reader"
            VALUE "ProductVersion", "$setupVersion"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x409, 1200
    END
END
"@
[System.IO.File]::WriteAllText($setupRc, $setupRcContent, [System.Text.Encoding]::ASCII)

$setupObj = Join-Path $buildDir "obj_setup"
New-Item -ItemType Directory -Force -Path $setupObj | Out-Null

$setupLibs   = "user32.lib gdi32.lib gdiplus.lib dwmapi.lib ole32.lib uuid.lib shell32.lib shlwapi.lib advapi32.lib"
$setupCflags = "/nologo /utf-8 /std:c++20 /O2 /MT /EHsc /W3 /Ikodabra-thumb /DUNICODE /D_UNICODE /DNOMINMAX /Fobuild\obj_setup\"
$setupBat    = Join-Path $buildDir "run_setup_msvc.cmd"
$setupBatContent = @"
@echo off
call "$vcvars" >nul
if errorlevel 1 exit /b 1
rc.exe /nologo /i build /fo build\kodabra_setup.res build\kodabra_setup.rc
if errorlevel 1 exit /b 1
cl $setupCflags kodabra-setup\setup_core.cpp kodabra-setup\setup_ui.cpp build\kodabra_setup.res /Fedist\KodabraReader-Setup.exe /link /SUBSYSTEM:WINDOWS $setupLibs
if errorlevel 1 exit /b 1
cl $setupCflags kodabra-setup\setup_core.cpp kodabra-setup\test_setup.cpp /Febuild\test_setup.exe /link $setupLibs
if errorlevel 1 exit /b 1
"@
[System.IO.File]::WriteAllText($setupBat, $setupBatContent, [System.Text.Encoding]::ASCII)

Write-Host "Compiling standalone KodabraReader-Setup.exe & test_setup.exe..."
Push-Location $shellRoot
try {
  & cmd.exe /c "`"$setupBat`""
  if ($LASTEXITCODE -ne 0) { throw "MSVC build failed for kodabra-setup" }
} finally {
  Pop-Location
}

$setupTest = Join-Path $buildDir "test_setup.exe"
Push-Location $shellRoot
try {
  & $setupTest "build\icons"
  if ($LASTEXITCODE -ne 0) { throw "test_setup.exe failed" }
} finally {
  Pop-Location
}

Sign-KodabraBinary (Join-Path $distDir "KodabraReader-Setup.exe")
Compress-Archive -LiteralPath (Join-Path $distDir "KodabraReader-Setup.exe") -DestinationPath (Join-Path $distDir "KodabraReader-Setup.zip") -Force

Write-Host ""
Write-Host "Build succeeded:"
Write-Host "  $buildDir\kodabra-open.exe"
Write-Host "  $buildDir\kodabra-thumb.dll"
Write-Host "  $distDir\KodabraReader-Setup.exe"
