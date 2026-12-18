'use strict';

// Spotlight 风格全局模糊搜索与评分引擎（纯函数，支持窗口 / 常用 / 桌面 / 开始菜单 / 快捷指令）
function scoreMatch(text, query) {
  const hay = String(text || '').trim().toLowerCase();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return 1;
  if (!hay) return 0;
  if (hay === q) return 1000;
  if (hay.startsWith(q)) return 820 - Math.min(80, hay.length - q.length);
  const idx = hay.indexOf(q);
  if (idx !== -1) {
    const prevCh = idx > 0 ? hay[idx - 1] : ' ';
    const boundary = /[\s\-_./\\()[\]]/.test(prevCh);
    return (boundary ? 680 : 540) - Math.min(120, idx * 4);
  }
  // 顺序子序列模糊匹配（如 "gd" 匹配 "Glass Dock"）
  let qi = 0;
  let score = 320;
  let consecutive = 0;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) {
      qi++;
      consecutive++;
      score += consecutive * 14;
      if (i === 0 || /[\s\-_./\\]/.test(hay[i - 1])) score += 24;
    } else {
      consecutive = 0;
    }
  }
  return qi === q.length ? score : 0;
}

const DEFAULT_QUICK_ACTIONS = [
  { id: 'settings', title: '打开 Glass Dock 设置', subtitle: '顶部栏、底栏、快捷键与外观设置', keywords: 'settings shezhi 设置 外观 快捷键 多屏' },
  { id: 'focus', title: '切换专注模式', subtitle: '隐藏顶部栏与底部 Dock，免打扰专注工作', keywords: 'focus zhuanzhu 专注 隐藏 勿扰' },
  { id: 'calendar', title: '打开月历与日程', subtitle: '查看月历、农历与今日提醒', keywords: 'calendar rili 日历 日程 提醒' },
  { id: 'sysinfo', title: '查看系统性能详情', subtitle: 'CPU、内存、实时网速与进程排行', keywords: 'cpu memory net perf 性能 内存 进程 任务管理器' },
  { id: 'tray', title: '展开后台托盘', subtitle: '管理微信、代理等后台常驻应用', keywords: 'tray tuopan 托盘 后台' },
  { id: 'newFolder', title: '在桌面新建文件夹', subtitle: '快速创建桌面新文件夹', keywords: 'new folder xinjian 新建 文件夹' },
  { id: 'toggleTaskbar', title: '切换 Windows 原生任务栏', subtitle: '隐藏或恢复系统原生任务栏', keywords: 'taskbar renwulan 任务栏 恢复' },
  { id: 'update', title: '检查软件更新', subtitle: '检查 GitHub 最新版本并应用内下载', keywords: 'update gengxin 更新 版本' },
  { id: 'onboarding', title: '重新查看使用引导', subtitle: '查看 Glass Dock 新手说明与恢复指南', keywords: 'guide onboarding 引导 教程 帮助' },
];

function searchItems({ query = '', windows = [], pins = [], desk = [], startMenu = [], actions = DEFAULT_QUICK_ACTIONS, limit = 10 }) {
  const q = String(query || '').trim();
  const results = [];
  const seenPaths = new Set();

  const pushUnique = (item, priorityBoost = 0) => {
    const titleScore = scoreMatch(item.title, q);
    const subWeight = item.type === 'window' ? 1.0 : 0.65;
    const subScore = item.subtitle ? Math.round(scoreMatch(item.subtitle, q) * subWeight) : 0;
    const kwScore = item.keywords ? Math.round(scoreMatch(item.keywords, q) * 0.72) : 0;
    const best = Math.max(titleScore, subScore, kwScore);
    if (q && best <= 0) return;
    results.push({
      ...item,
      score: best + priorityBoost,
    });
  };

  // 1. 运行中的窗口（高优先，支持直接跳转）
  for (const w of Array.isArray(windows) ? windows : []) {
    if (!w || !w.id) continue;
    pushUnique({
      type: 'window',
      category: '运行中',
      id: w.id,
      title: w.title || w.name || '窗口',
      subtitle: w.appName || w.name || '已打开窗口',
      icon: w.icon || '',
      keywords: `${w.name || ''} ${w.appName || ''} ${w.exeKey || ''}`,
    }, 120);
  }

  // 2. 常用固定项
  for (const p of Array.isArray(pins) ? pins : []) {
    if (!p || !p.path) continue;
    const key = `${String(p.name || '').toLowerCase()}|${String(p.path || '').toLowerCase()}`;
    seenPaths.add(String(p.path).toLowerCase());
    seenPaths.add(String(p.name || '').toLowerCase());
    pushUnique({
      type: 'path',
      category: '常用',
      id: key,
      path: p.path,
      kind: p.kind || 'app',
      title: p.name || '项目',
      subtitle: '常用固定',
      icon: p.icon || '',
      keywords: p.fileName || '',
    }, 90);
  }

  // 3. 桌面文件与文件夹
  for (const d of Array.isArray(desk) ? desk : []) {
    if (!d || !d.path) continue;
    seenPaths.add(String(d.path).toLowerCase());
    pushUnique({
      type: 'path',
      category: d.kind === 'folder' ? '文件夹' : '桌面',
      id: d.path,
      path: d.path,
      kind: d.kind || 'file',
      title: d.name || '文件',
      subtitle: d.kind === 'folder' ? '桌面文件夹' : '桌面文件',
      icon: d.icon || '',
      keywords: d.fileName || '',
    }, 60);
  }

  // 4. 开始菜单应用（仅搜索时或补齐列表，按名称/路径去重）
  if (q) {
    for (const app of Array.isArray(startMenu) ? startMenu : []) {
      if (!app || !app.path) continue;
      if (seenPaths.has(String(app.path).toLowerCase()) || seenPaths.has(String(app.name || '').toLowerCase())) continue;
      seenPaths.add(String(app.path).toLowerCase());
      pushUnique({
        type: 'path',
        category: '应用',
        id: app.path,
        path: app.path,
        kind: app.kind || 'app',
        title: app.name || '应用',
        subtitle: '已安装应用',
        icon: app.icon || '',
        keywords: app.fileName || '',
      }, 45);
    }
  }

  // 5. Glass Dock 快捷指令
  for (const act of Array.isArray(actions) ? actions : []) {
    pushUnique({
      type: 'action',
      category: '指令',
      id: act.id,
      actionId: act.id,
      title: act.title,
      subtitle: act.subtitle,
      keywords: act.keywords || '',
    }, q ? 40 : 10);
  }

  results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh-CN'));
  return results.slice(0, Math.max(1, Number(limit) || 10));
}

module.exports = {
  DEFAULT_QUICK_ACTIONS,
  scoreMatch,
  searchItems,
};
