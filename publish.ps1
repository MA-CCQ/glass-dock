param([switch]$CheckOnly, [string]$GitHubCLI = 'gh')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
function Invoke-CheckedCommand {
  param([string]$Program, [string[]]$Arguments)
  & $Program @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}
$version = (Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable version' }
$tag = "v$version"
$repo = Invoke-CheckedCommand node @('-p', "require('./lib/updates').repo")
if ($repo -cne 'MA-CCQ/glass-dock') { throw 'Unexpected release repository' }
$sourceRepo = "$repo-source"
$dist = "dist\$version"
$assets = @("$dist\Glass-Dock-$version-x64-setup.exe", "$dist\Glass-Dock-$version-portable.exe", "$dist\Glass-Dock-$version-Share.zip", "$dist\SHA256SUMS.txt")
$log = Get-Content CHANGELOG.md -Raw -Encoding UTF8
$entry = ($log -split '(?m)^## ')[1]
if (!$entry.StartsWith("$version ")) { throw 'Missing changelog entry' }
$notes = ($entry -split "`n", 2)[1].Trim()
if (Invoke-CheckedCommand git @('status','--porcelain')) { throw 'Commit all source changes before releasing' }
$head = Invoke-CheckedCommand git @('rev-parse','HEAD')
if ((Invoke-CheckedCommand git @('rev-parse',"$tag^{commit}")) -ne $head) { throw 'Version tag does not match HEAD' }
Invoke-CheckedCommand npm.cmd @('test')
if (!$CheckOnly) {
  if ((Invoke-CheckedCommand $GitHubCLI @('api','user','--jq','.login')) -cne 'MA-CCQ') { throw 'Unexpected GitHub user' }
  foreach ($target in @($sourceRepo,$repo)) {
    $expected = if ($target -eq $repo) { 'PUBLIC' } else { 'PRIVATE' }
    $visibility = Invoke-CheckedCommand $GitHubCLI @('repo','view',$target,'--json','visibility','--jq','.visibility')
    if ($visibility -ne $expected) { throw "Check repo visibility: $target" }
  }
  & "$PSScriptRoot\build.ps1"
}
$hashes = Get-Content -LiteralPath $assets[3]
foreach ($file in $assets[0..2]) {
  $line = '{0}  {1}' -f (Get-FileHash $file).Hash, (Split-Path $file -Leaf)
  if ($hashes -notcontains $line) { throw "Invalid checksum: $file" }
}
if ($CheckOnly) { Write-Output "Verified local artifacts for $tag"; return }
if (Invoke-CheckedCommand git @('status','--porcelain')) { throw 'Build modified source files' }
Invoke-CheckedCommand git @('push','--atomic',"https://github.com/$sourceRepo.git",'HEAD:refs/heads/main',"refs/tags/$tag")
$notesFile = "$dist\release-notes.md"
[IO.File]::WriteAllText((Join-Path $PSScriptRoot $notesFile), $notes)
Invoke-CheckedCommand $GitHubCLI (@('release','create',$tag,'--repo',$repo,'--title',"Glass Dock $tag",'--notes-file',$notesFile) + $assets)
Invoke-CheckedCommand $GitHubCLI @('release','view',$tag,'--repo',$repo,'--json','url,assets')
