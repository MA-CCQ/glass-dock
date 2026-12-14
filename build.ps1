# 一键打包：调用同级的 glass-dock-build 工具目录里的 electron-builder
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSCommandPath
$toolsDir = Join-Path (Split-Path -Parent $project) 'glass-dock-build'
$builder = Join-Path $toolsDir 'node_modules\.bin\electron-builder.cmd'
if (-not (Test-Path $builder)) {
  Write-Host "未找到 electron-builder，请先在 $toolsDir 执行 npm install" -ForegroundColor Red
  exit 1
}
# 国内网络：用 npmmirror 的 electron / builder 二进制镜像
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
Push-Location $project
try {
  & $builder --projectDir $project --win nsis portable
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
Write-Host ""
Write-Host "打包完成，产物在 $project\dist" -ForegroundColor Green
