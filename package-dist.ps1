$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Get-PackageSha256([string]$File) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($File)
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
  finally { $stream.Dispose(); $sha.Dispose() }
}
$version = (Get-Content "$PSScriptRoot\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable version' }
$dist = Join-Path $PSScriptRoot "dist\$version"
$appDir = Join-Path $dist 'win-unpacked\resources\app'
if ((Get-Content "$appDir\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version -ne $version) { throw 'Packaged version mismatch' }
foreach ($file in @('main.js','lib\updates.js','lib\icons.js','tools\extract-icon.ps1','renderer\panel.html','renderer\topbar.js')) {
  if ((Get-PackageSha256 "$appDir\$file") -ne (Get-PackageSha256 "$PSScriptRoot\$file")) { throw "Package mismatch: $file" }
}
if (Get-ChildItem $appDir -Recurse -Filter '*.bak*') { throw 'Backup in package' }
$files = @("$dist\Glass-Dock-$version-x64-setup.exe", "$dist\Glass-Dock-$version-portable.exe")
$sums = "$dist\SHA256SUMS.txt"
$files | ForEach-Object { '{0}  {1}' -f (Get-PackageSha256 $_), (Split-Path $_ -Leaf) } | Set-Content -LiteralPath $sums -Encoding ASCII
$guide = Join-Path $PSScriptRoot (Get-Content "$PSScriptRoot\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).build.extraResources[1].from
$zip = "$dist\Glass-Dock-$version-Share.zip"
$temp = "$zip.$([guid]::NewGuid()).tmp"
$archive = [IO.Compression.ZipFile]::Open($temp, 'Create')
try {
  foreach ($file in ($files + @($sums, $guide))) {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file, [IO.Path]::GetFileName($file), 'NoCompression') | Out-Null
  }
} finally { $archive.Dispose() }
Move-Item -LiteralPath $temp -Destination $zip -Force
'{0}  {1}' -f (Get-PackageSha256 $zip), (Split-Path $zip -Leaf) | Add-Content -LiteralPath $sums -Encoding ASCII
Get-Content $sums
