# Build the share package: installer + portable + guide + checksums -> one ZIP
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSCommandPath
$dist = Join-Path $project 'dist'
$stage = Join-Path $dist 'Glass-Dock-1.0.0-Share'
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$files = @('Glass-Dock-1.0.0-x64-setup.exe', 'Glass-Dock-1.0.0-portable.exe')
foreach ($f in $files) {
  $src = Join-Path $dist $f
  if (Test-Path $src) { Copy-Item $src $stage -Force }
}
Copy-Item (Join-Path $project '使用说明.txt') $stage -Force
$lines = @('Glass Dock 1.0.0 share package - SHA256', '')
foreach ($f in $files) {
  $src = Join-Path $dist $f
  if (Test-Path $src) { $h = (Get-FileHash $src -Algorithm SHA256).Hash; $lines += ('{0}  {1}' -f $h, $f) }
}
$lines | Set-Content -Path (Join-Path $stage 'checksum.txt') -Encoding UTF8
$zip = Join-Path $dist 'Glass-Dock-1.0.0-Share.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
Get-ChildItem $dist -File | Select-Object Name, @{n='MB';e={[math]::Round($_.Length/1MB,1)}} | Format-Table -AutoSize | Out-String
