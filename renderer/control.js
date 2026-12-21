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
  }
}

function renderExtraMonitors(monitors) {
  if (!extraMonitors) return;
  if (!Array.isArray(monitors) || monitors.length <= 1) {
    extraMonitors.classList.add('hidden');
    extraMonitors.replaceChildren();
    return;
  }
  extraMonitors.classList.remove('hidden');
  extraMonitors.replaceChildren(
    ...monitors.slice(1).map((m, i) => {
      const sec = document.createElement('section');
      sec.className = 'module slider-mod';
      const head = document.createElement('div');
      head.className = 'mod-head';
      const title = document.createElement('span');
      title.textContent = m.name || `显示器 ${i + 2}`;
      const pct = document.createElement('span');
      pct.className = 'mod-pct';
      pct.textContent = `${m.brightness}%`;
      head.append(title, pct);

      const row = document.createElement('div');
      row.className = 'mac-slider-row';
      const track = document.createElement('div');
      track.className = 'mac-track';
      const fill = document.createElement('div');
      fill.className = 'mac-fill';
      const thumb = document.createElement('div');
      thumb.className = 'mac-thumb';
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.value = String(m.brightness);
      range.setAttribute('aria-label', `${title.textContent} 亮度`);
      applySliderVisual(fill, thumb, pct, m.brightness, false);
      let tmr = null;
      range.addEventListener('input', () => {
        const v = Number(range.value);
        applySliderVisual(fill, thumb, pct, v, false);
        clearTimeout(tmr);
        tmr = setTimeout(() => sendAction('setBrightness', { brightness: v, instanceName: m.instanceName }), 60);
      });
      track.append(fill, thumb, range);
      row.append(track);
      sec.append(head, row);
      return sec;
    })
  );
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
let draggingBri = false;
let volTimer = null;
let briTimer = null;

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

  if (current.hasBrightness) {
    brightnessCard.classList.remove('hidden');
    if (!draggingBri) {
      brightnessRange.value = String(current.brightness);
      applySliderVisual(brightnessFill, brightnessHandle, brightnessVal, current.brightness, false);
    }
  } else {
    brightnessCard.classList.add('hidden');
  }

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
    const labelMap = { auto: '外观：自动跟随背景（点击切换）', light: '外观：白天浅色模式（点击切换）', dark: '外观：夜间深色模式（点击切换）' };
    tBtn.title = labelMap[mode] || labelMap.auto;
  }
  renderExtraMonitors(current.monitors);
  syncSubToggle();
}

function sendAction(name, value) {
  if (window.controlCenter) window.controlCenter.action(name, value);
}

function renderWifiList(list) {
  if (!current.wifiOn) {
    subList.innerHTML = '<div class="sub-empty">Wi-Fi 已关闭<br>开启后查看附近网络</div>';
    return;
  }
  if (!Array.isArray(list) || !list.length) {
    subList.innerHTML = '<div class="sub-empty">暂未扫描到可用网络</div>';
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
      const parts = [];
      if (net.connected) parts.push('已连接');
      else if (net.saved) parts.push('已保存');
      else parts.push(net.secure ? '加密网络' : '开放网络');
      if (net.band) parts.push(net.band);
      parts.push(`${net.signal}%`);
      sub.textContent = parts.join(' · ');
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
            await window.controlCenter.disconnectWifi();
            setTimeout(() => loadSubView('wifi'), 450);
          }
        });
        row.appendChild(disc);
      } else if (net.secure && !net.saved) {
        const lock = document.createElement('span');
        lock.className = 'net-badge';
        lock.textContent = '需密码';
        row.appendChild(lock);
      }

      row.addEventListener('click', async () => {
        if (net.connected) return;
        if (net.saved && window.controlCenter && window.controlCenter.connectWifi) {
          sub.textContent = '正在连接…';
          const res = await window.controlCenter.connectWifi(net.ssid);
          if (res && res.ok) setTimeout(() => loadSubView('wifi'), 900);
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
    subList.innerHTML = '<div class="sub-empty">蓝牙已关闭<br>开启后查看已配对设备</div>';
    return;
  }
  if (!Array.isArray(list) || !list.length) {
    subList.innerHTML = '<div class="sub-empty">暂无已配对蓝牙设备</div>';
    return;
  }
  subList.replaceChildren(
    ...list.map((dev) => {
      const row = document.createElement('button');
      row.type = 'button';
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
      main.append(name, sub);

      row.append(ico, main);
      if (typeof dev.battery === 'number') {
        const bat = document.createElement('span');
        bat.className = 'net-badge';
        bat.textContent = `${dev.battery}%`;
        row.appendChild(bat);
      }
      if (dev.connected && window.controlCenter && window.controlCenter.disconnectBluetooth) {
        const disc = document.createElement('button');
        disc.type = 'button';
        disc.className = 'net-action';
        disc.textContent = '断开';
        disc.addEventListener('click', async (e) => {
          e.stopPropagation();
          sub.textContent = '正在断开…';
          const res = await window.controlCenter.disconnectBluetooth(dev.name);
          if (res && res.ok) {
            showToast(`已请求断开「${dev.name}」`);
            setTimeout(() => activeSub === 'bt' && loadSubView('bt'), 700);
          } else {
            sub.textContent = '已连接';
            showToast('需系统权限或不支持直接断开，可在管理设置中操作', 3200);
          }
        });
        row.appendChild(disc);
      }
      row.addEventListener('click', () => sendAction('openBtSettings'));
      return row;
    })
  );
}

async function loadSubView(kind) {
  const seq = ++subSeq;
  btnSubRefresh.classList.add('spinning');
  if (kind === 'wifi') {
    if (!current.wifiOn) {
      btnSubRefresh.classList.remove('spinning');
      renderWifiList([]);
      return;
    }
    subList.innerHTML = '<div class="sub-empty">正在扫描附近 Wi-Fi…</div>';
    const list = window.controlCenter && window.controlCenter.listWifi
      ? await window.controlCenter.listWifi()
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
    subList.innerHTML = '<div class="sub-empty">正在读取已配对设备…</div>';
    const list = window.controlCenter && window.controlCenter.listBluetooth
      ? await window.controlCenter.listBluetooth()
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
  subTitle.textContent = kind === 'wifi' ? 'Wi-Fi' : '蓝牙';
  btnSubMore.textContent = kind === 'wifi' ? '更多网络设置 ›' : '管理蓝牙设备 ›';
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
  sendAction(activeSub === 'wifi' ? 'openWifiSettings' : 'openBtSettings');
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

volumeRange.addEventListener('pointerdown', () => { draggingVol = true; });
window.addEventListener('pointerup', () => { draggingVol = false; draggingBri = false; });
volumeRange.addEventListener('input', () => {
  const v = Number(volumeRange.value);
  current.volume = v;
  if (v > 0) current.muted = false;
  applySliderVisual(volumeFill, volumeHandle, volumeVal, v, current.muted);
  volIconOn.classList.toggle('hidden', v <= 0 && current.muted);
  volIconMute.classList.toggle('hidden', !(v <= 0 && current.muted));
  clearTimeout(volTimer);
  volTimer = setTimeout(() => sendAction('setVolume', v), 45);
});
volumeRange.addEventListener('change', () => {
  clearTimeout(volTimer);
  sendAction('setVolume', Number(volumeRange.value));
});

brightnessRange.addEventListener('pointerdown', () => { draggingBri = true; });
brightnessRange.addEventListener('input', () => {
  const b = Number(brightnessRange.value);
  current.brightness = b;
  applySliderVisual(brightnessFill, brightnessHandle, brightnessVal, b, false);
  clearTimeout(briTimer);
  briTimer = setTimeout(() => sendAction('setBrightness', b), 55);
});
brightnessRange.addEventListener('change', () => {
  clearTimeout(briTimer);
  sendAction('setBrightness', Number(brightnessRange.value));
});

document.getElementById('btnThemeMode')?.addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  const cur = order.includes(current.themeMode) ? current.themeMode : 'auto';
  const next = order[(order.indexOf(cur) + 1) % order.length];
  current.themeMode = next;
  const textMap = { auto: '已切换为：自动跟随背景', light: '已切换为：白天浅色模式', dark: '已切换为：夜间深色模式' };
  showToast(textMap[next]);
  render(current);
  sendAction('setThemeMode', next);
});
document.getElementById('btnSoundSettings').addEventListener('click', () => sendAction('openSoundSettings'));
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
