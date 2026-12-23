const shellEl = document.getElementById('shell');
const dockTrackEl = document.getElementById('dockTrack');
const dockContentEl = document.getElementById('dockContent');
const scrollLeftBtn = document.getElementById('scrollLeftBtn');
const scrollRightBtn = document.getElementById('scrollRightBtn');
const scrollBarEl = document.getElementById('scrollBar');
const scrollThumbEl = document.getElementById('scrollThumb');
const pinsEl = document.getElementById('pins');
const runningEl = document.getElementById('running');
const runningGroupEl = document.getElementById('runningGroup');
const runningDividerEl = document.getElementById('runningDivider');
const runningCountEl = document.getElementById('runningCount');
const deskEl = document.getElementById('desk');
const deskCountEl = document.getElementById('deskCount');
const loupeEl = document.getElementById('loupe');
const loupeMapEl = document.getElementById('loupeMap');
const backdropImgEl = document.getElementById('backdropImg');
const dragHintEl = document.getElementById('dragHint');
const dockLiveEl = document.getElementById('dockLive');

let seen = null; // 已见过的桌面项，用来标记“新出现”的
let deskTotal = 0;
let lastRunningSig = '';
let lastWindowsPayload = { pinsRunning: {}, unpinned: [] };
let lastDragEndAt = 0;
let kbModality = false;
let magnifierEnabled = true;
let activePinDrag = null;

const FALLBACK = { app: '🧩', file: '📄', recyclebin: '🗑️' };
const KIND_LABEL = { folder: '文件夹', app: '应用', file: '文件', recyclebin: '回收站' };
const LOUPE_W = 84;
const LOUPE_H = 68;
const TILE_REF_HALF = 36; // 磁吸换算基准（固定值：tile 放大/按压时尺寸会变，用实时尺寸会让液滴左右跳）

// 共享渐变定义在 panel.html 中，避免重复 id
const FOLDER_SVG = `<svg viewBox="0 0 36 36" aria-hidden="true">
  <path d="M3.5 9.5A2.8 2.8 0 0 1 6.3 6.7h7l2.9 2.9h13.5a2.8 2.8 0 0 1 2.8 2.8v14.8a2.8 2.8 0 0 1-2.8 2.8H6.3a2.8 2.8 0 0 1-2.8-2.8z" fill="url(#glass-folder-back)"/>
  <path d="M3.5 14.2a2.2 2.2 0 0 1 2.2-2.2h24.6a2.2 2.2 0 0 1 2.2 2.2v13a2.8 2.8 0 0 1-2.8 2.8H6.3a2.8 2.8 0 0 1-2.8-2.8z" fill="url(#glass-folder-front)"/>
  <path d="M5.7 12.8h24.6" stroke="#ffffff" stroke-opacity="0.78" stroke-width="1" stroke-linecap="round"/>
</svg>`;

const RECYCLE_BIN_SVG = `<svg viewBox="0 0 36 36" aria-hidden="true">
  <path d="M13.6 6.2a2 2 0 0 1 2-2h4.8a2 2 0 0 1 2 2v1.6h-8.8z" fill="none" stroke="url(#glass-bin-lid)" stroke-width="2" stroke-linejoin="round"/>
  <rect x="6.2" y="7.4" width="23.6" height="3.2" rx="1.6" fill="url(#glass-bin-lid)"/>
  <path d="M8.5 11.4h19l-1.7 18.1a3.2 3.2 0 0 1-3.2 2.9h-9.2a3.2 3.2 0 0 1-3.2-2.9z" fill="url(#glass-bin-body)"/>
  <path d="M9.6 12.4h16.8" stroke="#ffffff" stroke-opacity="0.82" stroke-width="1" stroke-linecap="round"/>
  <path d="M18 15.8l2.5 4.2h-1.6l-1.4-2.4-1.4 2.4h-1.6zM13.5 23.6l1.7-2.9 1.4.8-1 1.7h2.8v1.5h-4.1a1 1 0 0 1-.8-1.1zm9 0a1 1 0 0 1-.8 1.1h-2.1v-1.5h1.3l-1-1.7 1.4-.8z" fill="#10b981"/>
</svg>`;

// ---------- 生成圆角矩形凸透镜折射位移图（SVG feDisplacementMap） ----------
function buildLoupeDisplacementMap() {
  if (!loupeMapEl) return;
  const w = LOUPE_W * 2;
  const h = LOUPE_H * 2;
  const radius = 48; // 对应 CSS border-radius: 24px（2x 精度）
  const bevel = 18;  // 边缘弯曲折射带宽度（9px 视觉宽度，避免压到文字笔画）

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const halfW = w / 2;
  const halfH = h / 2;
  const bx = halfW - radius;
  const by = halfH - radius;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - halfW;
      const py = y + 0.5 - halfH;

      // 圆角矩形精确有向距离场（SDF）与法线
      const qx = Math.abs(px) - bx;
      const qy = Math.abs(py) - by;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const outLen = Math.hypot(ox, oy);
      const d = outLen + Math.min(Math.max(qx, qy), 0) - radius;

      let dx = 0;
      let dy = 0;
      if (d <= 0) {
        // 1) 内部柔和凸镜放大（向中心回采样，保持文字与图标锐利）
        const nxCenter = px / halfW;
        const nyCenter = py / halfH;
        dx = -nxCenter * 0.16;
        dy = -nyCenter * 0.16;

        // 2) 边缘玻璃弯月面强折射（越靠近玻璃边缘弯曲越明显）
        if (d > -bevel) {
          const t = Math.max(0, Math.min(1, (bevel + d) / bevel));
          const bend = t * t * 0.84;
          let gx = 0;
          let gy = 0;
          if (outLen > 0.0001) {
            gx = (Math.sign(px) * ox) / outLen;
            gy = (Math.sign(py) * oy) / outLen;
          } else if (qx > qy) {
            gx = Math.sign(px);
          } else {
            gy = Math.sign(py);
          }
          dx -= gx * bend;
          dy -= gy * bend;
        }
      }

      const idx = (y * w + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(128 + dx * 127)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 127)));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  loupeMapEl.setAttribute('href', url);
  loupeMapEl.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url);
}

// ---------- iOS App Store 风格液态玻璃放大镜控制器 ----------
const rmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const skipMotion = () => rmQuery.matches || document.documentElement.dataset.motion === 'off';

const loupe = {
  active: false,
  tile: null,
  pressed: false,
  cx: 0,
  cy: 0,
  tx: 0,
  ty: 0,
  vx: 0,
  vy: 0,
  raf: 0,
  magX: 0,
  magY: 0,

  tileCenter(el) {
    const sr = shellEl.getBoundingClientRect();
    const tr = el.getBoundingClientRect();
    return {
      x: tr.left - sr.left + tr.width / 2,
      y: tr.top - sr.top + tr.height / 2,
    };
  },

  applyTransform(x, y, sx = 1, sy = 1) {
    const left = x - LOUPE_W / 2;
    const top = y - LOUPE_H / 2;
    loupeEl.style.transform = `translate3d(${left.toFixed(2)}px, ${top.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  },

  attach(el, snap = false) {
    if (!el || !loupeEl || !magnifierEnabled) return;
    if (this.tile && this.tile !== el) {
      this.tile.classList.remove('magnified', 'pressed');
    }
    this.tile = el;
    el.classList.add('magnified');

    // 液滴固定停在图标中心（不再磁吸跟随光标，避免黏着光标轻微晃动）
    this.magX = 0;
    this.magY = 0;
    const c = this.tileCenter(el);
    this.tx = c.x;
    this.ty = c.y;

    const firstShow = !this.active;
    this.active = true;
    loupeEl.classList.add('active');

    if (firstShow || snap || skipMotion()) {
      this.cx = this.tx;
      this.cy = this.ty;
      this.vx = 0;
      this.vy = 0;
      this.applyTransform(this.cx, this.cy, 1, 1);
      return;
    }
    this.ensureLoop();
  },

  updatePointer(tr, clientX, clientY) {
    // 只保留「表面高光随光标倾斜」：液滴本体固定在图标中心，不磁吸跟随光标，
    // 因此不会再出现黏着光标轻微晃动 / 左右摇摆的情况。
    const relX = (clientX - (tr.left + tr.width / 2)) / TILE_REF_HALF;
    const relY = (clientY - (tr.top + tr.height / 2)) / TILE_REF_HALF;
    const lx = 50 + Math.max(-32, Math.min(32, relX * 28));
    const ly = 26 + Math.max(-18, Math.min(24, relY * 18));
    loupeEl.style.setProperty('--lx', `${lx.toFixed(1)}%`);
    loupeEl.style.setProperty('--ly', `${ly.toFixed(1)}%`);
  },

  setPressed(down) {
    this.pressed = down;
    if (this.tile) this.tile.classList.toggle('pressed', down);
    if (this.active && !skipMotion()) this.ensureLoop();
  },

  setKeyboardFocus(on) {
    if (loupeEl) loupeEl.classList.toggle('kb-focus', Boolean(on));
  },

  detach() {
    if (this.tile) {
      this.tile.classList.remove('magnified', 'pressed');
      this.tile = null;
    }
    this.active = false;
    this.pressed = false;
    this.magX = 0;
    this.magY = 0;
    loupeEl.classList.remove('active', 'kb-focus');
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  },

  syncPosition() {
    if (!this.active || !this.tile || !this.tile.isConnected) return;
    const sr = shellEl.getBoundingClientRect();
    const tr = this.tile.getBoundingClientRect();
    // 图标滑出可视轨道边缘时自动收起放大镜，避免液滴悬空挡在翻页箭头上
    if (tr.left < sr.left + 12 || tr.right > sr.right - 12) {
      this.detach();
      return;
    }
    const c = this.tileCenter(this.tile);
    this.tx = c.x;
    this.ty = c.y;
    if (skipMotion()) {
      this.cx = this.tx;
      this.cy = this.ty;
      this.applyTransform(this.cx, this.cy, 1, 1);
    } else {
      this.ensureLoop();
    }
  },

  // 底栏内容变化（新增运行中窗口 → 整条轨道重新居中、图标横向位移）时，
  // 放大镜直接瞬移到新位置，不走弹簧动画，避免液滴左右摇晃一下
  snapPosition() {
    if (!this.active || !this.tile || !this.tile.isConnected) return;
    const c = this.tileCenter(this.tile);
    this.cx = c.x;
    this.cy = c.y;
    this.tx = this.cx;
    this.ty = this.cy;
    this.vx = 0;
    this.vy = 0;
    const s = this.pressed ? 1.05 : 1;
    this.applyTransform(this.cx, this.cy, s, s);
  },

  ensureLoop() {
    if (this.raf) return;
    this.lastTs = 0;
    const step = (ts) => {
      this.raf = 0;
      if (!this.active) return;

      // 基于真实帧间隔 dt 推进（基准 60Hz），统一 60 / 120 / 144Hz 手感并限制切后台恢复后的步长
      const dt = this.lastTs ? Math.min(0.05, Math.max(0.004, (ts - this.lastTs) / 1000)) : (1 / 60);
      this.lastTs = ts;
      const scale = dt * 60;
      const stiffness = 0.34;
      const damping = Math.pow(0.42, scale);
      this.vx = (this.vx + (this.tx - this.cx) * stiffness * scale) * damping;
      this.vy = (this.vy + (this.ty - this.cy) * stiffness * scale) * damping;
      this.cx += this.vx * scale;
      this.cy += this.vy * scale;

      const pressBoost = this.pressed ? 1.05 : 1.0;

      this.applyTransform(this.cx, this.cy, pressBoost, pressBoost);

      const settled =
        Math.abs(this.tx - this.cx) < 0.15 &&
        Math.abs(this.ty - this.cy) < 0.15 &&
        Math.abs(this.vx) < 0.12 &&
        Math.abs(this.vy) < 0.12;

      if (!settled) {
        this.raf = requestAnimationFrame(step);
      } else {
        this.cx = this.tx;
        this.cy = this.ty;
        this.vx = 0;
        this.vy = 0;
        this.lastTs = 0;
        this.applyTransform(this.cx, this.cy, pressBoost, pressBoost);
      }
    };
    this.raf = requestAnimationFrame(step);
  },
};

function tilePickerRequest(btn, trigger) {
  const r = btn.getBoundingClientRect();
  return {
    groupKey: btn._pickerKey || '',
    anchorX: Math.round(r.left + r.width / 2),
    tileRect: {
      left: Math.round(r.left),
      top: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    },
    trigger,
  };
}

function tile(item, onContext, isFresh = false, opts = null) {
  const btn = document.createElement('button');
  btn.className = isFresh ? 'tile fresh' : 'tile';
  if (item.missing) btn.classList.add('is-missing');
  if (item.kind === 'folder' || item.kind === 'file') btn.classList.add('show-label');
  if (opts && opts.winRunning) btn.classList.add('win-running');
  if (opts && opts.winActive) btn.classList.add('win-active');
  if (opts && opts.winMinimized) btn.classList.add('win-minimized');
  btn.title = (opts && opts.tooltip) || item.name;
  btn.setAttribute('aria-label', `${item.name}（${KIND_LABEL[item.kind] || '项目'}${isFresh ? '，新建' : ''}）`);
  const icon = document.createElement('div');
  icon.className = 'icon';
  if (item.kind === 'folder' && !item.icon) {
    icon.innerHTML = FOLDER_SVG;
  } else if (!item.icon && (item.kind === 'recyclebin' || /^shell:recyclebinfolder$/i.test(item.path || ''))) {
    icon.innerHTML = RECYCLE_BIN_SVG;
  } else if (item.icon) {
    const img = document.createElement('img');
    img.src = item.icon;
    img.alt = '';
    img.draggable = false;
    icon.appendChild(img);
  } else {
    const fb = document.createElement('span');
    fb.className = 'fallback';
    fb.setAttribute('aria-hidden', 'true');
    fb.textContent = FALLBACK[item.kind] || '📄';
    icon.appendChild(fb);
  }
  if (isFresh) {
    const dot = document.createElement('span');
    dot.className = 'fresh-dot';
    dot.setAttribute('aria-hidden', 'true');
    icon.appendChild(dot);
  }
  if (opts && opts.showRunDot) {
    const badge = document.createElement('span');
    badge.className = opts.winCount > 1 ? 'win-badge show' : 'win-badge';
    badge.textContent = opts.winCount > 1 ? String(opts.winCount) : '';
    badge.setAttribute('aria-hidden', 'true');
    icon.appendChild(badge);
    btn._badgeEl = badge;
  }
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = item.name;
  btn.append(icon, name);

  if (opts && opts.showRunDot) {
    const rdot = document.createElement('span');
    rdot.className = 'run-dot';
    rdot.setAttribute('aria-hidden', 'true');
    btn.appendChild(rdot);
  }

  btn.addEventListener('pointerenter', (e) => {
    kbModality = false;
    const active = document.activeElement;
    if (active && active !== btn && active.classList && active.classList.contains('tile')) {
      active.blur();
    }
    loupe.setKeyboardFocus(false);
    loupe.attach(btn);
    if (btn._winIds && btn._winIds.length > 1 && btn._pickerKey && window.dock.hoverWindowPicker) {
      window.dock.hoverWindowPicker(tilePickerRequest(btn, 'hover'));
    } else if (window.dock.leaveWindowPicker) {
      window.dock.leaveWindowPicker('');
    }
  });
  btn.addEventListener('pointerdown', (e) => {
    kbModality = false;
    loupe.setKeyboardFocus(false);
    if (e.button === 0) loupe.setPressed(true);
  });
  btn.addEventListener('pointerup', () => loupe.setPressed(false));
  btn.addEventListener('pointercancel', () => loupe.setPressed(false));
  // 指针离开图标时立刻解除按压态：否则点击后（窗口隐藏导致 pointerup 丢失）
  // 按压状态会一直挂着，放大镜的磁吸跟随随之失效
  btn.addEventListener('pointerleave', () => {
    loupe.setPressed(false);
    if (btn._winIds && btn._winIds.length > 1 && btn._pickerKey && window.dock.leaveWindowPicker) {
      window.dock.leaveWindowPicker(btn._pickerKey);
    }
  });
  btn.addEventListener('focus', () => {
    loupe.magX = 0;
    loupe.magY = 0;
    loupe.attach(btn);
    const isKb = kbModality || (typeof btn.matches === 'function' && btn.matches(':focus-visible'));
    loupe.setKeyboardFocus(isKb);
  });
  btn.addEventListener('blur', () => {
    if (loupe.tile === btn) loupe.setKeyboardFocus(false);
  });

  btn.addEventListener('click', (e) => {
    if (Date.now() - lastDragEndAt < 120) return;
    // 鼠标点击不保留按钮残留焦点，避免后续按回车时触发旧图标的 :focus-visible 边框叠加
    if (e && e.detail > 0 && document.activeElement === btn) {
      btn.blur();
      loupe.setKeyboardFocus(false);
    }
    if (btn._winIds && btn._winIds.length > 1 && btn._pickerKey && window.dock.showWindowPicker) {
      const trigger = !e || e.detail === 0 ? 'keyboard' : 'click';
      window.dock.showWindowPicker(tilePickerRequest(btn, trigger));
    } else if (btn._winIds && btn._winIds.length > 1 && window.dock.focusWindowGroup) {
      window.dock.focusWindowGroup(btn._winIds);
    } else if (btn._winId) {
      window.dock.focusWindow(btn._winId);
    } else if (opts && typeof opts.onClick === 'function') {
      opts.onClick();
    } else {
      window.dock.open(item.path);
    }
  });
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (window.dock.hideWindowPicker) window.dock.hideWindowPicker({ immediate: true });
    onContext();
  });
  btn._onContext = onContext;
  btn._baseTitle = item.name;
  btn._itemPath = item.path || '';
  btn._itemKind = item.kind;
  btn._pinId = item.id || '';
  if (opts && opts.dragRole) {
    btn._dragRole = opts.dragRole;
    btn._pinIndex = typeof opts.pinIndex === 'number' ? opts.pinIndex : -1;
  }
  return btn;
}

const dockCollapsedGroups = new Set();
let dockNoticeTimer;
function showDockNotice(message) {
  showDragHint(message); announceDock(message); clearTimeout(dockNoticeTimer);
  dockNoticeTimer = setTimeout(() => showDragHint(''), 4500);
}
if (window.dock.onNotice) window.dock.onNotice(showDockNotice);
if (window.dock.onLaunch) window.dock.onLaunch(({ path, pending }) => {
  document.querySelectorAll('.tile').forEach((el) => { if (el._itemPath === path) { el.classList.toggle('is-launching', pending); el.setAttribute('aria-busy', String(pending)); } });
  if (pending) showDockNotice('正在启动…');
});
if (window.dock.onEdit) window.dock.onEdit((data) => {
  const editor = document.getElementById('dockEditor'); const input = document.getElementById('dockEditorInput');
  if (editor.open) editor.close();
  document.getElementById('dockEditorLabel').textContent = data.title; input.value = data.value || '';
  editor.onclose = () => { if (editor.returnValue === 'save') window.dock.saveEdit({ id: data.id, field: data.field, value: input.value }); };
  editor.returnValue = ''; editor.showModal(); input.select();
});

// 同步常用图标原位运行指示点 + 数量角标
function applyPinRunningStates(pinsRunning = {}) {
  const pinTiles = pinsEl.querySelectorAll('.tile');
  pinTiles.forEach((el, idx) => {
    const r = pinsRunning[idx];
    el._winId = r ? r.id : '';
    el._winIds = r && Array.isArray(r.ids) ? r.ids : [];
    el._windows = r && Array.isArray(r.windows) ? r.windows : [];
    el._pickerKey = `pin:${idx}`;
    el.classList.toggle('win-running', Boolean(r));
    if (r) { el.classList.remove('is-launching'); el.setAttribute('aria-busy', 'false'); }
    el.classList.toggle('win-active', Boolean(r && r.active));
    el.classList.toggle('win-minimized', Boolean(r && r.minimized));
    el.title = r && r.title ? r.title : (el._baseTitle || '');
    if (el._badgeEl) {
      const cnt = r && r.count > 1 ? r.count : 0;
      el._badgeEl.textContent = cnt ? String(cnt) : '';
      el._badgeEl.classList.toggle('show', cnt > 1);
    }
  });
}

function renderRunning(payload) {
  const normalized = Array.isArray(payload)
    ? { pinsRunning: {}, unpinned: payload }
    : (payload || { pinsRunning: {}, unpinned: [] });
  lastWindowsPayload = normalized;
  applyPinRunningStates(normalized.pinsRunning || {});

  const wins = normalized.unpinned || [];
  if (!runningEl || !runningGroupEl || !runningDividerEl) return;
  const show = wins.length > 0;
  runningGroupEl.classList.toggle('hidden', !show);
  runningDividerEl.classList.toggle('hidden', !show);
  if (runningCountEl) runningCountEl.textContent = show ? `${wins.length}` : '';
  if (!show) {
    lastRunningSig = '';
    runningEl.replaceChildren();
    requestAnimationFrame(updateScrollChrome);
    return;
  }

  const structSig = wins.map((w) => `${w.id}|${w.name}|${w.icon ? 1 : 0}`).join(';;');
  if (structSig === lastRunningSig && runningEl.children.length === wins.length) {
    wins.forEach((w, idx) => {
      const el = runningEl.children[idx];
      if (!el) return;
      // 从临时图标换成高清图标时，保留原按钮、焦点和放大镜状态。
      const img = w.icon && el.querySelector('.icon img');
      if (img && img.getAttribute('src') !== w.icon) img.src = w.icon;
      el._winId = w.id;
      el._winIds = w.ids || [w.id];
      el._windows = w.windows || [];
      el._pickerKey = `unpinned:${w.groupKey || w.id}`;
      el.classList.toggle('win-running', true);
      el.classList.toggle('win-active', Boolean(w.active));
      el.classList.toggle('win-minimized', Boolean(w.minimized));
      el.title = w.title || w.name;
      if (el._badgeEl) {
        const cnt = w.count > 1 ? w.count : 0;
        el._badgeEl.textContent = cnt ? String(cnt) : '';
        el._badgeEl.classList.toggle('show', cnt > 1);
      }
    });
    return;
  }

  lastRunningSig = structSig;
  runningEl.replaceChildren(
    ...wins.map((w) => {
      const btn = tile(
        { name: w.name, path: w.exePath || '', kind: 'app', icon: w.icon || '' },
        (pos) => window.dock.context({ type: 'win', id: w.id, windows: btn._windows || w.windows, exePath: w.exePath, name: w.name, ...pos }),
        false,
        {
          showRunDot: true,
          winRunning: true,
          winCount: w.count || 1,
          winActive: Boolean(w.active),
          winMinimized: Boolean(w.minimized),
          tooltip: w.title || w.name,
        }
      );
      btn._winId = w.id;
      btn._winIds = w.ids || [w.id];
      btn._windows = w.windows || [];
      btn._pickerKey = `unpinned:${w.groupKey || w.id}`;
      return btn;
    })
  );
  requestAnimationFrame(updateScrollChrome);
  requestAnimationFrame(() => loupe.snapPosition());
}

// 更新统一轨道的左右翻页箭头、渐隐标记与底部进度胶囊
function updateScrollChrome() {
  if (!dockTrackEl) return;
  const sw = dockTrackEl.scrollWidth;
  const cw = dockTrackEl.clientWidth;
  const maxScroll = Math.max(0, sw - cw);
  const overflow = maxScroll > 2;
  const sl = dockTrackEl.scrollLeft;
  const canLeft = overflow && sl > 2;
  const canRight = overflow && sl < maxScroll - 2;

  dockTrackEl.classList.toggle('fade-l', canLeft);
  dockTrackEl.classList.toggle('fade-r', canRight);
  if (scrollLeftBtn) scrollLeftBtn.classList.toggle('visible', canLeft);
  if (scrollRightBtn) scrollRightBtn.classList.toggle('visible', canRight);

  if (scrollBarEl && scrollThumbEl) {
    scrollBarEl.classList.toggle('visible', overflow);
    if (overflow) {
      const barW = 56;
      const thumbW = Math.max(14, Math.min(barW - 8, Math.round((cw / sw) * barW)));
      const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, sl / maxScroll)) : 0;
      const offset = Math.round(ratio * (barW - thumbW));
      scrollThumbEl.style.width = `${thumbW}px`;
      scrollThumbEl.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
  }
  if (deskCountEl) deskCountEl.textContent = '';
  loupe.syncPosition();
}

function render(state) {
  loupe.detach();
  pinsEl.replaceChildren(
    ...state.pins.map((p, i) =>
      tile(p, (pos) => window.dock.context({ type: 'pin', id: p.id || '', path: p.path, index: i, ...pos }), false, { showRunDot: true, dragRole: 'pin', pinIndex: i })
    )
  );
  if (!state.pins.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = '右键桌面项可固定';
    pinsEl.appendChild(e);
  }
  applyPinRunningStates((lastWindowsPayload && lastWindowsPayload.pinsRunning) || {});
  const groups = new Map();
  const pinMembers = Array.from(pinsEl.querySelectorAll('.tile'));
  state.pins.forEach((p, i) => { if (p.group) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(pinMembers[i]); } });
  for (const name of dockCollapsedGroups) if (!groups.has(name)) dockCollapsedGroups.delete(name);
  for (const [name, members] of groups) {
    const toggle = document.createElement('button'); toggle.className = 'pin-group-toggle'; toggle.textContent = `${name} · ${members.length}`;
    const apply = () => { const expanded = !dockCollapsedGroups.has(name); toggle.setAttribute('aria-expanded', String(expanded)); members.forEach((el) => { el.hidden = !expanded; }); requestAnimationFrame(updateScrollChrome); };
    toggle.addEventListener('click', () => { if (dockCollapsedGroups.has(name)) dockCollapsedGroups.delete(name); else dockCollapsedGroups.add(name); apply(); });
    pinsEl.insertBefore(toggle, members[0]); apply();
  }

  const fresh = new Set();
  if (seen) state.desk.forEach((d) => !seen.has(d.path) && fresh.add(d.path));
  seen = new Set(state.desk.map((d) => d.path));
  deskTotal = state.desk.length;

  deskEl.replaceChildren(
    ...state.desk.map((d) => tile(d, (pos) => window.dock.context({ type: 'desk', path: d.path, ...pos }), fresh.has(d.path), { dragRole: 'desk' }))
  );
  if (!state.desk.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = '桌面很干净';
    deskEl.appendChild(e);
  }
  const recentEl = document.getElementById('recent');
  if (recentEl) {
    const recent = state.recent || [];
    document.getElementById('recentGroup').classList.toggle('hidden', !recent.length);
    recentEl.replaceChildren(...recent.map((p) => tile(p, () => window.dock.context({ type: 'recent', path: p.path }))));
  }
  if (fresh.size && dockTrackEl) {
    dockTrackEl.scrollLeft = dockTrackEl.scrollWidth;
  }
  requestAnimationFrame(updateScrollChrome);
}

// 离开面板区域时收起放大镜液滴
function clearTileFocus() {
  kbModality = false;
  loupe.setKeyboardFocus(false);
  const active = document.activeElement;
  if (active && active.classList && active.classList.contains('tile')) {
    active.blur();
  }
}
shellEl.addEventListener('pointerleave', () => loupe.detach());
window.addEventListener('pointerup', () => loupe.setPressed(false));
window.addEventListener('blur', () => { loupe.setPressed(false); clearTileFocus(); loupe.detach(); });

// 整个底栏任意位置：鼠标竖向滚轮 / 触控板双指横向或竖向滑动 → 统一丝滑横向滚动
let wheelTarget = 0;
let wheelRaf = 0;
let wheelLastTs = 0;
function stopWheelAnim() {
  if (wheelRaf) {
    cancelAnimationFrame(wheelRaf);
    wheelRaf = 0;
  }
  wheelLastTs = 0;
}
function animateWheelScroll(ts) {
  wheelRaf = 0;
  if (!dockTrackEl) return;
  const maxScroll = Math.max(0, dockTrackEl.scrollWidth - dockTrackEl.clientWidth);
  wheelTarget = Math.max(0, Math.min(maxScroll, wheelTarget));
  const diff = wheelTarget - dockTrackEl.scrollLeft;
  if (Math.abs(diff) < 0.6 || skipMotion()) {
    dockTrackEl.scrollLeft = wheelTarget;
    wheelLastTs = 0;
    updateScrollChrome();
    return;
  }
  const dt = wheelLastTs && ts ? Math.min(0.05, Math.max(0.004, (ts - wheelLastTs) / 1000)) : (1 / 60);
  wheelLastTs = ts || 0;
  const factor = 1 - Math.pow(1 - 0.28, dt * 60);
  const previous = dockTrackEl.scrollLeft;
  dockTrackEl.scrollLeft += diff * factor;
  // Fractional scroll steps can round back to the same pixel on high refresh displays.
  if (previous === dockTrackEl.scrollLeft) {
    dockTrackEl.scrollLeft = wheelTarget;
    wheelLastTs = 0;
    updateScrollChrome();
    return;
  }
  updateScrollChrome();
  wheelRaf = requestAnimationFrame(animateWheelScroll);
}

shellEl.addEventListener('wheel', (e) => {
  const hit = e.target.closest && e.target.closest('.tile');
  if (hit && hit._winIds && hit._winIds.length > 1 && Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.shiftKey && window.dock.cycleWindow) {
    e.preventDefault();
    if (!hit._lastWheel || performance.now() - hit._lastWheel > 220) { hit._lastWheel = performance.now(); window.dock.cycleWindow(hit._winIds, Math.sign(e.deltaY)); }
    return;
  }
  if (!dockTrackEl) return;
  const maxScroll = dockTrackEl.scrollWidth - dockTrackEl.clientWidth;
  if (maxScroll <= 2) return;
  if (window.dock.hideWindowPicker) window.dock.hideWindowPicker();
  const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1;
  const dx = e.deltaX * unit;
  const dy = e.deltaY * unit;
  const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
  if (!delta) return;
  e.preventDefault();

  // 触控板精细小增量直接 1:1 跟随；鼠标离散滚轮刻度走顺滑缓动
  const isDiscreteWheel = Math.abs(dx) < 1 && Math.abs(dy) >= 40 && !skipMotion();
  if (isDiscreteWheel) {
    if (!wheelRaf) wheelTarget = dockTrackEl.scrollLeft;
    wheelTarget = Math.max(0, Math.min(maxScroll, wheelTarget + delta * 1.05));
    if (!wheelRaf) wheelRaf = requestAnimationFrame(animateWheelScroll);
  } else {
    stopWheelAnim();
    dockTrackEl.scrollLeft = Math.max(0, Math.min(maxScroll, dockTrackEl.scrollLeft + delta));
    updateScrollChrome();
  }
}, { passive: false });

// 左键按住横向拖拽底栏（超过 6px 触发，不误触点击打开应用）
if (dockTrackEl) {
  let dragPointerId = null;
  let dragStartX = 0;
  let dragStartScroll = 0;
  let dragging = false;

  dockTrackEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (activePinDrag) return;
    const hitTile = e.target && typeof e.target.closest === 'function' ? e.target.closest('.tile') : null;
    if (hitTile && (hitTile._dragRole === 'pin' || hitTile._dragRole === 'desk')) return;
    if (dockTrackEl.scrollWidth <= dockTrackEl.clientWidth + 2) return;
    stopWheelAnim();
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    dragStartScroll = dockTrackEl.scrollLeft;
    dragging = false;
  });

  window.addEventListener('pointermove', (e) => {
    if (dragPointerId !== e.pointerId) return;
    const dx = e.clientX - dragStartX;
    if (!dragging && Math.abs(dx) > 6) {
      dragging = true;
      loupe.detach();
      if (window.dock.hideWindowPicker) window.dock.hideWindowPicker();
      dockTrackEl.classList.add('dragging');
    }
    if (dragging) {
      const maxScroll = Math.max(0, dockTrackEl.scrollWidth - dockTrackEl.clientWidth);
      dockTrackEl.scrollLeft = Math.max(0, Math.min(maxScroll, dragStartScroll - dx));
      updateScrollChrome();
    }
  });

  const endDrag = (e) => {
    if (dragPointerId !== e.pointerId) return;
    if (dragging) {
      lastDragEndAt = Date.now();
      dockTrackEl.classList.remove('dragging');
    }
    dragPointerId = null;
    dragging = false;
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  dockTrackEl.addEventListener('scroll', updateScrollChrome, { passive: true });
}

// ---------- Dock 固定项拖拽重排、拖出取消与桌面/外部文件拖入固定 ----------
function announceDock(msg) {
  if (!dockLiveEl || !msg) return;
  dockLiveEl.textContent = '';
  setTimeout(() => { if (dockLiveEl) dockLiveEl.textContent = msg; }, 40);
}
function showDragHint(text, danger = false) {
  if (!dragHintEl) return;
  dragHintEl.textContent = text;
  dragHintEl.classList.toggle('danger', Boolean(danger));
  dragHintEl.classList.toggle('show', Boolean(text));
}
function clearDropMarker() {
  if (!pinsEl) return;
  pinsEl.removeAttribute('data-drop');
  pinsEl.style.removeProperty('--drop-x');
  pinsEl.style.removeProperty('--drop-y');
  pinsEl.style.removeProperty('--drop-h');
}
function computePinDropSlot(clientX, draggingIndex = -1) {
  const pinTiles = pinsEl ? Array.from(pinsEl.querySelectorAll('.tile')) : [];
  if (!pinTiles.length) {
    const pr = pinsEl ? pinsEl.getBoundingClientRect() : { left: 24, top: 20, height: 56 };
    return { insertBeforeIndex: 0, targetIndex: 0, isNoOp: draggingIndex === 0, markerX: pr.left + 4, markerY: pr.top + 6, markerH: Math.max(38, pr.height - 12) };
  }
  const rects = pinTiles.map((el) => el.getBoundingClientRect());
  let insertBeforeIndex = pinTiles.length;
  for (let i = 0; i < rects.length; i++) {
    if (clientX < rects[i].left + rects[i].width / 2) {
      insertBeforeIndex = i;
      break;
    }
  }
  const isNoOp = draggingIndex >= 0 && (insertBeforeIndex === draggingIndex || insertBeforeIndex === draggingIndex + 1);
  const targetIndex = draggingIndex >= 0 && insertBeforeIndex > draggingIndex ? insertBeforeIndex - 1 : insertBeforeIndex;
  let markerX;
  if (insertBeforeIndex === 0) markerX = rects[0].left - 2;
  else if (insertBeforeIndex >= rects.length) markerX = rects[rects.length - 1].right + 2;
  else markerX = (rects[insertBeforeIndex - 1].right + rects[insertBeforeIndex].left) / 2;
  const ref = rects[Math.min(insertBeforeIndex, rects.length - 1)];
  return {
    insertBeforeIndex,
    targetIndex,
    isNoOp,
    markerX: Math.round(markerX),
    markerY: Math.round(ref.top + 6),
    markerH: Math.max(38, Math.round(ref.height - 12)),
  };
}
function applyDropMarker(slot) {
  if (!pinsEl || !slot || slot.isNoOp) {
    clearDropMarker();
    return;
  }
  pinsEl.setAttribute('data-drop', '1');
  pinsEl.style.setProperty('--drop-x', `${slot.markerX}px`);
  pinsEl.style.setProperty('--drop-y', `${slot.markerY}px`);
  pinsEl.style.setProperty('--drop-h', `${slot.markerH}px`);
}
function flipMoveTile(container, item, refNode) {
  const siblings = Array.from(container.querySelectorAll('.tile'));
  const beforeRects = new Map(siblings.map((el) => [el, el.getBoundingClientRect()]));
  if (typeof container.moveBefore === 'function') {
    container.moveBefore(item, refNode || null);
  } else if (refNode) {
    refNode.before(item);
  } else {
    container.appendChild(item);
  }
  if (skipMotion()) return;
  for (const el of siblings) {
    const prev = beforeRects.get(el);
    const next = el.getBoundingClientRect();
    if (!prev || !next) continue;
    const dx = prev.left - next.left;
    const dy = prev.top - next.top;
    if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && typeof el.animate === 'function') {
      el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
  }
}

function cancelActivePinDrag() {
  if (!activePinDrag) return;
  const st = activePinDrag;
  activePinDrag = null;
  if (st.autoScrollRaf) cancelAnimationFrame(st.autoScrollRaf);
  if (st.tile) {
    st.tile.classList.remove('is-dragging', 'will-unpin');
    st.tile.style.translate = '';
  }
  document.body.classList.remove('dock-reordering');
  clearDropMarker();
  showDragHint('');
}

function updateActiveDragVisual(st) {
  if (!st || !st.started) return;
  const dx = st.lastX - st.startX + (dockTrackEl ? dockTrackEl.scrollLeft - st.startScroll : 0);
  const dy = st.lastY - st.startY;
  st.tile.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;

  if (st.role === 'pin') {
    const unpin = dy <= -52;
    st.willUnpin = unpin;
    st.tile.classList.toggle('will-unpin', unpin);
    if (unpin) {
      clearDropMarker();
      st.slot = null;
      showDragHint('松开取消固定', true);
    } else {
      st.slot = computePinDropSlot(st.lastX, st.pinIndex);
      applyDropMarker(st.slot);
      showDragHint(st.slot.isNoOp ? '' : '松开调整顺序', false);
    }
  } else if (st.role === 'desk') {
    const pr = pinsEl ? pinsEl.getBoundingClientRect() : null;
    const overPins = pr && st.lastX >= pr.left - 28 && st.lastX <= pr.right + 28 && Math.abs(dy) < 64;
    if (overPins) {
      st.slot = computePinDropSlot(st.lastX, -1);
      applyDropMarker(st.slot);
      showDragHint('松开固定到常用', false);
    } else {
      st.slot = null;
      clearDropMarker();
      showDragHint('');
    }
  }
}

function startDragAutoScroll(st) {
  if (!dockTrackEl || st.autoScrollRaf) return;
  let lastTs = performance.now();
  const step = (now) => {
    if (!activePinDrag || activePinDrag !== st || !st.started) {
      st.autoScrollRaf = 0;
      return;
    }
    const dt = Math.min(40, Math.max(4, now - lastTs));
    lastTs = now;
    const tr = dockTrackEl.getBoundingClientRect();
    const zone = Math.min(72, tr.width / 3);
    let speed = 0;
    if (st.lastX < tr.left + zone) {
      const ratio = Math.min(1.6, (tr.left + zone - st.lastX) / zone);
      speed = -ratio * 0.45 * dt;
    } else if (st.lastX > tr.right - zone) {
      const ratio = Math.min(1.6, (st.lastX - (tr.right - zone)) / zone);
      speed = ratio * 0.45 * dt;
    }
    if (speed !== 0) {
      const maxScroll = Math.max(0, dockTrackEl.scrollWidth - dockTrackEl.clientWidth);
      const nextScroll = Math.max(0, Math.min(maxScroll, dockTrackEl.scrollLeft + speed));
      if (Math.abs(nextScroll - dockTrackEl.scrollLeft) > 0.2) {
        dockTrackEl.scrollLeft = nextScroll;
        updateScrollChrome();
        updateActiveDragVisual(st);
      }
    }
    st.autoScrollRaf = requestAnimationFrame(step);
  };
  st.autoScrollRaf = requestAnimationFrame(step);
}

if (shellEl) {
  shellEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || activePinDrag) return;
    const hitTile = e.target && typeof e.target.closest === 'function' ? e.target.closest('.tile') : null;
    if (!hitTile || (hitTile._dragRole !== 'pin' && hitTile._dragRole !== 'desk')) return;
    if (dockCollapsedGroups.size) { showDockNotice('展开所有分组后可拖动排序'); return; }
    activePinDrag = {
      pointerId: e.pointerId,
      tile: hitTile,
      role: hitTile._dragRole,
      pinIndex: hitTile._pinIndex,
      pinId: hitTile._pinId || '',
      itemPath: hitTile._itemPath || '',
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      startScroll: dockTrackEl ? dockTrackEl.scrollLeft : 0,
      started: false,
      willUnpin: false,
      slot: null,
      autoScrollRaf: 0,
    };
  });

  let dragVisualRaf = 0;
  window.addEventListener('pointermove', (e) => {
    if (!activePinDrag || activePinDrag.pointerId !== e.pointerId) return;
    const st = activePinDrag;
    st.lastX = e.clientX;
    st.lastY = e.clientY;
    const dist = Math.hypot(e.clientX - st.startX, e.clientY - st.startY);
    if (!st.started) {
      if (dist < 7) return;
      st.started = true;
      loupe.detach();
      if (window.dock.hideWindowPicker) window.dock.hideWindowPicker({ immediate: true });
      document.body.classList.add('dock-reordering');
      st.tile.classList.add('is-dragging');
      try { if (typeof st.tile.setPointerCapture === 'function') st.tile.setPointerCapture(e.pointerId); } catch {}
      startDragAutoScroll(st);
    }
    if (!dragVisualRaf) {
      dragVisualRaf = requestAnimationFrame(() => {
        dragVisualRaf = 0;
        if (activePinDrag === st && st.started) updateActiveDragVisual(st);
      });
    }
  });

  const finishTileDrag = (e, cancelled = false) => {
    if (!activePinDrag || activePinDrag.pointerId !== e.pointerId) return;
    const st = activePinDrag;
    activePinDrag = null;
    if (dragVisualRaf) { cancelAnimationFrame(dragVisualRaf); dragVisualRaf = 0; }
    if (st.autoScrollRaf) cancelAnimationFrame(st.autoScrollRaf);
    document.body.classList.remove('dock-reordering');
    clearDropMarker();
    showDragHint('');
    if (!st.started) return;
    lastDragEndAt = Date.now();
    st.tile.classList.remove('is-dragging', 'will-unpin');
    st.tile.style.translate = '';
    if (cancelled) {
      announceDock('已取消拖拽');
      return;
    }
    if (st.role === 'pin') {
      if (st.willUnpin && window.dock.unpinPin) {
        window.dock.unpinPin({ id: st.pinId, path: st.itemPath, index: st.pinIndex });
        announceDock(`已取消固定 ${st.tile._baseTitle || ''}`);
      } else if (st.slot && !st.slot.isNoOp && window.dock.reorderPin) {
        const pinTiles = Array.from(pinsEl.querySelectorAll('.tile'));
        const refNode = pinTiles[st.slot.insertBeforeIndex] || null;
        const targetTile = pinTiles[st.slot.targetIndex] || null;
        flipMoveTile(pinsEl, st.tile, refNode);
        window.dock.reorderPin({
          fromId: st.pinId,
          toId: targetTile ? targetTile._pinId || '' : '',
          fromIndex: st.pinIndex,
          toIndex: st.slot.targetIndex,
        });
        announceDock(`已将 ${st.tile._baseTitle || ''} 移动到第 ${st.slot.targetIndex + 1} 位`);
      }
    } else if (st.role === 'desk' && st.slot && st.itemPath && window.dock.pinPaths) {
      const pinTiles = Array.from(pinsEl.querySelectorAll('.tile'));
      const beforeTile = pinTiles[st.slot.insertBeforeIndex] || null;
      window.dock.pinPaths([st.itemPath], st.slot.insertBeforeIndex, beforeTile ? beforeTile._pinId || '' : '');
    }
  };
  window.addEventListener('pointerup', (e) => finishTileDrag(e, false));
  window.addEventListener('pointercancel', (e) => finishTileDrag(e, true));

  // 外部拖入 Windows 文件 / 快捷方式 / 文件夹固定到 Dock
  let fileDropDepth = 0;
  shellEl.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dockCollapsedGroups.clear();
    pinsEl.querySelectorAll('.tile').forEach((el) => { el.hidden = false; });
    pinsEl.querySelectorAll('.pin-group-toggle').forEach((el) => el.setAttribute('aria-expanded', 'true'));
    fileDropDepth += 1;
    shellEl.classList.add('file-drop-active');
    showDragHint('松开固定到 Dock', false);
  });
  shellEl.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    const app = e.target.closest && e.target.closest('.tile');
    shellEl.querySelectorAll('.file-open-target').forEach((el) => el.classList.remove('file-open-target'));
    if (e.altKey && app && app._itemKind === 'app') {
      clearDropMarker(); app.classList.add('file-open-target'); e.dataTransfer.dropEffect = 'copy'; showDragHint(`松开用「${app._baseTitle}」打开文件（Alt）`); return;
    }
    showDragHint('松开固定到 Dock；按住 Alt 拖到应用可打开文件');
    e.dataTransfer.dropEffect = 'copy';
    const slot = computePinDropSlot(e.clientX, -1);
    applyDropMarker(slot);
  });
  shellEl.addEventListener('dragleave', () => {
    fileDropDepth = Math.max(0, fileDropDepth - 1);
    if (fileDropDepth === 0) {
      shellEl.querySelectorAll('.file-open-target').forEach((el) => el.classList.remove('file-open-target'));
      shellEl.classList.remove('file-drop-active');
      clearDropMarker();
      showDragHint('');
    }
  });
  shellEl.addEventListener('drop', (e) => {
    const app = e.target.closest && e.target.closest('.tile');
    shellEl.querySelectorAll('.file-open-target').forEach((el) => el.classList.remove('file-open-target'));
    fileDropDepth = 0;
    shellEl.classList.remove('file-drop-active');
    clearDropMarker();
    showDragHint('');
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const paths = [];
    for (const f of Array.from(e.dataTransfer.files)) {
      const p = window.dock.getPathForFile ? window.dock.getPathForFile(f) : (f.path || '');
      if (p) paths.push(p);
    }
    if (e.altKey) {
      if (app && app._itemKind === 'app' && window.dock.openFiles) window.dock.openFiles(app._itemPath, paths);
      else showDockNotice('按住 Alt 时，请放到应用图标上打开文件');
      return;
    }
    if (paths.length && window.dock.pinPaths) {
      const slot = computePinDropSlot(e.clientX, -1);
      const pinTiles = Array.from(pinsEl.querySelectorAll('.tile'));
      const beforeTile = pinTiles[slot.insertBeforeIndex] || null;
      window.dock.pinPaths(paths, slot.insertBeforeIndex, beforeTile ? beforeTile._pinId || '' : '');
    }
  });
}

// 左右翻页玻璃按钮
function stepScroll(dir) {
  if (!dockTrackEl) return;
  stopWheelAnim();
  loupe.detach();
  if (window.dock.hideWindowPicker) window.dock.hideWindowPicker();
  const step = Math.max(220, Math.round(dockTrackEl.clientWidth * 0.55));
  const maxScroll = Math.max(0, dockTrackEl.scrollWidth - dockTrackEl.clientWidth);
  const target = Math.max(0, Math.min(maxScroll, dockTrackEl.scrollLeft + dir * step));
  dockTrackEl.scrollTo({ left: target, behavior: skipMotion() ? 'instant' : 'smooth' });
}
if (scrollLeftBtn) {
  scrollLeftBtn.addEventListener('pointerenter', () => loupe.detach());
  scrollLeftBtn.addEventListener('click', (e) => { e.stopPropagation(); stepScroll(-1); });
}
if (scrollRightBtn) {
  scrollRightBtn.addEventListener('pointerenter', () => loupe.detach());
  scrollRightBtn.addEventListener('click', (e) => { e.stopPropagation(); stepScroll(1); });
}

if (typeof ResizeObserver !== 'undefined' && dockTrackEl) {
  const ro = new ResizeObserver(() => updateScrollChrome());
  ro.observe(dockTrackEl);
  if (dockContentEl) ro.observe(dockContentEl);
}
window.addEventListener('resize', updateScrollChrome);

// One geometry read phase per frame for the shell highlight and the magnifier.
let pointerFrame = 0, pointerX = 0, pointerY = 0;
shellEl.addEventListener('pointermove', (e) => {
  kbModality = false;
  if (skipMotion()) return;
  pointerX = e.clientX;
  pointerY = e.clientY;
  if (pointerFrame) return;
  pointerFrame = requestAnimationFrame(() => {
    pointerFrame = 0;
    const sr = shellEl.getBoundingClientRect();
    const tr = loupe.active && loupe.tile?.isConnected ? loupe.tile.getBoundingClientRect() : null;
    shellEl.style.setProperty('--mx', (pointerX - sr.left) + 'px');
    shellEl.style.setProperty('--my', (pointerY - sr.top) + 'px');
    if (tr) {
      loupe.setKeyboardFocus(false);
      loupe.updatePointer(tr, pointerX, pointerY);
    }
  });
});

// 空白处右键 → 设置菜单
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.dock.context({ type: 'bg' });
});

// 完整键盘导航（方向键移动时，液态放大镜同样跟随滑移）
document.addEventListener('keydown', (e) => {
  if (document.getElementById('dockEditor')?.open) return;
  if (e.key === 'Escape') {
    if (activePinDrag && activePinDrag.started) {
      e.preventDefault();
      cancelActivePinDrag();
      announceDock('已取消拖拽');
      return;
    }
    window.dock.hide();
    return;
  }
  const tiles = Array.from(document.querySelectorAll('.tile')).filter((el) => !el.hidden);
  if (!tiles.length) return;
  const idx = tiles.indexOf(document.activeElement);

  // Alt + 左右方向键：键盘重排常用固定项
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && idx !== -1) {
    const focused = tiles[idx];
    if (focused && focused._dragRole === 'pin' && window.dock.reorderPin) {
      const pinTiles = Array.from(pinsEl.querySelectorAll('.tile'));
      const pinIdx = pinTiles.indexOf(focused);
      const nextIdx = pinIdx + (e.key === 'ArrowRight' ? 1 : -1);
      if (pinIdx >= 0 && nextIdx >= 0 && nextIdx < pinTiles.length) {
        e.preventDefault();
        const targetTile = pinTiles[nextIdx];
        window.dock.reorderPin({
          fromId: focused._pinId || '',
          toId: targetTile ? targetTile._pinId || '' : '',
          fromIndex: pinIdx,
          toIndex: nextIdx,
        });
        announceDock(`已将 ${focused._baseTitle || ''} 移动到第 ${nextIdx + 1} 位`);
        setTimeout(() => {
          const updated = pinsEl.querySelectorAll('.tile')[nextIdx];
          if (updated) {
            updated.focus({ preventScroll: true });
            loupe.attach(updated, true);
            loupe.setKeyboardFocus(true);
            updated.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        }, 60);
      }
      return;
    }
  }

  if (e.key === 'Tab') {
    kbModality = true;
    return;
  }

  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    kbModality = true;
    let next = 0;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tiles.length - 1;
    else if (idx === -1) next = e.key === 'ArrowRight' ? 0 : tiles.length - 1;
    else next = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tiles.length) % tiles.length;
    tiles[next].focus();
    loupe.attach(tiles[next]);
    loupe.setKeyboardFocus(true);
    tiles[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else if (e.key === 'ArrowUp') {
    const targetTile = idx !== -1 ? tiles[idx] : (loupe.active && loupe.tile && loupe.tile.isConnected ? loupe.tile : null);
    if (targetTile && targetTile._winIds && targetTile._winIds.length > 1 && targetTile._pickerKey && window.dock.showWindowPicker) {
      e.preventDefault();
      window.dock.showWindowPicker(tilePickerRequest(targetTile, 'keyboard'));
    }
  } else if (e.key === 'Enter' && idx === -1 && loupe.active && loupe.tile && loupe.tile.isConnected) {
    // 鼠标悬停图标时按回车：直接激活当前悬停图标，不切入焦点环避免边框叠加
    e.preventDefault();
    loupe.setKeyboardFocus(false);
    loupe.tile.click();
  } else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && idx !== -1) {
    e.preventDefault();
    const r = tiles[idx].getBoundingClientRect();
    tiles[idx]._onContext({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  }
});

// 同步系统「减少动态效果」到主进程，控制窗口位移滑入动画
const syncReducedMotion = () => window.dock.reportReducedMotion && window.dock.reportReducedMotion(rmQuery.matches);
syncReducedMotion();
rmQuery.addEventListener('change', syncReducedMotion);

// 供离屏自检展示放大镜悬浮状态与横向滚动状态
window.__previewLoupe = (index) => {
  const tiles = document.querySelectorAll('.tile');
  const t = tiles[index];
  if (t) loupe.attach(t, true);
};
window.__scrollDock = (px) => {
  if (!dockTrackEl) return;
  dockTrackEl.scrollLeft = px;
  updateScrollChrome();
};

buildLoupeDisplacementMap();

// 消息提醒：在底栏对应应用图标右上角挂载红色呼吸角标并触发一次轻弹
let lastWxAlert = { unread: false, count: 0, apps: [] };
function tileMatchesAlertApp(label, app) {
  if (!app) return false;
  const low = String(label || '').toLowerCase();
  if (app.id === 'wechat') return /(微信|weixin|wechat)/i.test(label) && !/(企业微信|wxwork|wecom)/i.test(label);
  const name = String(app.name || '').trim().toLowerCase();
  if (name && low.includes(name)) return true;
  if (Array.isArray(app.exes)) {
    for (const exe of app.exes) {
      const base = String(exe || '').replace(/\.exe$/i, '').toLowerCase();
      if (base.length >= 2 && new RegExp(`(?:^|[^a-z0-9])${base}(?:$|[^a-z0-9])`, 'i').test(label)) return true;
    }
  }
  return false;
}
function syncWechatAlert(info) {
  if (!info || typeof info !== 'object') return;
  const fallbackApps = info.unread && !Array.isArray(info.apps)
    ? [{ id: info.appId || 'wechat', name: info.appName || '微信', exes: ['Weixin.exe', 'WeChat.exe'], count: Math.max(0, Number(info.count) || 0) }]
    : (Array.isArray(info.apps) ? info.apps : []);
  lastWxAlert = {
    unread: Boolean(info.unread),
    count: Math.max(0, Number(info.count) || 0),
    apps: info.unread ? fallbackApps : [],
  };
  const tiles = document.querySelectorAll('.tile');
  for (const t of tiles) {
    const label = `${t.getAttribute('aria-label') || ''} ${t.getAttribute('title') || ''} ${t.textContent || ''}`;
    const matchedApp = lastWxAlert.unread ? lastWxAlert.apps.find((a) => tileMatchesAlertApp(label, a)) : null;
    const oldBadge = t.querySelector('.wx-badge');
    if (!matchedApp) {
      if (oldBadge) oldBadge.remove();
      t.classList.remove('wx-bounce');
      continue;
    }
    const icon = t.querySelector('.icon');
    if (!icon) continue;
    let badge = oldBadge;
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'wx-badge';
      badge.setAttribute('aria-hidden', 'true');
      icon.appendChild(badge);
    }
    const cnt = Math.max(0, Number(matchedApp.count) || 0);
    badge.textContent = cnt > 99 ? '99+' : (cnt > 0 ? String(cnt) : '');
    if (info.bounce && (!info.appId || info.appId === matchedApp.id)) {
      t.classList.remove('wx-bounce');
      void t.offsetWidth;
      t.classList.add('wx-bounce');
    }
  }
}
if (window.dock && window.dock.onWechatAlert) {
  window.dock.onWechatAlert(syncWechatAlert);
}
window.dock.onState(render);
if (window.dock.onWindows) window.dock.onWindows(renderRunning);
window.dock.onVisible((v) => {
  shellEl.classList.toggle('in', v);
  if (!v) {
    stopWheelAnim();
    if (pointerFrame) cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    clearTileFocus();
    loupe.detach();
  } else {
    requestAnimationFrame(updateScrollChrome);
  }
});
window.dock.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
if (window.dock.onBackdropImage) {
  window.dock.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      shellEl.classList.add('has-backdrop');
    } else {
      shellEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
}
if (window.dock.onAppearance) {
  window.dock.onAppearance((a) => {
    if (!a) return;
    window.applyGlassTokens?.(a);
    if (typeof a.magnifierEnabled === 'boolean') {
      magnifierEnabled = a.magnifierEnabled;
      if (!magnifierEnabled) loupe.detach();
    }
    const rootStyle = document.documentElement.style;
    if (a.iconSize) rootStyle.setProperty('--icon-size', `${a.iconSize}px`);
    if (typeof a.tileGap === 'number') rootStyle.setProperty('--tile-gap', `${a.tileGap}px`);
    if (a.accent) rootStyle.setProperty('--accent', a.accent);
    if (a.glassStrength) document.body.dataset.glass = a.glassStrength;
  });
}
window.dock.getState().then(render);
if (window.dock.getWindows) window.dock.getWindows().then(renderRunning);
