'use strict';
const byId = id => document.getElementById(id);
const controls = document.querySelectorAll('input, select');
const notice = byId('notice');
function element(tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function render(data) {
  if (!data) return;
  for (const control of controls) {
    if (control.type === 'checkbox') control.checked = data[control.id];
    else control.value = data[control.id];
  }
  if (!document.body.classList.contains('ready')) {
    requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
  }
  byId('version').textContent = 'v' + data.version;
  byId('currentVersion').textContent = '当前版本 v' + data.version;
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
    row.append(element('span', shortcut.label), element('kbd', shortcut.registered ? shortcut.value : `${shortcut.value || '未设置'} · 未注册`, shortcut.registered ? '' : 'error'));
    return row;
  }));
  byId('keyHint').textContent = data.shortcuts.every(it => it.registered)
    ? '专注时按单栏快捷键，只恢复所选栏并退出专注。'
    : '快捷键可能被其他程序占用。退出后可在 config.json 中更改按键。';
}
async function change(key, value) {
  notice.textContent = '';
  try {
    render(await window.settings.change(key, value));
    if (key === 'newFolder') notice.textContent = '已在桌面创建文件夹。';
  } catch { notice.textContent = '未能完成操作，请重新打开设置后重试。'; }
}
for (const tab of document.querySelectorAll('nav button')) {
  tab.onclick = () => {
    document.querySelector('nav [aria-current]')?.removeAttribute('aria-current');
    tab.setAttribute('aria-current', 'page');
    for (const page of document.querySelectorAll('section')) page.hidden = page.id !== tab.dataset.page;
    document.querySelector('main').scrollTop = 0;
    notice.textContent = '';
  };
}
for (const control of controls) control.onchange = () => change(control.id, control.type === 'checkbox' ? control.checked : control.value);
for (const action of document.querySelectorAll('[data-action]')) action.onclick = () => change(action.dataset.action);
document.addEventListener('keydown', event => { if (event.key === 'Escape') window.close(); });
window.settings.onState(render);
change('read');
