# 使用 Windows 官方任务计划程序注册高权限开机启动任务（仅需本人点一次 UAC 确认）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# 开发模式：跑 node_modules 里的 electron；安装版：主程序就是安装目录下的 Glass Dock.exe
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
$exeArgs = "`"$root`" --show"
if (-not (Test-Path $exe)) {
  # 安装版：脚本可能在 resources\setup-elevated-task.ps1 或 resources\app\tools\ 下，逐级向上找主程序
  $p1 = Split-Path -Parent $root
  $p2 = Split-Path -Parent $p1
  $p3 = Split-Path -Parent $p2
  foreach ($c in @((Join-Path $root 'Glass Dock.exe'), (Join-Path $p1 'Glass Dock.exe'), (Join-Path $p2 'Glass Dock.exe'), (Join-Path $p3 'Glass Dock.exe'))) {
    if ($c -and (Test-Path $c)) { $exe = $c; $exeArgs = '--show'; break }
  }
}
if (-not (Test-Path $exe)) {
  Write-Host "未找到 Glass Dock 主程序（开发模式 electron.exe 或安装版 Glass Dock.exe）" -ForegroundColor Red
  exit 1
}
$workDir = Split-Path -Parent $exe

# 检查是否已以管理员运行，若未提权则触发官方标准 UAC 请求用户授权
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"") -Verb RunAs
  exit 0
}

$taskName = 'GlassDock'
$action = New-ScheduledTaskAction -Execute $exe -Argument $exeArgs -WorkingDirectory $workDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $taskPrincipal -Force | Out-Null

# 先结束旧的普通权限实例，再用刚注册的高权限计划任务立即启动
Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='Glass Dock.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.ExecutablePath -like '*glass-dock*' -or $_.Name -eq 'Glass Dock.exe' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500
Start-ScheduledTask -TaskName $taskName

Write-Host ""
Write-Host "已成功配置 Windows 计划任务「$taskName」（最高权限开机自启），并已立即启动新版 Glass Dock！" -ForegroundColor Green
Write-Host "以后开机登录、或从开始菜单/桌面快捷方式启动，都会以高权限静默运行。" -ForegroundColor Cyan
Write-Host "如需取消，可在 Windows「任务计划程序」中删除「$taskName」即可。" -ForegroundColor Gray
Start-Sleep -Seconds 3
