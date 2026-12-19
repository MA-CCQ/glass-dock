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

function render(data) {
  if (!data) return;
  lastState = data;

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
