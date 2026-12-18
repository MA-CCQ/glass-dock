'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatDateKey,
  buildMonthGrid,
  addReminder,
  toggleReminder,
  deleteReminder,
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

test('reminder CRUD sorts by time and dueRemindersForNow respects Focus Mode DND', () => {
  let list = [];
  list = addReminder(list, { dateKey: '2026-12-18', time: '16:30', title: '评审会议' });
  list = addReminder(list, { dateKey: '2026-12-18', time: '09:00', title: '站会' });
  assert.equal(list.length, 2);
  assert.equal(list[0].title, '站会');

  const now = new Date(2026, 11, 18, 16, 30, 0);
  const notified = new Set();
  // Suppressed while focus mode is active
  assert.equal(dueRemindersForNow(list, now, notified, true).length, 0);
  // Fires when focus mode is off
  const due = dueRemindersForNow(list, now, notified, false);
  assert.equal(due.length, 1);
  assert.equal(due[0].title, '评审会议');
  notified.add(due[0].id);
  assert.equal(dueRemindersForNow(list, now, notified, false).length, 0);

  // Toggle done & delete
  list = toggleReminder(list, list[0].id);
  assert.equal(list[0].done, true);
  list = deleteReminder(list, list[0].id);
  assert.equal(list.length, 1);
  assert.equal(formatDateKey(now), '2026-12-18');
});
