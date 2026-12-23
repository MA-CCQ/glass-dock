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
let resultText = null;
let popupVisible = false;
let executing = false;
const toolsEl = document.getElementById('itemTools');
const statusEl = document.getElementById('searchStatus');
let toolsSeq = 0;
function closeTools() { toolsSeq++; toolsEl.hidden = true; toolsEl.replaceChildren(); }
function status(text) { statusEl.textContent = text || ''; }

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
    listEl.innerHTML = '<div class="res-empty">无结果</div>';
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
      title.textContent = `${it.pinned ? '📌 ' : ''}${it.title || ''}`;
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
        closeTools();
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
  try {
    const res = await window.searchBox.query(text, seq);
    if (seq !== querySeq || text !== inputEl.value || !popupVisible) return false;
    items = Array.isArray(res) ? res : [];
    resultText = text;
    selectedIndex = 0;
    renderResults();
    status('');
    return true;
  } catch { if (seq === querySeq) { resultText=null; status('搜索失败'); } return false; }
}

if (window.searchBox && window.searchBox.onIcons) {
  window.searchBox.onIcons((payload) => {
    if (!payload || payload.seq !== querySeq || !payload.icons) return;
    const rows = listEl.querySelectorAll('.res-row');
    let changed = false;
    items.forEach((it, idx) => {
      if (!it || !it.path || it.icon) return;
      const icon = payload.icons[it.path];
      if (!icon) return;
      it.icon = icon;
      const row = rows[idx];
      const ico = row && row.querySelector('.res-icon');
      if (ico) {
        const img = document.createElement('img');
        img.src = icon;
        img.alt = '';
        ico.replaceChildren(img);
        changed = true;
      }
    });
    if (changed) updateSelectionHighlight();
  });
}

async function executeSelected(idx = selectedIndex) {
  if (executing || isComposing || !window.searchBox) return;
  executing = true;
  try {
    if (resultText !== inputEl.value) {
      clearTimeout(inputDebounceTimer);
      if (!await runQuery(inputEl.value)) return;
      idx = selectedIndex;
    }
    const item = items[idx];
    if (item && popupVisible) {popupVisible=false;window.searchBox.execute(item);}
  } finally { executing = false; }
}
async function showTools() {
  if (resultText !== inputEl.value && !await runQuery(inputEl.value)) return;
  const item = items[selectedIndex];
  if (!item) return;
  closeTools();
  const seq = toolsSeq;
  toolsEl.hidden=false;
  const actions=document.createElement('div'); actions.className='tool-actions'; toolsEl.append(actions);
  const addButton=(label,fn) => {const b=document.createElement('button'); b.type='button'; b.textContent=label; b.addEventListener('click',async()=>{try {await fn();} catch {status('操作失败');}}); actions.append(b);};
  if (item.category === '剪贴板') {
    addButton(item.pinned ? '取消置顶' : '置顶', async()=>{await window.searchBox.tools('clipboard-pin',item);closeTools();await runQuery(inputEl.value);});
    addButton('删除此条',async()=>{await window.searchBox.tools('clipboard-delete',item);closeTools();await runQuery(inputEl.value);});
    const pre=document.createElement('pre'); pre.textContent=item.copyText; toolsEl.append(pre);
  } else if (item.type === 'path') {
    addButton('打开所在位置',async()=>{const r=await window.searchBox.tools('reveal',item);status(r && r.error || '已打开所在位置');});
    addButton('复制路径',async()=>{const r=await window.searchBox.tools('copy-path',item);status(r && r.error || '已复制路径');});
    const alias=document.createElement('input');alias.placeholder='设置搜索别名';alias.value=item.alias || '';alias.maxLength=48;alias.setAttribute('aria-label','搜索别名');actions.append(alias);
    addButton('保存别名',async()=>{const r=await window.searchBox.tools('alias',item,alias.value);status(r && r.error || '别名已保存');item.alias=alias.value;});
    const p=document.createElement('p');p.textContent='读取中…';toolsEl.append(p);
    const preview=await window.searchBox.tools('preview',item);
    if (seq !== toolsSeq) return;
    p.textContent=preview && (preview.error || `${preview.path} · ${preview.directory ? '文件夹' : `${preview.size.toLocaleString()} 字节`} · ${preview.modified}`) || '暂无预览';
    if (preview && preview.text) {const pre=document.createElement('pre');pre.textContent=preview.text;toolsEl.append(pre);}
  } else { const p=document.createElement('p');p.textContent=item.subtitle || item.title;toolsEl.append(p); }
}

function scheduleQuery(text, immediate = false) {
  clearTimeout(inputDebounceTimer);
  querySeq++;
  resultText = null;
  closeTools();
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
  if (e.isComposing || isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (!toolsEl.hidden) {closeTools(); return;}
    if (window.searchBox) window.searchBox.hide();
    return;
  }
  if (e.key === 'ArrowDown') {
    closeTools();
    e.preventDefault();
    if (!items.length) return;
    selectedIndex = (selectedIndex + 1) % items.length;
    updateSelectionHighlight();
  } else if (e.key === 'ArrowUp') {
    closeTools();
    e.preventDefault();
    if (!items.length) return;
    selectedIndex = (selectedIndex - 1 + items.length) % items.length;
    updateSelectionHighlight();
  } else if (e.key === 'Tab' && !e.shiftKey && items.length) {
    e.preventDefault();
    if (toolsEl.hidden) showTools().catch(()=>status('无法读取预览'));
    else { const first=toolsEl.querySelector('button,input'); if(first) first.focus(); }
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
    popupVisible=Boolean(v);
    clearTimeout(inputDebounceTimer);
    querySeq++; resultText=null; closeTools();
    cardEl.classList.toggle('in', Boolean(v));
    if (v) {
      inputEl.value = '';
      inputEl.focus();
      runQuery('');
      window.searchBox.tools('clipboard-state').then((s)=>{document.getElementById('clipboardPause').textContent=s && s.paused ? '恢复剪贴板' : '暂停剪贴板';}).catch(()=>{});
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
document.getElementById('searchSettings').addEventListener('click',()=>window.searchBox.tools('settings'));
document.getElementById('clipboardPause').addEventListener('click',async()=>{
  try {const current=await window.searchBox.tools('clipboard-state');const s=await window.searchBox.tools('clipboard-pause',null,!current.paused);document.getElementById('clipboardPause').textContent=s.paused ? '恢复剪贴板' : '暂停剪贴板';status(s.paused ? '已暂停记录' : '已恢复记录');} catch {status('切换失败');}
});
document.addEventListener('keydown',(e)=>{if(e.key==='Escape' && e.target!==inputEl){if(!toolsEl.hidden){closeTools();inputEl.focus();}else window.searchBox.hide();}});
