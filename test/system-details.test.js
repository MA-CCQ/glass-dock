'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  friendlyMediaSource,
  formatDuration,
  formatBytesPerSec,
  isVirtualNetworkAdapter,
  parseSystemDetailsPayload,
} = require('../lib/system-details');

test('friendlyMediaSource maps common media apps cleanly', () => {
  assert.equal(friendlyMediaSource('cloudmusic.exe'), '网易云音乐');
  assert.equal(friendlyMediaSource('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'), 'Spotify');
  assert.equal(friendlyMediaSource('MSEdge'), 'Edge');
  assert.equal(friendlyMediaSource(''), '');
});

test('formatDuration and formatBytesPerSec format human-readable values', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(185), '3:05');
  assert.equal(formatBytesPerSec(512), '512 B/s');
  assert.equal(formatBytesPerSec(15360), '15.0 KB/s');
  assert.equal(formatBytesPerSec(2 * 1024 * 1024), '2.00 MB/s');
});

test('parseSystemDetailsPayload ranks processes and computes network throughput delta', () => {
  const sample1 = {
    procs: [
      { pid: 100, name: 'chrome', ws: 512 * 1024 * 1024, cpu: 10.0 },
      { pid: 200, name: 'code', ws: 1024 * 1024 * 1024, cpu: 5.0 },
    ],
    rxBytes: 10000,
    txBytes: 2000,
    totalMem: 16 * 1024 * 1024 * 1024,
    freeMem: 8 * 1024 * 1024 * 1024,
  };
  const first = parseSystemDetailsPayload(sample1, null, 1000);
  assert.equal(first.snapshot.topByMem[0].name, 'code');
  assert.equal(first.snapshot.topByMem[0].memMB, 1024);
  assert.equal(first.snapshot.memPercent, 50);

  const sample2 = {
    procs: [
      { pid: 100, name: 'chrome', ws: 512 * 1024 * 1024, cpu: 14.0 },
      { pid: 200, name: 'code', ws: 1024 * 1024 * 1024, cpu: 5.2 },
    ],
    rxBytes: 110000,
    txBytes: 12000,
    totalMem: 16 * 1024 * 1024 * 1024,
    freeMem: 8 * 1024 * 1024 * 1024,
  };
  const second = parseSystemDetailsPayload(sample2, first.nextState, 3000);
  assert.equal(second.snapshot.netRxBps, 50000);
  assert.equal(second.snapshot.netTxBps, 5000);
  assert.equal(second.snapshot.topByCpu[0].name, 'chrome');
  assert.ok(second.snapshot.topByCpu[0].cpuPct > 0);
});

test('snapshot separates committed private bytes from working set, and ignores reused PID cpu deltas', () => {
  const processInfo = { pid: 321, name: 'app', privateBytes: 2 * 1048576, ws: 3 * 1048576 };
  const prev = parseSystemDetailsPayload({procs:[{...processInfo, started:'638900000000000001',cpu:1}]},null,1000);
  const curr = parseSystemDetailsPayload({procs:[{...processInfo, started:'638900000000000002',cpu:20}]},prev.nextState,3000);
  const [proc] = curr.snapshot.processes;
  assert.equal(proc.cpuPct,0);
  assert.equal(proc.privateMB,2);
  assert.equal(proc.memMB,3);
  assert.equal(curr.snapshot.at,3000);
});

test('isVirtualNetworkAdapter filters VPN/tunnel/virtual adapters while keeping physical NICs', () => {
  assert.equal(isVirtualNetworkAdapter('WLAN', 'Intel(R) Wi-Fi 6E AX211 160MHz', 'Wireless80211'), false);
  assert.equal(isVirtualNetworkAdapter('以太网', 'Realtek PCIe GbE Family Controller', 'Ethernet'), false);
  assert.equal(isVirtualNetworkAdapter('FlClash', 'Wintun Userspace Tunnel', 'Tunnel'), true);
  assert.equal(isVirtualNetworkAdapter('vEthernet (WSL)', 'Hyper-V Virtual Ethernet Adapter', 'Ethernet'), true);
  assert.equal(isVirtualNetworkAdapter('VMware Network Adapter VMnet8', '', 'Ethernet'), true);
});
