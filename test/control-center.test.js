'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  clampPercent,
  parseControlState,
  formatBatteryLabel,
  parseWifiNetworks,
  parseBluetoothDevices,
} = require('../lib/control-center');

test('clampPercent bounds numbers safely', () => {
  assert.equal(clampPercent(-12), 0);
  assert.equal(clampPercent(135), 100);
  assert.equal(clampPercent(42.6), 43);
  assert.equal(clampPercent('bad', 50), 50);
});

test('parseControlState normalizes fields and preserves fallbacks', () => {
  const s = parseControlState({
    volume: 120,
    hasVolume: true,
    muted: false,
    brightness: -5,
    hasBrightness: true,
    hasWifi: true,
    wifiOn: true,
    wifiSsid: '  Office-5G  ',
    hasBluetooth: true,
    bluetoothOn: false,
  });
  assert.equal(s.volume, 100);
  assert.equal(s.brightness, 0);
  assert.equal(s.wifiSsid, 'Office-5G');
  assert.equal(s.wifiOn, true);
  assert.equal(s.bluetoothOn, false);
});

test('formatBatteryLabel formats charging, discharging, and desktop states', () => {
  assert.equal(formatBatteryLabel({ hasBattery: false }), '');
  assert.equal(formatBatteryLabel({ hasBattery: true, percent: 100, charging: true }), '100% · 充电中');
  assert.equal(formatBatteryLabel({ hasBattery: true, percent: 64, charging: false }), '电池 64%');
});

test('parseWifiNetworks deduplicates BSSIDs, marks saved/connected, and sorts cleanly', () => {
  const nets = `
SSID 1 : CafeNet
    Authentication : WPA2-Personal
    Signal : 45%
    Band : 2.4 GHz
    Signal : 68%
    Band : 5 GHz
SSID 2 : 2703
    Authentication : WPA2-Personal
    Signal : 72%
SSID 3 : GuestOpen
    Authentication : Open
    Signal : 80%
`;
  const profs = `
    All User Profile : 2703
    All User Profile : CafeNet
`;
  const list = parseWifiNetworks(nets, profs, '2703');
  assert.equal(list.length, 3);
  assert.equal(list[0].ssid, '2703');
  assert.equal(list[0].connected, true);
  assert.equal(list[1].ssid, 'CafeNet');
  assert.equal(list[1].saved, true);
  assert.equal(list[1].signal, 68);
  assert.equal(list[2].ssid, 'GuestOpen');
  assert.equal(list[2].secure, false);
});

test('parseBluetoothDevices merges dual-mode Classic/BLE entries keeping connected status and battery', () => {
  const raw = [
    { name: '麦麦鼠', containerId: 'mouse-container', connected: true, battery: null },
    { name: '麦麦鼠', containerId: 'mouse-container', connected: false, battery: 87 },
    { name: 'K75Lite 5.0', connected: true, battery: 61 },
  ];
  const list = parseBluetoothDevices(raw);
  assert.equal(list.length, 2);
  const phone = list.find((d) => d.name === '麦麦鼠');
  assert.equal(phone.connected, true);
  assert.equal(phone.battery, 87);
  const kb = list.find((d) => d.name === 'K75Lite 5.0');
  assert.equal(kb.kind, 'keyboard');
  assert.equal(kb.battery, 61);
});
