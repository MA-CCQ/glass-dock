# 更新日志

## 1.1.0 — 2026-12-14

从 1.0.0 发布版开始的下一个迭代，本次先做「系统状态可视化」第一块。

### 新增

- **顶部灵动岛显示内存占用**：和 CPU 同一行、同款数字排版（`内存 62%`），数据来自主进程已有的 `getCpuMemUsage()` 采样，每两次状态推送刷新一次，不额外起进程。
- **点击内存数字直达任务管理器**：任务管理器没开就直接拉起，已经在运行就切到前台（复用 `win32.focusProcessWindow`），避免重复弹窗。
- **悬浮提示显示具体容量**：鼠标停在内存数字上会显示「内存 9.8 / 15.9 GB（点击打开任务管理器）」。
- **占用偏高时着色**：≥75% 变暖黄，≥90% 变浅红，其余保持与 CPU 一致的弱化灰，不抢视觉。

### 优化

- **悬停放大去掉果冻回弹**：图标放大的缓动从带过冲的 `cubic-bezier(.22,1.18,.36,1)`（0.24s）换成不回弹的 `cubic-bezier(.22,1,.36,1)`（0.30s）；放大镜液滴的弹簧由 34% 过冲、633ms 收敛改为 0 过冲、约 220ms 收敛，并去掉速度驱动的拉伸形变。

### 修复

- **断网时 Wi-Fi 图标不变**：之前那个 Wi-Fi 图标是写死的装饰性 SVG，从不反映真实状态。现在主进程每 800ms 用 `net.isOnline()`（Windows 上底层是 NLM 的 `IsConnectedToInternet`，所以「Wi-Fi 连着但没 Internet」也算断网）判定连通性并放进 `topbarStatus.online`；断网时图标换成带斜杠的样式、整体压暗到 52%，提示语改成「网络未连接（点击打开快捷设置）」。
- **插网线后图标仍显示 Wi-Fi**：新增三态网络图标（Wi-Fi 弧线 / RJ45 网口 / 带斜杠灰图标）。`lib/win32-shell.js` 新增 `getNetworkKind()`，按网卡名区分有线与无线（中文系统「以太网」/「WLAN」，并排除 FlClash、vEthernet、Hyper-V、Tailscale、ZeroTier、WSL、Bluetooth、TAP 等虚拟网卡与回环），主进程把 `online` 与 `netKind` 一起下发；有线和无线同时在线时按 Windows 的首选顺序显示有线。
- **换电脑安装后图标变成默认图标**：之前高清图标依赖 `%APPDATA%\glass-dock\icons` 里开发机预生成的侧车 PNG，安装包不带这些文件，新机器只能落到 `app.getFileIcon()` 的通用图标。现在图标缺失时会在**本机现场提取**：把 `tools/extract-icon.ps1` 首次运行时复制到用户数据目录（避开 asar 不能直接执行的问题），用 `SHCreateItemFromImageFactory` 取 256px 原图存成侧车，排队最多 2 个 PowerShell 并发、不阻塞首屏，提取完自动刷新面板；提取失败的源文件记入黑名单不反复重试，并回落到系统图标。

### 变更

- `lib/win32-shell.js` 的 `getCpuMemUsage()` 返回值新增 `memUsed` / `memTotal`（字节）两个字段，原有 `cpu` / `mem` 不变，向后兼容。
- `lib/win32-shell.js` 新增导出 `getNetworkKind()`（返回 `'ethernet' | 'wifi' | 'none'`）；`topbarStatus` 新增 `netKind` 字段，`online` 语义不变。
- **托盘右键菜单去掉「原生菜单」入口**：删掉「显示程序原始托盘菜单」与「在系统托盘中显示（可右键图标查看原始菜单）」两项，以及渲染层已经没人调用的 `tray-action: openNativeTray` 分支；右键菜单固定为「打开 / 应用功能命令 / 打开所在位置 / 强制退出」。
- `package.json` 版本 1.0.0 → 1.1.0。

## 1.0.0 — 2026-12-14

首个对外发布版本（MiniMax 会话完成打包与分发准备）。

- 交付 NSIS 安装包 `Glass-Dock-1.0.0-x64-setup.exe`、便携版 `Glass-Dock-1.0.0-portable.exe` 与《使用说明.txt》。
- 安装时不再强制注册高权限自启计划任务，改为应用内按需开启，避免装机即弹 UAC。
- 该版本已包含：底栏后景实时刷新、Electron 应用单实例激活、布局漂移看门狗、放大镜去掉磁吸、托盘右键命令菜单等修复。