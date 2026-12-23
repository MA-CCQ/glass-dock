'use strict';

// 月历构建（含农历日期）、日程 CRUD 与专注模式联动提醒的纯逻辑模块
const LUNAR_DAYS = [
  '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];

let lunarFmt = null;
try {
  lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'short', day: 'numeric' });
} catch {}

function formatDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getLunarLabel(date) {
  if (!lunarFmt) return '';
  try {
    const parts = lunarFmt.formatToParts(date);
    const dayPart = parts.find((p) => p.type === 'day');
    const monthPart = parts.find((p) => p.type === 'month');
    const dNum = dayPart ? parseInt(dayPart.value, 10) : 0;
    if (dNum === 1 && monthPart) return monthPart.value;
    if (dNum >= 1 && dNum <= 30) return LUNAR_DAYS[dNum];
    return '';
  } catch {
    return '';
  }
}

// 生成周一为首日的 6×7 月历网格
function buildMonthGrid(year, month, today = new Date()) {
  const y = Number(year);
  const m = Number(month); // 1..12
  const first = new Date(y, m - 1, 1);
  const firstWeekdayMon = (first.getDay() + 6) % 7; // 0 = Mon .. 6 = Sun
  const start = new Date(y, m - 1, 1 - firstWeekdayMon);
  const todayKey = formatDateKey(today);
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = formatDateKey(d);
    const wd = d.getDay();
    cells.push({
      dateKey: key,
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      inMonth: d.getMonth() + 1 === m && d.getFullYear() === y,
      isToday: key === todayKey,
      isWeekend: wd === 0 || wd === 6,
      lunar: getLunarLabel(d),
    });
  }
  return cells;
}

function normalizeReminders(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && typeof r === 'object' && typeof r.dateKey === 'string' && typeof r.title === 'string')
    .map((r) => ({
      id: String(r.id || `${r.dateKey}-${Math.random().toString(36).slice(2, 8)}`),
      dateKey: r.dateKey.trim(),
      time: typeof r.time === 'string' && /^\d{2}:\d{2}$/.test(r.time.trim()) ? r.time.trim() : '',
      title: r.title.trim().slice(0, 120),
      done: Boolean(r.done),
      notifiedAt: typeof r.notifiedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.notifiedAt.trim()) ? r.notifiedAt.trim() : '',
      repeat: ['daily', 'weekly', 'monthly'].includes(r.repeat) ? r.repeat : '',
      doneDates: Array.isArray(r.doneDates) ? r.doneDates.filter(validDateKey).slice(-400) : [],
    }))
    .filter((r) => validDateKey(r.dateKey) && (!r.time || /^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) && r.title.length > 0);
}
function validDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y,m,d] = key.split('-').map(Number);
  return y >= 100 && formatDateKey(new Date(y,m-1,d)) === key;
}
function occursOn(r, key) {
  if (key < r.dateKey) return false;
  if (!r.repeat) return r.dateKey === key;
  if (r.repeat === 'daily') return true;
  const a = new Date(`${r.dateKey}T12:00:00`), b = new Date(`${key}T12:00:00`);
  if (r.repeat === 'weekly') return a.getDay() === b.getDay();
  return b.getDate() === Math.min(a.getDate(), new Date(b.getFullYear(), b.getMonth()+1, 0).getDate());
}
function remindersForDate(list, key) { return normalizeReminders(list).filter((r) => occursOn(r,key)).map((r) => ({...r, done: r.repeat ? r.doneDates.includes(key) : r.done})); }
function editReminder(list, id, patch = {}) {
  return normalizeReminders(list.map((r) => {
    if (r.id !== id) return r;
    const timingChanged=['dateKey','time','repeat'].some((key)=>Object.hasOwn(patch,key) && (patch[key] || '')!==(r[key] || ''));
    const next = {...r, ...patch, id: r.id, notifiedAt: timingChanged ? '' : r.notifiedAt};
    if (!validDateKey(String(next.dateKey || '')) || !String(next.title || '').trim() || (next.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time))) return r;
    return next;
  }));
}
function snoozeReminder(list, id, now = new Date(), minutes = 10, occurrenceKey = formatDateKey(now)) {
  const target = new Date(now.getTime()+minutes*60000);
  const original = list.find((r) => r.id === id);
  if (!original) return normalizeReminders(list);
  const patch = {dateKey: formatDateKey(target), time: `${String(target.getHours()).padStart(2,'0')}:${String(target.getMinutes()).padStart(2,'0')}`, done: false};
  if (original.repeat) return addReminder(list.map((r) => r.id === id && occurrenceKey === formatDateKey(now) ? {...r,notifiedAt:formatDateKey(now)} : r), {...original,...patch,repeat:''});
  return editReminder(list,id,patch);
}

function addReminder(list, { dateKey, time = '', title = '', repeat = '' }) {
  const cleanTitle = String(title || '').trim().slice(0, 120);
  const cleanDate = String(dateKey || '').trim();
  const cleanTime = /^\d{2}:\d{2}$/.test(String(time || '').trim()) ? String(time).trim() : '';
  if (!cleanTitle || !validDateKey(cleanDate) || (cleanTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime))) return normalizeReminders(list);
  const next = normalizeReminders(list);
  next.push({
    id: `rem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    dateKey: cleanDate,
    time: cleanTime,
    title: cleanTitle,
    done: false,
    repeat: ['daily','weekly','monthly'].includes(repeat) ? repeat : '',
  });
  next.sort((a, b) => a.dateKey.localeCompare(b.dateKey) || (a.time || '99:99').localeCompare(b.time || '99:99'));
  return next;
}

function toggleReminder(list, id, dateKey = formatDateKey()) {
  return normalizeReminders(list).map((r) => {
    if (r.id !== String(id)) return r;
    if (r.repeat) return {...r, done: false, doneDates: r.doneDates.includes(dateKey) ? r.doneDates.filter((d) => d !== dateKey) : [...r.doneDates,dateKey]};
    return {...r,done: !r.done};
  });
}

function deleteReminder(list, id) {
  return normalizeReminders(list).filter((r) => r.id !== String(id));
}

function markRemindersNotified(list, ids, dateKey) {
  const idSet = ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []);
  if (!idSet.size || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))) return normalizeReminders(list);
  return normalizeReminders(list).map((r) => (idSet.has(r.id) ? { ...r, notifiedAt: dateKey } : r));
}

function dueRemindersForNow(list, now = new Date(), notifiedIds = new Set(), focusActive = false, opts = {}) {
  if (focusActive) return [];
  const dateKey = formatDateKey(now);
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const allDayTime = typeof opts.allDayTime === 'string' && /^\d{2}:\d{2}$/.test(opts.allDayTime) ? opts.allDayTime : '09:00';
  return normalizeReminders(list).filter((r) => {
    if ((r.repeat ? r.doneDates.includes(dateKey) : r.done) || !occursOn(r,dateKey)) return false;
    if (notifiedIds.has(r.id) || r.notifiedAt === dateKey) return false;
    if (!r.time) return hhmm >= allDayTime;
    return r.time <= hhmm;
  });
}
function missedRemindersDuringFocus(list, startedAt, endedAt = Date.now()) {
  const start=Number(startedAt),end=Number(endedAt);
  if(!Number.isFinite(start) || !Number.isFinite(end) || end<start)return [];
  const missed=[];
  const day=new Date(Math.max(start,end-31*86400000));day.setHours(0,0,0,0);
  for(;day.getTime()<=end;day.setDate(day.getDate()+1)){
    const key=formatDateKey(day);
    for(const r of remindersForDate(list,key)){
      const dueAt=new Date(`${key}T${r.time || '09:00'}:00`).getTime();
      if(!r.done && r.notifiedAt!==key && dueAt>=start && dueAt<=end)missed.push({...r,dateKey:key});
    }
  }
  return missed;
}

module.exports = {
  formatDateKey,
  getLunarLabel,
  buildMonthGrid,
  normalizeReminders,
  addReminder,
  toggleReminder,
  deleteReminder,
  markRemindersNotified,
  dueRemindersForNow,
  validDateKey, occursOn, remindersForDate, editReminder, snoozeReminder,
  missedRemindersDuringFocus,
};
