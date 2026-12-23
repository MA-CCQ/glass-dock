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
const moduleElements = { clock: document.getElementById('btnClock'), ime: imeBadgeEl, notifications: document.getElementById('wxAlert'), battery: batGroupEl, media: mediaMarqueeEl, playback: document.querySelector('.media-group'), cpu: cpuStatEl, memory: memStatEl, tray: btnTray, volume: document.getElementById('btnVol'), network: btnQuick, search: document.getElementById('btnSearch'), start: document.getElementById('btnStart'), dock: btnDock, taskbar: btnTaskbar };
const moduleHost = pillIsland.querySelector('.pill-content');
const moduleWrappers = new Map();
let moduleConfig = [];
let moduleSignature = '';
let autoCollapse = false;
let collapseTimer = null;
let morphTimer = null;
let morphSeq = 0;
let isCollapsedTarget = false;
const reduceMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
function measureNaturalWidth() {
  const prevWidth = pillIsland.style.width;
  const prevTransition = pillIsland.style.transition;
  pillIsland.style.transition = 'none';
  pillIsland.style.width = 'auto';
  const w = Math.ceil(pillIsland.getBoundingClientRect().width);
  pillIsland.style.width = prevWidth;
  pillIsland.style.transition = prevTransition;
  return w;
}
function setPillCollapsed(collapse) {
  const next = Boolean(collapse);
  const currentlyCollapsed = pillIsland.classList.contains('is-collapsed') && !pillIsland.classList.contains('is-collapsing');
  if (next === isCollapsedTarget && (next === currentlyCollapsed) && !morphTimer) return;
  isCollapsedTarget = next;
  clearTimeout(morphTimer);
  morphTimer = null;
  const seq = ++morphSeq;

  if (reduceMotionQuery && reduceMotionQuery.matches) {
    pillIsland.classList.remove('is-collapsing', 'is-expanding');
    pillIsland.classList.toggle('is-collapsed', next);
    pillIsland.style.width = '';
    syncLayoutAndRects();
    return;
  }

  const fromW = Math.ceil(pillIsland.getBoundingClientRect().width);
  if (next) {
    // 先测量收缩后的目标宽度，再锁定当前宽度开始平滑收窄 + 次要模块淡出
    pillIsland.classList.remove('is-expanding');
    pillIsland.classList.add('is-collapsed');
    const toW = measureNaturalWidth();
    pillIsland.classList.remove('is-collapsed');
    pillIsland.style.width = `${fromW}px`;
    pillIsland.classList.add('is-collapsing');
    void pillIsland.offsetWidth;
    pillIsland.style.width = `${toW}px`;
    morphTimer = setTimeout(() => {
      if (seq !== morphSeq) return;
      morphTimer = null;
      pillIsland.classList.remove('is-collapsing');
      pillIsland.classList.add('is-collapsed');
      pillIsland.style.width = '';
      syncLayoutAndRects();
    }, 340);
  } else {
    // 先移除 display:none 并测量展开宽度，再由当前宽度顺滑拉宽 + 模块渐显
    pillIsland.classList.remove('is-collapsed', 'is-collapsing');
    const toW = measureNaturalWidth();
    pillIsland.classList.add('is-expanding');
    pillIsland.style.width = `${fromW}px`;
    void pillIsland.offsetWidth;
    requestAnimationFrame(() => {
      if (seq !== morphSeq) return;
      pillIsland.style.width = `${toW}px`;
      pillIsland.classList.remove('is-expanding');
    });
    morphTimer = setTimeout(() => {
      if (seq !== morphSeq) return;
      morphTimer = null;
      pillIsland.style.width = '';
      syncLayoutAndRects();
    }, 360);
  }
  syncLayoutAndRects();
}
let dragModuleId = '';
let pointerOver = false; // 主进程推送的真实悬停状态（点击穿透时 :hover 会卡住）
function keyboardFocusInside() {
  const el = document.activeElement;
  if (!el || el === document.body || !pillIsland.contains(el)) return false;
  try { return el.matches(':focus-visible'); } catch { return false; }
}
// 鼠标点击后残留的焦点会阻止收缩，离开后释放（保留键盘导航焦点）
function releaseStaleFocus() {
  const el = document.activeElement;
  if (el && el !== document.body && pillIsland.contains(el) && !keyboardFocusInside() && typeof el.blur === 'function') el.blur();
}
function scheduleCollapse() {
  clearTimeout(collapseTimer);
  if (autoCollapse) collapseTimer = setTimeout(() => {
    if (!pointerOver && !keyboardFocusInside()) {
      const core = [...moduleWrappers.values()].find((wrapper) => wrapper.classList.contains('module-core') && wrapper.getBoundingClientRect().width > 0);
      if (!core) return;
      setPillCollapsed(true);
    }
  }, 3000);
}
function applyTopbarModules(appearance) {
  autoCollapse = appearance.topbarAutoCollapse === true;
  if (!autoCollapse) setPillCollapsed(false);
  const modules = appearance.topbarModules;
  const signature = JSON.stringify(modules);
  if (Array.isArray(modules) && signature !== moduleSignature) {
    moduleSignature = signature;
    moduleConfig = modules.map((item) => ({ ...item }));
    moduleHost.querySelectorAll('.sep').forEach((element) => element.remove());
    const core = modules.find((item) => item.visible && ['clock', 'ime', 'battery'].includes(item.id)) || modules.find((item) => item.visible && item.id !== 'notifications');
    for (const item of modules) {
      const element = moduleElements[item.id];
      if (!element) continue;
      let wrapper = moduleWrappers.get(item.id);
      if (!wrapper) {
        wrapper = document.createElement('span');
        wrapper.className = 'topbar-module';
        wrapper.dataset.module = item.id;
        wrapper.append(element);
        wrapper.addEventListener('mousedown', (event) => { wrapper.draggable = event.altKey; });
        wrapper.addEventListener('dragstart', (event) => { dragModuleId = item.id; event.dataTransfer.setData('text/plain', item.id); event.dataTransfer.effectAllowed = 'move'; });
        wrapper.addEventListener('dragover', (event) => { if (dragModuleId) event.preventDefault(); });
        wrapper.addEventListener('drop', (event) => {
          event.preventDefault();
          if (!dragModuleId || dragModuleId === item.id) return;
          const next = moduleConfig.map((module) => ({ ...module }));
          const from = next.findIndex((module) => module.id === dragModuleId);
          const to = next.findIndex((module) => module.id === item.id);
          if (from < 0 || to < 0) return;
          next.splice(to, 0, next.splice(from, 1)[0]);
          dragModuleId = '';
          window.topbar.saveModules(next);
        });
        wrapper.addEventListener('dragend', () => { dragModuleId = ''; wrapper.draggable = false; scheduleCollapse(); });
        moduleWrappers.set(item.id, wrapper);
      }
      wrapper.classList.toggle('module-disabled', item.visible === false);
      wrapper.classList.toggle('module-core', item.id === core?.id || item.id === 'notifications');
      moduleHost.append(wrapper);
    }
    document.getElementById('islandDrawer')?.remove();
  }
  scheduleCollapse();
  requestAnimationFrame(syncLayoutAndRects);
}
pillIsland.addEventListener('mouseenter', () => { clearTimeout(collapseTimer); setPillCollapsed(false); });
pillIsland.addEventListener('mouseleave', scheduleCollapse);
pillIsland.addEventListener('focusin', () => { clearTimeout(collapseTimer); setPillCollapsed(false); });
pillIsland.addEventListener('focusout', scheduleCollapse);
let feedbackTimer = null;
function showFeedback(payload) {
  const element = document.getElementById('controlFeedback');
  element.textContent = String(payload?.text || '');
  element.hidden = !element.textContent;
  setPillCollapsed(false);
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => { element.hidden = true; scheduleCollapse(); }, 1500);
  syncLayoutAndRects();
}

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
  window.topbar.action(e.shiftKey ? (e.deltaY < 0 ? 'brightnessUp' : 'brightnessDown') : (e.deltaY < 0 ? 'volumeUp' : 'volumeDown'));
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
        memStatEl.title = `${gb(data.cpuMem.memUsed)} / ${gb(data.cpuMem.memTotal)} GB`;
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
      ? '网络未连接'
      : kind === 'ethernet'
        ? '有线网络'
        : 'Wi-Fi';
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
    wxAlertEl.title = `${alertAppName}新消息`;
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
      ? '恢复任务栏'
      : '隐藏任务栏';
  }
  if (typeof data.dockVisible === 'boolean') {
    btnDock.classList.toggle('is-open', data.dockVisible);
    btnDock.title = (data.dockVisible ? '隐藏底栏' : '显示底栏') + (data.dockShortcut ? ` (${data.dockShortcut})` : '');
  }
  if (typeof data.trayVisible === 'boolean' && btnTray) {
    btnTray.classList.toggle('is-open', data.trayVisible);
    btnTray.title = data.trayVisible ? '收起托盘' : '后台托盘';
  }
  if (data.media) {
    const playing = Boolean(data.media.playing);
    if(mediaMarqueeEl)mediaMarqueeEl.classList.toggle('media-paused',!playing);
    if(btnPlayEl)btnPlayEl.disabled=!data.media.canPlayPause;
    document.getElementById('btnPrev').disabled=!data.media.canPrev;
    document.getElementById('btnNext').disabled=!data.media.canNext;
    if (eqBarsEl) eqBarsEl.classList.toggle('paused', !playing);
    if (playIconEl) playIconEl.innerHTML = playing ? PAUSE_SVG_INNER : PLAY_SVG_INNER;
    if (btnPlayEl) btnPlayEl.title = playing ? '暂停' : '播放';
    if (mediaCoverEl && typeof data.media.cover === 'string') {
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
      const time=(sec)=>{const value=Math.max(0,Math.floor(Number(sec)||0));return `${Math.floor(value/60)}:${String(value%60).padStart(2,'0')}`;};
      mediaMarqueeEl.title = label || '暂无媒体';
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
  if (window.topbar.onHover) {
    window.topbar.onHover((over) => {
      pointerOver = over;
      pillIsland.classList.toggle('is-hot', over);
      if (over) {
        clearTimeout(collapseTimer);
        setPillCollapsed(false);
      } else {
        releaseStaleFocus();
        scheduleCollapse();
      }
    });
  }
  if (window.topbar.onAppearance) {
    window.topbar.onAppearance((a) => {
      if (window.applyGlassTokens) window.applyGlassTokens(a);
      applyTopbarModules(a);
      requestAnimationFrame(syncLayoutAndRects);
    });
  }
  window.topbar.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  if (window.topbar.onFeedback) window.topbar.onFeedback(showFeedback);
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
