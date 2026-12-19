const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  ensurePinIds,
  makePinnedCopyName,
  canDeletePinnedCopy,
  findPinIndex,
  reorderPinsByRef,
  isDesktopItemPinned,
  isPathAlreadyPinned,
  atomicWriteJson,
  readJsonWithBackup,
  sanitizeLoadedConfig,
} = require('../lib/pin-store');

test('ensurePinIds assigns stable unique IDs and findPinIndex resolves even with filtered missing pins', () => {
  const raw = [
    { name: 'MissingApp', fileName: 'Missing.lnk', path: 'C:\\missing\\a.lnk', kind: 'app' },
    { name: 'Chrome', fileName: 'Chrome.lnk', path: 'C:\\apps\\chrome.lnk', kind: 'app' },
    { name: 'Code', fileName: 'Code.lnk', path: 'C:\\apps\\code.lnk', kind: 'app' },
  ];
  const { pins, changed } = ensurePinIds(raw);
  assert.equal(changed, true);
  assert.equal(new Set(pins.map((p) => p.id)).size, 3);

  // 即使 MissingApp 被过滤掉，按 id 查找 Chrome 依然命中真实下标 1（而非可见下标 0）
  assert.equal(findPinIndex(pins, { id: pins[1].id, index: 0 }), 1);

  // 按 fromId / toId 重排，不会误动被过滤的 MissingApp
  const reordered = reorderPinsByRef(pins, { fromId: pins[2].id, toId: pins[1].id, fromIndex: 1, toIndex: 0 });
  assert.deepEqual(reordered.map((p) => p.name), ['MissingApp', 'Code', 'Chrome']);
});

test('makePinnedCopyName avoids same-name overwrite and canDeletePinnedCopy respects ref-counting', () => {
  const n1 = makePinnedCopyName('App.lnk', 'C:\\Users\\Demo\\Desktop\\App.lnk');
  const n2 = makePinnedCopyName('App.lnk', 'C:\\ProgramData\\Start Menu\\App.lnk');
  assert.notEqual(n1, n2);
  assert.match(n1, /^App__[0-9a-f]{8}\.lnk$/);

  const pinDir = 'C:\\Data\\pinned';
  const shared = { id: 'p1', path: path.join(pinDir, 'Shared.lnk') };
  const otherSame = { id: 'p2', path: path.join(pinDir, 'Shared.lnk') };
  const unique = { id: 'p3', path: path.join(pinDir, 'Unique.lnk') };

  assert.equal(canDeletePinnedCopy([otherSame, unique], shared, pinDir), false);
  assert.equal(canDeletePinnedCopy([unique], otherSame, pinDir), true);
  assert.equal(canDeletePinnedCopy([], { id: 'ext', path: 'C:\\Windows\\notepad.exe' }, pinDir), false);
});

test('isDesktopItemPinned and isPathAlreadyPinned distinguish same-name files from different paths', () => {
  const pinDir = 'C:\\Data\\pinned';
  const pins = [
    { id: 'p1', name: 'Readme', fileName: 'Readme.lnk', path: path.join(pinDir, 'Readme__11111111.lnk'), sourcePath: 'C:\\StartMenu\\Readme.lnk' },
    { id: 'p2', name: 'Legacy', fileName: 'Legacy.lnk', path: path.join(pinDir, 'Legacy.lnk') },
  ];
  assert.equal(isPathAlreadyPinned('C:\\Desktop\\Readme.lnk', pins), false);
  assert.equal(isPathAlreadyPinned('C:\\StartMenu\\Readme.lnk', pins), true);
  assert.equal(isDesktopItemPinned({ fileName: 'Readme.lnk', path: 'C:\\Desktop\\Readme.lnk' }, pins, pinDir), false);
  assert.equal(isDesktopItemPinned({ fileName: 'Legacy.lnk', path: 'C:\\Desktop\\Legacy.lnk' }, pins, pinDir), true);
});

test('atomicWriteJson creates backup and readJsonWithBackup recovers corrupted main config', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-pinstore-'));
  try {
    const cfgPath = path.join(tmpDir, 'config.json');
    atomicWriteJson(cfgPath, { version: 1, pins: [{ id: 'a', path: 'C:\\a.exe' }] });
    atomicWriteJson(cfgPath, { version: 2, pins: [{ id: 'b', path: 'C:\\b.exe' }] });
    assert.equal(fs.existsSync(`${cfgPath}.bak`), true);

    // 破坏主文件，应自动从 .bak 恢复
    fs.writeFileSync(cfgPath, '{ broken json', 'utf8');
    const rec = readJsonWithBackup(cfgPath);
    assert.equal(rec.recoveredFromBackup, true);
    assert.equal(rec.data.version, 1);

    const defaults = {
      initialized: false, includePublicDesktop: true, hideNativeTaskbar: true,
      topbarEnabled: true, reserveTopWorkArea: false, dockAlwaysVisible: false,
      focusPeek: false, preferNativeTray: true, checkUpdates: true,
      suppressOnAnyFullscreen: true, magnifierEnabled: true, onboardingDone: false,
      shortcut: 'Alt+Q', topbarShortcut: 'Alt+Shift+Q', bothBarsShortcut: 'Ctrl+Alt+Q', searchShortcut: 'Alt+Space',
      selectedDisplayId: null, topbarExcludedApps: [], pins: [],
    };
    const sanitized = sanitizeLoadedConfig({ pins: 'bad', topbarExcludedApps: 123, selectedDisplayId: '' }, defaults);
    assert.equal(sanitized.repaired, true);
    assert.deepEqual(sanitized.config.pins, []);
    assert.deepEqual(sanitized.config.topbarExcludedApps, []);
    assert.equal(sanitized.config.selectedDisplayId, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
