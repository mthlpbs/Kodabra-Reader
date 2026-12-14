# Render shared file previews at twice their typical Home display size.
using namespace System.Drawing
using namespace System.Drawing.Drawing2D
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
foreach ($kind in 'txt','md','pdf') {
  $bitmap = [Bitmap]::new(320,448)
  $g = [Graphics]::FromImage($bitmap)
  $g.SmoothingMode = [SmoothingMode]::AntiAlias
  $g.InterpolationMode = [InterpolationMode]::HighQualityBicubic
  $badge = [Image]::FromFile((Join-Path $PSScriptRoot "..\formats\$kind.png"))
  $sheet = [GraphicsPath]::new()
  $sheet.AddArc(2,2,32,32,180,90)
  $sheet.AddLine(18,2,240,2)
  $sheet.AddLine(240,2,318,80)
  $sheet.AddArc(286,414,32,32,0,90)
  $sheet.AddArc(2,414,32,32,90,90)
  $sheet.CloseFigure()
  $edge = [Pen]::new([ColorTranslator]::FromHtml('#cbd3df'),4)
  $paper = [LinearGradientBrush]::new([Rectangle]::new(0,0,320,448),[Color]::White,[ColorTranslator]::FromHtml('#eef2f8'),90.0)
  $g.FillPath($paper,$sheet)
  $g.DrawPath($edge,$sheet)
  $fold = [SolidBrush]::new($edge.Color)
  $g.FillPolygon($fold,[Point[]]@([Point]::new(240,2),[Point]::new(240,80),[Point]::new(318,80)))
  $g.DrawImage($badge,16,16,88,88)
  $line = [Pen]::new($edge.Color,9)
  $line.StartCap = $line.EndCap = [LineCap]::Round
  $y = 151
  foreach ($x in 220,270,250,170,270,232,205,144) {
    if ($y -eq 255) { $y += 19 }
    $g.DrawLine($line,43,$y,$x,$y)
    $y += 26
  }
  if ($kind -eq 'pdf') {
    $ink = [SolidBrush]::new([ColorTranslator]::FromHtml('#28334c'))
    $g.FillEllipse([Brushes]::White,169,297,140,140)
    $g.FillEllipse($ink,176,304,126,126)
    $shackle = [Pen]::new([Color]::White,10)
    $g.DrawArc($shackle,218,328,42,50,180,180)
    $g.DrawLine($shackle,218,352,218,364)
    $g.DrawLine($shackle,260,352,260,364)
    $g.FillRectangle([Brushes]::White,205,358,68,44)
    $g.FillEllipse($ink,232,370,14,14)
    $g.FillRectangle($ink,236,379,6,12)
    $shackle.Dispose()
    $ink.Dispose()
  }
  $name = if ($kind -eq 'pdf') { 'pdf-locked' } else { $kind }
  $bitmap.Save((Join-Path $PSScriptRoot "png\$name-preview.png"),[Imaging.ImageFormat]::Png)
  foreach ($obj in $line,$paper,$edge,$fold,$sheet,$badge,$g,$bitmap) { $obj.Dispose() }
}
