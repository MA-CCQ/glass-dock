const pillIsland = document.getElementById('pillIsland');
const clockTextEl = document.getElementById('clockText');
const dateTextEl = document.getElementById('dateText');
const imeBadgeEl = document.getElementById('imeBadge');
const cpuStatEl = document.getElementById('cpuStat');
const memStatEl = document.getElementById('memStat');
const batGroupEl = document.getElementById('batGroup');
const batFillEl = document.getElementById('batFill');
const batTextEl = document.getElementById('batText');
const btnQuick = document.getElementById('btnQuick');
const btnTaskbar = document.getElementById('btnTaskbar');
const btnDock = document.getElementById('btnDock');
const btnTray = document.getElementById('btnTray');
const eqBarsEl = document.getElementById('eqBars');
const mediaMarqueeEl = document.getElementById('mediaMarquee');
const mediaCoverEl = document.getElementById('mediaCover');
const mediaProgressBarEl = document.getElementById('mediaProgressBar');
const mediaProgressFillEl = document.getElementById('mediaProgressFill');
const mediaTrackEl = document.getElementById('mediaTrack');
const mediaTitleEl = document.getElementById('mediaTitle');
const mediaTitleDupEl = document.getElementById('mediaTitleDup');
const btnPlayEl = document.getElementById('btnPlay');
const playIconEl = document.getElementById('playIcon');
let lastMediaLabel = null;
let lastMediaCover = '';

const PLAY_SVG_INNER = '<path d="M5 4.2l8.5 4.8L5 13.8V4.2z"/>';
const PAUSE_SVG_INNER = '<rect x="4.6" y="4" width="3.2" height="10" rx="1"/><rect x="10.2" y="4" width="3.2" height="10" rx="1"/>';
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function updateClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  clockTextEl.textContent = `${hh}:${mm}`;
  dateTextEl.textContent = `${WEEKDAYS[now.getDay()]} ${now.getMonth() + 1}/${now.getDate()}`;
}
updateClock();
setInterval(updateClock, 5000);

// 同步居中灵动岛的水平位置与命中矩形（其余区域 100% 鼠标穿透，绝不干扰窗口菜单和 ─ □ ✕）
function syncLayoutAndRects() {
  const winW = window.innerWidth;
  const r = pillIsland.getBoundingClientRect();
  pillIsland.style.setProperty('--bar-width', `${winW}px`);
  pillIsland.style.setProperty('--bg-offset', `${-Math.round(r.left)}px`);
  if (window.topbar && window.topbar.reportRects) {
    window.topbar.reportRects([
      {
        x: Math.floor(r.left - 8),
        y: Math.floor(r.top - 6),
        width: Math.ceil(r.width + 16),
        height: Math.ceil(r.height + 12),
      },
    ]);
  }
}

const ro = new ResizeObserver(() => requestAnimationFrame(syncLayoutAndRects));
ro.observe(pillIsland);
window.addEventListener('resize', syncLayoutAndRects);
pillIsland.addEventListener('transitionend', syncLayoutAndRects);
pillIsland.addEventListener('mouseenter', () => {
  setTimeout(syncLayoutAndRects, 60);
  setTimeout(syncLayoutAndRects, 220);
});
pillIsland.addEventListener('mouseleave', () => setTimeout(syncLayoutAndRects, 280));
requestAnimationFrame(syncLayoutAndRects);

// 按钮交互
document.getElementById('btnClock').addEventListener('click', (e) => {
  window.topbar.action(e.shiftKey ? 'openNotifications' : 'toggleCalendar');
});
if (mediaMarqueeEl) {
  mediaMarqueeEl.addEventListener('click', () => window.topbar.action('openMediaDetails'));
}
const btnSearchEl = document.getElementById('btnSearch');
if (btnSearchEl) {
  btnSearchEl.addEventListener('click', () => window.topbar.action('toggleSearch'));
}
document.getElementById('btnPrev').addEventListener('click', () => window.topbar.action('mediaPrev'));
btnPlayEl.addEventListener('click', () => window.topbar.action('mediaPlayPause'));
document.getElementById('btnNext').addEventListener('click', () => window.topbar.action('mediaNext'));
document.getElementById('btnStart').addEventListener('click', () => window.topbar.action('openStartMenu'));
btnDock.addEventListener('click', () => window.topbar.action('toggleDock'));
btnTray.addEventListener('click', () => window.topbar.action('openTrayOverflow'));
btnQuick.addEventListener('click', () => window.topbar.action('toggleControlCenter'));
batGroupEl.addEventListener('click', () => window.topbar.action('toggleControlCenter'));
btnTaskbar.addEventListener('click', () => window.topbar.action('toggleNativeTaskbar'));

const btnVol = document.getElementById('btnVol');
btnVol.addEventListener('click', () => window.topbar.action('toggleControlCenter'));
btnVol.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  window.topbar.action('volumeMute');
});
let lastVolWheel = 0;
btnVol.addEventListener('wheel', (e) => {
  e.preventDefault();
  const now = Date.now();
  if (now - lastVolWheel < 55) return;
  lastVolWheel = now;
  window.topbar.action(e.deltaY < 0 ? 'volumeUp' : 'volumeDown');
}, { passive: false });

// 整个灵动岛也支持滚轮快速调音量（无需精确瞄准小喇叭）
pillIsland.addEventListener('wheel', (e) => {
  if (e.target.closest('#btnVol')) return;
  e.preventDefault();
  const now = Date.now();
  if (now - lastVolWheel < 70) return;
  lastVolWheel = now;
  window.topbar.action(e.deltaY < 0 ? 'volumeUp' : 'volumeDown');
}, { passive: false });

// 右键灵动岛打开统一设置菜单
pillIsland.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  window.topbar.context({ x: Math.round(e.clientX), y: Math.round(e.clientY) });
});

// 点击 CPU / 内存占用 → 展开系统与进程详情浮窗（Shift+点击内存直接开任务管理器）
if (cpuStatEl) {
  cpuStatEl.addEventListener('click', () => window.topbar.action('openSystemDetails'));
}
if (memStatEl) {
  memStatEl.addEventListener('click', (e) => window.topbar.action(e.shiftKey ? 'openTaskManager' : 'openSystemDetails'));
}

// 接收主进程实时状态
function applyStatus(data) {
  if (!data) return;
  if (data.ime) imeBadgeEl.textContent = data.ime;
  if (data.cpuMem && cpuStatEl) {
    cpuStatEl.textContent = `CPU ${data.cpuMem.cpu}%`;
    const mem = data.cpuMem.mem;
    if (memStatEl) {
      memStatEl.textContent = `内存 ${mem}%`;
      if (data.cpuMem.memUsed && data.cpuMem.memTotal) {
        const gb = (n) => (n / 1024 / 1024 / 1024).toFixed(1);
        memStatEl.title = `内存 ${gb(data.cpuMem.memUsed)} / ${gb(data.cpuMem.memTotal)} GB（点击打开任务管理器）`;
      }
      // 只在偏高时着色：75% 起提示，90% 起告警
      memStatEl.classList.toggle('warn', mem >= 75 && mem < 90);
      memStatEl.classList.toggle('crit', mem >= 90);
    }
  }
  if (data.battery) {
    if (data.battery.hasBattery) {
      batGroupEl.classList.remove('hidden');
      batFillEl.style.width = `${Math.max(8, data.battery.percent)}%`;
      batTextEl.textContent = `${data.battery.percent}%`;
      batGroupEl.classList.toggle('charging', Boolean(data.battery.charging));
      batGroupEl.classList.toggle('low', !data.battery.charging && data.battery.percent <= 20);
      batGroupEl.title = data.battery.charging ? `充电中 (${data.battery.percent}%)` : `电池电量 ${data.battery.percent}%`;
    } else {
      batGroupEl.classList.add('hidden');
    }
  }
  if (typeof data.online === 'boolean' || typeof data.netKind === 'string') {
    let kind = 'wifi';
    if (data.online === false) kind = 'none';
    else if (data.netKind === 'ethernet') kind = 'ethernet';
    else if (data.netKind === 'none') kind = 'none';
    btnQuick.dataset.net = kind;
    btnQuick.title = kind === 'none'
      ? '网络未连接（点击打开控制中心）'
      : kind === 'ethernet'
        ? '有线网络 · 蓝牙 / 控制中心'
        : 'Wi-Fi / 蓝牙 / 控制中心';
    btnQuick.setAttribute('aria-label', kind === 'none' ? '网络未连接' : kind === 'ethernet' ? '有线网络' : 'Wi-Fi');
  }
  const wxAlertEl = document.getElementById('wxAlert');
  const wxAlertCountEl = document.getElementById('wxAlertCount');
  if (wxAlertEl && data.wechatAlert) {
    const showWx = Boolean(data.wechatAlert.unread);
    const wasVisible = wxAlertEl.classList.contains('is-visible');
    const cnt = Math.max(0, Number(data.wechatAlert.count) || 0);
    const hasCount = showWx && cnt > 0;
    const nextText = hasCount ? (cnt > 99 ? '99+' : String(cnt)) : '';
    const countChanged = showWx && wxAlertCountEl && wxAlertCountEl.textContent !== nextText;
    wxAlertEl.classList.toggle('is-visible', showWx);
    wxAlertEl.classList.toggle('has-count', hasCount);
    wxAlertEl.setAttribute('aria-hidden', showWx ? 'false' : 'true');
    wxAlertEl.tabIndex = showWx ? 0 : -1;
    const alertAppName = String(data.wechatAlert.appName || '').trim() || '微信';
    const alertColor = typeof data.wechatAlert.color === 'string' && /^#[0-9a-f]{6}$/i.test(data.wechatAlert.color) ? data.wechatAlert.color : '#07c160';
    wxAlertEl.style.setProperty('--wx-alert-color', alertColor);
    wxAlertEl.title = `${alertAppName}有新消息（点击查看）`;
    wxAlertEl.setAttribute('aria-label', `${alertAppName}新消息`);
    if (wxAlertCountEl) wxAlertCountEl.textContent = nextText;
    if (wasVisible && (countChanged || data.wechatAlert.bounce)) {
      wxAlertEl.classList.remove('bump');
      void wxAlertEl.offsetWidth;
      wxAlertEl.classList.add('bump');
    }
    if (showWx !== wasVisible) {
      setTimeout(syncLayoutAndRects, 80);
      setTimeout(syncLayoutAndRects, 360);
    }
  }
  if (typeof data.nativeTaskbarHidden === 'boolean') {
    btnTaskbar.classList.toggle('is-hidden', data.nativeTaskbarHidden);
    btnTaskbar.title = data.nativeTaskbarHidden
      ? '原生任务栏已隐藏（点击恢复）'
      : '点击隐藏 Windows 原生任务栏';
  }
  if (typeof data.dockVisible === 'boolean') {
    btnDock.classList.toggle('is-open', data.dockVisible);
    btnDock.title = (data.dockVisible ? '隐藏底栏' : '显示底栏') + (data.dockShortcut ? ` (${data.dockShortcut})` : '');
  }
  if (typeof data.trayVisible === 'boolean' && btnTray) {
    btnTray.classList.toggle('is-open', data.trayVisible);
    btnTray.title = data.trayVisible ? '收起后台托盘' : '展开后台托盘（微信 / FlClash / 蓝牙等）';
  }
  if (data.media) {
    const playing = Boolean(data.media.playing);
    if (eqBarsEl) eqBarsEl.classList.toggle('paused', !playing);
    if (playIconEl) playIconEl.innerHTML = playing ? PAUSE_SVG_INNER : PLAY_SVG_INNER;
    if (btnPlayEl) btnPlayEl.title = playing ? '暂停' : '播放';
    if (mediaCoverEl) {
      const nextCover = data.media.cover || '';
      if (nextCover !== lastMediaCover) {
        lastMediaCover = nextCover;
        if (nextCover) {
          mediaCoverEl.src = nextCover;
          mediaCoverEl.classList.remove('hidden');
        } else {
          mediaCoverEl.classList.add('hidden');
          mediaCoverEl.removeAttribute('src');
        }
      }
    }
    if (mediaProgressBarEl && mediaProgressFillEl) {
      const dur = Number(data.media.durationSec) || 0;
      const pos = Number(data.media.positionSec) || 0;
      if (dur > 0) {
        mediaProgressBarEl.classList.add('show');
        mediaProgressFillEl.style.width = `${Math.min(100, Math.round((pos / dur) * 100))}%`;
      } else {
        mediaProgressBarEl.classList.remove('show');
      }
    }
    if (mediaTitleEl && mediaMarqueeEl) {
      const label = data.media.artist && data.media.title && !data.media.title.includes(data.media.artist)
        ? `${data.media.title} · ${data.media.artist}`
        : (data.media.title || '');
      if (label !== lastMediaLabel) {
        lastMediaLabel = label;
        mediaTitleEl.textContent = label;
        if (mediaTitleDupEl) mediaTitleDupEl.textContent = label;
        mediaMarqueeEl.title = label;
        mediaMarqueeEl.classList.toggle('empty', !label);
        mediaMarqueeEl.classList.remove('scrolling');
        if (label) {
          requestAnimationFrame(() => {
            const textW = mediaTitleEl.scrollWidth;
            if (textW > 130) {
              const dur = Math.max(5.5, (textW + 28) / 26);
              mediaMarqueeEl.style.setProperty('--marquee-dur', `${dur.toFixed(1)}s`);
              mediaMarqueeEl.classList.add('scrolling');
            }
            syncLayoutAndRects();
          });
        }
      }
    }
  }
  requestAnimationFrame(syncLayoutAndRects);
}

// 供离屏自检预览展开态
window.__expandIsland = (on) => pillIsland.classList.toggle('expanded', Boolean(on));

if (window.topbar) {
  const wxAlertBtn = document.getElementById('wxAlert');
  if (wxAlertBtn) {
    wxAlertBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      wxAlertBtn.classList.remove('is-visible');
      wxAlertBtn.setAttribute('aria-hidden', 'true');
      wxAlertBtn.tabIndex = -1;
      window.topbar.action('openWechat');
    });
  }
  window.topbar.onStatus(applyStatus);
  if (window.topbar.onAppearance) {
    window.topbar.onAppearance((a) => {
      if (window.applyGlassTokens) window.applyGlassTokens(a);
      requestAnimationFrame(syncLayoutAndRects);
    });
  }
  window.topbar.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.topbar.onBackdropImage((url) => {
    const img = pillIsland.querySelector('.pill-backdrop');
    if (url && img) {
      img.src = url;
      pillIsland.classList.add('has-backdrop');
    } else {
      pillIsland.classList.remove('has-backdrop');
      if (img) img.removeAttribute('src');
    }
    requestAnimationFrame(syncLayoutAndRects);
  });
  window.topbar.getStatus().then(applyStatus);
}
