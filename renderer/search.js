'use strict';
const cardEl = document.getElementById('card');
const backdropImgEl = document.getElementById('backdropImg');
const inputEl = document.getElementById('searchInput');
const listEl = document.getElementById('resultList');

let items = [];
let selectedIndex = 0;
let querySeq = 0;
let isComposing = false;
let inputDebounceTimer = null;

const CAT_GLYPH = {
  运行中: '🪟',
  常用: '⚡',
  文件夹: '📁',
  桌面: '📄',
  应用: '🧩',
  指令: '⚙',
};

function renderResults() {
  if (!items.length) {
    listEl.innerHTML = '<div class="res-empty">未找到匹配的应用、窗口或文件</div>';
    return;
  }
  if (selectedIndex >= items.length) selectedIndex = 0;
  if (selectedIndex < 0) selectedIndex = items.length - 1;

  listEl.replaceChildren(
    ...items.map((it, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === selectedIndex ? 'res-row selected' : 'res-row';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(idx === selectedIndex));

      const ico = document.createElement('span');
      ico.className = 'res-icon';
      if (it.icon) {
        const img = document.createElement('img');
        img.src = it.icon;
        img.alt = '';
        ico.appendChild(img);
      } else {
        ico.textContent = CAT_GLYPH[it.category] || '📄';
      }

      const main = document.createElement('span');
      main.className = 'res-main';
      const title = document.createElement('span');
      title.className = 'res-title';
      title.textContent = it.title || '';
      const sub = document.createElement('span');
      sub.className = 'res-sub';
      sub.textContent = it.subtitle || '';
      main.append(title, sub);

      const cat = document.createElement('span');
      cat.className = 'res-cat';
      cat.textContent = it.category || '';

      btn.append(ico, main, cat);
      btn.addEventListener('mouseenter', () => {
        if (selectedIndex === idx) return;
        selectedIndex = idx;
        updateSelectionHighlight();
      });
      btn.addEventListener('click', () => executeSelected(idx));
      return btn;
    })
  );
}

function updateSelectionHighlight() {
  const rows = listEl.querySelectorAll('.res-row');
  rows.forEach((row, idx) => {
    const active = idx === selectedIndex;
    row.classList.toggle('selected', active);
    row.setAttribute('aria-selected', String(active));
    if (active) row.scrollIntoView({ block: 'nearest' });
  });
}

async function runQuery(text) {
  const seq = ++querySeq;
  if (!window.searchBox) return;
  const res = await window.searchBox.query(text);
  if (seq !== querySeq) return;
  items = Array.isArray(res) ? res : [];
  selectedIndex = 0;
  renderResults();
}

function executeSelected(idx = selectedIndex) {
  const item = items[idx];
  if (!item || !window.searchBox) return;
  window.searchBox.execute(item);
}

function scheduleQuery(text, immediate = false) {
  clearTimeout(inputDebounceTimer);
  if (immediate || !String(text || '').trim()) {
    runQuery(text);
    return;
  }
  inputDebounceTimer = setTimeout(() => {
    inputDebounceTimer = null;
    runQuery(inputEl.value);
  }, 120);
}

inputEl.addEventListener('compositionstart', () => { isComposing = true; });
inputEl.addEventListener('compositionend', () => {
  isComposing = false;
  scheduleQuery(inputEl.value, true);
});
inputEl.addEventListener('input', (e) => {
  if (isComposing || (e && e.isComposing)) return;
  scheduleQuery(inputEl.value, false);
});
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (window.searchBox) window.searchBox.hide();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (!items.length) return;
    selectedIndex = (selectedIndex + 1) % items.length;
    updateSelectionHighlight();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (!items.length) return;
    selectedIndex = (selectedIndex - 1 + items.length) % items.length;
    updateSelectionHighlight();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    // IME 输入法候选确认期间不提前提交（符合 Modern Web Guidance 规范）
    if (e.isComposing || e.keyCode === 229) return;
    executeSelected();
  }
});

if (window.searchBox) {
  if (window.searchBox.onAppearance) {
    window.searchBox.onAppearance((a) => {
      if (window.applyGlassTokens) window.applyGlassTokens(a);
    });
  }
  window.searchBox.onVisible((v) => {
    cardEl.classList.toggle('in', Boolean(v));
    if (v) {
      inputEl.value = '';
      inputEl.focus();
      runQuery('');
    }
  });
  window.searchBox.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.searchBox.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
}
