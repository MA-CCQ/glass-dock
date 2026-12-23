'use strict';
const { matchesPinyin } = require('./pinyin');

// Spotlight 风格全局模糊搜索与评分引擎（支持拼音/首字母、离线计算器、单位换算、命令模式、剪贴板历史）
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
  const pyScore = matchesPinyin(text, q);
  if (pyScore > 0) return pyScore;
  // 顺序子序列模糊匹配（如 "dd" 匹配 "DewDock"）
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

// 安全递归下降四则运算解析器（禁用 eval / new Function）
function evaluateMathExpression(raw) {
  const s0 = String(raw || '').trim();
  if (!s0) return null;
  const hadEquals = s0.startsWith('=');
  const expr = (hadEquals ? s0.slice(1) : s0).trim().replace(/×/g, '*').replace(/÷/g, '/').replace(/（/g, '(').replace(/）/g, ')');
  if (!expr || !/^[0-9+\-*/%^().\s]+$/.test(expr)) return null;
  if (!hadEquals && !/[+\-*/%^]/.test(expr)) return null;
  if (!/[0-9]/.test(expr)) return null;

  const tokens = expr.match(/\d+(?:\.\d+)?|\.\d+|[+\-*/%^()]/g);
  if (!tokens || tokens.join('') !== expr.replace(/\s+/g, '')) return null;
  let pos = 0;

  function parseExpr() {
    let val = parseTerm();
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      const op = tokens[pos++];
      const rhs = parseTerm();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }
  function parseTerm() {
    let val = parsePower();
    while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/' || tokens[pos] === '%')) {
      const op = tokens[pos++];
      const rhs = parsePower();
      if (op === '*') val *= rhs;
      else if (op === '/') { if (rhs === 0) return NaN; val /= rhs; }
      else val %= rhs;
    }
    return val;
  }
  function parsePower() {
    const base = parseUnary();
    if (pos < tokens.length && tokens[pos] === '^') {
      pos++;
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  }
  function parseUnary() {
    if (tokens[pos] === '+') { pos++; return parseUnary(); }
    if (tokens[pos] === '-') { pos++; return -parseUnary(); }
    if (tokens[pos] === '(') {
      pos++;
      const val = parseExpr();
      if (tokens[pos] !== ')') return NaN;
      pos++;
      return val;
    }
    const num = Number(tokens[pos++]);
    return Number.isFinite(num) ? num : NaN;
  }

  const result = parseExpr();
  if (pos !== tokens.length || !Number.isFinite(result)) return null;
  const formatted = Number.isInteger(result) ? String(result) : String(Number(result.toFixed(6)));
  return { expr, value: result, formatted };
}

// 离线单位换算（长度 / 重量 / 数据 / 温度 / 常用参考汇率）
const UNIT_GROUPS = [
  { group: 'length', base: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, mi: 1609.344 } },
  { group: 'weight', base: { mg: 0.000001, g: 0.001, kg: 1, t: 1000, lb: 0.45359237, oz: 0.028349523 } },
  { group: 'data', base: { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 } },
  { group: 'currency', note: '离线参考汇率', base: { cny: 1, rmb: 1, usd: 7.25, eur: 7.85, gbp: 9.15, jpy: 0.048, hkd: 0.93 } },
];

const UNIT_LABELS = {
  cny: 'CNY', rmb: 'CNY', usd: 'USD', eur: 'EUR', gbp: 'GBP', jpy: 'JPY', hkd: 'HKD',
  mm: 'mm', cm: 'cm', m: 'm', km: 'km', in: 'in', ft: 'ft', mi: 'mi',
  mg: 'mg', g: 'g', kg: 'kg', t: 't', lb: 'lb', oz: 'oz',
  b: 'B', kb: 'KB', mb: 'MB', gb: 'GB', tb: 'TB',
  c: '°C', f: '°F', k: 'K',
};

function convertUnits(raw) {
  const s = String(raw || '').trim();
  const m = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z°]+)\s*(?:to|in|->|换算|=|转)\s*([a-zA-Z°]+)$/i.exec(s);
  if (!m) return null;
  const val = Number(m[1]);
  const from = m[2].replace(/°/g, '').toLowerCase();
  const to = m[3].replace(/°/g, '').toLowerCase();
  if (!Number.isFinite(val)) return null;

  if (['c', 'f', 'k'].includes(from) && ['c', 'f', 'k'].includes(to)) {
    let c = val;
    if (from === 'f') c = (val - 32) * (5 / 9);
    else if (from === 'k') c = val - 273.15;
    let out = c;
    if (to === 'f') out = c * (9 / 5) + 32;
    else if (to === 'k') out = c + 273.15;
    const formatted = String(Number(out.toFixed(2)));
    return { fromLabel: `${val} ${UNIT_LABELS[from]}`, toLabel: `${formatted} ${UNIT_LABELS[to]}`, formatted, note: '温度换算' };
  }

  for (const grp of UNIT_GROUPS) {
    if (from in grp.base && to in grp.base) {
      const out = (val * grp.base[from]) / grp.base[to];
      const formatted = Math.abs(out) >= 100 ? String(Number(out.toFixed(2))) : String(Number(out.toFixed(4)));
      return {
        fromLabel: `${val} ${UNIT_LABELS[from] || from.toUpperCase()}`,
        toLabel: `${formatted} ${UNIT_LABELS[to] || to.toUpperCase()}`,
        formatted,
        note: grp.note || '单位换算',
      };
    }
  }
  return null;
}

const DEFAULT_QUICK_ACTIONS = [
  { id: 'settings', title: '打开 DewDock 设置', subtitle: '顶部栏、底栏、快捷键与外观设置', keywords: 'settings shezhi 设置 外观 快捷键 多屏' },
  { id: 'focus', title: '切换专注模式', subtitle: '隐藏顶部栏与底部 Dock，免打扰专注工作', keywords: 'focus zhuanzhu 专注 隐藏 勿扰' },
  { id: 'calendar', title: '打开月历与日程', subtitle: '查看月历、农历与今日提醒', keywords: 'calendar rili 日历 日程 提醒' },
  { id: 'sysinfo', title: '查看系统性能详情', subtitle: 'CPU、内存、实时网速与进程排行', keywords: 'cpu memory net perf 性能 内存 进程 任务管理器' },
  { id: 'control', title: '打开控制中心', subtitle: 'Wi-Fi、蓝牙、亮度、音量与专注开关', keywords: 'control wifi bluetooth kongzhi 控制中心 蓝牙 音量 亮度' },
  { id: 'tray', title: '展开后台托盘', subtitle: '管理微信、代理等后台常驻应用', keywords: 'tray tuopan 托盘 后台' },
  { id: 'newFolder', title: '在桌面新建文件夹', subtitle: '快速创建桌面新文件夹', keywords: 'new folder xinjian 新建 文件夹' },
  { id: 'toggleTaskbar', title: '切换 Windows 原生任务栏', subtitle: '隐藏或恢复系统原生任务栏', keywords: 'taskbar renwulan 任务栏 恢复' },
  { id: 'lockScreen', title: '锁定屏幕', subtitle: '立即锁定当前 Windows 会话', keywords: 'lock suoping 锁屏 锁定' },
  { id: 'taskManager', title: '打开任务管理器', subtitle: '管理进程与性能监控', keywords: 'taskmgr renwuguanliqi 任务管理器' },
  { id: 'layout:left', title: '窗口布局：左半屏', subtitle: '将上一个前台窗口贴靠到左半屏', keywords: 'layout left zuo 左半 分屏' },
  { id: 'layout:right', title: '窗口布局：右半屏', subtitle: '将上一个前台窗口贴靠到右半屏', keywords: 'layout right you 右半 分屏' },
  { id: 'layout:maximize', title: '窗口布局：最大化', subtitle: '将上一个前台窗口铺满工作区', keywords: 'layout max zuida 最大化 分屏' },
  { id: 'layout:center', title: '窗口布局：居中', subtitle: '将上一个前台窗口居中显示', keywords: 'layout center juzhong 居中 分屏' },
  { id: 'layout:q1', title: '窗口布局：左上四宫格', subtitle: '贴靠到屏幕左上角', keywords: 'layout q1 sigongge 四宫格 左上' },
  { id: 'layout:q2', title: '窗口布局：右上四宫格', subtitle: '贴靠到屏幕右上角', keywords: 'layout q2 sigongge 四宫格 右上' },
  { id: 'layout:q3', title: '窗口布局：左下四宫格', subtitle: '贴靠到屏幕左下角', keywords: 'layout q3 sigongge 四宫格 左下' },
  { id: 'layout:q4', title: '窗口布局：右下四宫格', subtitle: '贴靠到屏幕右下角', keywords: 'layout q4 sigongge 四宫格 右下' },
  { id: 'clearClipboard', title: '清空剪贴板历史', subtitle: '清除 DewDock 内存中的剪贴板记录', keywords: 'clear clipboard qingkong 剪贴板 清空' },
  { id: 'theme:light', title: '切换到白天浅色模式', subtitle: '全局使用浅色液态玻璃外观', keywords: 'theme light baitian qianse 白天 浅色 日间 主题' },
  { id: 'theme:dark', title: '切换到夜间深色模式', subtitle: '全局使用深色液态玻璃外观', keywords: 'theme dark yejian shense 夜间 深色 暗色 主题' },
  { id: 'theme:auto', title: '外观模式：自动跟随背景', subtitle: '根据壁纸与窗口亮度自动切换深浅色', keywords: 'theme auto zidong 自动 主题 外观' },
  { id: 'update', title: '检查软件更新', subtitle: '检查 GitHub 最新版本并应用内下载', keywords: 'update gengxin 更新 版本' },
  { id: 'onboarding', title: '重新查看使用引导', subtitle: '查看 DewDock 新手说明与恢复指南', keywords: 'guide onboarding 引导 教程 帮助' },
  { id: 'testWxIsland', title: '测试微信灵动岛提醒', subtitle: '预览顶栏下方微信消息胶囊下拉与自动收回动画', keywords: 'wechat wx test 微信 提醒 测试 灵动岛' },
];

const AUX_SHORTCUT_RE = /^(卸载|删除|移除|uninstall|uninst|remove)(\s|$|[-_])|\b(uninstall|uninstaller|readme|release\s*notes|license|website)\b|(说明文档|帮助文档|用户手册|使用说明|访问官网|官方主页|卸载程序)$/i;
const ALLOW_AUX_QUERY_RE = /(卸载|uninstall|帮助|help|readme|说明)/i;

function isAuxiliaryShortcut(name, fileName = '') {
  const n = String(name || '').trim();
  const f = String(fileName || '').replace(/\.(lnk|url|appref-ms)$/i, '').trim();
  return AUX_SHORTCUT_RE.test(n) || (f && AUX_SHORTCUT_RE.test(f));
}

function searchItems({ query = '', windows = [], pins = [], desk = [], startMenu = [], clipboard = [], recent = [], actions = DEFAULT_QUICK_ACTIONS, limit = 10 }) {
  const rawQ = String(query || '').trim();
  const commandMode = rawQ.startsWith('>');
  const q = commandMode ? rawQ.slice(1).trim() : rawQ;
  const results = [];
  const seenPaths = new Set();
  const historyFor = (item) => recent.find((r) => (item.type === 'path' && r.path && String(r.path).toLowerCase() === String(item.path).toLowerCase()) || (item.type === 'action' && r.actionId === item.actionId));
  if (!rawQ && recent.length) {
    for (const item of recent) {
      if (item.type === 'path' && item.path) results.push({ ...item, category: '最近', subtitle: item.path, score: 10000 - results.length });
      if (item.type === 'action') { const action = actions.find((a) => a.id === item.actionId); if (action) results.push({ ...item, title: action.title, category: '最近', subtitle: action.subtitle, score: 10000 - results.length }); }
    }
  }

  // 离线单位换算 & 数学计算（最高优先，回车直接复制结果）
  if (!commandMode && rawQ) {
    const unit = convertUnits(rawQ);
    if (unit) {
      results.push({
        type: 'copy',
        category: '换算',
        id: `unit:${rawQ}`,
        copyText: unit.formatted,
        title: `= ${unit.toLabel}`,
        subtitle: `${unit.fromLabel} · ${unit.note}（回车复制结果）`,
        score: 2000,
      });
    } else {
      const calc = evaluateMathExpression(rawQ);
      if (calc) {
        results.push({
          type: 'copy',
          category: '计算',
          id: `calc:${rawQ}`,
          copyText: calc.formatted,
          title: `= ${calc.formatted}`,
          subtitle: `${calc.expr} · 回车复制结果`,
          score: 2000,
        });
      }
    }
  }

  const pushUnique = (item, priorityBoost = 0) => {
    if (!q && results.some((r) => (item.path && r.path === item.path) || (item.actionId && r.actionId === item.actionId))) return;
    const history = historyFor(item);
    const titleScore = scoreMatch(item.title, q);
    const subWeight = item.type === 'window' ? 1.0 : 0.65;
    const subScore = item.subtitle ? Math.round(scoreMatch(item.subtitle, q) * subWeight) : 0;
    const kwScore = item.keywords ? Math.round(scoreMatch(item.keywords, q) * 0.72) : 0;
    const aliasScore = history && history.alias ? scoreMatch(history.alias, q) + (history.alias.toLowerCase() === q.toLowerCase() ? 500 : 0) : 0;
    const best = Math.max(titleScore, subScore, kwScore, aliasScore);
    if (q && best <= 0) return;
    results.push({
      ...item,
      alias: history && history.alias || '',
      score: best + priorityBoost + (history ? Math.min(35, Math.log2((history.count || 0) + 1) * 6) + Math.max(0, 20 - (Date.now() - history.lastUsed) / 86400000) : 0),
    });
  };

  // 命令模式仅展示指令与剪贴板记录
  if (commandMode) {
    for (const act of Array.isArray(actions) ? actions : []) {
      pushUnique({
        type: 'action',
        category: '命令',
        id: act.id,
        actionId: act.id,
        title: act.title,
        subtitle: act.subtitle,
        keywords: act.keywords || '',
      }, 200);
    }
    if (!q || /^(cb|clip|剪贴板)/i.test(q)) {
      for (const c of Array.isArray(clipboard) ? clipboard : []) {
        results.push({
          type: 'copy',
          category: '剪贴板',
          id: c.id,
          copyText: c.text,
          title: c.preview,
          subtitle: '回车重新复制此条记录',
          score: 120,
          pinned: Boolean(c.pinned), ts: c.ts,
        });
      }
    }
    results.sort((a, b) => b.score - a.score || Number(b.pinned)-Number(a.pinned) || (b.ts || 0)-(a.ts || 0) || a.title.localeCompare(b.title, 'zh-CN'));
    return results.slice(0, Math.max(1, Number(limit) || 10));
  }

  // 剪贴板历史快捷检索（输入 cb / clip / 剪贴板）
  const cbMatch = /^(cb|clip|clipboard|剪贴板)(?:\s+(.*))?$/i.exec(q);
  if (cbMatch) {
    const subQ = (cbMatch[2] || '').trim().toLowerCase();
    for (const c of Array.isArray(clipboard) ? clipboard : []) {
      if (subQ && !c.text.toLowerCase().includes(subQ)) continue;
      results.push({
        type: 'copy',
        category: '剪贴板',
        id: c.id,
        copyText: c.text,
        title: c.preview,
        subtitle: '回车复制回剪贴板',
        score: 1500,
        pinned: Boolean(c.pinned), ts: c.ts,
      });
    }
  }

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

  // 4. 开始菜单应用（按路径和名称去重，默认过滤“卸载/说明”类辅助快捷方式）
  if (q) {
    const allowAux = ALLOW_AUX_QUERY_RE.test(q);
    for (const app of Array.isArray(startMenu) ? startMenu : []) {
      if (!app || !app.path) continue;
      if (!allowAux && isAuxiliaryShortcut(app.name, app.fileName)) continue;
      const pathKey = String(app.path).toLowerCase();
      const nameKey = String(app.name || '').trim().toLowerCase();
      if (seenPaths.has(pathKey) || (nameKey && seenPaths.has(nameKey))) continue;
      seenPaths.add(pathKey);
      if (nameKey) seenPaths.add(nameKey);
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

  // 5. DewDock 快捷指令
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

  results.sort((a, b) => b.score - a.score || Number(b.pinned)-Number(a.pinned) || (b.ts || 0)-(a.ts || 0) || a.title.localeCompare(b.title, 'zh-CN'));
  return results.slice(0, Math.max(1, Number(limit) || 10));
}

module.exports = {
  DEFAULT_QUICK_ACTIONS,
  isAuxiliaryShortcut,
  scoreMatch,
  evaluateMathExpression,
  convertUnits,
  searchItems,
};
