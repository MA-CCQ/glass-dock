const cardEl = document.getElementById('card');
const appIconEl = document.getElementById('appIcon');
const appTitleEl = document.getElementById('appTitle');
const countTextEl = document.getElementById('countText');
const showAllBtn = document.getElementById('showAllBtn');
const listEl = document.getElementById('list');
const backdropImgEl = document.getElementById('backdropImg');

const FOLDER_GLYPH_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 6.5A2 2 0 0 1 4.5 4.5h4.7l2 2h8.3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="url(#picker-folder-back)"/>
  <path d="M2.5 9.8a1.6 1.6 0 0 1 1.6-1.6h15.8a1.6 1.6 0 0 1 1.6 1.6v7.7a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="url(#picker-folder-front)"/>
</svg>`;

const CLOSE_SVG = `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;

let currentData = null;
const hasNativeFocusGroup = typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;

if (!hasNativeFocusGroup && listEl) {
  listEl.setAttribute('role', 'menu');
  listEl.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from(listEl.querySelectorAll('.win-main'));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement);
    let next = 0;
    const prevKey = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
    const nextKey = e.key === 'ArrowDown' || e.key === 'ArrowRight';
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else if (current < 0) next = nextKey ? 0 : items.length - 1;
    else next = (current + (prevKey ? -1 : 1) + items.length) % items.length;
    e.preventDefault();
    items[next].focus({ preventScroll: false });
  }, true);
}

function renderGlyph(container, exeKey, iconUrl) {
  container.replaceChildren();
  if (exeKey === 'explorer') {
    container.innerHTML = FOLDER_GLYPH_SVG;
  } else if (iconUrl) {
    const img = document.createElement('img');
    img.src = iconUrl;
    img.alt = '';
    img.draggable = false;
    container.appendChild(img);
  } else {
    container.innerHTML = FOLDER_GLYPH_SVG;
  }
}

function render(data) {
  currentData = data || null;
  if (!data || !Array.isArray(data.windows) || !data.windows.length) {
    listEl.replaceChildren();
    return;
  }

  if (typeof data.originX === 'number' && cardEl) {
    cardEl.style.setProperty('--origin-x', `${data.originX}px`);
  }

  renderGlyph(appIconEl, data.exeKey, data.icon);
  appTitleEl.textContent = data.appName || '窗口';
  countTextEl.textContent = `${data.windows.length} 个窗口`;
  if (showAllBtn) {
    showAllBtn.style.display = data.windows.length > 1 ? '' : 'none';
  }

  const isCards = data.mode === 'cards';
  listEl.classList.toggle('cards-mode', isCards);

  const rows = data.windows.map((w) => {
    const row = document.createElement('div');
    row.className = isCards ? 'win-card' : 'win-row';
    if (w.active) row.classList.add('is-active');
    if (w.minimized) row.classList.add('is-minimized');
    row.setAttribute('role', 'none');

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'win-main';
    if (!hasNativeFocusGroup) mainBtn.setAttribute('role', 'menuitem');
    mainBtn.title = w.title || w.displayTitle;
    const stateDesc = w.active ? '，当前窗口' : (w.minimized ? '，已最小化' : '');
    mainBtn.setAttribute('aria-label', `${w.displayTitle || w.title}${stateDesc}`);

    const status = document.createElement('span');
    status.className = 'win-status';
    status.setAttribute('aria-hidden', 'true');

    const glyph = document.createElement('span');
    glyph.className = 'win-glyph';
    glyph.setAttribute('aria-hidden', 'true');
    renderGlyph(glyph, data.exeKey, data.icon);

    const title = document.createElement('span');
    title.className = 'win-title';
    title.textContent = w.closing ? '正在关闭…' : (w.displayTitle || w.title || '窗口');

    if (isCards) {
      const head = document.createElement('div');
      head.className = 'win-card-head';
      head.append(status, glyph, title);

      const thumbBox = document.createElement('div');
      thumbBox.className = 'win-thumb-box';
      const fallback = document.createElement('div');
      fallback.className = 'win-thumb-fallback';
      const fbIcon = document.createElement('span');
      fbIcon.className = 'fallback-icon';
      renderGlyph(fbIcon, data.exeKey, data.icon);
      const fbText = document.createElement('span');
      fbText.textContent = w.minimized ? '已最小化' : '加载预览…';
      fallback.append(fbIcon, fbText);

      const img = document.createElement('img');
      img.className = 'win-thumb-img';
      img.alt = '';
      img.draggable = false;
      img.dataset.thumbId = String(w.id);
      if (w.thumb) {
        img.src = w.thumb;
        img.classList.add('loaded');
        fallback.style.display = 'none';
      }
      thumbBox.append(fallback, img);
      mainBtn.append(head, thumbBox);
    } else {
      mainBtn.append(status, glyph, title);
      if (w.active || w.minimized) {
        const tag = document.createElement('span');
        tag.className = 'win-tag';
        tag.textContent = w.active ? '当前' : '最小化';
        mainBtn.appendChild(tag);
      }
    }

    mainBtn.addEventListener('click', () => {
      if (window.winPicker) window.winPicker.activate(w.id);
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'win-close';
    closeBtn.setAttribute('aria-label', `关闭窗口：${w.displayTitle || w.title}`);
    closeBtn.title = '关闭此窗口';
    closeBtn.disabled = Boolean(w.closing);
    closeBtn.innerHTML = CLOSE_SVG;
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.winPicker) window.winPicker.closeWindow(w.id);
    });

    row.append(mainBtn, closeBtn);
    return row;
  });

  listEl.replaceChildren(...rows);

  if (data.focusFirst) {
    const first = listEl.querySelector('.win-main');
    if (first) first.focus();
  }
}

function applyThumbs(map) {
  if (!map || typeof map !== 'object') return;
  for (const [id, url] of Object.entries(map)) {
    if (!url) continue;
    const img = listEl.querySelector(`img[data-thumb-id="${CSS.escape(String(id))}"]`);
    if (!img) continue;
    img.src = url;
    img.classList.add('loaded');
    const fb = img.parentElement && img.parentElement.querySelector('.win-thumb-fallback');
    if (fb) fb.style.display = 'none';
  }
}

if (showAllBtn) {
  showAllBtn.addEventListener('click', () => {
    if (!currentData || !Array.isArray(currentData.windows)) return;
    const ids = currentData.windows.map((w) => w.id).filter(Boolean);
    if (ids.length && window.winPicker) window.winPicker.activateAll(ids);
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (window.winPicker) window.winPicker.hide({ restoreFocus: true });
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const items = Array.from(listEl.querySelectorAll('.win-main'));
    if (items.length && !listEl.contains(document.activeElement)) {
      e.preventDefault();
      (e.key === 'ArrowDown' ? items[0] : items[items.length - 1]).focus();
    }
  }
});

if (window.winPicker) {
  if (window.winPicker.onClosePending) window.winPicker.onClosePending(() => { countTextEl.textContent = '等待窗口确认，请点击窗口处理'; countTextEl.setAttribute('role', 'status'); });
  window.winPicker.onData(render);
  if (window.winPicker.onThumbs) window.winPicker.onThumbs(applyThumbs);
  window.winPicker.onVisible((v) => cardEl.classList.toggle('in', Boolean(v)));
  window.winPicker.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.winPicker.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
  window.winPicker.getData().then((d) => d && render(d));
}
