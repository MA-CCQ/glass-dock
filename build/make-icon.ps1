$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot 'icon.png'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null
$bmp = New-Object System.Drawing.Bitmap 256,256
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.Clear([System.Drawing.Color]::Transparent)

function New-RoundRect([double]$x,[double]$y,[double]$w,[double]$h,[double]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

# 外发光
for ($i = 10; $i -ge 1; $i--) {
  $glow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(8, 56, 189, 248))
  $g.FillPath($glow, (New-RoundRect (10 - $i) (10 - $i) (256 - 20 + $i * 2) (256 - 20 + $i * 2) 62))
}
# 主体渐变
$body = New-RoundRect 10 10 236 236 62
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Rectangle 10,10,236,236) ([System.Drawing.Color]::FromArgb(255,125,211,252)) ([System.Drawing.Color]::FromArgb(255,37,99,235)) 55
$g.FillPath($brush, $body)
# 顶部高光
$sheen = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Rectangle 10,10,236,120) ([System.Drawing.Color]::FromArgb(120,255,255,255)) ([System.Drawing.Color]::FromArgb(0,255,255,255)) 90
$g.FillPath($sheen, (New-RoundRect 10 10 236 236 62))
# 内部胶囊（Dock 意象）
$pill = New-RoundRect 52 150 152 46 23
$pb = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(215,255,255,255))
$g.FillPath($pb, $pill)
$inner = New-RoundRect 74 168 108 10 5
$ib = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(120,37,99,235))
$g.FillPath($ib, $inner)
# 边缘描边
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(120,255,255,255)) 2
$g.DrawPath($pen, $body)
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Host "icon written: $out"
