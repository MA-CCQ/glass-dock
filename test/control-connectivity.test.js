'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBluetoothDevices, parseControlState } = require('../lib/control-center');
test('same-name Bluetooth devices remain separate unless hardware identity agrees', () => {
  const devices = parseBluetoothDevices([
    { name: '同名鼠标', instanceId: 'BTHENUM\\DEV_112233445566', connected: true },
    { name: '同名鼠标', instanceId: 'BTHLE\\DEV_112233445566', battery: 15 },
    { name: '同名鼠标', instanceId: 'BTHENUM\\DEV_AABBCCDDEEFF', connected: true },
    { name: '无标识设备' }, { name: '无标识设备' },
  ]);
  assert.equal(devices.length, 4);
  const first = devices.find((item) => item.id === '112233445566');
  assert.equal(first.instanceIds.length, 2);
  assert.equal(first.battery, 15);
});
test('Wi-Fi info preserves local link details and degrades missing measurements honestly', () => {
  const data = parseControlState({ wifiInfo: { adapter: 'Wi-Fi', connected: true, ipv4: ['192.168.1.2', null, 'malformed'], linkSpeedMbps: 866.6 } });
  assert.deepEqual(data.wifiInfo.ipv4, ['192.168.1.2']);
  assert.equal(data.wifiInfo.linkSpeedMbps, 867);
  assert.equal(data.wifiInfo.connected, true);
  assert.equal(parseControlState({ wifiInfo: { linkSpeedMbps: -1 } }).wifiInfo.linkSpeedMbps, null);
  assert.equal(parseControlState({ wifiInfo: null }).wifiInfo, null);
});
