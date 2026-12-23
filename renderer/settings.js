'use strict';
const byId = id => document.getElementById(id);
const controls = document.querySelectorAll('input, select');
const notice = byId('notice');

const ACCENT_LIST = [
  { key: 'blue', label: '液态蓝', color: '#3b82f6' },
  { key: 'purple', label: '极光紫', color: '#8b5cf6' },
  { key: 'emerald', label: '翡翠绿', color: '#10b981' },
  { key: 'amber', label: '琥珀橙', color: '#f59e0b' },
  { key: 'rose', label: '玫瑰粉', color: '#f43f5e' },
];

let recordingKey = null;
let lastState = null;

function element(tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function keyEventToAccelerator(ev) {
  const mods = [];
  if (ev.ctrlKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey) mods.push('Super');
  if (!mods.length) return '';

  const ignore = new Set(['Control', 'Alt', 'Shift', 'Meta', 'OS', 'Dead', 'Process']);
  if (ignore.has(ev.key)) return '';

  let mainKey = '';
  if (ev.code === 'Space' || ev.key === ' ') mainKey = 'Space';
  else if (/^Key([A-Z])$/.test(ev.code)) mainKey = ev.code.slice(3);
  else if (/^Digit(\d)$/.test(ev.code)) mainKey = ev.code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(ev.key)) mainKey = ev.key;
  else if (['Tab', 'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Slash', 'Backslash'].includes(ev.code)) {
    const map = { Tab: 'Tab', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Slash: '/', Backslash: '\\' };
    mainKey = map[ev.code];
  } else if (ev.key.length === 1 && /[a-zA-Z0-9]/.test(ev.key)) {
    mainKey = ev.key.toUpperCase();
  }
  if (!mainKey) return '';
  return [...mods, mainKey].join('+');
}

const WINDHAWK_LABELS = {
  active: '已生效',
  pending: '等待应用',
  inactive: '未激活',
  unresponsive: 'mod 未响应',
  missing: '未检测到心跳',
  detecting: '检测中',
  disabled: '已关闭',
  'no-theme': '未找到主题',
  'unsupported-build': '版本不支持',
  'version-unsupported': 'mod 版本过低',
  error: '错误',
};

const WINDHAWK_STATUS_CLASS = {
  active: 'ok',
  pending: 'warn',
  inactive: '',
  unresponsive: 'warn',
  missing: 'warn',
  detecting: '',
  disabled: '',
  'no-theme': 'warn',
  'unsupported-build': 'warn',
  'version-unsupported': 'warn',
  error: 'error',
};

function formatWindhawkTime(value) {
  const ms = Date.parse(String(value || ''));
  if (!Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

function windhawkTargetView(target, wh, masterEnabled) {
  const t = target || {};
  if (!masterEnabled) return { label: '已关闭', detail: '系统样式总开关未开启。', cls: '' };
  if (t.enabled === false) return { label: '已关闭', detail: '此目标已在设置中关闭。', cls: '' };
  const status = t.status || 'detecting';
  const label = WINDHAWK_LABELS[status] || status;
  let detail = '';
  if (status === 'active') {
    detail = `修订 ${t.appliedRevision ?? '—'} 已生效${t.modVersion ? ` · mod ${t.modVersion}` : ''}`;
  } else if (status === 'pending') {
    detail = `已应用修订 ${t.appliedRevision ?? '—'}，等待主题修订 ${wh.themeRevision ?? '—'}。`;
  } else if (status === 'inactive') {
    detail = t.processSuspended
      ? '目标进程已挂起；打开目标后会自动加载。'
      : '目标进程未运行；打开目标后会自动加载。';
  } else if (status === 'missing') {
    detail = '目标进程正在运行，但未收到 mod 心跳；请确认 mod 已在 Windhawk 中启用。';
  } else if (status === 'unresponsive') {
    detail = '目标进程正在运行，但心跳超过 90 秒未更新；请检查 Windhawk 与 mod。';
  } else if (status === 'detecting') {
    detail = '正在检测目标进程…';
  } else if (status === 'disabled') {
    detail = 'mod 已按主题开关恢复原生样式。';
  } else if (status === 'no-theme') {
    detail = '已加载 mod，但未找到 theme.json；请开启总开关以发布主题。';
  } else if (status === 'unsupported-build') {
    detail = `当前系统 Build ${t.build ?? '未知'} 暂不受支持。`;
  } else if (status === 'version-unsupported') {
    detail = `mod 版本 ${t.modVersion || '未知'} 低于最低要求 0.1.0，请重新导入 mod。`;
  } else if (status === 'error') {
    detail = t.error ? `错误：${t.error}` : 'mod 报告了未知错误。';
  } else if (t.lastSeenAt) {
    detail = `最后心跳：${formatWindhawkTime(t.lastSeenAt)}`;
  }
  return { label, detail, cls: WINDHAWK_STATUS_CLASS[status] || '' };
}

const WH_GLASS_MAP = {
  subtle: { blur: 14, darkAlpha: 0.34, lightAlpha: 0.38 },
  standard: { blur: 22, darkAlpha: 0.62, lightAlpha: 0.68 },
  vivid: { blur: 32, darkAlpha: 0.86, lightAlpha: 0.90 },
};

function currentWindhawkSnippet(data = {}) {
  const strength = WH_GLASS_MAP[data.glassStrength] ? data.glassStrength : 'standard';
  const token = WH_GLASS_MAP[strength];
  const isLight = data.themeMode === 'light';
  const alpha = isLight ? token.lightAlpha : token.darkAlpha;
  const alphaHex = Math.round(alpha * 255).toString(16).toUpperCase().padStart(2, '0');
  const rgbHex = isLight ? 'F8FAFC' : '10121A';
  return `<WindhawkBlur BlurAmount="${token.blur}" TintColor="#${alphaHex}${rgbHex}"/>`;
}

function renderWindhawk(data) {
  const wh = data.windhawk || {};
  const installed = wh.installed === true;

  const summaryEl = byId('windhawkSummary');
  if (summaryEl) {
    summaryEl.textContent = installed ? '已检测到' : '未安装 Windhawk';
    summaryEl.className = `badge ${installed ? 'ok' : 'warn'}`.trim();
  }

  const installBadge = byId('windhawkInstallBadge');
  if (installBadge) {
    installBadge.textContent = installed ? (wh.version ? `v${wh.version}` : '已安装') : '未安装';
    installBadge.className = `badge ${installed ? 'ok' : 'warn'}`;
  }
  const installDetail = byId('windhawkInstallDetail');
  if (installDetail) {
    installDetail.textContent = installed
      ? (wh.installLocation || '安装目录未知')
      : '官方安装程序需要管理员权限；安装后请在 Explore 中安装推荐社区 mod。';
  }

  const snippetEl = byId('windhawkSnippetPreview');
  if (snippetEl) snippetEl.textContent = currentWindhawkSnippet(data);

  const noticeEl = byId('windhawkNotice');
  if (noticeEl && !noticeEl.textContent) {
    noticeEl.textContent = '切换上方的玻璃强度或外观模式时，配色代码会实时同步更新。';
    noticeEl.className = '';
  }
}

function renderNotifyApps(data) {
  const presets = Array.isArray(data.notifyAppPresets) ? data.notifyAppPresets : [];
  const enabled = new Set(Array.isArray(data.notifyApps) ? data.notifyApps : []);
  const customApps = Array.isArray(data.notifyCustomApps) ? data.notifyCustomApps : [];

  const badge = byId('notifyAppsCount');
  if (badge) {
    const total = enabled.size + customApps.length;
    badge.textContent = total > 0 ? `${total} 个已启用` : '已关闭';
    badge.className = `badge ${total > 0 ? 'ok' : ''}`.trim();
  }

  const grid = byId('notifyAppsGrid');
  if (grid) {
    grid.replaceChildren(
      ...presets.map((p) => {
        const label = document.createElement('label');
        label.className = 'notify-item';
        label.title = (p.exes || []).join(' / ');
        const nameWrap = element('span', '', 'notify-item-name');
        const dot = document.createElement('span');
        dot.className = 'notify-dot';
        dot.style.background = p.color || '#3b82f6';
        nameWrap.append(dot, document.createTextNode(p.name));
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = enabled.has(p.id);
        chk.setAttribute('data-manual', '1');
        chk.onchange = () => {
          const next = new Set(Array.isArray(lastState && lastState.notifyApps) ? lastState.notifyApps : []);
          if (chk.checked) next.add(p.id);
          else next.delete(p.id);
          change('notifyApps', Array.from(next));
        };
        label.append(nameWrap, chk);
        return label;
      })
    );
  }

  const customList = byId('notifyCustomList');
  if (customList) {
    customList.replaceChildren(
      ...customApps.map((item) => {
        const row = element('div', '', 'row notify-custom-row');
        const meta = element('span', '', 'notify-item-meta');
        const dot = document.createElement('span');
        dot.className = 'notify-dot';
        dot.style.background = '#3b82f6';
        meta.append(dot, document.createTextNode(item.name || item.exe), element('small', `(${item.exe})`));
        const rm = element('button', '移除');
        rm.type = 'button';
        rm.onclick = () => change('removeNotifyCustomApp', item.exe);
        row.append(meta, rm);
        return row;
      })
    );
  }
}

function render(data) {
  if (!data) return;
  lastState = data;
  if (data.scenes) renderScenes(data);

  // 多显示器下拉选项
  const dispSel = byId('selectedDisplayId');
  if (dispSel && Array.isArray(data.displays)) {
    dispSel.replaceChildren(
      ...data.displays.map((d) => {
        const opt = document.createElement('option');
        opt.value = String(d.id);
        opt.textContent = d.label;
        return opt;
      })
    );
  }

  for (const control of controls) {
    if (!(control.id in data)) continue;
    if (control.type === 'checkbox') control.checked = Boolean(data[control.id]);
    else control.value = String(data[control.id]);
  }
  if (!document.body.classList.contains('ready')) {
    requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
  }

  byId('displaySelectRow').hidden = data.displayMode !== 'selected';
  byId('iconSizeVal').textContent = `${data.iconSize || 48} px`;
  byId('tileGapVal').textContent = `${data.tileGap ?? 4} px`;
  byId('hotZoneWidthVal').textContent = `${data.hotZoneWidth || 320} px`;
  byId('dwellMsVal').textContent = `${data.dwellMs || 200} ms`;

  // 强调色色卡
  const swatches = byId('accentSwatches');
  if (swatches) {
    swatches.replaceChildren(
      ...ACCENT_LIST.map((a) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = data.accentColor === a.key ? 'swatch active' : 'swatch';
        btn.style.background = a.color;
        btn.title = a.label;
        btn.setAttribute('aria-label', a.label);
        btn.setAttribute('aria-checked', String(data.accentColor === a.key));
        btn.onclick = () => change('accentColor', a.key);
        return btn;
      })
    );
  }

  // 控制中心磁贴显隐与排序编辑器
  const modulesEditor = byId('topbarModulesEditor');
  if (modulesEditor && Array.isArray(data.topbarModules)) {
    const labels = { clock: '时间与日期', ime: '输入法', notifications: '未读提醒', battery: '电池', media: '媒体信息', playback: '播放控制', cpu: 'CPU', memory: '内存', tray: '系统托盘', volume: '音量', network: '网络', search: '搜索', start: '开始菜单', dock: '底部 Dock', taskbar: '原生任务栏' };
    let dragging = -1;
    const move = (from, to) => {
      if (from < 0 || to < 0 || from === to) return;
      const next = data.topbarModules.map((item) => ({ ...item }));
      next.splice(to, 0, next.splice(from, 1)[0]);
      change('topbarModules', next);
    };
    modulesEditor.replaceChildren(...data.topbarModules.map((item, index) => {
      const row = element('div', '', 'row');
      row.draggable = true;
      row.ondragstart = (event) => { dragging = index; event.dataTransfer.setData('text/plain', item.id); };
      row.ondragover = (event) => { if (dragging >= 0) event.preventDefault(); };
      row.ondrop = (event) => { event.preventDefault(); move(dragging, index); dragging = -1; };
      row.ondragend = () => { dragging = -1; };
      const buttons = element('div', '', 'row-btns');
      const up = element('button', '↑');
      up.type = 'button'; up.title = '上移'; up.disabled = index === 0; up.onclick = () => move(index, index - 1);
      const down = element('button', '↓');
      down.type = 'button'; down.title = '下移'; down.disabled = index === data.topbarModules.length - 1; down.onclick = () => move(index, index + 1);
      const check = document.createElement('input');
      check.type = 'checkbox'; check.checked = item.visible !== false; check.setAttribute('aria-label', `显示${labels[item.id] || item.id}`);
      check.onchange = () => change('topbarModules', data.topbarModules.map((module, i) => i === index ? { ...module, visible: check.checked } : { ...module }));
      buttons.append(up, down, check);
      row.append(element('span', `⠿ ${labels[item.id] || item.id}`), buttons);
      return row;
    }));
  }
  const tileEditor = byId('controlTilesEditor');
  if (tileEditor && Array.isArray(data.controlTiles)) {
    const labels = { wifi: 'Wi-Fi 开关与列表', bt: '蓝牙开关与设备', focus: '专注模式', taskbar: '原生任务栏切换' };
    tileEditor.replaceChildren(
      ...data.controlTiles.map((tile, idx) => {
        const row = element('div', '', 'row');
        const label = element('span', labels[tile.id] || tile.id);
        const btns = element('div', '', 'row-btns');
        const up = element('button', '↑');
        up.type = 'button';
        up.disabled = idx === 0;
        up.title = '上移';
        up.onclick = () => {
          const next = data.controlTiles.map((t) => ({ ...t }));
          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
          change('controlTiles', next);
        };
        const down = element('button', '↓');
        down.type = 'button';
        down.disabled = idx === data.controlTiles.length - 1;
        down.title = '下移';
        down.onclick = () => {
          const next = data.controlTiles.map((t) => ({ ...t }));
          [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
          change('controlTiles', next);
        };
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = tile.visible !== false;
        chk.title = '显示此磁贴';
        chk.onchange = () => {
          const next = data.controlTiles.map((t, i) => (i === idx ? { ...t, visible: chk.checked } : { ...t }));
          change('controlTiles', next);
        };
        btns.append(up, down, chk);
        row.append(label, btns);
        return row;
      })
    );
  }

  byId('version').textContent = 'v' + data.version;
  byId('currentVersion').textContent = data.latestTag
    ? `当前版本 v${data.version}（发现新版 ${data.latestTag}）`
    : '当前版本 v' + data.version;
  const dlBtn = byId('btnDownloadUpdate');
  if (dlBtn) {
    dlBtn.hidden = !data.latestTag;
    dlBtn.disabled = Boolean(data.updateDownloading);
    dlBtn.textContent = data.updateDownloading ? '下载中…' : `下载并安装 ${data.latestTag || ''}`;
  }
  const progRow = byId('updateProgressRow');
  if (progRow) {
    progRow.hidden = !data.updateProgress;
    if (data.updateProgress) {
      byId('updateProgressText').textContent = data.updateProgress.text || '正在下载…';
      byId('updateProgressFill').style.width = `${Math.min(100, Math.max(0, data.updateProgress.percent || 0))}%`;
    }
  }

  byId('topbarEnabled').disabled = data.topbarEnabled && !data.canHideTop;
  byId('dockEnabled').disabled = data.dockEnabled && !data.canHideDock;
  byId('dockAlwaysVisible').disabled = !data.dockEnabled;
  byId('appRule').hidden = !data.currentApp || data.excluded.includes(data.currentApp.key);
  byId('currentApp').textContent = data.currentApp?.name || '';
  byId('excluded').replaceChildren(...data.excluded.map(key => {
    const row = element('div', '', 'row');
    const remove = element('button', '移除');
    remove.onclick = () => change('removeExclusion', key);
    row.append(element('span', `不置顶 · ${key}`), remove);
    return row;
  }));
  document.querySelector('[data-action="focus"]').disabled = !data.canFocus;
  renderNotifyApps(data);
  renderWindhawk(data);

  byId('shortcuts').replaceChildren(...data.shortcuts.map(shortcut => {
    const row = element('div', '', 'row');
    const isRec = recordingKey === shortcut.key;
    const btn = element(
      'button',
      isRec ? '按下新组合键…' : (shortcut.registered ? shortcut.value : `${shortcut.value || '未设置'} · 冲突`),
      `kbd-btn${isRec ? ' recording' : (!shortcut.registered ? ' error' : '')}`
    );
    btn.type = 'button';
    btn.title = '点击录制新快捷键（按 Esc 取消）';
    btn.onclick = () => {
      recordingKey = isRec ? null : shortcut.key;
      notice.textContent = recordingKey ? `请按下「${shortcut.label}」的新组合键（需含 Ctrl/Alt/Shift），Esc 取消。` : '';
      render(lastState);
    };
    row.append(element('span', shortcut.label), btn);
    return row;
  }));

  if (data.lastNotice) notice.textContent = data.lastNotice;
  byId('keyHint').textContent = data.shortcuts.every(it => it.registered)
    ? '点击任意快捷键即可直接录制修改；专注时按单栏快捷键可仅恢复对应栏。'
    : '标红的快捷键可能被其他程序占用，点击对应按钮可直接重新录制。';
}

function renderScenes(data) {
  const { scenes, sceneId, scenePresets } = data;
  for (const id of ['sceneBase', 'sceneTarget']) {
    const select = byId(id);
    if (!select.options.length) {
      for (const [key, entry] of Object.entries(scenePresets)) {
        if (key !== 'game' || id !== 'sceneBase') select.add(new Option(entry.label, key));
      }
      if (id === 'sceneTarget') select.value = 'office';
    }
  }
  byId('sceneBase').value = scenes.base;
  byId('sceneActive').textContent = '正在使用 · ' + scenePresets[sceneId].label;
  byId('sceneRules').replaceChildren(...scenes.rules.map(({exe,scene}) => {
    const row = element('div','','row');
    const remove = element('button','移除');
    remove.onclick = () => change('scenes',{ ...scenes, rules: scenes.rules.filter(r=>r.exe!==exe) });
    row.append(element('span',exe + '.exe · ' + scenePresets[scene].label),remove);
    return row;
  }));
  for (const el of document.querySelectorAll('[data-minutes], #beginFocus')) el.disabled = !data.canFocus;
}
byId('sceneBase').onchange = e => change('scenes',{ ...lastState.scenes,base:e.target.value });
byId('sceneForm').onsubmit = e => {
  e.preventDefault();
  const exe = byId('sceneApp').value.trim().toLowerCase().replace(/\.exe$/, '');
  const scenes = lastState.scenes;
  const rules = scenes.rules.filter(r => r.exe !== exe);
  if (!exe || /[<>:"/\\|?*]/.test(exe)) { notice.textContent = '请填写程序名，例如 Code.exe'; return; }
  if (rules.length >= 64) { notice.textContent = '最多可添加 64 条规则'; return; }
  change('scenes',{ ...scenes,rules:[...rules,{ exe,scene:byId('sceneTarget').value }] });
  byId('sceneApp').value = '';
};
for (const el of document.querySelectorAll('[data-minutes], #beginFocus')) el.onclick = () => {
  const n = Number(el.dataset.minutes || byId('focusLength').value);
  if (!Number.isInteger(n) || n < 1 || n > 720) { notice.textContent = '请填写 1 至 720 分钟'; return; }
  change('timedFocus', n);
};
async function change(key, value) {
  notice.textContent = '';
  try {
    render(await window.settings.change(key, value));
    if (key === 'newFolder') notice.textContent = '已在桌面创建文件夹。';
    else if (key === 'resetShortcuts') notice.textContent = '已恢复默认快捷键。';
  } catch { notice.textContent = '未能完成操作，请重新打开设置后重试。'; }
}

for (const tab of document.querySelectorAll('nav button')) {
  tab.onclick = () => {
    recordingKey = null;
    document.querySelector('nav [aria-current]')?.removeAttribute('aria-current');
    tab.setAttribute('aria-current', 'page');
    for (const page of document.querySelectorAll('section')) page.hidden = page.id !== tab.dataset.page;
    document.querySelector('main').scrollTop = 0;
    notice.textContent = '';
  };
}
for (const control of controls) {
  if (control.hasAttribute('data-manual')) continue;
  if (control.type === 'range') {
    control.oninput = () => {
      const valEl = byId(`${control.id}Val`);
      if (valEl) valEl.textContent = `${control.value} ${control.id === 'dwellMs' ? 'ms' : 'px'}`;
    };
    control.onchange = () => change(control.id, Number(control.value));
  } else {
    control.onchange = () => change(control.id, control.type === 'checkbox' ? control.checked : control.value);
  }
}
for (const action of document.querySelectorAll('[data-action]')) {
  action.onclick = () => change(action.dataset.action);
}
function bindWindhawkAction(id, fn) {
  const btn = byId(id);
  if (!btn) return;
  btn.onclick = async () => {
    notice.textContent = '';
    btn.disabled = true;
    try {
      const state = await fn();
      if (state) render(state);
    } catch {
      notice.textContent = '未能完成操作，请重新打开设置后重试。';
    } finally {
      btn.disabled = false;
    }
  };
}
bindWindhawkAction('windhawkRefresh', () => window.settings.refreshWindhawk());
const whCopyBtn = byId('windhawkCopySnippet');
if (whCopyBtn) {
  whCopyBtn.onclick = async () => {
    const snippet = currentWindhawkSnippet(lastState || {});
    const noticeEl = byId('windhawkNotice');
    try {
      await navigator.clipboard.writeText(snippet);
      if (noticeEl) {
        noticeEl.textContent = `已复制：${snippet}`;
        noticeEl.className = '';
      }
    } catch {
      if (noticeEl) {
        noticeEl.textContent = '复制失败，请手动选中上方代码复制。';
        noticeEl.className = 'error';
      }
    }
  };
}
const whInstallBtn = byId('windhawkInstall');
if (whInstallBtn) {
  whInstallBtn.onclick = () => {
    notice.textContent = '';
    window.settings.openWindhawkInstall().catch(() => {
      notice.textContent = '未能打开安装页面，请访问 https://windhawk.net/。';
    });
  };
}
const notifyAddBtn = byId('notifyCustomAdd');
const notifyExeInput = byId('notifyCustomExe');
const notifyNameInput = byId('notifyCustomName');
function submitCustomNotifyApp() {
  if (!notifyExeInput) return;
  const exe = notifyExeInput.value.trim();
  const name = notifyNameInput ? notifyNameInput.value.trim() : '';
  if (!exe) {
    notice.textContent = '请输入进程名，例如 Yuanbao.exe。';
    notifyExeInput.focus();
    return;
  }
  notifyExeInput.value = '';
  if (notifyNameInput) notifyNameInput.value = '';
  change('addNotifyCustomApp', { exe, name });
}
if (notifyAddBtn) notifyAddBtn.onclick = submitCustomNotifyApp;
if (notifyExeInput) {
  notifyExeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitCustomNotifyApp(); }
  });
}
if (notifyNameInput) {
  notifyNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitCustomNotifyApp(); }
  });
}
document.addEventListener('keydown', event => {
  if (recordingKey) {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      recordingKey = null;
      notice.textContent = '已取消录制快捷键。';
      render(lastState);
      return;
    }
    const acc = keyEventToAccelerator(event);
    if (!acc) return;
    const k = recordingKey;
    recordingKey = null;
    change('setShortcut', { key: k, value: acc });
    return;
  }
  if (event.key === 'Escape') window.close();
});
window.settings.onState(render);
change('read');
