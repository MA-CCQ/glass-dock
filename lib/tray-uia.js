'use strict';
// Windows SDK UIAutomationClient.h. Run COM in an on-demand Electron utility
// process so an unresponsive shell provider cannot block either bar.
const normalize = text => String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
function matchesIcon(item, { name, cls, type, overflow, trayArea }) {
  if (item.multipleIcons || type !== 50000) return false; // UIA_ButtonControlTypeId
  if (!/^(SystemTray\.)?NotifyIconView$/.test(cls) && !(overflow && cls === 'ToolbarWindow32') && !trayArea) return false;
  const title = normalize(name);
  return !!title && [item.tip, item.base, item.name].some(label => normalize(label) === title);
}

function findIcon(item) {
  const k = require('koffi');
  const ole = k.load('ole32.dll'), user = k.load('user32.dll');
  const init = ole.func('int CoInitializeEx(void *, uint32_t)');
  const uninit = ole.func('void CoUninitialize()');
  const guid = ole.func('int CLSIDFromString(str16, void *)');
  const create = ole.func('int CoCreateInstance(void *, void *, uint32_t, void *, _Out_ void **)');
  const free = k.load('oleaut32.dll').func('void SysFreeString(void *)');
  const find = user.func('void *FindWindowW(str16, str16)');
  const child = user.func('void *FindWindowExW(void *, void *, str16, str16)');
  const visible = user.func('int IsWindowVisible(void *)');
  const pidOf = user.func('uint32_t GetWindowThreadProcessId(void *, _Out_ uint32_t *)');
  const shell = user.func('void *GetShellWindow()');
  const out = k.out(k.pointer('void *'));
  const intOut = k.out(k.pointer('int32'));
  const refs = [];
  function iid(value) {
    const buf = Buffer.alloc(16);
    if (guid('{' + value + '}', buf) < 0) throw Error('invalid IID');
    return buf;
  }
  function method(index, ...params) {
    const type = k.proto('int32', ['void *', ...params]);
    return (obj, ...args) => {
      const table = k.decode(obj, 'void *');
      return k.call(k.decode(table, index * k.sizeof('void *'), 'void *'), type, obj, ...args);
    };
  }
  const release = method(2), query = method(0, 'void *', out);
  const fromHandle = method(6, 'void *', out), trueCondition = method(21, out);
  const findAll = method(6, 'int32', 'void *', out), length = method(3, intOut), at = method(4, 'int32', out);
  const offscreen = method(38, intOut);
  const getClass = method(30, out), getName = method(23, out), getType = method(21, intOut);
  function ref(fn, ...args) {
    const result = [null];
    if (fn(...args, result) < 0 || !result[0]) return null;
    refs.push(result[0]);
    return result[0];
  }
  function text(fn, obj) {
    const result = [null];
    if (fn(obj, result) < 0 || !result[0]) return '';
    try { return k.decode(result[0], 'char16_t', -1); } finally { free(result[0]); }
  }
  function number(fn, obj) {
    const result = [0];
    return fn(obj, result) < 0 ? -1 : result[0];
  }
  function pid(hwnd) { return hwnd ? number(pidOf, hwnd) : 0; }
  // Some Electron utility threads already have a COM apartment.
  const hr = init(null, 0);
  if (hr < 0 && hr !== -2147417850) throw Error('COM unavailable');
  let retained = false;
  function dispose() {
    while (refs.length) release(refs.pop());
    if (hr >= 0) uninit();
  }
  try {
    const shellPid = pid(shell());
    if (!shellPid || item.multipleIcons) return null;
    const client = ref(create, iid('e22ad333-b25f-460c-83d0-0581107395c9'), null, 1,
      iid('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee'));
    const all = client && ref(trueCondition, client);
    if (!all) return null;
    let hit;
    for (const cls of ['Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow']) {
      const hwnd = find(cls, null);
      if (!hwnd || !visible(hwnd) || pid(hwnd) !== shellPid) continue;
      const overflow = cls !== 'Shell_TrayWnd';
      const area = !overflow && child(hwnd, null, 'TrayNotifyWnd', null);
      // Win11 XAML 通知区可能与旧 TrayNotifyWnd 并列，空容器需改查主任务栏。
      const descendants = window => {
        const root = ref(fromHandle, client, window);
        return root && ref(findAll, root, 4, all);
      };
      let trayArea = !!area;
      let list = descendants(area || hwnd);
      if (area && (!list || number(length, list) === 0)) {
        list = descendants(hwnd);
        trayArea = false;
      }
      if (!list) continue;
      const count = number(length, list);
      if (count > 512 || count < 0) return null;
      for (let i = 0; i < count; i++) {
        const el = ref(at, list, i);
        if (!el || number(getType, el) !== 50000) continue;
        const info = { type: 50000, name: text(getName, el), cls: text(getClass, el), overflow, trayArea };
        if (!matchesIcon(item, info) || number(offscreen, el) !== 0) continue;
        if (hit) return null;
        hit = el;
      }
    }
    const element = hit && ref(query, hit, iid('8471df34-aee0-4a01-a7de-7db9af12c296'));
    if (!element) return null;
    retained = true;
    return { dispose, show: () => method(91)(element) === 0 }; // IUIAutomationElement3::ShowContextMenu
  } finally { if (!retained) dispose(); }
}

module.exports = { matchesIcon, findIcon };
if (process.parentPort) {
  let target;
  process.parentPort.on('message', ({ data }) => {
    try {
      if (data === 'show' && target) {
        const success = target.show();
        target.dispose();
        target = null;
        process.parentPort.postMessage(success ? 'sent' : 'miss');
      } else {
        target = findIcon(data);
        process.parentPort.postMessage(target ? 'ready' : 'miss');
      }
    } catch { process.parentPort.postMessage('miss'); }
  });
}
