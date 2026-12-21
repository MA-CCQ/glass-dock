# Windhawk 系统样式：阶段 0 进度清单

> 记录时间：2026-12-21（Asia/Shanghai）
> 当前状态：**已暂停，等待继续阶段 0 实机验证**
> 工作目录：`D:\Apps\glass-dock`
> 未执行 Git 提交或推送。

## 当前目标

完成 Build 26300 上 Windhawk 实验性系统样式的阶段 0 实机验证，并保持打包资源、文档和默认用户状态一致。

## 已完成

- [X]  实现 Windhawk 两个 mod，并成功编译：
  - `mods/windhawk/dewdock-explorer.wh.cpp` → `dewdock-explorer.dll`
  - `mods/windhawk/dewdock-start-menu.wh.cpp` → `dewdock-start-menu.dll`
  - 支持 Build `26100` / `26200` / `26300`，版本 `0.1.0`，x86-64。
- [X]  已确认 mod 元数据：
  - Explorer：`@include explorer.exe`
  - Start：`@include StartMenuExperienceHost.exe|SearchHost.exe`
- [X]  打包配置已加入：
  - `package.json` 的 `build.extraResources` 将 `mods/windhawk` 复制到 `resources/mods/windhawk`，与 `main.js` 中 `windhawkModsDir()` 对齐。
- [X]  已补充基础文档：
  - `README.md`：新增「系统样式（Windhawk，实验性）」及限制说明。
  - `使用说明.txt`：新增 Windhawk 安装、导入、卸载说明。
  - `docs/windhawk-integration.md`：更新实现状态、打包路径和阶段 0 描述。
- [X]  已运行 `node --test`：**114 tests / 114 pass / 0 fail**。
- [X]  已通过临时提权脚本完成本机安装（仅开发验证用，不在产品代码中）：
  - DLL 已复制到 `C:\ProgramData\Windhawk\Engine\Mods\64`，哈希与编译产物一致。
  - 已创建注册表项：
    - `HKLM\SOFTWARE\Windhawk\Engine\Mods\dewdock-explorer`
    - `HKLM\SOFTWARE\Windhawk\Engine\Mods\dewdock-start-menu`
  - 已设置 `LibraryFileName`、`Version`、`Architecture`、`Include`、`Disabled=0` 等值。
- [X]  Windhawk 已成功载入 mod：
  - `explorer.exe`：PID `7368`、`24232`、`28660` 均载入 `dewdock-explorer.dll`。
  - `StartMenuExperienceHost.exe`：PID `13440` 载入 `dewdock-start-menu.dll`。
  - **重启 `SearchHost.exe` 后**，新 PID `13624` 已载入 `windhawk.dll` 与 `dewdock-start-menu.dll`，Windhawk `mod-status` 显示 `Loaded`。
- [X]  状态文件写入正常：
  - `%APPDATA%\glass-dock\windhawk\status-explorer.json`
  - `%APPDATA%\glass-dock\windhawk\status-start-menu.json`
  - 初始为 `no-theme`，发布启用主题后为 `active`，发布禁用主题后为 `disabled`，`appliedRevision` 与发布版本一致。
- [X]  已通过 `lib/windhawk-bridge.js` 发布测试主题验证热更新：
  - 启用版本：`1797824181332`
  - 禁用版本：`1797824278753`
  - 再次启用版本：`1797824388764`
- [X]  Explorer 窗口级样式 API 检查：
  - 启用主题后，Explorer 窗口 `DWMWA_WINDOW_CORNER_PREFERENCE` 从 `0` 变为 `2`。
  - 发布禁用主题后恢复为 `0`。
  - 说明 Explorer mod 的窗口应用与恢复路径至少已部分生效。
- [X]  已用截图脚本捕获测试画面：
  - `C:\Users\BBin\AppData\Local\Temp\dewdock-modbuild\explorer.png`
  - `start-active.png`
  - `explorer-disabled.png`
  - `start-enabled-2.png`
  - `start-styled-searchhost.png`
  - 当前模型不支持图片输入，未能人工查看截图内容。

## 关键发现

1. **Build 26300 实际可见的开始菜单窗口由 `SearchHost.exe` 承载。**
   `StartMenuExperienceHost.exe`（PID `13440`）进程中有 mod，但当开始菜单打开时，前台窗口属于 `SearchHost.exe`（重启前 PID `12676`，重启后 PID `13624`），窗口类为 `Windows.UI.Core.CoreWindow`，尺寸约 `(640,204)-(2240,1704)`。
2. **Windhawk 不会自动补注入已经启动但未加载 `windhawk.dll` 的 `SearchHost.exe`。**
   重启 `SearchHost.exe` 后，新进程立即载入 `windhawk.dll` 和 `dewdock-start-menu.dll`。
   **后续文档必须明确提示：安装/导入 mod 后如开始菜单没有生效，请重启 `SearchHost.exe`（或注销/重启系统）。**
3. **重启后仍需验证 Start 样式应用和状态归属。**
   重启后的 `SearchHost.exe` 已载入 mod，但上次打开开始菜单时，`status-start-menu.json` 仍显示 PID `13440` 的心跳，且开始菜单在后续截图中被关闭。尚需确认 PID `13624` 在开始菜单真正打开时是否能应用样式并接管状态。
4. **当前测试主题仍为启用状态。**
   最后一次发布的是启用版本 `1797824388764`，因此 `theme.json` 目前 `enabled=true`，系统处于测试样式状态。
   **继续验证或结束前必须发布禁用主题，恢复原生样式。**
5. **Explorer 的 acrylic 路径未显式清除 DWM backdrop。**
   `dewdock-explorer.wh.cpp` 中 acrylic 分支调用 `SetWindowAccent`，但不重置 `DWMWA_SYSTEMBACKDROP_TYPE`（当前为 `4`）。需要确认是否与 DWM backdrop 叠加，必要时在 acrylic 路径显式设置 `DWMSBT_NONE` 再验证。
6. **`SetWindowCompositionAttribute` 的查询接口当前返回失败/0。**
   `GetWindowCompositionAttribute` 未返回可用的 accent state，不能据此判断样式是否生效；目前以 DWM corner 变化和 mod 状态作为间接证据。
7. **`DWMWA_BORDER_COLOR` 的读取返回 `E_INVALIDARG`。**
   `DwmGetWindowAttribute` 读取边框颜色失败，可能是该属性只支持设置不支持读取；需通过截图或其它 API 确认边框效果，不应仅据此判定 mod 失败。
8. **当前仍保留测试窗口**：Explorer 窗口 PID `24232`（HWND `1247718`，标题 `BBin - 文件资源管理器`）仍打开。

## 后续要做

### 1. 完成 Start 菜单实机验证

- [ ]  重新打开开始菜单，**在开始菜单保持打开时**读取状态文件，确认状态所有者变为新的 `SearchHost` PID `13624`，状态为 `active` 且 `appliedRevision` 正确。
- [ ]  抓取开始菜单启用态截图，再发布禁用主题抓取禁用态截图；确认 PID `13624` 的状态从 `active` 变为 `disabled`，且窗口恢复原生样式。
- [ ]  验证开始菜单主面板背景、圆角、边框和亮/暗模式效果。
- [ ]  验证开始菜单打开期间热更新主题（不关闭菜单直接发布新 revision），确认画面与状态同步。
- [ ]  验证多次打开/关闭开始菜单时，`status-start-menu.json` 不出现 PID 来回跳动或状态闪烁。
- [ ]  若 Build 26300 始终由 `SearchHost` 承载可见开始菜单，评估是否还需要把 `StartMenuExperienceHost` 保留为兼容目标，并在文档中说明。

### 2. 完成 Explorer 视觉验证

- [ ]  使用人工查看或支持图片输入的模型检查 `explorer.png` 与 `explorer-disabled.png`，确认 acrylic、圆角、深色标题栏、边框等是否需要修正。
- [ ]  确认 acrylic 模式与 `DWMWA_SYSTEMBACKDROP_TYPE=4` 是否叠加异常；如异常，修改 `dewdock-explorer.wh.cpp` 的 acrylic 分支并重新编译、安装、验证。
- [ ]  验证 `solid`/`none`/`mica` 等其他背景模式（如当前产品配置可达）。
- [ ]  验证 Explorer 窗口打开期间的热更新、关闭窗口与重新打开。

### 3. 无障碍与降级验证

- [ ]  打开 Windows 高对比度模式，确认 mod 能回退到原生样式，状态/日志明确，无崩溃。
- [ ]  关闭 Windows「透明效果」（减少透明度），确认同样回退。
- [ ]  恢复本机原有无障碍设置。
- [ ]  检查 `status-*.json` 中 `state`、`error` 字段是否符合预期，并确认高层 UI 能显示对应降级提示。

### 4. 提权 Electron / ACL 验证

- [ ]  验证本机通过高权限计划任务 `GlassDock` 运行的 DewDock 能正常发布主题到 `%APPDATA%\glass-dock\windhawk`。
- [ ]  验证提权 Electron 能读取 mod 写入的 `status-explorer.json` / `status-start-menu.json`，无 ACL 拒绝。
- [ ]  验证用户在设置页切换系统样式开关时，能触发发布且不产生旧 revision 覆盖。
- [ ]  验证 `--safe-style` 启动路径：发布禁用主题并暂停自动发布，确认不会重新启用样式。

### 5. 稳定性与边界验证

- [ ]  重复启动/关闭开始菜单和 Explorer 窗口，确认无持续错误、无高 CPU、无残留样式。
- [ ]  验证 Explorer 在窗口 suspend/恢复后的状态。
- [ ]  验证 Start/Explorer 进程退出或 mod 被禁用/卸载时能恢复原样式；注意 `Wh_ModUninit` 的 `RestoreStart(false)` 在 UI 线程挂起时可能阻塞，需评估风险。
- [ ]  检查 `SearchHost.exe` 未注入时，用户是否得到可理解的提示或文档说明。

### 6. 文档与打包收尾

- [ ]  把「安装/导入后需重启 `SearchHost.exe` 或注销/重启」写入：
  - `README.md`
  - `使用说明.txt`
  - `docs/windhawk-integration.md`
- [ ]  把阶段 0 实测结果、已知限制和未验证项写入 `docs/windhawk-integration.md`。
- [ ]  更新本进度清单为完成状态，或另建最终验证记录。
- [ ]  如修改了 mod 源码，重新用 Windhawk 编译器编译 DLL，并重新走安装/验证。
- [ ]  重新运行 `node --test`，确认无回归。
- [ ]  检查 `package.json` 的 `build.extraResources` 与打包产物路径一致。

### 7. 清理测试状态

- [ ]  发布禁用主题（revision 新值，`enabled=false`），将 `theme.json` 恢复为 `enabled=false`。
- [ ]  关闭测试用的 Explorer 窗口（PID `24232` / HWND `1247718`）。
- [ ]  删除或归档临时截图和临时脚本（位于 `C:\Users\BBin\AppData\Local\Temp\dewdock-modbuild`，是否保留由用户决定）。
- [ ]  最终确认本机默认配置为原生样式；与用户确认是否保留已安装的两个 Windhawk mod，还是卸载它们恢复机器状态。
- [ ]  不提交 Git；如需提交需用户明确指示。

## 当前本机测试状态快照

- 测试主题：`enabled=true`，revision `1797824388764`。
- Explorer 测试窗口：仍打开，PID `24232`，HWND `1247718`。
- Start/Search：`SearchHost.exe` PID `13624` 已注入并加载 mod；`StartMenuExperienceHost.exe` PID `13440` 也加载了 mod。
- 开始菜单：当前应处于关闭状态。
- 状态心跳：最近一次读取时 `status-start-menu.json` 仍为 PID `13440`；`status-explorer.json` 为 PID `7368`。
- 截图目录：`C:\Users\BBin\AppData\Local\Temp\dewdock-modbuild`。
- 临时安装脚本：`C:\Users\BBin\AppData\Local\Temp\dewdock-modbuild\install-windhawk-mods.ps1`（仅开发机使用）。


## 接手验证记录（2026-12-21，Antigravity）

- [x] **Explorer 截图视觉确认**：对比 [explorer.png](file:///C:/Users/BBin/AppData/Local/Temp/dewdock-modbuild/explorer.png) 与 [explorer-disabled.png](file:///C:/Users/BBin/AppData/Local/Temp/dewdock-modbuild/explorer-disabled.png)，启用态标题栏、标签栏、导航栏与命令栏均呈深蓝灰亚克力通透效果；禁用态立即恢复原生纯黑标题栏与深灰工具栏。`DWMWA_SYSTEMBACKDROP_TYPE=4` 与 `SetWindowAccent` 叠加无撕裂或黑块。
- [x] **Start 菜单实测与根因定位**：按 `Ctrl+Esc` 打开开始菜单时，前台窗口确实为 `SearchHost.exe`（PID `13624`，HWND `132110`），且确认 `SearchHost.exe` 与 `StartMenuExperienceHost.exe`（PID `13440`）均已载入 `windhawk.dll` 与 `dewdock-start-menu.dll`。但 `status-start-menu.json` 仍由 PID `13440` 覆写——根因是 [dewdock-start-menu.wh.cpp](file:///D:/Apps/glass-dock/mods/windhawk/dewdock-start-menu.wh.cpp#L1152) 在首次应用后将 `g_canWriteStatus` 永久置真，此后每 30s 无条件写入同一个心跳文件。
- [x] **禁用热更新与本机恢复**：通过 `lib/windhawk-bridge.js` 发布 `enabled=false`（revision `1797824784406`），1 秒内 `status-explorer.json` 与 `status-start-menu.json` 均切换为 `state: "disabled"`，本机已恢复原生样式。
- [x] **文档与测试收尾**：已在 [README.md](file:///D:/Apps/glass-dock/README.md) 与 [使用说明.txt](file:///D:/Apps/glass-dock/使用说明.txt) 补入「导入并启用 `dewdock-start-menu.wh.cpp` 后如未生效，请重启 `SearchHost.exe` 或注销/重启系统」；核对 `package.json` 的 `build.extraResources` 正确映射 `mods/windhawk`；`npm test` **114 / 114** 通过。
- [ ] **待用户决定**：是否修复 `dewdock-start-menu.wh.cpp` 的双进程心跳覆写（并重编安装），以及测试完成后是否保留本机已安装的两个 Windhawk mod 与临时截图目录。

## `/goal` 收尾执行记录（2026-12-21，Antigravity）

- [x] **修复 `dewdock-start-menu.wh.cpp` 双进程心跳覆写**：新增 `g_statusDirty`，30 秒慢心跳改为仅在 `g_visibleCoreWindow` 为真时刷新，状态跃迁仅在 `g_visibleCoreWindow || (g_statusDirty && stateChanged)` 时写入，彻底避免后台空闲的 `StartMenuExperienceHost` 覆盖活跃 `SearchHost` 的 `status-start-menu.json`。
- [x] **零错误零警告重编 DLL**：使用 Windhawk 自带 `clang++.exe`（`-std=c++23 -target x86_64-w64-mingw32`）重新编译生成 `C:\Users\BBin\AppData\Local\Temp\dewdock-modbuild\dewdock-start-menu.dll`（未提权覆盖系统目录，需用户在管理员权限下运行一次 `install-windhawk-mods.ps1` 并重启 `SearchHost.exe` 生效）。
- [x] **ACL 核验**：`%APPDATA%\glass-dock\windhawk\theme.json` 对 `BBin`、`Administrators`、`SYSTEM` 均为 `FullControl`，普通权限宿主可正常读写。
- [x] **透明效果回退验证**：临时将 `EnableTransparency` 设为 `0`，`status-explorer.json` 立即回退为 `state: "disabled"`、`appliedRevision: 0`；已立刻恢复为原值 `1`。
- [x] **`--safe-style` 路径核对**：[main.js](file:///D:/Apps/glass-dock/main.js#L4785-L4790) 启动时写入 `enabled: false` 并保持 `windhawkPublishPaused = true`。
- [x] **文档同步与清理**：已更新 [windhawk-integration.md](file:///D:/Apps/glass-dock/docs/windhawk-integration.md)、[README.md](file:///D:/Apps/glass-dock/README.md)、[使用说明.txt](file:///D:/Apps/glass-dock/使用说明.txt)；已向测试 Explorer 窗口 HWND `1247718` 发送 `WM_CLOSE`；`theme.json` 确认为 `enabled: false`（原生样式）。
- [ ] **唯一需用户 UAC 的动作**：以管理员运行 `C:\Users\BBin\AppData\Local\Temp\dewdock-modbuild\install-windhawk-mods.ps1`（该脚本内建 RunAs UAC 提示）将新编译的 `dewdock-start-menu.dll` 覆盖到 `C:\ProgramData\Windhawk\Engine\Mods\64` 并重启 `SearchHost.exe`。

## 最终实测闭环（2026-12-21 12:24，Antigravity）

- [x] **无锁热更新成功**：已将新编译的 `dewdock-start-menu.dll`（SHA256 `0082A96598FC85AB493C9DB97E8A7896F00B941DCE277C4F570E8EB7ED560AFC`）安装为 `C:\ProgramData\Windhawk\Engine\Mods\64\dewdock-start-menu-v2.dll`，避开旧文件锁定；`SearchHost.exe`（PID `13624`）与 `StartMenuExperienceHost.exe`（PID `13440`）均已热载入 `dewdock-start-menu-v2.dll`。
- [x] **启用 → 打开开始菜单 → 禁用 闭环通过**：
  - 发布启用主题（revision `1797827074532`）并按 `Ctrl+Esc` 打开开始菜单后，全新载入的 `StartMenuExperienceHost.exe`（PID `13440`，`startedAt: 2026-12-21T04:24:00.813Z`）立即写入 `state: "active"`、`appliedRevision: 1797827074532`，证实真正承载并成功样式化开始菜单 `AcrylicBorder` 面板的是 `StartMenuExperienceHost.exe`（即使 `Ctrl+Esc` 后键盘焦点/前台窗口落在 `SearchHost.exe`）。
  - 发布禁用主题（revision `1797827077984`）后，1 秒内 `status-start-menu.json`（PID `13440`）与 `status-explorer.json`（PID `14528`）均切换为 `state: "disabled"`，本机已恢复干净的原生样式。
- [x] **未执行 Git 提交或推送**。
