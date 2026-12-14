$ErrorActionPreference = 'Stop'
Import-Module Microsoft.PowerShell.Utility, Microsoft.PowerShell.Archive -ErrorAction Stop
$version = (Get-Content "$PSScriptRoot\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable version' }
$dist = Join-Path $PSScriptRoot "dist\$version"
$appDir = Join-Path $dist 'win-unpacked\resources\app'
if ((Get-Content "$appDir\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version -ne $version) { throw 'Packaged version mismatch' }
foreach ($file in @('main.js','lib\updates.js','tools\extract-icon.ps1','renderer\panel.html','renderer\topbar.js')) {
  if ((Get-FileHash "$appDir\$file").Hash -ne (Get-FileHash "$PSScriptRoot\$file").Hash) { throw "Package mismatch: $file" }
}
if (Get-ChildItem $appDir -Recurse -Filter '*.bak*') { throw 'Backup in package' }
$files = @("$dist\Glass-Dock-$version-x64-setup.exe", "$dist\Glass-Dock-$version-portable.exe")
$sums = "$dist\SHA256SUMS.txt"
$files | ForEach-Object { '{0}  {1}' -f (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash, (Split-Path $_ -Leaf) } | Set-Content -LiteralPath $sums -Encoding ASCII
$guide = Join-Path $PSScriptRoot (Get-Content "$PSScriptRoot\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).build.extraResources[1].from
$zip = "$dist\Glass-Dock-$version-Share.zip"
Compress-Archive -LiteralPath ($files + @($sums, $guide)) -DestinationPath $zip -CompressionLevel NoCompression -Force
'{0}  {1}' -f (Get-FileHash $zip).Hash, (Split-Path $zip -Leaf) | Add-Content -LiteralPath $sums -Encoding ASCII
Get-Content $sums
