'use strict';

const island = document.getElementById('island');
const titleEl = document.getElementById('wxTitle');
const bodyEl = document.getElementById('wxBody');
const countEl = document.getElementById('wxCount');
const icoWechat = document.getElementById('wxIcoWechat');
const icoChat = document.getElementById('wxIcoChat');

let hideTimer = null;
let finishTimer = null;
let hovered = false;
let currentAppId = 'wechat';

function hideIslandAnimated() {
  island.classList.remove('show', 'pulse');
  island.classList.add('leaving');
  if (finishTimer) clearTimeout(finishTimer);
  finishTimer = setTimeout(() => {
    if (!island.classList.contains('show') && window.wxIsland) {
      island.classList.remove('leaving');
      window.wxIsland.hide();
    }
  }, 320);
}

function scheduleHide(delayMs = 2800) {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (hovered) return;
    hideIslandAnimated();
  }, delayMs);
}

if (window.wxIsland) {
  window.wxIsland.onShow((payload = {}) => {
    if (hideTimer) clearTimeout(hideTimer);
    if (finishTimer) clearTimeout(finishTimer);
    const count = Math.max(0, Number(payload.count) || 0);
    const appId = typeof payload.appId === 'string' && payload.appId ? payload.appId : 'wechat';
    const appName = String(payload.appName || '').trim() || '微信';
    const color = typeof payload.color === 'string' && /^#[0-9a-f]{6}$/i.test(payload.color) ? payload.color : '#07c160';
    const title = String(payload.title || '').trim() || appName;
    const body = String(payload.body || '').trim() || '收到新消息';
    currentAppId = appId;
    island.style.setProperty('--island-accent', color);
    island.setAttribute('aria-label', `打开${appName}查看新消息`);
    if (icoWechat) icoWechat.hidden = appId !== 'wechat';
    if (icoChat) icoChat.hidden = appId === 'wechat';
    titleEl.textContent = title;
    bodyEl.textContent = body;
    if (count > 0) {
      countEl.classList.remove('dot');
      countEl.textContent = count > 99 ? '99+' : String(count);
    } else {
      countEl.classList.add('dot');
      countEl.textContent = '';
    }

    const alreadyShown = island.classList.contains('show') && !island.classList.contains('leaving');
    if (alreadyShown) {
      island.classList.remove('pulse');
      void island.offsetWidth;
      island.classList.add('pulse');
    } else {
      island.classList.remove('show', 'leaving', 'pulse');
      void island.offsetWidth;
      requestAnimationFrame(() => island.classList.add('show'));
    }
    scheduleHide(Number(payload.durationMs) || 2800);
  });

  window.wxIsland.onBackdrop((light) => {
    document.body.classList.toggle('light', Boolean(light));
  });

  window.wxIsland.onAppearance((a) => {
    if (window.applyDewDockAppearance) window.applyDewDockAppearance(a);
  });
}

island.addEventListener('mouseenter', () => {
  hovered = true;
  if (hideTimer) clearTimeout(hideTimer);
});

island.addEventListener('mouseleave', () => {
  hovered = false;
  if (island.classList.contains('show')) scheduleHide(1600);
});

island.addEventListener('click', () => {
  if (hideTimer) clearTimeout(hideTimer);
  if (finishTimer) clearTimeout(finishTimer);
  island.classList.remove('show');
  if (window.wxIsland) window.wxIsland.click(currentAppId);
});
