'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  reorderArray,
  resolveDropSlot,
  isUnpinGesture,
  clampInsertIndex,
} = require('../lib/dock-reorder');

test('reorderArray moves items cleanly and ignores invalid or no-op moves', () => {
  const list = ['A', 'B', 'C', 'D'];
  assert.deepEqual(reorderArray(list, 0, 2), ['B', 'C', 'A', 'D']);
  assert.deepEqual(reorderArray(list, 3, 1), ['A', 'D', 'B', 'C']);
  assert.deepEqual(reorderArray(list, 1, 1), ['A', 'B', 'C', 'D']);
  assert.deepEqual(reorderArray(list, -1, 2), ['A', 'B', 'C', 'D']);
  assert.deepEqual(reorderArray(list, 0, 99), ['A', 'B', 'C', 'D']);
  // original list untouched
  assert.deepEqual(list, ['A', 'B', 'C', 'D']);
});

test('resolveDropSlot computes insertBeforeIndex, targetIndex, and no-op self slots', () => {
  const midpoints = [100, 180, 260, 340];
  // Dragging index 1 (midpoint 180)
  assert.deepEqual(resolveDropSlot(midpoints, 50, 1), { insertBeforeIndex: 0, targetIndex: 0, isNoOp: false });
  assert.deepEqual(resolveDropSlot(midpoints, 140, 1), { insertBeforeIndex: 1, targetIndex: 1, isNoOp: true });
  assert.deepEqual(resolveDropSlot(midpoints, 220, 1), { insertBeforeIndex: 2, targetIndex: 1, isNoOp: true });
  assert.deepEqual(resolveDropSlot(midpoints, 300, 1), { insertBeforeIndex: 3, targetIndex: 2, isNoOp: false });
  assert.deepEqual(resolveDropSlot(midpoints, 400, 1), { insertBeforeIndex: 4, targetIndex: 3, isNoOp: false });
  // Dropping external item (draggingIndex = -1)
  assert.deepEqual(resolveDropSlot(midpoints, 220, -1), { insertBeforeIndex: 2, targetIndex: 2, isNoOp: false });
});

test('isUnpinGesture and clampInsertIndex handle boundaries safely', () => {
  assert.equal(isUnpinGesture(-52), true);
  assert.equal(isUnpinGesture(-80), true);
  assert.equal(isUnpinGesture(-20), false);
  assert.equal(isUnpinGesture(40), false);
  assert.equal(clampInsertIndex(-3, 5), 0);
  assert.equal(clampInsertIndex(12, 5), 5);
  assert.equal(clampInsertIndex(2, 5), 2);
});
