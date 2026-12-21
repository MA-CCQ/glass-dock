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
  monthLabelEl.textContent = `${viewYear}年${viewMonth}月`;
  btnFocusEl.classList.toggle('active', focusActive);
  btnFocusEl.textContent = focusActive ? '退出专注' : '专注';
  focusHintEl.classList.toggle('hidden', !focusActive);

  const remDates = new Set(reminders.filter((r) => !r.done).map((r) => r.dateKey));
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

    if (remDates.has(key)) {
      const dot = document.createElement('span');
      dot.className = 'd-dot';
      btn.appendChild(dot);
    }
    btn.addEventListener('click', () => {
      selectedKey = key;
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
  const dayRems = reminders.filter((r) => r.dateKey === selectedKey);
  if (!dayRems.length) {
    remListEl.innerHTML = '<div class="rem-empty">当日暂无日程，在下方输入快速添加</div>';
  } else {
    remListEl.replaceChildren(
      ...dayRems.map((r) => {
        const row = document.createElement('div');
        row.className = r.done ? 'rem-item done' : 'rem-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'rem-check';
        cb.checked = Boolean(r.done);
        cb.addEventListener('change', async () => {
          if (window.calendarPopup) {
            const d = await window.calendarPopup.toggleReminder(r.id);
            applyServerData(d);
          }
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
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'rem-del';
        del.textContent = '×';
        del.setAttribute('aria-label', '删除日程');
        del.addEventListener('click', async () => {
          if (window.calendarPopup) {
            const d = await window.calendarPopup.deleteReminder(r.id);
            applyServerData(d);
          }
        });
        row.append(txt, del);
        return row;
      })
    );
  }
}

function applyServerData(data) {
  if (!data) return;
  if (Array.isArray(data.reminders)) reminders = data.reminders;
  if (typeof data.focusActive === 'boolean') focusActive = data.focusActive;
  render();
}

document.getElementById('prevMonth').addEventListener('click', () => {
  viewMonth -= 1;
  if (viewMonth < 1) { viewMonth = 12; viewYear -= 1; }
  render();
});
document.getElementById('nextMonth').addEventListener('click', () => {
  viewMonth += 1;
  if (viewMonth > 12) { viewMonth = 1; viewYear += 1; }
  render();
});
document.getElementById('btnToday').addEventListener('click', () => {
  const n = new Date();
  viewYear = n.getFullYear();
  viewMonth = n.getMonth() + 1;
  selectedKey = fmtKey(n);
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
  const d = await window.calendarPopup.addReminder({ dateKey: selectedKey, time: remTimeEl.value || '', title });
  remInputEl.value = '';
  remTimeEl.value = '';
  applyServerData(d);
});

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
  window.calendarPopup.onVisible((v) => cardEl.classList.toggle('in', Boolean(v)));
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
