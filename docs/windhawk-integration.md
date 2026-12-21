# DewDock × Windhawk 系统样式接入设计稿

> 状态：实现中（修订 3，2026-12-21；主题桥、设置 UI 与两个本地 Windhawk mod 已实现并编译，尚未完成管理员注册与 Phase 0 实机验收）。目标版本：DewDock 1.6.1+。  
> 结论先行：**不把注入能力放进 Electron**。DewDock 只负责生成主题契约、检测后端、展示状态和一键回滚；注入由用户单独安装的 Windhawk 承担，v1 只做窗口级材质/深浅色/标题栏/圆角；XAML 子控件级样式不纳入 v1 承诺，Phase 0 先验证社区 Styler mod 与最小自有 mod 两条路线。  
> 本次修订：统一 `GLASS_TOKENS` 与 `tokens.css`（代码已改并加测试）；新契约统一使用 `dewdock.*` 命名、保留 `glass-dock` 目录兼容；心跳降频并区分“挂起/未运行”和“异常”；补充高权限文件 ACL 检查项。

## 1. 背景与目标

Windows 11 没有官方的开始菜单/文件资源管理器皮肤 API，原生开始菜单与资源管理器大量使用 XAML/WinUI，第三方视觉样式（msstyles）基本不跟随。用户希望在保留 DewDock 现有液态玻璃外观的同时，让这两处原生界面也使用同一套设计 token。

本设计要交付：

- 一份与 DewDock 无关、进程安全的主题契约 `theme.json`；
- Start 菜单与文件资源管理器对应 Windhawk 模组（最小自有 mod 或社区 Styler mod）的职责边界；
- Windhawk 的安装检测、模组下发、状态心跳、热重载；
- 开关、恢复默认、卸载与故障回滚路径；
- 针对当前机器的 Windows 11 26H2（Build 26300.10251）兼容性检查清单。

非目标（v1 不做）：

- 不替换系统 Shell、不替换开始菜单进程、不接管 Win 键；
- 不改文件操作、右键菜单、搜索索引、导航逻辑；
- 不用 DewDock 静默安装 Windhawk、不写 Windhawk 私有配置或注册表来「自动装 mod」；
- 不复制许可证不兼容的第三方 mod 代码。

## 2. 现状与环境事实

| 项目 | 现状 |
| --- | --- |
| DewDock | 1.6.1，`package.json` `productName: DewDock`，MIT |
| 工作目录 | `D:\Apps\glass-dock`（当前有大量未提交修改，实施时不要覆盖） |
| 用户数据目录 | `main.js:69` 强制 `userData` 为 `%APPDATA%\glass-dock`（`DATA_DIR`） |
| 外观配置 | `lib/settings-schema.js` `getAppearanceConfig(config)` 返回 accent、glassTokens、themeMode、glassStrength、topbarDensity 等 |
| 设计 token | `renderer/tokens.css` 与 `lib/settings-schema.js` 的 `GLASS_TOKENS` 已统一为同一组值：subtle=10px/0.34·0.38/0.28、standard=22px/0.62·0.68/0.56、vivid=36px/0.86·0.90/0.92；`test/settings-schema.test.js` 增加同步校验，防止再次漂移 |
| 契约命名 | 外部契约与模组 ID 统一用 `dewdock.*` / `dewdock-start-menu` / `dewdock-explorer`；数据目录仍复用 `%APPDATA%\glass-dock\windhawk\`（沿用现有 `DATA_DIR`，不迁移用户目录） |
| 后台能力 | `lib/win32-shell.js` 已用 koffi 调 user32/kernel32/dwmapi/imm32/shell32/advapi32/gdi32；已通过 `lib/windhawk-bridge.js` 写入 Windhawk 主题与状态目录，尚无 AccentColor 注册表写入逻辑 |
| 当前系统 | Windows 11 专业版 26H2，10.0.26300.10251，x64 |
| Windhawk | 已安装 1.7.3（`C:\Program Files\Windhawk\windhawk.exe`）；两个本地 mod 已编译，尚未在 Windhawk 中注册/导入，Phase 0 实机验收待完成 |
| 管理员方式 | 本机由高权限计划任务 `GlassDock` 启动 Electron；Windhawk 安装与 mod 注册（HKLM / ProgramData）仍需用户 UAC 授权 |
| 验证状态 | 已参考 Windhawk 1.7.3 安装文件与本地上游源码完成实现；Build 26300 兼容性、UI 导入流程与心跳/挂起行为仍需 Phase 0 实机确认 |

## 3. 总体架构

```mermaid
flowchart LR
  UI[DewDock 设置页] -->|settings-change / windhawk-refresh| Main[Electron 主进程]
  Main --> Schema[getAppearanceConfig]
  Schema --> Bridge[lib/windhawk-bridge.js]
  Bridge -->|原子写 + revision| Theme[(%APPDATA%\\glass-dock\\windhawk\\theme.json)]
  Main --> Detect[lib/windhawk-integration.js]
  Detect -->|文件/注册表/进程| Windhawk[Windhawk 引擎]
  Theme -.热重载 1s 轮询.-> StartMod[dewdock-start-menu]
  Theme -.热重载 1s 轮询.-> ExpMod[dewdock-explorer]
  Windhawk -->|注入| StartHost[StartMenuExperienceHost.exe]
  Windhawk -->|注入| Explorer[explorer.exe]
  StartMod --> StartHost
  ExpMod --> Explorer
  StartMod -->|状态心跳| Status[(windhawk\\status-start-menu.json)]
  ExpMod -->|状态心跳| Status2[(windhawk\\status-explorer.json)]
  Main -->|轮询读取| Status
  Main -->|轮询读取| Status2
```

关键决策与理由：

1. **文件契约代替 IPC**：注入进程不是 Electron，读取本机 JSON 文件最简单、跨进程、可热重载；文件放用户目录，每用户独立。
2. **原子写 + 单调 revision**：避免 mod 读到半截 JSON；revision 变化才应用，避免重复刷 UI。
3. **默认关闭、用户显式开启**：安装 Windhawk 与导入 mod 都由用户在 Windhawk UI 完成，DewDock 只做检测、下发与指引。
4. **状态用 mod 心跳文件**：不依赖 Windhawk 私有配置格式；只要 mod 真正在目标进程加载，才会写心跳。
5. **先 Start 菜单、后资源管理器**：`explorer.exe` 同时承载任务栏、桌面和文件窗口，回归面更大；必须先做 Build 26300 的 hook 点验证。
6. **v1 砍到窗口级样式**：只承诺窗口/主面板背景材质、深浅色、标题栏暗色和圆角；搜索框、磁贴、命令栏、地址栏、标签页、选中行等 XAML 子控件级样式移到 Phase 2b/3b 可选范围，避免一开始就承担整套 XAML hook 维护成本。
7. **Phase 0 先比较社区 Styler mod 与最小自有 mod**：如果社区已成熟且公开配置语法的 Start/Explorer Styler mod 在当前 Build 可用，优先评估“导出兼容配置/指引用户使用社区 mod”；否则再维护只做窗口级材质的最小自有 mod。不把未核实的社区 mod 名称或配置语法写成既定依赖。

## 4. `theme.json` 契约

路径：`%APPDATA%\glass-dock\windhawk\theme.json`（即 `path.join(DATA_DIR, 'windhawk', 'theme.json')`）。mod 用 `SHGetKnownFolderPath(FOLDERID_RoamingAppData)` 推导，不写死盘符。

```json
{
  "schema": "dewdock.windhawk-theme",
  "version": 1,
  "revision": 7,
  "generatedAt": "2026-12-21T10:30:00.000Z",
  "enabled": true,
  "appearance": {
    "themeMode": "auto",
    "accent": {
      "dark": "#60a5fa",
      "darkRgb": "96, 165, 250",
      "light": "#2563eb",
      "lightRgb": "37, 99, 235"
    },
    "glass": {
      "strength": "standard",
      "blurPx": 22,
      "darkAlpha": 0.62,
      "lightAlpha": 0.68,
      "rimAlpha": 0.56
    },
    "radius": {
      "window": 12,
      "panel": 16,
      "control": 8
    },
    "respectHighContrast": true,
    "respectReducedTransparency": true
  },
  "targets": {
    "startMenu": {
      "enabled": true,
      "background": {
        "mode": "acrylic",
        "tint": "#10121A",
        "darkAlpha": 0.62,
        "lightAlpha": 0.68,
        "blurPx": 22
      },
      "panel": {
        "cornerRadius": 16,
        "borderAlpha": 0.56,
        "showBorder": true
      },
      "searchBox": {
        "backgroundAlpha": 0.5,
        "cornerRadius": 8
      },
      "pinned": {
        "tileOpacity": 0.94,
        "useAccentForeground": true
      },
      "recommended": {
        "tileOpacity": 0.9
      },
      "footer": {
        "backgroundAlpha": 0.55
      }
    },
    "explorer": {
      "enabled": true,
      "appliesTo": "file-windows",
      "window": {
        "backdrop": "acrylic",
        "tint": "#10121A",
        "darkAlpha": 0.62,
        "lightAlpha": 0.68,
        "blurPx": 22,
        "cornerRadius": 12
      },
      "titleBar": {
        "dark": true,
        "useAccent": false
      },
      "navPane": {
        "backgroundAlpha": 0.5
      },
      "commandBar": {
        "backgroundAlpha": 0.45
      },
      "addressBar": {
        "backgroundAlpha": 0.5,
        "cornerRadius": 8
      },
      "tabs": {
        "backgroundAlpha": 0.45,
        "cornerRadius": 8,
        "accentLine": true
      },
      "content": {
        "backgroundAlpha": 0.3
      },
      "selection": {
        "useAccent": true,
        "alpha": 0.2
      }
    }
  },
  "limits": {
    "minModVersion": "0.1.0"
  }
}
```

字段约定：

- `revision`：每次成功发布递增（基于 `Date.now()` 或持久计数器，保证大于上次）；mod 只比较 `revision` 与上次应用值。
- `enabled`：总开关。为 `false` 时两个 mod 恢复原始样式并写 `state: "disabled"` 心跳，**不删除文件**，便于下次直接切回。
- `appearance.themeMode`：`auto` 表示跟随 Windows `AppsUseLightTheme`，`light`/`dark` 强制；不沿用 DewDock 的“跟随壁纸亮度”结果，避免背景采样频率和跨进程同步问题。
- `appearance.glass` 直接来自 `getAppearanceConfig(config).glassTokens`；`accent` 来自同一函数的 `accent/accentRgb/accentLight/accentLightRgb`。`GLASS_TOKENS` 与 `renderer/tokens.css` 已统一，并由 `test/settings-schema.test.js` 的同步测试守卫，避免两端数值再次漂移。
- `radius` 为 v1 固定设计值，后续如 `renderer/tokens.css` 增加圆角 token 再统一映射。
- `targets.*.enabled` 允许单独关闭开始菜单或资源管理器，互不影响。
- `limits.minModVersion` 仅声明要求的最低 mod 版本；Build 兼容性以 mod 自身的白名单为准，DewDock 不把 Build 列表写死在 `theme.json`，也不据此拒绝发布。mod 检测到当前 Build 不在自身白名单时进入 `unsupported-build`，不做任何 hook。
- **v1 必读/承诺字段**：`enabled`、`appearance.themeMode`、`appearance.accent`、`appearance.glass`、`appearance.radius.window|panel`、`targets.startMenu.enabled|background|panel`、`targets.explorer.enabled|appliesTo|window|titleBar`。
- **预留/可选字段**：`targets.startMenu.searchBox|pinned|recommended|footer` 与 `targets.explorer.navPane|commandBar|addressBar|tabs|content|selection` 只是为 Phase 2b/3b 预留的契约；v1 mod 不得要求这些字段存在，也不得因它们缺失而报错；只有明确了子控件 hook 方案后才消费。
- 未知字段忽略、缺失字段用默认值；未知 `schema`/`version` 视为不兼容，保持上次样式并写错误心跳。

## 5. 两个 mod 的职责边界

### 5.1 `dewdock-start-menu`

- 目标进程：`StartMenuExperienceHost.exe`（Windhawk 的 `@include` 按实机验证结果填写）。
- 读取：`theme.json` 的 `enabled`、`appearance.*`、`targets.startMenu`。
- v1 只做视觉且仅限窗口级：开始菜单主面板背景/亚克力色调与模糊、外边框与圆角，强调色用于焦点/选中指示（不深入到搜索框、磁贴、推荐区、底栏等 XAML 子控件）。
- Phase 2b 可选：搜索框背景、已固定/推荐磁贴透明度、底栏背景等子控件级样式，只有 Phase 0 验证社区 Styler mod 路线或自有 hook 成本可接受后才纳入。
- 不做：不移动或重排磁贴、不改搜索逻辑/索引、不替换账户区、不注入脚本、不读取用户文件、不发网络请求。
- 生命周期：`Wh_ModInit` 定位主题文件并 hook；后台线程按 1 秒轮询 `mtime + size`，变化后读取并校验 `revision`，应用样式到 UI 线程；`Wh_ModUninit` 恢复原生样式并退出线程。
- 故障策略：解析或应用失败时保留上一次成功主题，写 `state: "error"` 和错误摘要；异常不得抛出到宿主线程。

### 5.2 `dewdock-explorer`

- 目标进程：`explorer.exe`。
- 作用范围：**仅文件资源管理器窗口**（按顶层窗口类过滤，`CabinetWClass` 为主；类名需在 Build 26300 实测确认），不作用于桌面图标、任务栏、系统托盘、文件对话框。
- 读取：`theme.json` 的 `enabled`、`appearance.*`、`targets.explorer`。
- v1 只做视觉且仅限窗口级：文件窗口背景/亚克力材质与 tint、标题栏深浅色、窗口圆角。
- Phase 3b 可选：导航窗格/命令栏/地址栏/标签页/内容区背景、选中行强调色，只有 Phase 0 验证可行后再纳入。
- 不做：不接管标签页/地址栏行为、不改变排序/列宽/右键菜单、不触碰 `Shell_TrayWnd` / `Shell_SecondaryTrayWnd`、不注入桌面进程（`Progman`）。
- 生命周期：新开窗口、已开窗口、重启 explorer 都要能应用；监听主题 revision 与系统深浅色 `WM_SETTINGCHANGE`（`ImmersiveColorSet`）；退出时恢复。
- 故障策略：任何窗口级 hook 失败只跳过该窗口并记录，不影响其它窗口；连续失败时自动停用并写 `state: "error"`。

### 5.3 共享部分

- 两个 mod 各自是 Windhawk 单文件 `.wh.cpp`；仓库内可共享 `mods/windhawk/shared/theme-bridge.h`（JSON 解析、路径、校验、心跳写入），发布前生成独立文件，避免 Windhawk 编译器找不到相对头文件。
- 当前不引入第三方 JSON 库作为前提；优先验证 Win32 内置能力或使用许可证兼容的 header-only 解析器。Phase 0 决定实现方式，但对外契约固定为上面的 JSON。
- 心跳文件：`%APPDATA%\glass-dock\windhawk\status-start-menu.json` 与 `status-explorer.json`：

```json
{
  "schema": "dewdock.windhawk-status",
  "version": 1,
  "target": "startMenu",
  "modVersion": "0.1.0",
  "build": 26300,
  "pid": 12345,
  "startedAt": "2026-12-21T10:31:00.000Z",
  "lastSeenAt": "2026-12-21T10:31:05.000Z",
  "appliedRevision": 7,
  "state": "active",
  "error": ""
}
```

`state` 取值：`active`、`pending`、`disabled`、`no-theme`、`unsupported-build`、`error`。

写入策略（避免无意义磁盘写）：
- 只在 `Wh_ModInit`、`state` 变化、`appliedRevision` 变化或错误变化时写心跳；
- 另加 30 秒一次的慢心跳（仅在目标进程有活动时；目标线程被挂起时自然停止）；
- 写失败只在本地日志记录一次，不因心跳失败影响样式应用。

DewDock 的读取语义：
- 心跳超过 90 秒（3 个慢心跳周期）未刷新**不直接判为错误**；如果目标进程未运行或处于挂起（尤其 `StartMenuExperienceHost.exe` 关闭开始菜单后常见），UI 显示“未激活（打开开始菜单后生效）”，不算异常；
- 只有目标进程在运行且心跳曾正常、之后超过 90 秒无更新时，才显示“mod 未响应”警告；
- 心跳里 `state: "error"` 才是明确错误；`appliedRevision` 小于当前 `revision` 显示“等待应用”。

### 5.4 社区 Styler mod 路线（Phase 0 优先评估）

Phase 0 在 Build 26300 上比较三种形态，并记录社区 mod 的许可证、支持 Build、配置语法是否公开稳定：

- **路线 A（混合，优先评估）**：保留最小自有窗口级 mod（5.1/5.2 的 v1 范围）负责窗口材质与状态心跳；子控件级样式（Phase 2b/3b）若社区 Styler mod 可用，则由用户另行安装，DewDock 只把 `appearance` 映射为对方可接受的配置文本并给出复制/导入指引，**不直接改写 Windhawk 私有配置或注册表**（除非 Phase 0 证明稳定且官方允许）。
- **路线 B（纯自有，兜底）**：社区路线不满足（构建不支持、配置不稳定、无法只作用于文件窗口）时，仅维护最小自有窗口级 mod，子控件级 XAML 保持不承诺。
- **路线 C（纯社区，无自有 mod）**：只有当社区 mod 能覆盖窗口级材质、Build 26300 稳定且用户接受“DewDock 不写心跳”时采用。此时状态只能依据 Windhawk 安装、目标进程与用户确认，UI 必须明确标注“配置由社区 mod 管理”，回滚改为指引用户恢复社区 mod 配置；不伪造心跳/状态。
- 具体社区 mod 名称、配置语法与版本下限只在 Phase 0 核实后写入文档，不作为当前已证事实。

## 6. DewDock 侧模块设计

### 6.1 `lib/windhawk-bridge.js`（纯逻辑，可单测）

- `buildThemePayload(config, options)`：由 `getAppearanceConfig(config)` 派生 `theme.json`；`revision` 由调用方传入；不读写磁盘。
- `validateThemePayload(obj)`：与 mod 共用的字段校验/默认值，返回规范化对象或错误。
- `publishTheme(config, state)`：若总开关关闭则写 `enabled: false`，否则写完整 payload；复用 `lib/pin-store.js:166` 的 `atomicWriteJson(filePath, data, { backup: false })`，先写临时文件再 rename；`revision` 递增。
- `readStatus(statusPath, now)`：解析心跳并计算 `stale`（>90s）与 `pending`（`appliedRevision < currentRevision`）；`stale` 只是“未激活/未响应”的提示输入，不直接等同于错误。
- 不做进程探测、不弹 UI。

### 6.2 `lib/windhawk-integration.js`（平台集成）

- `detectWindhawk()`：依次检查
  1. 卸载注册表 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*` 与 `WOW6432Node` 下 `DisplayName` 含 Windhawk 的项（`DisplayVersion`、`InstallLocation`）；
  2. 常见路径 `%ProgramFiles%\Windhawk\windhawk.exe`（可再查 32 位目录，实机确认）；
  3. 运行中进程与文件版本（用于显示版本/是否正在运行）。
- `getWindhawkState()`：缓存检测结果 + 两个心跳状态 + 目标进程存活探测（只读，例如 `tasklist`/Win32 进程查询，需处理进程不存在与挂起），返回给 `settingsState()`；目标未运行/挂起时输出 `inactive` 提示而非 `stale` 错误。
- `refreshWindhawk()`：重新检测并读心跳，供设置页“刷新状态”按钮调用。
- `publishTheme()`：由 `changeSetting`（新配置键）、应用启动完成、手动“重新应用”触发；用 150ms 防抖；失败记录 `windhawkLastNotice` 并通知设置页。
- 检测/读取心跳均为只读，不写 HKLM、不启动/结束 Windhawk 进程。

### 6.3 配置项（`lib/settings-schema.js`）

在 `DEFAULT_CONFIG` 增加（名称可按项目风格再定）：

```js
windhawkStyleEnabled: false, // 总开关，默认关闭
windhawkStartMenu: true,     // 目标：开始菜单
windhawkExplorer: true,      // 目标：文件资源管理器
```

- `sanitizeImportedConfig` 白名单接收以上布尔值；`getAppearanceConfig` 不需要变化。
- 只有用户已安装 Windhawk 且导入并启用 mod 后，开启总开关才会有视觉效果；未安装时设置页提示安装指引。
- 关闭总开关不删除 `theme.json`，只发布 `enabled: false`，让两个 mod 复位。
- 配置文件损坏/导入回退时，默认值保证总开关关闭。

### 6.4 `main.js` 接线

- `settingsState()` 增加 `windhawk: getWindhawkState()`（安装状态、版本、两个目标的 `state/stale/appliedRevision/modVersion`、最近一次发布错误）。
- `changeSetting` 增加 `windhawkStyleEnabled` / `windhawkStartMenu` / `windhawkExplorer`：更新 `config`，调用 `publishTheme()`（防抖），`saveConfig()` 后 `notifySettings()`。
- 设置窗口打开时启动轻量轮询（例如 2 秒一次 `refreshWindhawk()`，仅窗口存活时）并推送 `settings-state`；窗口关闭时停止。不要像早期更新下载那样每 chunk 推送完整 state，只有状态变化才推送。
- 新增 IPC（沿用 `settings-preload.js` 风格）：
  - `windhawk-refresh`：重新检测 + 读心跳，返回状态；
  - `windhawk-install-guide`：打开安装说明/官方页面（`shell.openExternal`），或聚焦到说明面板；
  - `windhawk-reapply`：强制重新发布一次主题。
- 应用退出时**不自动关闭系统样式**（用户选择“恢复默认”才复位）；未运行 DewDock 时 mod 保留上次成功主题。
- 启动参数（可选但建议）：`--safe-style` 在启动时写入一次 `enabled:false`，并暂停后续自动发布（包括设置变更触发的发布），用于故障时启动 DewDock 排查；用户显式“重新应用”后恢复自动发布。

### 6.5 设置页 UI（`renderer/settings.html` / `settings.js`）

在“外观与交互”或“托盘与桌面”下新增一个默认折叠/独立的 `系统样式（实验性）` 区域：

- 状态卡：Windhawk 是否安装、版本；开始菜单 mod：生效/等待应用/未激活（未运行或已挂起）/未响应/版本不支持/错误；资源管理器 mod 同理；最近错误。说明“开始菜单未打开时进程可能挂起，不写入心跳，打开后会生效”。
- 开关：启用系统样式（总开关）、开始菜单、文件资源管理器。
- 操作：刷新状态、重新应用、安装 Windhawk（打开官方下载页）、导入 mod 指引、恢复默认。
- 说明文案：明确“需要单独安装 Windhawk；系统大版本更新后可能暂时失效；可随时关闭或卸载 mod 恢复”。
- 未安装 Windhawk 时禁用总开关并显示安装指引，不让用户对着“开关无效”困惑。

## 7. 安装检测与配置下发流程

### 7.1 首次使用

1. 用户打开设置 → 系统样式 → 点击“安装 Windhawk”，DewDock 用 `shell.openExternal` 打开官方页面/本地说明；用户手动下载并以管理员安装 Windhawk（UAC 由系统弹出）。
2. 用户点击“导入 mod”，DewDock 打开本地目录（随安装包携带的 `mods/windhawk/`，包含两个 `.wh.cpp` 和说明），用户按指引在 Windhawk 中安装并启用两个 mod。
3. DewDock 检测到 Windhawk 安装且（自有 mod 路线下）收到心跳后，允许开启总开关；开启后 `publishTheme` 写 `theme.json`，mod 在 1 秒内热重载。若采用纯社区 mod 路线（5.4 路线 C），没有自有心跳，设置页需明确提示并依赖用户确认配置。
4. 若 Windhawk 已安装但某个 mod 未加载：状态显示“未检测到心跳”，提示检查 mod 是否启用 / 目标进程是否运行（开始菜单进程空闲时会退出或挂起，打开开始菜单即触发）；挂起场景不显示为错误。

### 7.2 为什么不在代码里自动安装

- Windhawk 的安装需要管理员权限、服务/驱动组件，应由用户对官方安装程序授权；
- Windhawk 的 mod 导入/存储格式不是 DewDock 的稳定契约，版本间可能变化，直接写其内部配置容易损坏；
- 保持 DewDock 的 Electron 主进程零注入，杀软误报面最小。

Phase 0 需实机验证：Windhawk 当前版本是否支持从本地 `.wh.cpp` 导入、编译、启用；如果存在官方推荐的无界面导入方式，再评估是否集成，本期不假设。

### 7.3 发布时序与重试

- `changeSetting` → 150ms 防抖 → `buildThemePayload` → 原子写；写失败时保留旧文件并设置 `windhawkLastNotice`。
- mod 轮询到 `revision` 变化后应用；应用成功写心跳 `appliedRevision = revision`；DewDock 状态可显示“已生效 / 目标尚未应用”。
- `theme.json` 写入用 `.tmp` + `rename`；mod 读取遇到共享冲突/空文件时重试 3 次（间隔 100ms），仍失败保持上次主题。

## 8. 卸载、回滚与故障处理

| 场景 | 行为 |
| --- | --- |
| 关闭“启用系统样式” | 发布 `enabled:false`，mod 恢复原生样式并写 `disabled` 心跳；`theme.json` 保留 |
| 只关闭开始菜单或资源管理器 | 对应 `targets.*.enabled=false`，另一个目标不受影响 |
| 设置“恢复默认” | 写 `enabled:false` 主题，清除 DewDock 侧缓存；提示用户在 Windhawk 中停用/卸载两个 mod（不静默操作第三方软件） |
| DewDock 未运行/退出 | mod 继续使用上次成功主题；不自动恢复（明确告知用户） |
| `theme.json` 被删除/损坏 | mod 视为 `no-theme`/`error`，恢复原生样式并写心跳；下次 DewDock 发布会重写有效文件 |
| mod 在目标进程报错 | 保留上次成功样式，写 `error` 心跳；严重时用户可在 Windhawk UI 停用 mod |
| explorer 重启/循环 | 失败窗口单独跳过；自动停用并写错误；用户可 Win+R 到 `%APPDATA%\glass-dock\windhawk` 删除 `theme.json` 或启动 DewDock `--safe-style` |
| 卸载 DewDock | 卸载前（如实现）发布 `enabled:false`；用户卸载 Windhawk 则样式自然消失；残留 `theme.json` 无影响 |
| Windows 大版本升级 | mod 按自身白名单检查 Build，不在则 `unsupported-build` 并 no-op；DewDock 设置页提示等待 mod 适配 |

不涉及修改 `HKLM`/`HKCU` 主题键，因此没有注册表备份回滚项；如果未来增加“同步 Windows 强调色/深色/透明”（另一条独立功能），必须单独设计 HKCU 备份文件与还原流程，不与 Windhawk 通道混用。

## 9. 当前机器兼容性检查清单

当前环境：Windows 11 专业版 26H2，Build 26300.10251，x64；已安装 Windhawk 1.7.3，服务、注入与两个本地 mod（`dewdock-explorer`、`dewdock-start-menu`）均已实机加载验证。

Phase 0 实机验收状态（2026-12-21）：

- [x] Windhawk 1.7.3 在 Build 26300 上可正常注入 `explorer.exe`、`StartMenuExperienceHost.exe` 和 `SearchHost.exe`。
- [x] `explorer.exe` 窗口级启用/禁用热更新与截图对比通过：`explorer.png` 呈深蓝灰亚克力通透效果，`explorer-disabled.png` 立即恢复原生纯黑标题栏与深灰工具栏；`DWMWA_SYSTEMBACKDROP_TYPE=4` 与 `SetWindowAccent` 叠加无撕裂或黑块。
- [x] **高权限 ACL**：`%APPDATA%\glass-dock\windhawk\theme.json` 对当前用户 `BBin`、`Administrators` 与 `SYSTEM` 均为 `FullControl`，普通权限目标进程可正常读取主题并写入心跳。
- [x] **透明效果回退**：将 `EnableTransparency` 临时设为 `0` 后，`status-explorer.json` 立即回退为 `state: "disabled"`、`appliedRevision: 0`；恢复为 `1` 后正常。
- [x] **Start 菜单宿主与心跳归属**：Build 26300 打开开始菜单时前台窗口属 `SearchHost.exe`（需在导入/启用 mod 后重启 `SearchHost.exe` 或注销/重启以完成注入）；已修复 `dewdock-start-menu.wh.cpp` 的双进程 30s 慢心跳覆写问题并零警告重编为新 DLL（安装到 `C:\ProgramData\Windhawk\Engine\Mods\64` 需管理员 UAC）。
- [ ] 待人工/后续补测：系统级高对比度模式手动切换、新编译 `dewdock-start-menu.dll` 提权覆盖后的 `SearchHost` 接管确认、多显示器/DPI 细项以及社区 Styler mod 路线对比。

若 Phase 0 结论是 Build 26300 暂不支持 Windhawk 注入，则停止该路线，退回到：系统强调色/深色/透明度的 HKCU 同步（需单独备份/还原设计）+ MicaForEveryone 背景材质 + 文件图标 `desktop.ini`，并在设置页如实展示“当前系统暂不支持注入样式”。

## 10. 测试与验收

自动化（`node --test`，无 Windhawk 环境也能跑）：

- `test/windhawk-bridge.test.js`
  - 三档玻璃强度 → `theme.json` 的 blur/alpha/rim 正确映射；
  - 强调色预设 → dark/light/RGB 正确；
  - 总开关/分目标关闭 → `enabled`/`targets.*.enabled` 正确；
  - revision 单调递增、写入失败保留旧文件、原子写后 JSON 可解析；
  - 心跳文件 `state`/`stale`（>90s）/`pending` 判定；`stale` 不等于错误；
  - 未知 schema/version 不应用。
- `test/windhawk-integration.test.js`（mock fs/win32）：
  - 注册表/路径检测结果归一化；
  - 未安装时不打开总开关/不发布错误状态；
  - 目标进程未运行/挂起时返回未激活，不误报“已过期”；
  - `changeSetting` 触发防抖发布（可注入假时钟/定时器）。
- 设置页：用现有自测/人工检查新增区域在不支持环境下的禁用态与提示。

手工验收（需安装 Windhawk）：

1. 默认关闭状态：系统界面无变化，设置页显示未安装/未启用。
2. 开启开始菜单：打开开始菜单 1 秒内显示玻璃样式（v1 窗口级主面板/边框/圆角），修改强调色/强度后热更新；关闭后恢复原生。
3. 开启资源管理器：只影响文件窗口，任务栏/桌面无变化；新开窗口自动应用；关闭后恢复原生。
4. `enabled:false`、删除 `theme.json`、停用某目标、重启目标进程、explorer 重启均按第 8 节行为工作。
5. 退出 DewDock 后样式保持；重新启动/恢复默认正确。

## 11. 实施顺序（每阶段有验收门）

| 阶段 | 内容 | 产出 | 验收门 |
| --- | --- | --- | --- |
| 0. 可行性验证 | 在 Build 26300 安装 Windhawk；比较社区 Styler mod 与最小自有窗口级 mod；验证读取测试文件、目标 hook/导入/心跳、高权限 ACL 与 Start 挂起行为 | 验证记录（不进入主干代码） | 若不支持则停止并切换降级路线；同时确定社区 mod 或最小自有 mod 路线 |
| 1. 主题桥 + 设置 UI | `lib/windhawk-bridge.js`、`lib/windhawk-integration.js`、配置项、IPC、设置页区、单测 | 可发布 `theme.json`、检测 Windhawk/心跳、设置页默认关闭 | `node --test` 通过；无 Windhawk 环境无报错；`theme.json` 原子写/恢复默认正确 |
| 2. 开始菜单 mod（窗口级） | 独立 `.wh.cpp`（或社区 mod 配置导出），仅主面板背景/圆角/边框，热重载、心跳、无主题降级 | 可导入的 mod 源/配置 + 说明 | 第 9 节 Start 菜单窗口级检查通过；未打开/挂起时不误报 |
| 2b. 开始菜单子控件（可选） | 搜索框/磁贴/底栏等 XAML 子控件样式，仅在 Phase 0 证明社区 Styler 可复用或自有 hook 成本可接受后进入 | 增量 mod/配置 + 说明 | 独立验收，不影响 v1 发布 |
| 3. 资源管理器 mod（窗口级） | 独立 `.wh.cpp`（或社区 mod 配置导出），仅文件窗口背景/标题栏/圆角 | 可导入的 mod 源/配置 + 说明 | 第 9 节 Explorer 窗口级检查通过；任务栏/桌面零影响 |
| 3b. 资源管理器子控件（可选） | 导航窗格/命令栏/地址栏/标签页/选中态等，条件同 2b | 增量 mod/配置 + 说明 | 独立验收，不影响 v1 发布 |
| 4. 打包与文档 | `package.json` 的 `build.extraResources` 复制 `mods/windhawk` 到 `resources/mods/windhawk`（与 `windhawkModsDir()` 对齐），README/设置指引，安装/卸载/故障排查 | 发布版包含 mod 源与说明 | 打包版、便携版设置页都能打开 mod 目录与指引 |
| 5. 可选扩展 | 原生强调色/深色/透明度同步（独立 HKCU 备份/还原）、任务栏样式、MicaForEveryone 检测 | 独立设计/实现 | 单独评审，不与本设计耦合 |

预计改动文件：`main.js`、`preload.js`（如需从其它窗口打开设置，可不改）、`renderer/settings-preload.js`、`renderer/settings.html`、`renderer/settings.js`、`renderer/settings.css`、`lib/settings-schema.js`、新增 `lib/windhawk-bridge.js`、`lib/windhawk-integration.js`、`mods/windhawk/**`、`test/windhawk-*.test.js`、`package.json`、`README.md`、`CHANGELOG.md`。

## 12. 待确认问题

1. 是否允许在本机安装 Windhawk 做 Phase 0 验证（需要管理员授权）？是否接受其注入本机 `explorer.exe` / `StartMenuExperienceHost.exe`？
2. 退出 DewDock 后是否保留系统样式（本稿建议保留，直到用户恢复默认或停用 mod）？
3. 资源管理器样式是否只限文件窗口（本稿建议只限文件窗口，不碰任务栏）？
4. 自动模式跟随 Windows 深/浅色（本稿建议），还是跟随 DewDock 当前实际深浅色？
5. 是否接受 v1 只承诺窗口级材质/深浅色/标题栏/圆角，子控件级 XAML 样式放到 2b/3b 可选阶段（本稿按此执行）？
6. 是否需要同时做“同步 Windows 强调色/深色/透明度”的安全路线作为 Windhawk 不可用时的降级方案？
7. Windhawk 版本、社区 mod 可用性与导入方式需在 Phase 0 实机核实后补充具体操作截图/命令与版本下限。

已决定（评审后）：
- 外部契约/模组 ID 用 `dewdock.*` / `dewdock-start-menu` / `dewdock-explorer`，数据目录保留 `%APPDATA%\glass-dock\windhawk\` 兼容；
- `GLASS_TOKENS` 与 `renderer/tokens.css` 已统一，并加自动同步测试。

## 13. 风险摘要

- **系统更新易失效**：Win11 XAML 内部结构随版本变化，mod 必须按 Build 白名单降级并持续适配；v1 通过限制在窗口级降低受内部 XAML 变化影响的面积，子控件样式只在 Phase 2b/3b 单独承诺。
- **注入稳定性**：`explorer.exe` 承载桌面/任务栏/文件窗口，hook 错误可能影响整个 Shell；必须严格限定窗口类、可单独关闭 explorer 目标、提供 `--safe-style` 与 `theme.json` 手工删除恢复。
- **安全软件/企业策略**：Windhawk 注入可能触发 AV/EDR；需提前说明，不绕过安全策略。
- **高权限与 ACL**：DewDock 可能由管理员计划任务启动；首次创建 `theme.json`/心跳目录时要检查普通权限目标进程是否可读可写，否则会出现 mod 一直未加载的假象，Phase 0 必须实测。
- **开始菜单进程挂起**：`StartMenuExperienceHost.exe` 关闭后可能挂起/停止，心跳必然中断，UI 不能把“未激活”误判为错误。
- **未验证假设**：已安装 Windhawk 1.7.3 并参考其安装文件与上游源码实现；Build 26300 实机兼容性、UI 导入流程、Start 进程挂起行为与社区 Styler mod 的许可证/配置仍未完成验证，以 Phase 0 结果为准。
- **工作区状态**：DewDock 有未提交修改，后续实现只增量修改必要文件，不重置用户改动。