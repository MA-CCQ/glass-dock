'use strict';
const cardEl = document.getElementById('card');
const backdropImgEl = document.getElementById('backdropImg');
const mainView = document.getElementById('mainView');
const subView = document.getElementById('subView');

const tileWifi = document.getElementById('tileWifi');
const btnWifiToggleIco = document.getElementById('btnWifiToggleIco');
const wifiSub = document.getElementById('wifiSub');

const tileBt = document.getElementById('tileBt');
const btnBtToggleIco = document.getElementById('btnBtToggleIco');
const btSub = document.getElementById('btSub');

const tileFocus = document.getElementById('tileFocus');
const focusSub = document.getElementById('focusSub');

const tileTaskbar = document.getElementById('tileTaskbar');
const taskbarSub = document.getElementById('taskbarSub');

const brightnessCard = document.getElementById('brightnessCard');
const brightnessRange = document.getElementById('brightnessRange');
const brightnessFill = document.getElementById('brightnessFill');
const brightnessHandle = document.getElementById('brightnessHandle');
const brightnessVal = document.getElementById('brightnessVal');

const volumeRange = document.getElementById('volumeRange');
const volumeFill = document.getElementById('volumeFill');
const volumeHandle = document.getElementById('volumeHandle');
const volumeVal = document.getElementById('volumeVal');
const btnMute = document.getElementById('btnMute');
const volIconOn = document.getElementById('volIconOn');
const volIconMute = document.getElementById('volIconMute');

const batteryPill = document.getElementById('batteryPill');
const statusToast = document.getElementById('statusToast');
const extraMonitors = document.getElementById('extraMonitors');
const brightnessName = document.getElementById('brightnessName');
const connModule = document.querySelector('.conn-module');
const sideCol = document.querySelector('.side-col');
const topRow = document.querySelector('.top-row');
let toastTimer = null;

function showToast(msg, ms = 2600) {
  if (!statusToast || !msg) return;
  statusToast.textContent = String(msg);
  statusToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => statusToast.classList.add('hidden'), ms);
}

function applyControlTileConfig(tiles) {
  if (!Array.isArray(tiles) || !tiles.length) return;
  const map = { wifi: tileWifi, bt: tileBt, focus: tileFocus, taskbar: tileTaskbar };
  const vis = new Map();
  for (const t of tiles) {
    if (t && map[t.id]) vis.set(t.id, t.visible !== false);
  }
  const connHair = connModule ? connModule.querySelector('.hairline') : null;
  const orderedConn = [];
  const orderedSide = [];
  for (const t of tiles) {
    if (!t || !map[t.id]) continue;
    const isVis = vis.get(t.id) !== false;
    map[t.id].classList.toggle('hidden', !isVis);
    if (t.id === 'wifi' || t.id === 'bt') orderedConn.push(map[t.id]);
    else orderedSide.push(map[t.id]);
  }
  if (connModule && orderedConn.length === 2) {
    connModule.replaceChildren(orderedConn[0]);
    if (connHair) {
      connHair.classList.toggle('hidden', !(vis.get('wifi') && vis.get('bt')));
      connModule.appendChild(connHair);
    }
    connModule.appendChild(orderedConn[1]);
    connModule.classList.toggle('hidden', !vis.get('wifi') && !vis.get('bt'));
  }
  if (sideCol && orderedSide.length) {
    sideCol.replaceChildren(...orderedSide);
    sideCol.classList.toggle('hidden', !vis.get('focus') && !vis.get('taskbar'));
  }
  if (topRow) {
    const connHidden = connModule ? connModule.classList.contains('hidden') : false;
    const sideHidden = sideCol ? sideCol.classList.contains('hidden') : false;
    topRow.classList.toggle('single-col', connHidden || sideHidden);
    topRow.classList.toggle('hidden', connHidden && sideHidden);
  }
}

const extraBrightnessControls = new Map();
let primaryBrightnessControl = null;
function connectedMonitors() {
  const seen = new Set();
  return (Array.isArray(current.monitors) ? current.monitors : []).filter((m) => {
    if (!m || typeof m.instanceName !== 'string' || !m.instanceName || seen.has(m.instanceName)) return false;
    seen.add(m.instanceName); return true;
  });
}
// Keep one controller per physical identity. Polls update values without replacing
// focused inputs; disconnecting an identity cancels its queued writes.
function createBrightnessControl({ section, title, range, fill, thumb, pct }) {
  const control = { section, id: '', dragging: false, pending: null, timer: null, lastSent: 0, lastInput: 0 };
  control.cancel = () => { clearTimeout(control.timer); control.timer = null; control.pending = null; control.dragging = false; };
  control.flush = () => {
    clearTimeout(control.timer); control.timer = null;
    const pending = control.pending; control.pending = null;
    if (!pending || pending.instanceName !== control.id || !connectedMonitors().some((m) => m.instanceName === pending.instanceName)) return;
    control.lastSent = Date.now(); sendAction('setBrightness', pending);
  };
  control.update = (monitor) => {
    const nextId = monitor ? monitor.instanceName : '';
    if (nextId !== control.id) { control.cancel(); control.lastInput = 0; control.lastSent = 0; control.id = nextId; }
    range.disabled = !monitor;
    const name = monitor && monitor.name || '显示器';
    if (title) { title.textContent = name; title.title = name; }
    range.setAttribute('aria-label', name + ' 亮度');
    if (monitor && !control.dragging && !control.pending && Date.now() - control.lastInput > 900) {
      range.value = String(monitor.brightness); applySliderVisual(fill, thumb, pct, monitor.brightness, false);
    }
  };
  range.addEventListener('pointerdown', () => { control.dragging = true; });
  range.addEventListener('input', () => {
    if (!control.id || !connectedMonitors().some((m) => m.instanceName === control.id)) return;
    const brightness = Math.max(0, Math.min(100, Math.round(Number(range.value) || 0)));
    control.lastInput = Date.now();
    applySliderVisual(fill, thumb, pct, brightness, false);
    control.pending = { brightness, instanceName: control.id };
    const wait = Math.max(0, 70 - (Date.now() - control.lastSent));
    if (!wait) control.flush(); else if (!control.timer) control.timer = setTimeout(control.flush, wait);
  });
  range.addEventListener('change', control.flush);
  range.addEventListener('blur', () => { control.flush(); control.dragging = false; });
  range.addEventListener('pointercancel', control.cancel);
  return control;
}
function renderBrightnessControls() {
  const monitors = current.hasBrightness ? connectedMonitors() : [];
  const primary = monitors[0];
  brightnessCard.classList.toggle('hidden', !current.hasBrightness);
  if (!primaryBrightnessControl) primaryBrightnessControl = createBrightnessControl({ section: brightnessCard, title: brightnessName, range: brightnessRange, fill: brightnessFill, thumb: brightnessHandle, pct: brightnessVal });
  primaryBrightnessControl.update(primary);
  if (!primary && current.hasBrightness) brightnessVal.textContent = '识别中…';
  const extra = monitors.slice(1); const liveIds = new Set(extra.map((m) => m.instanceName));
  for (const [id, control] of extraBrightnessControls) {
    if (!liveIds.has(id)) { control.cancel(); control.section.remove(); extraBrightnessControls.delete(id); }
  }
  extra.forEach((monitor, index) => {
    let control = extraBrightnessControls.get(monitor.instanceName);
    if (!control) {
      const section = document.createElement('section'); section.className = 'module slider-mod';
      const head = document.createElement('div'); head.className = 'mod-head';
      const title = document.createElement('span'); const pct = document.createElement('span'); pct.className = 'mod-pct'; head.append(title, pct);
      const track = document.createElement('div'); track.className = 'mac-track';
      const fill = document.createElement('div'); fill.className = 'mac-fill';
      const thumb = document.createElement('div'); thumb.className = 'mac-thumb';
      const range = document.createElement('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1';
      track.append(fill, thumb, range); section.append(head, track);
      control = createBrightnessControl({ section, title, range, fill, thumb, pct }); extraBrightnessControls.set(monitor.instanceName, control);
    }
    control.update(monitor);
    if (extraMonitors.children[index] !== control.section) extraMonitors.insertBefore(control.section, extraMonitors.children[index] || null);
  });
  extraMonitors.classList.toggle('hidden', !extra.length);
}

const btnSubBack = document.getElementById('btnSubBack');
const subTitle = document.getElementById('subTitle');
const btnSubRefresh = document.getElementById('btnSubRefresh');
const subToggle = document.getElementById('subToggle');
const subList = document.getElementById('subList');
const btnSubMore = document.getElementById('btnSubMore');

let current = {
  volume: 50,
  muted: false,
  brightness: 80,
  hasBrightness: true,
  hasWifi: true,
  wifiOn: false,
  wifiSsid: '',
  hasBluetooth: true,
  bluetoothOn: false,
  focusActive: false,
  nativeTaskbarHidden: true,
  batteryText: '',
};

let activeSub = ''; // '' | 'wifi' | 'bt'
let subSeq = 0;
let draggingVol = false;
let volTimer = null;

function wifiSignalSvg(signal) {
  const s = Number(signal) || 0;
  const o2 = s >= 25 ? 1 : 0.25;
  const o3 = s >= 55 ? 1 : 0.25;
  const o4 = s >= 80 ? 1 : 0.25;
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
    <path d="M2.6 7.5a10.6 10.6 0 0 1 14.8 0" opacity="${o4}" />
    <path d="M5.6 10.9a6 6 0 0 1 8.8 0" opacity="${o3}" />
    <path d="M8.3 13.7a2.5 2.5 0 0 1 3.4 0" opacity="${o2}" />
    <circle cx="10" cy="15.8" r="1.1" fill="currentColor" stroke="none" />
  </svg>`;
}

function btDeviceSvg(kind) {
  if (kind === 'keyboard') {
    return '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="2.5" y="5.5" width="15" height="9" rx="2"/><path d="M5.5 8.5h1M9.5 8.5h1M13.5 8.5h1M6.5 11.5h7"/></svg>';
  }
  if (kind === 'mouse') {
    return '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="6" y="3" width="8" height="14" rx="4"/><path d="M10 6.5v2.5"/></svg>';
  }
  if (kind === 'headset') {
    return '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 11a6 6 0 0 1 12 0"/><rect x="3" y="11" width="3" height="5" rx="1.2"/><rect x="14" y="11" width="3" height="5" rx="1.2"/></svg>';
  }
  if (kind === 'speaker') {
    return '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5" y="2.5" width="10" height="15" rx="2"/><circle cx="10" cy="12" r="2.7"/><circle cx="10" cy="6.5" r=".7"/></svg>';
  }
  if (kind === 'phone') {
    return '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="6" y="2.8" width="8" height="14.4" rx="2"/><path d="M9 14.8h2"/></svg>';
  }
  return '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.8l7 6.4-3.5 3.3V3.5l3.5 3.3-7 6.4"/></svg>';
}

function applySliderVisual(fillEl, handleEl, valEl, pct, muted = false) {
  const safe = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const shown = muted ? 0 : safe;
  // 让 20px 圆形滑块柄在 0% 和 100% 时始终贴合轨道内缘而不溢出
  fillEl.style.width = shown <= 0 ? '0%' : `calc(${shown}% + ${Math.round((100 - shown) * 0.1)}px)`;
  if (handleEl) handleEl.style.left = `calc(10px + (100% - 20px) * ${shown / 100})`;
  valEl.textContent = muted ? '静音' : `${safe}%`;
}

function syncSubToggle() {
  if (!activeSub) return;
  const on = activeSub === 'wifi' ? Boolean(current.wifiOn) : Boolean(current.bluetoothOn);
  subToggle.classList.toggle('on', on);
  subToggle.setAttribute('aria-checked', String(on));
}

function render(data) {
  if (!data) return;
  current = { ...current, ...data };

  tileWifi.classList.toggle('active', Boolean(current.hasWifi && current.wifiOn));
  tileWifi.classList.toggle('disabled', !current.hasWifi);
  tileWifi.setAttribute('aria-pressed', String(Boolean(current.hasWifi && current.wifiOn)));
  if (!current.hasWifi) wifiSub.textContent = '不可用';
  else if (!current.wifiOn) wifiSub.textContent = '已关闭';
  else wifiSub.textContent = current.wifiSsid || '已开启';

  tileBt.classList.toggle('active', Boolean(current.hasBluetooth && current.bluetoothOn));
  tileBt.classList.toggle('disabled', !current.hasBluetooth);
  tileBt.setAttribute('aria-pressed', String(Boolean(current.hasBluetooth && current.bluetoothOn)));
  if (!current.hasBluetooth) btSub.textContent = '不可用';
  else btSub.textContent = current.bluetoothOn ? '已开启' : '已关闭';

  tileFocus.classList.toggle('active', Boolean(current.focusActive));
  tileFocus.setAttribute('aria-pressed', String(Boolean(current.focusActive)));
  focusSub.textContent = current.focusActive ? '已开启' : '已关闭';

  tileTaskbar.classList.toggle('active', Boolean(current.nativeTaskbarHidden));
  tileTaskbar.setAttribute('aria-pressed', String(Boolean(current.nativeTaskbarHidden)));
  taskbarSub.textContent = current.nativeTaskbarHidden ? '已隐藏' : '已显示';

  renderBrightnessControls();

  if (!draggingVol) {
    volumeRange.value = String(current.volume);
    applySliderVisual(volumeFill, volumeHandle, volumeVal, current.volume, current.muted);
  }
  const showMute = Boolean(current.muted || current.volume <= 0);
  volIconOn.classList.toggle('hidden', showMute);
  volIconMute.classList.toggle('hidden', !showMute);

  if (current.batteryText) {
    batteryPill.textContent = current.batteryText;
    batteryPill.classList.remove('hidden');
  } else {
    batteryPill.classList.add('hidden');
  }
  if (current.notice) {
    showToast(current.notice);
    current.notice = '';
  }
  if (Array.isArray(current.controlTiles)) {
    applyControlTileConfig(current.controlTiles);
  }
  const mode = current.themeMode || 'auto';
  const iAuto = document.getElementById('themeIconAuto');
  const iLight = document.getElementById('themeIconLight');
  const iDark = document.getElementById('themeIconDark');
  const tBtn = document.getElementById('btnThemeMode');
  if (iAuto && iLight && iDark) {
    iAuto.classList.toggle('hidden', mode !== 'auto');
    iLight.classList.toggle('hidden', mode !== 'light');
    iDark.classList.toggle('hidden', mode !== 'dark');
  }
  if (tBtn) {
    const labelMap = { auto: '外观：自动', light: '外观：浅色', dark: '外观：深色' };
    tBtn.title = labelMap[mode] || labelMap.auto;
  }
  syncSubToggle();
}

function sendAction(name, value) {
  if (window.controlCenter) window.controlCenter.action(name, value);
}

function renderWifiList(list) {
  if (!current.wifiOn) {
    subList.innerHTML = '<div class="sub-empty">Wi-Fi 已关闭</div>';
    return;
  }
  if (!Array.isArray(list) || !list.length) {
    subList.innerHTML = '<div class="sub-empty">无可用网络</div>';
    return;
  }
  subList.replaceChildren(
    ...list.map((net) => {
      const row = document.createElement('div');
      row.className = net.connected ? 'net-row connected' : 'net-row';
      row.setAttribute('role', 'button');
      row.tabIndex = 0;

      const ico = document.createElement('span');
      ico.className = 'net-ico';
      ico.innerHTML = wifiSignalSvg(net.signal);

      const main = document.createElement('span');
      main.className = 'net-main';
      const name = document.createElement('span');
      name.className = 'net-name';
      name.textContent = net.ssid;
      const sub = document.createElement('span');
      sub.className = 'net-sub';
      if (net.connected) sub.textContent = '已连接';
      else if (net.saved) sub.textContent = '已保存';
      else sub.textContent = net.secure ? '加密' : '开放';
      sub.title = '';
      main.append(name, sub);

      row.append(ico, main);
      if (net.connected) {
        const disc = document.createElement('button');
        disc.type = 'button';
        disc.className = 'net-action';
        disc.textContent = '断开';
        disc.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (window.controlCenter && window.controlCenter.disconnectWifi) {
            disc.disabled = true;
            const result = await window.controlCenter.disconnectWifi().catch(() => null);
            if (!result?.ok) { disc.disabled = false; showToast('断开失败'); }
            setTimeout(() => activeSub === 'wifi' && loadSubView('wifi'), 450);
          }
        });
        row.appendChild(disc);
      } else if (net.secure && !net.saved) {
        const lock = document.createElement('span');
        lock.className = 'net-badge';
        lock.textContent = '需密码';
        row.appendChild(lock);
      }

      row.addEventListener('keydown', (event) => {
        if (event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); row.click(); }
      });
      let connecting = false;
      row.addEventListener('click', async () => {
        if (connecting) return;
        if (net.connected) return;
        if (net.saved && window.controlCenter && window.controlCenter.connectWifi) {
          connecting = true;
          sub.textContent = '正在连接…';
          const res = await window.controlCenter.connectWifi(net.ssid).catch(() => null);
          connecting = false;
          if (res && res.ok) setTimeout(() => activeSub === 'wifi' && loadSubView('wifi'), 900);
          else sendAction('openWifiSettings');
        } else {
          sendAction('openWifiSettings');
        }
      });
      return row;
    })
  );
}

function renderBtList(list) {
  if (!current.bluetoothOn) {
    subList.innerHTML = '<div class="sub-empty">蓝牙已关闭</div>';
    return;
  }
  if (!Array.isArray(list) || !list.length) {
    subList.innerHTML = '<div class="sub-empty">无已配对设备</div>';
    return;
  }
  const groupLabels = { keyboard: '键盘', mouse: '鼠标', headset: '耳机', speaker: '音箱', phone: '手机', generic: '其他设备' };
  const order = ['keyboard', 'mouse', 'headset', 'speaker', 'phone', 'generic'];
  const sorted = [...list].sort((a, b) => order.indexOf(a.kind || 'generic') - order.indexOf(b.kind || 'generic') || Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name, 'zh-CN'));
  const duplicates = new Map();
  for (const device of list) duplicates.set(device.name, (duplicates.get(device.name) || 0) + 1);
  let lastGroup = '';
  const rows = [];
  for (const dev of sorted) {
      const kind = order.includes(dev.kind) ? dev.kind : 'generic';
      if (kind !== lastGroup) {
        lastGroup = kind;
        const heading = document.createElement('div'); heading.className = 'device-section'; heading.textContent = groupLabels[kind]; rows.push(heading);
      }
      const row = document.createElement('div');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', dev.name);
      row.className = dev.connected ? 'net-row connected' : 'net-row';

      const ico = document.createElement('span');
      ico.className = 'net-ico';
      ico.innerHTML = btDeviceSvg(dev.kind);

      const main = document.createElement('span');
      main.className = 'net-main';
      const name = document.createElement('span');
      name.className = 'net-name';
      name.textContent = dev.name;
      const sub = document.createElement('span');
      sub.className = 'net-sub';
      sub.textContent = dev.connected ? '已连接' : '已配对';
      if (duplicates.get(dev.name) > 1) {
        const suffix = /DEV_([A-F0-9]{12})/i.exec(dev.instanceId || '')?.[1]?.slice(-6) || String(dev.id || dev.instanceId || '').slice(-8);
        if (suffix) sub.textContent += ` · ${suffix}`;
      }
      const settings = document.createElement('button');
      settings.type = 'button'; settings.className = 'device-name-button'; settings.title = '蓝牙设置';
      settings.addEventListener('click', () => sendAction('openBtSettings'));
      settings.append(name);
      main.append(settings, sub);

      row.append(ico, main);
      if (typeof dev.battery === 'number') {
        const bat = document.createElement('span');
        bat.className = 'net-badge';
        bat.textContent = `${dev.battery}%`;
        if (dev.battery <= 20) { bat.classList.add('battery-low'); bat.title = '电量低'; }
        row.appendChild(bat);
      }
      if (dev.connected) {
        const disc = document.createElement('button');
        disc.type = 'button';
        disc.className = 'net-action';
        disc.textContent = '管理';
        disc.title = '蓝牙设置';
        disc.setAttribute('aria-label', `管理 ${dev.name}`);
        disc.addEventListener('click', (e) => {
          e.stopPropagation();
          sendAction('openBtSettings');
        });
        row.appendChild(disc);
      }
      rows.push(row);
  }
  subList.replaceChildren(...rows);
}

function renderAudioList(data) {
  subList.replaceChildren();
  const addText = (text, className = 'audio-heading') => { const el = document.createElement('div'); el.className = className; el.textContent = text; subList.appendChild(el); };
  if (!data || !data.ok) { addText('无法读取音频', 'sub-empty'); return; }
  addText('输出设备');
  if (!data.outputs.length) addText('无输出设备', 'sub-empty');
  for (const output of data.outputs) {
    const button = document.createElement('button'); button.className = 'audio-output'; button.type = 'button';
    button.textContent = (output.active ? '● ' : '') + output.name; button.setAttribute('aria-pressed', String(output.active));
    button.addEventListener('click', async () => {
      if (output.active || button.disabled) return;
      const seq = ++subSeq; subList.querySelectorAll('button').forEach((b) => { b.disabled = true; }); button.textContent = '正在切换…';
      let result; try { result = await window.controlCenter.audio({cmd:'output',id:output.id}); } catch { result = null; }
      if (seq !== subSeq || activeSub !== 'audio') return;
      if (!result || !result.ok) showToast('切换失败');
      if (result && result.ok) renderAudioList(result); else loadSubView('audio');
    }); subList.appendChild(button);
  }
  addText('应用音量');
  if (!data.sessions.length) addText('暂无应用', 'sub-empty');
  for (const session of data.sessions) {
    const row = document.createElement('label'); row.className = 'audio-session';
    const name = document.createElement('span'); name.textContent = session.name;
    const value = document.createElement('span'); value.className = 'audio-value'; value.textContent = session.volume + '%';
    const range = document.createElement('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = String(session.volume); range.setAttribute('aria-label', session.name + ' 音量');
    range.addEventListener('input', () => { value.textContent = range.value + '%'; });
    range.addEventListener('change', async () => {
      range.disabled = true;
      let result; try { result = await window.controlCenter.audio({cmd:'volume',id:session.id,volume:Number(range.value)}); } catch { result = null; }
      if (activeSub !== 'audio' || !range.isConnected) return;
      range.disabled = false;
      if (!result || !result.ok) { range.value = String(session.volume); value.textContent = session.volume + '%'; showToast('调整失败'); }
      else { session.volume = Number(range.value); }
    });
    row.append(name, value, range); subList.appendChild(row);
  }
}

async function loadSubView(kind) {
  const seq = ++subSeq;
  btnSubRefresh.classList.add('spinning');
  if (kind === 'audio') {
    subList.replaceChildren(); const loading = document.createElement('div'); loading.className = 'sub-empty'; loading.textContent = '读取中…'; subList.appendChild(loading);
    let data;
    try { data = window.controlCenter && window.controlCenter.audio ? await window.controlCenter.audio({cmd:'list'}) : null; } catch { data = null; }
    if (seq !== subSeq || activeSub !== 'audio') return;
    btnSubRefresh.classList.remove('spinning'); renderAudioList(data); return;
  }
  if (kind === 'wifi') {
    if (!current.wifiOn) {
      btnSubRefresh.classList.remove('spinning');
      renderWifiList([]);
      return;
    }
    subList.innerHTML = '<div class="sub-empty">扫描中…</div>';
    const list = window.controlCenter && window.controlCenter.listWifi
      ? await window.controlCenter.listWifi().catch(() => [])
      : [];
    if (seq !== subSeq || activeSub !== 'wifi') return;
    btnSubRefresh.classList.remove('spinning');
    renderWifiList(list);
  } else if (kind === 'bt') {
    if (!current.bluetoothOn) {
      btnSubRefresh.classList.remove('spinning');
      renderBtList([]);
      return;
    }
    subList.innerHTML = '<div class="sub-empty">读取中…</div>';
    const list = window.controlCenter && window.controlCenter.listBluetooth
      ? await window.controlCenter.listBluetooth().catch(() => [])
      : [];
    if (seq !== subSeq || activeSub !== 'bt') return;
    btnSubRefresh.classList.remove('spinning');
    renderBtList(list);
  }
}

function openSubView(kind) {
  activeSub = kind;
  mainView.classList.add('hidden');
  subView.classList.remove('hidden');
  subTitle.textContent = kind === 'audio' ? '声音' : (kind === 'wifi' ? 'Wi-Fi' : '蓝牙');
  btnSubMore.textContent = kind === 'audio' ? '声音设置 ›' : (kind === 'wifi' ? '网络设置 ›' : '蓝牙设置 ›');
  subToggle.classList.toggle('hidden', kind === 'audio');
  syncSubToggle();
  loadSubView(kind);
}

function closeSubView() {
  activeSub = '';
  subSeq += 1;
  btnSubRefresh.classList.remove('spinning');
  subView.classList.add('hidden');
  mainView.classList.remove('hidden');
}

// 主视图：点击圆圈直接开关，点击卡片/箭头展开列表
btnWifiToggleIco.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!current.hasWifi) { sendAction('openWifiSettings'); return; }
  const next = !current.wifiOn;
  current.wifiOn = next;
  if (!next) current.wifiSsid = '';
  render(current);
  sendAction('setWifi', next);
});
tileWifi.addEventListener('click', (e) => {
  if (e.target.closest('#btnWifiToggleIco')) return;
  openSubView('wifi');
});
tileWifi.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSubView('wifi'); }
});

btnBtToggleIco.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!current.hasBluetooth) { sendAction('openBtSettings'); return; }
  const next = !current.bluetoothOn;
  current.bluetoothOn = next;
  render(current);
  sendAction('setBluetooth', next);
});
tileBt.addEventListener('click', (e) => {
  if (e.target.closest('#btnBtToggleIco')) return;
  openSubView('bt');
});
tileBt.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSubView('bt'); }
});

// 子视图按钮
btnSubBack.addEventListener('click', closeSubView);
btnSubRefresh.addEventListener('click', () => activeSub && loadSubView(activeSub));
subToggle.addEventListener('click', () => {
  if (activeSub === 'wifi') {
    const next = !current.wifiOn;
    current.wifiOn = next;
    if (!next) current.wifiSsid = '';
    render(current);
    sendAction('setWifi', next);
    setTimeout(() => activeSub === 'wifi' && loadSubView('wifi'), 650);
  } else if (activeSub === 'bt') {
    const next = !current.bluetoothOn;
    current.bluetoothOn = next;
    render(current);
    sendAction('setBluetooth', next);
    setTimeout(() => activeSub === 'bt' && loadSubView('bt'), 650);
  }
});
btnSubMore.addEventListener('click', () => {
  sendAction(activeSub === 'audio' ? 'openSoundSettings' : (activeSub === 'wifi' ? 'openWifiSettings' : 'openBtSettings'));
});

tileFocus.addEventListener('click', () => sendAction('toggleFocus'));
tileTaskbar.addEventListener('click', () => sendAction('toggleNativeTaskbar'));

btnMute.addEventListener('click', (e) => {
  e.stopPropagation();
  const next = !current.muted;
  current.muted = next;
  render(current);
  sendAction('setMute', next);
});

let volLastSentAt = 0;
let volPendingVal = null;
volumeRange.addEventListener('pointerdown', () => { draggingVol = true; });
window.addEventListener('pointerup', () => {
  if (draggingVol && volPendingVal !== null) {
    clearTimeout(volTimer); volTimer = null;
    sendAction('setVolume', volPendingVal);
    volPendingVal = null;
  }
  draggingVol = false;
  if (primaryBrightnessControl) { primaryBrightnessControl.flush(); primaryBrightnessControl.dragging = false; }
  for (const control of extraBrightnessControls.values()) { control.flush(); control.dragging = false; }
});
volumeRange.addEventListener('input', () => {
  const v = Number(volumeRange.value);
  current.volume = v;
  if (v > 0) current.muted = false;
  applySliderVisual(volumeFill, volumeHandle, volumeVal, v, current.muted);
  volIconOn.classList.toggle('hidden', v <= 0 && current.muted);
  volIconMute.classList.toggle('hidden', !(v <= 0 && current.muted));
  // 固定节奏节流提交最新值，避免连续拖动时防抖一直重置直到停手才生效
  volPendingVal = v;
  const now = Date.now();
  const wait = 50 - (now - volLastSentAt);
  if (wait <= 0) {
    clearTimeout(volTimer); volTimer = null;
    volLastSentAt = now;
    volPendingVal = null;
    sendAction('setVolume', v);
  } else if (!volTimer) {
    volTimer = setTimeout(() => {
      volTimer = null;
      if (volPendingVal === null) return;
      volLastSentAt = Date.now();
      const latest = volPendingVal;
      volPendingVal = null;
      sendAction('setVolume', latest);
    }, wait);
  }
});
volumeRange.addEventListener('change', () => {
  clearTimeout(volTimer); volTimer = null;
  volPendingVal = null;
  volLastSentAt = Date.now();
  sendAction('setVolume', Number(volumeRange.value));
});

window.addEventListener('pointercancel', () => {
  if (primaryBrightnessControl) primaryBrightnessControl.cancel();
  for (const control of extraBrightnessControls.values()) control.cancel();
});

document.getElementById('btnThemeMode')?.addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  const cur = order.includes(current.themeMode) ? current.themeMode : 'auto';
  const next = order[(order.indexOf(cur) + 1) % order.length];
  current.themeMode = next;
  const textMap = { auto: '外观：自动', light: '外观：浅色', dark: '外观：深色' };
  showToast(textMap[next]);
  render(current);
  sendAction('setThemeMode', next);
});
document.getElementById('btnSoundSettings').addEventListener('click', () => openSubView('audio'));
document.getElementById('btnWinSettings').addEventListener('click', () => sendAction('openWinSettings'));
document.getElementById('btnDockSettings').addEventListener('click', () => sendAction('openDockSettings'));
document.getElementById('btnNativeQuick').addEventListener('click', () => sendAction('openNativeQuick'));

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (activeSub) closeSubView();
    else if (window.controlCenter) window.controlCenter.hide();
  }
});

if (window.controlCenter) {
  window.controlCenter.onData(render);
  if (window.controlCenter.onAppearance) {
    window.controlCenter.onAppearance((a) => {
      if (window.applyGlassTokens) window.applyGlassTokens(a);
      if (a && Array.isArray(a.controlTiles)) applyControlTileConfig(a.controlTiles);
    });
  }
  window.controlCenter.onVisible((v) => {
    cardEl.classList.toggle('in', Boolean(v));
    if (!v) {
      if (primaryBrightnessControl) primaryBrightnessControl.cancel();
      for (const control of extraBrightnessControls.values()) control.cancel();
    }
    if (v && activeSub) closeSubView();
  });
  window.controlCenter.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.controlCenter.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
  window.controlCenter.getData().then((d) => d && render(d));
}
