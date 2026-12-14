; 安装不再自动注册高权限开机自启任务：避免收件人安装时被 UAC 拦一下。
; 需要时在应用右键菜单里点「开机自动启动（管理员权限，免 UAC 弹窗）」即可。

; 卸载时清理可能残留的计划任务（不要在 NSIS 字符串里出现 $ 符号）
!macro customUnInstall
  DetailPrint "正在移除高权限开机自启任务（GlassDock）..."
  ExecShell 'schtasks /Delete /TN GlassDock /F' "" "runas"
!macroend
