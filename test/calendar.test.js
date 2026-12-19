'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatDateKey,
  buildMonthGrid,
  addReminder,
  toggleReminder,
  deleteReminder,
  markRemindersNotified,
  dueRemindersForNow,
} = require('../lib/calendar');

test('buildMonthGrid builds a 42-cell Monday-first calendar grid with today and weekend flags', () => {
  const today = new Date(2026, 11, 18); // 2026-12-18 (Friday)
  const cells = buildMonthGrid(2026, 12, today);
  assert.equal(cells.length, 42);
  // 2026-12-01 is Tuesday, so index 0 is Monday 2026-11-30
  assert.equal(cells[0].dateKey, '2026-11-30');
  assert.equal(cells[0].inMonth, false);
  assert.equal(cells[1].dateKey, '2026-12-01');
  assert.equal(cells[1].inMonth, true);
  const todayCell = cells.find((c) => c.dateKey === '2026-12-18');
  assert.equal(todayCell.isToday, true);
  assert.equal(todayCell.isWeekend, false);
  const satCell = cells.find((c) => c.dateKey === '2026-12-19');
  assert.equal(satCell.isWeekend, true);
});

test('reminder CRUD sorts by time and dueRemindersForNow defers during Focus Mode and catches up after', () => {
  let list = [];
  list = addReminder(list, { dateKey: '2026-12-18', time: '16:30', title: '评审会议' });
  list = addReminder(list, { dateKey: '2026-12-18', time: '09:00', title: '站会' });
  list = addReminder(list, { dateKey: '2026-12-18', time: '', title: '提交周报' });
  assert.equal(list.length, 3);
  assert.equal(list[0].title, '站会');

  const nowAtMeeting = new Date(2026, 11, 18, 16, 30, 0);
  const notified = new Set();
  // 专注模式下暂缓且不丢失
  assert.equal(dueRemindersForNow(list, nowAtMeeting, notified, true).length, 0);

  // 专注模式在 16:35 结束后，仍能补发 09:00、16:30 以及全天提醒
  const afterFocus = new Date(2026, 11, 18, 16, 35, 0);
  const due = dueRemindersForNow(list, afterFocus, notified, false);
  assert.equal(due.length, 3);
  assert.deepEqual(due.map((r) => r.title), ['站会', '评审会议', '提交周报']);

  // 持久化 notifiedAt 后，即使内存 Set 清空（模拟重启）也不会同日重复触发
  list = markRemindersNotified(list, due.map((r) => r.id), '2026-12-18');
  assert.equal(dueRemindersForNow(list, afterFocus, new Set(), false).length, 0);

  // Toggle done & delete
  list = toggleReminder(list, list[0].id);
  assert.equal(list[0].done, true);
  list = deleteReminder(list, list[0].id);
  assert.equal(list.length, 2);
  assert.equal(formatDateKey(nowAtMeeting), '2026-12-18');
});
