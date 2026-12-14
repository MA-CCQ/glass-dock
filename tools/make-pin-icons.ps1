# Regenerate the dock's sidecar icons: %APPDATA%\glass-dock\icons\<pin name>.png (256x256, alpha)
$ErrorActionPreference='Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$data = Join-Path $env:APPDATA 'glass-dock'
$cfgFile = Join-Path $data 'config.json'
$iconDir = Join-Path $data 'icons'
New-Item -ItemType Directory -Force -Path $iconDir | Out-Null
if(-not (Test-Path -LiteralPath $cfgFile)){ "config.json not found: $cfgFile"; exit 1 }
$cfg = Get-Content -LiteralPath $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json
$sh = New-Object -ComObject WScript.Shell
$extract = Join-Path $here 'extract-icon.ps1'
foreach($p in $cfg.pins){
  $name = $p.name
  $src = $null
  if(Test-Path -LiteralPath $p.path){
    if([IO.Path]::GetExtension($p.path).ToLower() -eq '.lnk'){
      try{
        $l = $sh.CreateShortcut($p.path)
        if($l.IconLocation -and $l.IconLocation -match '^"?([^",]+\.(ico|exe|dll))"?'){ $cand = $Matches[1]; if(Test-Path -LiteralPath $cand){ $src = $cand } }
        if(-not $src -and $l.TargetPath -and (Test-Path -LiteralPath $l.TargetPath)){ $src = $l.TargetPath }
      }catch{}
    }
    if(-not $src){ $src = $p.path }
  }
  if(-not $src){ "  SKIP $name (source missing)"; continue }
  $out = Join-Path $iconDir ($name + '.png')
  & powershell -NoProfile -ExecutionPolicy Bypass -File $extract -Path $src -Out $out -Size 256 | Out-Null
  if(Test-Path -LiteralPath $out){ "  OK   $name  <- $src" } else { "  FAIL $name  <- $src" }
}
