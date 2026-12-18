// Windows 特殊 Shell 目录（回收站、此电脑、控制面板等）识别与固定辅助模块
// 解决从运行区固定「回收站」时退化成普通 C:\Windows\explorer.exe 的问题
const path = require('node:path');

const SHELL_TARGETS = [
  {
    id: 'recyclebin',
    path: 'shell:RecycleBinFolder',
    kind: 'recyclebin',
    name: '回收站',
    titlePattern: /^(回收站|Recycle Bin)(\s*[-–—]\s*(文件资源管理器|File Explorer))?$/i,
  },
  {
    id: 'thispc',
    path: 'shell:MyComputerFolder',
    kind: 'app',
    name: '此电脑',
    titlePattern: /^(此电脑|This PC)(\s*[-–—]\s*(文件资源管理器|File Explorer))?$/i,
  },
  {
    id: 'controlpanel',
    path: 'shell:ControlPanelFolder',
    kind: 'app',
    name: '控制面板',
    titlePattern: /^(控制面板|所有控制面板项|Control Panel|All Control Panel Items)(\s*[-–—]\s*(文件资源管理器|File Explorer))?$/i,
  },
];

function isShellUri(p) {
  return /^shell:/i.test(String(p || '').trim());
}

function isExplorerExe(p) {
  if (!p) return false;
  return path.basename(String(p)).toLowerCase() === 'explorer.exe';
}

function matchShellTargetByPath(p) {
  const s = String(p || '').trim().toLowerCase();
  if (!s) return null;
  return SHELL_TARGETS.find((t) => t.path.toLowerCase() === s) || null;
}

function matchShellTargetByTitle(title) {
  const s = String(title || '').trim();
  if (!s) return null;
  return SHELL_TARGETS.find((t) => t.titlePattern.test(s)) || null;
}

// 从运行中窗口固定到常用时，识别回收站等特殊 Shell 窗口并写入 shell: 虚拟路径
function resolveRunningPin(info) {
  const exePath = String((info && info.exePath) || '');
  if (isExplorerExe(exePath)) {
    const wins = Array.isArray(info && info.windows) ? info.windows : [];
    const candidateTitles = [];
    if (wins.length === 1 && wins[0] && wins[0].title) candidateTitles.push(wins[0].title);
    if (info && info.name) candidateTitles.push(info.name);
    for (const t of candidateTitles) {
      const hit = matchShellTargetByTitle(t);
      if (hit) {
        return {
          name: hit.name,
          fileName: hit.path,
          path: hit.path,
          kind: hit.kind,
        };
      }
    }
  }
  const fileName = path.basename(exePath);
  return {
    name: (info && info.name) || path.basename(exePath, '.exe'),
    fileName,
    path: exePath,
    kind: 'app',
  };
}

// 启动时自动迁移旧配置里误保存为 explorer.exe 的「回收站」等固定项
function migrateShellPins(pins) {
  if (!Array.isArray(pins)) return { pins: [], changed: false };
  let changed = false;
  const next = pins.map((p) => {
    if (!p || !p.path) return p;
    const byPath = matchShellTargetByPath(p.path);
    if (byPath) {
      if (p.kind !== byPath.kind) {
        changed = true;
        return { ...p, kind: byPath.kind };
      }
      return p;
    }
    if (isExplorerExe(p.path)) {
      const hit = matchShellTargetByTitle(p.name);
      if (hit) {
        changed = true;
        return {
          ...p,
          name: hit.name,
          fileName: hit.path,
          path: hit.path,
          kind: hit.kind,
        };
      }
    }
    return p;
  });
  return { pins: next, changed };
}

function windowMatchesShellPin(pin, win) {
  if (!pin || !win) return false;
  const target = matchShellTargetByPath(pin.path);
  if (!target) return false;
  if (!isExplorerExe(win.exePath)) return false;
  return target.titlePattern.test(String(win.title || win.name || '').trim());
}

module.exports = {
  SHELL_TARGETS,
  isShellUri,
  isExplorerExe,
  matchShellTargetByPath,
  matchShellTargetByTitle,
  resolveRunningPin,
  migrateShellPins,
  windowMatchesShellPin,
};
