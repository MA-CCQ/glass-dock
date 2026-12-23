'use strict';
const cardEl = document.getElementById('card');
const backdropImgEl = document.getElementById('backdropImg');
const monthLabelEl = document.getElementById('monthLabel');
const calGridEl = document.getElementById('calGrid');
const selectedLabelEl = document.getElementById('selectedLabel');
const focusHintEl = document.getElementById('focusHint');
const btnFocusEl = document.getElementById('btnFocus');
const remListEl = document.getElementById('remList');
const remFormEl = document.getElementById('remForm');
const remTimeEl = document.getElementById('remTime');
const remInputEl = document.getElementById('remInput');
const remDateEl = document.getElementById('remDate');
const repeatEl = document.getElementById('remRepeat');
const statusEl = document.getElementById('calendarStatus');
const summaryEl = document.getElementById('focusSummary');
const undoEl = document.getElementById('undoReminder');
const cancelEditEl = document.getElementById('cancelEdit');
const submitEl = remFormEl.querySelector('button[type=submit]');
let editingId = '';
let saving = false;
let weekMode = false;
let lastToday = '';
let undoTimer = null;
let midnightTimer = null;
function scheduleMidnightRefresh(){clearTimeout(midnightTimer);const now=new Date();const next=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);midnightTimer=setTimeout(()=>{render();scheduleMidnightRefresh();},Math.max(100,next-now+100));}
function showStatus(text) {statusEl.textContent = text || '';}
function occursOn(r,key) {
  if(key<r.dateKey) return false;
  if(!r.repeat) return key===r.dateKey;
  if(r.repeat==='daily') return true;
  const a=new Date(`${r.dateKey}T12:00:00`),b=new Date(`${key}T12:00:00`);
  return r.repeat==='weekly' ? a.getDay()===b.getDay() : b.getDate()===Math.min(a.getDate(),new Date(b.getFullYear(),b.getMonth()+1,0).getDate());
}
function dayReminders(key) {return reminders.filter((r)=>occursOn(r,key)).map((r)=>({...r,occurrenceKey:key,done:r.repeat ? (r.doneDates || []).includes(key) : r.done}));}
async function mutate(fn) {
  if(saving) return null; saving=true;submitEl.disabled=true;
  for(const input of [remInputEl,remTimeEl,remDateEl,repeatEl]) input.disabled=true;
  try {const data=await fn();if(!data) throw new Error('empty');applyServerData(data);return data;}
  catch {showStatus('保存失败');return null;}
  finally {saving=false;submitEl.disabled=false;for(const input of [remInputEl,remTimeEl,remDateEl,repeatEl]) input.disabled=false;}
}
function resetEdit() {editingId='';cancelEditEl.classList.add('hidden');submitEl.textContent='添加';}

const LUNAR_DAYS = [
  '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];
let lunarFmt = null;
try { lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'short', day: 'numeric' }); } catch {}

function fmtKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function lunarOf(d) {
  if (!lunarFmt) return '';
  try {
    const parts = lunarFmt.formatToParts(d);
    const dayP = parts.find((p) => p.type === 'day');
    const monP = parts.find((p) => p.type === 'month');
    const n = dayP ? parseInt(dayP.value, 10) : 0;
    if (n === 1 && monP) return monP.value;
    return n >= 1 && n <= 30 ? LUNAR_DAYS[n] : '';
  } catch { return ''; }
}

const nowInit = new Date();
let viewYear = nowInit.getFullYear();
let viewMonth = nowInit.getMonth() + 1;
let selectedKey = fmtKey(nowInit);
let reminders = [];
let focusActive = false;

function render() {
  const todayKey = fmtKey(new Date());
  if (lastToday && todayKey!==lastToday && selectedKey===lastToday && !editingId) {selectedKey=todayKey;const now=new Date();viewYear=now.getFullYear();viewMonth=now.getMonth()+1;}
  lastToday=todayKey;
  if(!editingId) remDateEl.value=selectedKey;
  monthLabelEl.textContent = `${viewYear}年${viewMonth}月`;
  btnFocusEl.classList.toggle('active', focusActive);
  btnFocusEl.textContent = focusActive ? '退出专注' : '专注';
  focusHintEl.classList.toggle('hidden', !focusActive);

  const first = new Date(viewYear, viewMonth - 1, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(viewYear, viewMonth - 1, 1 - offset);

  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = fmtKey(d);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-cell';
    if (d.getMonth() + 1 !== viewMonth) btn.classList.add('out');
    if (d.getDay() === 0 || d.getDay() === 6) btn.classList.add('wknd');
    if (key === todayKey) btn.classList.add('today');
    if (key === selectedKey) btn.classList.add('selected');

    const num = document.createElement('span');
    num.className = 'd-num';
    num.textContent = String(d.getDate());
    const lun = document.createElement('span');
    lun.className = 'd-lunar';
    lun.textContent = lunarOf(d);
    btn.append(num, lun);

    btn.setAttribute('aria-label', `${key}${key === todayKey ? ' 今天' : ''}`);
    btn.setAttribute('aria-selected',String(key===selectedKey));
    if (dayReminders(key).some((r)=>!r.done)) {
      const dot = document.createElement('span');
      dot.className = 'd-dot';
      btn.appendChild(dot);
    }
    btn.addEventListener('click', () => {
      selectedKey = key;
      weekMode=false;document.getElementById('weekToggle').setAttribute('aria-pressed','false');
      if (d.getMonth() + 1 !== viewMonth || d.getFullYear() !== viewYear) {
        viewYear = d.getFullYear();
        viewMonth = d.getMonth() + 1;
      }
      render();
    });
    cells.push(btn);
  }
  calGridEl.replaceChildren(...cells);

  selectedLabelEl.textContent = selectedKey === todayKey ? `今天 · ${selectedKey}` : selectedKey;
  const dayRems = [];
  const base=new Date(`${weekMode ? todayKey : selectedKey}T12:00:00`);
  for(let i=0;i<(weekMode ? 7 : 1);i++){const day=new Date(base);day.setDate(day.getDate()+i);dayRems.push(...dayReminders(fmtKey(day)));}
  if(weekMode) selectedLabelEl.textContent='未来 7 天';
  if (!dayRems.length) {
    remListEl.innerHTML = '<div class="rem-empty">暂无日程</div>';
  } else {
    remListEl.replaceChildren(
      ...dayRems.map((r) => {
        const row = document.createElement('div');
        row.className = r.done ? 'rem-item done' : 'rem-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'rem-check';
        cb.checked = Boolean(r.done);
        cb.setAttribute('aria-label', `完成 ${r.title}`);
        cb.addEventListener('change', async () => {
          const d=await mutate(()=>window.calendarPopup.toggleReminder(r.id,r.occurrenceKey));
          if(!d || d.saveError) cb.checked=Boolean(r.done);
        });
        row.appendChild(cb);
        if (r.time) {
          const t = document.createElement('span');
          t.className = 'rem-badge';
          t.textContent = r.time;
          row.appendChild(t);
        }
        const txt = document.createElement('span');
        txt.className = 'rem-text';
        txt.textContent = r.title;
        txt.title = r.title;
        if (weekMode || r.repeat) {const label=document.createElement('span');label.className='rem-badge';label.textContent=`${weekMode ? `${r.occurrenceKey.slice(5)} ` : ''}${({daily:'每日',weekly:'每周',monthly:'每月'})[r.repeat] || ''}`;row.append(label);}
        const edit=document.createElement('button');edit.type='button';edit.className='rem-edit';edit.textContent='编辑';edit.setAttribute('aria-label',`编辑 ${r.title}${r.repeat ? '（整个系列）' : ''}`);
        edit.addEventListener('click',()=>{if(saving) return;editingId=r.id;remDateEl.value=r.dateKey;remTimeEl.value=r.time || '';remInputEl.value=r.title;repeatEl.value=r.repeat || '';cancelEditEl.classList.remove('hidden');submitEl.textContent='保存';remInputEl.focus();showStatus(r.repeat ? '编辑重复系列' : '');});
        const snooze=document.createElement('button');snooze.type='button';snooze.className='rem-snooze';snooze.textContent='稍后';snooze.title='10 分钟后提醒';
        snooze.hidden=r.done || new Date(`${r.occurrenceKey}T${r.time || '09:00'}:00`).getTime()>Date.now();
        snooze.addEventListener('click',()=>mutate(()=>window.calendarPopup.snoozeReminder(r.id,r.occurrenceKey)));
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'rem-del';
        del.textContent = '×';
        del.setAttribute('aria-label', '删除日程');
        del.title=r.repeat ? '删除此系列' : '删除';
        del.addEventListener('click', async () => {
          const d=await mutate(()=>window.calendarPopup.deleteReminder(r.id));
          if(d && !d.saveError && editingId===r.id) resetEdit();
        });
        row.append(txt, edit, snooze, del);
        return row;
      })
    );
  }
}

function applyServerData(data) {
  if (!data) return;
  if (Array.isArray(data.reminders)) reminders = data.reminders;
  if (typeof data.focusActive === 'boolean') focusActive = data.focusActive;
  showStatus(data.saveError || '');
  undoEl.disabled=!data.canUndo;
  clearTimeout(undoTimer);if(data.canUndo) undoTimer=setTimeout(()=>{undoEl.disabled=true;},Math.max(0,data.undoUntil-Date.now()));
  summaryEl.textContent=data.focusSummary || '';summaryEl.classList.toggle('hidden',!data.focusSummary);
  render();
}
function syncSelectedMonth() {
  const day=Number(selectedKey.slice(-2)) || 1;
  selectedKey=fmtKey(new Date(viewYear,viewMonth-1,Math.min(day,new Date(viewYear,viewMonth,0).getDate())));
  weekMode=false;document.getElementById('weekToggle').setAttribute('aria-pressed','false');
}

document.getElementById('prevMonth').addEventListener('click', () => {
  viewMonth -= 1;
  if (viewMonth < 1) { viewMonth = 12; viewYear -= 1; }
  syncSelectedMonth();
  render();
});
document.getElementById('nextMonth').addEventListener('click', () => {
  viewMonth += 1;
  if (viewMonth > 12) { viewMonth = 1; viewYear += 1; }
  syncSelectedMonth();
  render();
});
document.getElementById('btnToday').addEventListener('click', () => {
  const n = new Date();
  viewYear = n.getFullYear();
  viewMonth = n.getMonth() + 1;
  selectedKey = fmtKey(n);
  weekMode=false;document.getElementById('weekToggle').setAttribute('aria-pressed','false');
  render();
});
btnFocusEl.addEventListener('click', () => window.calendarPopup && window.calendarPopup.action('toggleFocus'));
document.getElementById('btnWinNotif').addEventListener('click', () => window.calendarPopup && window.calendarPopup.action('openNotifications'));

remInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (e.isComposing || e.keyCode === 229) return;
    remFormEl.requestSubmit();
  }
});
remFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = remInputEl.value.trim();
  if (!title || !window.calendarPopup) return;
  if(saving || !remDateEl.value) return;
  const payload={dateKey:remDateEl.value,time:remTimeEl.value || '',title,repeat:repeatEl.value};
  const d=await mutate(()=>editingId ? window.calendarPopup.editReminder(editingId,payload) : window.calendarPopup.addReminder(payload));
  if(d && !d.saveError) {
    selectedKey=payload.dateKey;const date=new Date(`${selectedKey}T12:00:00`);viewYear=date.getFullYear();viewMonth=date.getMonth()+1;
    resetEdit();
    remInputEl.value = '';
    remTimeEl.value = '';
    repeatEl.value='';render();remInputEl.focus();
  }
});
cancelEditEl.addEventListener('click',()=>{resetEdit();remInputEl.value='';remTimeEl.value='';repeatEl.value='';render();});
undoEl.addEventListener('click',()=>mutate(()=>window.calendarPopup.undo()));
document.getElementById('calendarSettings').addEventListener('click',()=>window.calendarPopup.action('settings'));
document.getElementById('weekToggle').addEventListener('click',()=>{weekMode=!weekMode;document.getElementById('weekToggle').setAttribute('aria-pressed',String(weekMode));render();});
remDateEl.addEventListener('change',()=>{if(!editingId && remDateEl.value){selectedKey=remDateEl.value;const d=new Date(`${selectedKey}T12:00:00`);viewYear=d.getFullYear();viewMonth=d.getMonth()+1;render();}});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && window.calendarPopup) window.calendarPopup.hide();
});

render();
if (window.calendarPopup) {
  window.calendarPopup.onData(applyServerData);
  if (window.calendarPopup.onAppearance) {
    window.calendarPopup.onAppearance((a) => {
      if (window.applyGlassTokens) window.applyGlassTokens(a);
    });
  }
  window.calendarPopup.onVisible((v) => {cardEl.classList.toggle('in',Boolean(v));clearTimeout(midnightTimer);if(v){render();scheduleMidnightRefresh();}});
  window.calendarPopup.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.calendarPopup.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
  window.calendarPopup.getData().then(applyServerData);
}
