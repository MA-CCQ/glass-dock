# DewDock

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-0078D6.svg)](https://github.com/MA-CCQ/glass-dock/releases/latest)
[![Release](https://img.shields.io/github/v/release/MA-CCQ/glass-dock)](https://github.com/MA-CCQ/glass-dock/releases/latest)

适用于 Windows 10 / 11 (x64) 的开源液态玻璃桌面壳（Electron + Win32 FFI `koffi`）。顶部液态玻璃胶囊状态栏集成时间/农历日历、媒体播放、CPU/内存/网络监控与全局搜索；底部凸面放大镜 Dock 用于启动常用应用、预览切换多窗口与实时访问桌面文件。

---

## 下载与版本

**当前源码版本：`v1.6.1`**（原名 Glass Dock，已更名为 DewDock；正式安装包在 [GitHub Releases](https://github.com/MA-CCQ/glass-dock/releases/latest) 发布）· [最新正式版](https://github.com/MA-CCQ/glass-dock/releases/latest) · [历史版本](https://github.com/MA-CCQ/glass-dock/releases) · [更新日志](CHANGELOG.md)

日常使用推荐安装版（`-x64-setup.exe`），免安装试用选择便携版（`-portable.exe`），两种版本共用配置。当前程序未签名，请核对下载来源，并在 PowerShell 中运行 `Get-FileHash 文件路径 -Algorithm SHA256` 与对应版本的 `SHA256SUMS.txt` 比对。

> 首次运行会隐藏 Windows 原生任务栏并展示 3 步欢迎引导。要恢复任务栏，右键顶栏或底栏空白处选择「退出 DewDock」即可自动恢复。

---

## 核心特性

- **液态玻璃顶栏、底栏与统一 Design Tokens**：实时采样背后桌面/窗口画面做高斯模糊渲染，支持暗/亮自适应，`accentColor` 与 `glassStrength` 贯通全部浮窗；顶栏提供「精简 / 标准 / 完整」三档信息密度。
- **Liquid Glass 控制中心**：点击顶栏音量/网络/电量打开控制中心，支持 Wi-Fi 与蓝牙开关及设备列表（含蓝牙断开与状态反馈）、专注模式、原生任务栏切换、多显示器独立亮度滑块，并可在设置页自定义磁贴显隐与排序。
- **底部放大镜 Dock 与拖拽编排**：常用应用原位运行指示、桌面文件实时同步、支持鼠标左右拖拽重排（`Alt + ←/→`）、向上拖出取消固定、直接拖入桌面或系统文件固定，支持回收站等系统目录。
- **多窗口缩略图预览画廊**：同一应用或资源管理器打开多个窗口时，悬停或点击即可查看实时截图缩略图，支持点选切换、单窗口关闭与全部显示。
- **系统性能与媒体详情浮窗**：顶栏显示微型专辑封面与进度条（支持网易云本地封面补全）；点击 CPU/内存或正在播放区域展开双标签浮窗，提供 CPU/内存 60 秒迷你折线图、实时网络速率、Top 6 进程（支持安全结束进程）、LRC 歌词与可拖动进度条。
- **农历月历与日程提醒**：点击顶栏时间展开液态玻璃月历与当日提醒，支持系统通知、专注模式延后补发与原子写入备份。
- **Spotlight 全局搜索增强（`Alt + Space`）**：支持中文拼音与首字母匹配（如 `wx` → `微信`）、安全离线数学计算器、常用单位换算、`>` 命令模式（含窗口左半/右半/最大化/居中/四宫格分屏布局）与纯内存剪贴板历史检索（输入 `cb` 或 `剪贴板`）。
- **系统样式（实验性，Windhawk）**：借助独立安装的 Windhawk 与本地 mod，为开始菜单主面板和文件资源管理器窗口应用玻璃材质、圆角与边框；可在设置页分别开关并查看实时状态。
- **多显示器与全屏避让**：支持主屏、跟随鼠标所在屏或指定显示器，任意显示器全屏游戏/视频时自动避让。
- **后台托盘接管、专注模式与可视化设置**：支持在线录制快捷键与冲突检测、外观细调、配置导入/导出以及应用内更新下载与强制 SHA256 校验。

---

## 常用操作


| 操作                             | 效果                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| 鼠标移到屏幕底边中央             | 呼出自动收起的底栏                                                                            |
| `Alt + Space` / 点击顶栏搜索图标 | 打开全局搜索条（支持拼音/首字母、计算器、单位换算、`>` 命令、分屏布局与 `cb` 剪贴板历史）     |
| 点击顶栏音量 / 网络 / 电量       | 打开 Apple Liquid Glass 控制中心（Wi-Fi/蓝牙列表、分屏亮度、音量、专注与任务栏开关）          |
| `Alt + Q`                        | 隐藏或呼出底栏。手动隐藏后，触底和返回桌面都不会唤起它                                        |
| `Alt + Shift + Q`                | 隐藏或恢复顶栏，重启后保留选择                                                                |
| `Ctrl + Alt + Q`                 | 进入专注模式，隐藏两栏并静音日程提醒；再按恢复原来的组合                                      |
| 点击顶栏时间（`Shift + 点击`）   | 展开液态玻璃农历月历与日程提醒（`Shift + 点击` 打开 Windows 通知中心）                        |
| 点击顶栏 CPU / 内存 / 媒体条     | 展开系统性能（含网络速率与 Top 6 进程）与正在播放大封面详情浮窗                               |
| 拖拽底栏常用图标                 | 左右拖动重排顺序（键盘 `Alt + ←/→`），向上拖出取消固定，或将桌面/外部文件拖入固定           |
| 左键点图标 / 悬停多窗口图标      | 启动应用或切换窗口；同应用多窗口时弹出液态玻璃缩略图预览画廊                                  |
| 右键图标                         | 固定到常用（支持回收站等系统目录）、取消固定、左右移动、打开所在位置、移到回收站              |
| 右键后台托盘里的应用             | 优先打开应用自己的菜单。不支持时显示简版菜单，按住 `Shift` 右键可直接打开简版                 |
| 右键顶栏时钟或底栏空白处         | 打开后台托盘、专注模式、设置、退出 DewDock                                                    |
| 设置 → 顶部栏与底栏             | 控制两栏显示、顶栏信息密度（精简/标准/完整）、顶栏层级、智能常驻、多显示器模式与全屏避让      |
| 设置 → 外观与交互               | 调节图标尺寸、间距、放大镜效果、玻璃强度、强调色、控制中心磁贴显隐/排序、感应区宽度与悬停延迟 |
| 设置 → 专注与快捷键             | 在线录制快捷键（含冲突检测与恢复默认）、配置专注长停留呼出                                    |
| 设置 → 托盘与桌面               | 选择右键菜单、管理桌面图标、打开桌面或新建文件夹                                              |
| 滚轮（桌面区）                   | 左右翻看                                                                                      |

> **让桌面只剩壁纸**：右键桌面 → 查看 → 取消勾选「显示桌面图标」。文件照样放在桌面，在 DewDock 里直接访问。

---

## 从源码运行与构建

需要 Windows 10 / 11 (x64) 及 Node.js 20+：

```powershell
git clone https://github.com/MA-CCQ/glass-dock.git
cd glass-dock
npm install

# 启动开发运行
npm start

# 运行单元测试
npm test

# 构建 Windows 安装版、便携版与 Share.zip（输出到 dist/<version>/）
npm run dist
```

### 项目结构

```text
glass-dock/
├── main.js              # Electron 主进程：窗口管理、热区、IPC 与状态同步
├── preload.js           # 各浮窗预加载桥接
├── lib/                 # Win32 FFI、控制中心、拼音/搜索、剪贴板历史、窗口布局、多屏、图标、日历、媒体与更新
├── renderer/            # tokens.css/theme-apply.js 与顶栏、底栏 Dock、控制中心、托盘、预览、详情、日历、搜索、设置与引导 UI
├── tools/               # PowerShell 辅助脚本（高清图标提取、管理员计划任务配置）
├── mods/windhawk/       # 可选的 Windhawk 样式 mod 源码（开始菜单 / 文件资源管理器）
├── docs/                # 设计与接入文档（含 windhawk-integration.md）
├── test/                # Node 内置 test runner 单元测试套件
├── build.ps1            # electron-builder 打包入口
└── publish.ps1          # 校验、构建并发布 GitHub Release 的自动化脚本
```

---

## 系统样式（Windhawk 助手）

DewDock 内置了 Windhawk 检测与配色片段助手，配合 Windhawk 社区成熟的玻璃 mod 即可让开始菜单与文件资源管理器也拥有整块通透的液态玻璃质感：

1. 安装 [Windhawk](https://windhawk.net/)（需管理员授权）。
2. 在 Windhawk **Explore** 中安装以下社区 mod：
   - **Windows 11 Start Menu Styler**（推荐主题：`TranslucentStartMenu`）
   - **Windows 11 File Explorer Styler**（推荐主题：`Translucent Explorer11` 或 `LiquidGlass`）
   - **Translucent Windows**（开启 `Extend effects into entire window` 与 `Text alpha blending`）
3. 打开 DewDock「设置 → 外观与交互 → 系统样式（Windhawk 助手）」，点击 **「复制配色代码」**，将 `<WindhawkBlur .../>` 粘贴到 `Start Menu Styler → Textual mode` 即可对齐 DewDock 当前的玻璃强度与深浅色。

---

## 更新与配置

- **应用内更新**：软件启动 30 秒后及每 12 小时自动向 GitHub 查询正式版（全屏时跳过），可在「设置 → 启动与更新」手动检查、在应用内直接下载安装包并校验 SHA256，或导入/导出配置文件。
- **配置目录**：`%APPDATA%\glass-dock\config.json`（含 `shortcut`、`topbarShortcut`、`bothBarsShortcut`、`searchShortcut`、`hotZoneWidth`、`dwellMs` 等，均可在设置界面直接调整）。
- **托盘与任务栏**：若后台托盘仅显示简版菜单，可点击托盘右上角「系统托盘」临时呼出 Windows 通知区（期间底栏自动让位，结束后按原设置恢复）。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
