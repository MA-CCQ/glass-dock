# Glass Dock

Windows 10 / 11 · 64 位 x64

在屏幕底部启动常用应用、切换窗口、访问桌面文件。顶部状态栏显示时间、媒体、CPU、内存和网络状态。

## 下载 v1.5.0

**[下载安装版](https://github.com/MA-CCQ/glass-dock/releases/download/v1.5.0/Glass-Dock-1.5.0-x64-setup.exe)** · **[下载便携版](https://github.com/MA-CCQ/glass-dock/releases/download/v1.5.0/Glass-Dock-1.5.0-portable.exe)** · [最新正式版](https://github.com/MA-CCQ/glass-dock/releases/latest) · [历史版本](https://github.com/MA-CCQ/glass-dock/releases)

日常使用推荐安装版。想先试用可直接运行便携版。两种版本共用配置，一次只需运行一个。

[完整压缩包](https://github.com/MA-CCQ/glass-dock/releases/download/v1.5.0/Glass-Dock-1.5.0-Share.zip) 内含两个程序及中文使用说明。当前程序未签名，Windows 可能显示未知发布者。请核对下载来源，并将 PowerShell 命令 `Get-FileHash 文件路径 -Algorithm SHA256` 的结果与 [SHA256 校验值](https://github.com/MA-CCQ/glass-dock/releases/download/v1.5.0/SHA256SUMS.txt) 对比。校验不符请勿运行。

## 初次使用

启动后默认隐藏 Windows 原生任务栏（首次安装会展示欢迎引导说明）。要恢复任务栏，右键顶栏或底栏空白处，选择「退出 Glass Dock」。

| 操作 | 功能 |
| --- | --- |
| 按 `Alt + Space` / 顶栏搜索图标 | 打开全局搜索条，即时搜索窗口、常用应用、桌面文件、开始菜单与快捷操作 |
| 按 `Alt + Q` | 呼出或手动隐藏底栏 |
| 按 `Alt + Shift + Q` | 隐藏或恢复顶栏 |
| 按 `Ctrl + Alt + Q` | 进入或退出专注模式（隐藏两栏并静音日程提醒），恢复之前的显示组合 |
| 点击顶栏时间（`Shift + 点击`） | 展开液态玻璃农历月历与日程提醒（`Shift + 点击` 打开 Windows 通知中心） |
| 点击顶栏 CPU / 内存 / 媒体条 | 展开系统性能（网络速率、Top 6 进程）与正在播放大封面详情浮窗 |
| 将鼠标移到屏幕底边中央 | 呼出自动收起的底栏（支持多显示器模式与任意屏全屏避让） |
| 拖拽底栏常用图标 | 左右拖拽重排顺序、向上拖出取消固定，或将桌面/外部文件拖入固定 |
| 左键点击 / 悬停多窗口图标 | 启动应用、切换窗口，或在多窗口时弹出液态玻璃缩略图预览画廊 |
| 右键点击应用图标 | 固定应用（支持回收站等系统目录）、调整顺序或打开文件位置 |
| 右键点击顶栏或底栏空白处 | 打开后台托盘、专注模式、设置（含外观定制与快捷键录制）或退出 |

在「后台托盘」中，右键应用图标会优先打开应用原菜单，按住 `Shift` 右键可直接打开简版菜单。点击「系统托盘」临时显示 Windows 任务栏时，Glass Dock 底栏会让出位置，预览结束后按原有设置恢复。

## 版本更新

Glass Dock 在启动约 30 秒后及之后每 12 小时向 GitHub 查询正式版，全屏时跳过当次自动检查。可右键顶栏或底栏空白处，进入「设置 → 启动与更新」手动检查、关闭自动检查或导入/导出配置。

v1.5.0 起支持在应用内直接下载安装包并自动校验 SHA256，也可选择前往发布页下载。下载完成后，请先退出旧版，再运行新版安装包或替换便携版。v1.0.0 和 v1.1.0 用户需手动升级一次。
