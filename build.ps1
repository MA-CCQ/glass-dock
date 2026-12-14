$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$version = (Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable version' }
$builder = '..\glass-dock-build\node_modules\.bin\electron-builder.cmd'
$builderInfo = '..\glass-dock-build\node_modules\electron-builder\package.json'
$buildArgs = @('--projectDir', $PSScriptRoot, '--win', 'nsis', 'portable', '--x64', '--publish', 'never', "--config.directories.output=dist/$version")
if ((Test-Path $builder) -and (Test-Path $builderInfo) -and (Get-Content $builderInfo -Raw | ConvertFrom-Json).version -eq '26.18.0') {
  & $builder @buildArgs
} else {
  npx.cmd --yes --package=electron-builder@26.18.0 electron-builder @buildArgs
}
if ($LASTEXITCODE -ne 0) { throw 'Builder failed' }
& "$PSScriptRoot\package-dist.ps1"
