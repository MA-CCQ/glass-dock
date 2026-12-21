'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createWindhawkIntegration,
  compareVersions,
  normalizeProcessSnapshot,
} = require('../lib/windhawk-integration');
const { getStatusPath } = require('../lib/windhawk-bridge');

const NOW = Date.now();
const REG_OUTPUT = [
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Windhawk',
  '    DisplayName    REG_SZ    Windhawk v1.7.3',
  '    DisplayVersion    REG_SZ    1.7.3',
  '    InstallLocation    REG_SZ    C:\\Program Files\\Windhawk',
  '    DisplayIcon    REG_SZ    C:\\Program Files\\Windhawk\\windhawk.exe',
].join('\r\n');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dewdock-windhawk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTheme(dir, revision) {
  const themePath = path.join(dir, 'windhawk', 'theme.json');
  fs.mkdirSync(path.dirname(themePath), { recursive: true });
  fs.writeFileSync(themePath, JSON.stringify({ schema: 'dewdock.windhawk-theme', version: 1, revision }));
}

function writeStatus(dir, target, overrides = {}) {
  const statusPath = getStatusPath(dir, target);
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  const base = {
    schema: 'dewdock.windhawk-status',
    version: 1,
    target,
    modVersion: '0.1.0',
    build: 26300,
    pid: 1234,
    startedAt: new Date(NOW - 10000).toISOString(),
    lastSeenAt: new Date(NOW).toISOString(),
    appliedRevision: 5,
    state: 'active',
    error: '',
  };
  fs.writeFileSync(statusPath, JSON.stringify({ ...base, ...overrides }));
}

function makeIntegration(dir, processes, options = {}) {
  return createWindhawkIntegration({
    dataDir: dir,
    env: {},
    now: () => NOW,
    execFileSync: options.installed === false
      ? () => { throw new Error('not found'); }
      : () => REG_OUTPUT,
    probe: async () => processes,
  });
}

const ALL_RUNNING = [
  { name: 'StartMenuExperienceHost', pid: 111, suspended: false },
  { name: 'explorer', pid: 222, suspended: false },
];

test('detects installed Windhawk version from the uninstall registry', () => {
  const dir = tempDir(test);
  const integration = makeIntegration(dir, ALL_RUNNING);
  const state = integration.getWindhawkState({});
  assert.equal(state.installed, true);
  assert.equal(state.version, '1.7.3');
  assert.equal(state.source, 'registry');
  assert.equal(state.installLocation, 'C:\\Program Files\\Windhawk');
  assert.equal(state.targets.startMenu.status, 'detecting');
});

test('reports installed=false when neither registry nor install path is present', () => {
  const dir = tempDir(test);
  const integration = makeIntegration(dir, ALL_RUNNING, { installed: false });
  const state = integration.getWindhawkState({});
  assert.equal(state.installed, false);
  assert.equal(state.version, '');
});

test('aggregates active and pending heartbeats against the theme revision', async () => {
  const dir = tempDir(test);
  writeTheme(dir, 5);
  writeStatus(dir, 'startMenu', { appliedRevision: 5 });
  writeStatus(dir, 'explorer', { appliedRevision: 4 });
  const integration = makeIntegration(dir, ALL_RUNNING);
  const state = await integration.refreshWindhawk({
    force: true,
    config: { windhawkStyleEnabled: true, windhawkStartMenu: true, windhawkExplorer: true },
  });
  assert.equal(state.targets.startMenu.status, 'active');
  assert.equal(state.targets.startMenu.enabled, true);
  assert.equal(state.targets.explorer.status, 'pending');
  assert.equal(state.targets.explorer.pending, true);
  assert.equal(state.themeRevision, 5);
  assert.equal(state.processKnown, true);
});

test('does not treat a missing heartbeat as an error when the target process is not running', async () => {
  const dir = tempDir(test);
  writeTheme(dir, 5);
  const integration = makeIntegration(dir, []);
  const state = await integration.refreshWindhawk({ force: true, config: {} });
  assert.equal(state.targets.startMenu.status, 'inactive');
  assert.equal(state.targets.explorer.status, 'inactive');
  assert.equal(state.targets.startMenu.heartbeat, false);
});

test('reports missing heartbeat when the target process is running but no mod wrote status', async () => {
  const dir = tempDir(test);
  writeTheme(dir, 5);
  const integration = makeIntegration(dir, ALL_RUNNING);
  const state = await integration.refreshWindhawk({ force: true, config: {} });
  assert.equal(state.targets.startMenu.status, 'missing');
  assert.equal(state.targets.explorer.status, 'missing');
});

test('distinguishes suspended targets (inactive) from stale running targets (unresponsive)', async () => {
  const dir = tempDir(test);
  writeTheme(dir, 5);
  const old = new Date(NOW - 120000).toISOString();
  writeStatus(dir, 'startMenu', { lastSeenAt: old, appliedRevision: 5 });
  writeStatus(dir, 'explorer', { lastSeenAt: old, appliedRevision: 5 });
  const integration = makeIntegration(dir, [
    { name: 'StartMenuExperienceHost', pid: 111, suspended: true },
    { name: 'explorer', pid: 222, suspended: false },
  ]);
  const state = await integration.refreshWindhawk({ force: true, config: {} });
  assert.equal(state.targets.startMenu.status, 'inactive');
  assert.equal(state.targets.explorer.status, 'unresponsive');
  assert.equal(state.targets.explorer.stale, true);
});

test('surfaces explicit mod error and unsupported states without hiding them', async () => {
  const dir = tempDir(test);
  writeTheme(dir, 5);
  writeStatus(dir, 'startMenu', { state: 'error', error: 'boom' });
  writeStatus(dir, 'explorer', { state: 'unsupported-build', build: 99999 });
  const integration = makeIntegration(dir, ALL_RUNNING);
  let state = await integration.refreshWindhawk({ force: true, config: {} });
  assert.equal(state.targets.startMenu.status, 'error');
  assert.equal(state.targets.startMenu.error, 'boom');
  assert.equal(state.targets.explorer.status, 'unsupported-build');

  writeStatus(dir, 'startMenu', { state: 'disabled' });
  writeStatus(dir, 'explorer', { state: 'no-theme' });
  state = await integration.refreshWindhawk({ force: true, config: {} });
  assert.equal(state.targets.startMenu.status, 'disabled');
  assert.equal(state.targets.explorer.status, 'no-theme');
});

test('flags a heartbeat from a mod older than the minimum supported version', async () => {
  const dir = tempDir(test);
  writeTheme(dir, 5);
  writeStatus(dir, 'startMenu', { modVersion: '0.0.9' });
  writeStatus(dir, 'explorer');
  const integration = makeIntegration(dir, ALL_RUNNING);
  const state = await integration.refreshWindhawk({ force: true, config: {} });
  assert.equal(state.targets.startMenu.status, 'version-unsupported');
  assert.equal(state.targets.explorer.status, 'active');
});

test('normalizes process lists and compares semantic versions', () => {
  const snapshot = normalizeProcessSnapshot([
    { name: 'StartMenuExperienceHost', pid: 1, suspended: true },
    { name: 'explorer', pid: 2, suspended: true },
    { name: 'explorer', pid: 3, suspended: false },
  ], NOW);
  assert.equal(snapshot.startMenu.suspended, true);
  assert.equal(snapshot.explorer.suspended, false);
  assert.deepEqual(snapshot.explorer.pids, [2, 3]);
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.0.9', '0.1.0'), -1);
  assert.equal(compareVersions('0.2.0', '0.1.0'), 1);
});