'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parsePlayerTitle,
  upgradeCoverUrl,
  lookupNeteaseTrackLocal,
} = require('../lib/media-metadata');

test('parsePlayerTitle splits song and artist cleanly including hyphenated titles', () => {
  assert.deepEqual(parsePlayerTitle('彩色的黑 (Live) - 吉克隽逸'), {
    title: '彩色的黑 (Live)',
    artist: '吉克隽逸',
  });
  assert.deepEqual(parsePlayerTitle('Anti-Hero - Taylor Swift'), {
    title: 'Anti-Hero',
    artist: 'Taylor Swift',
  });
  assert.deepEqual(parsePlayerTitle('纯音乐'), { title: '纯音乐', artist: '' });
});

test('upgradeCoverUrl upgrades http to https and appends size param for 126 CDN', () => {
  assert.equal(
    upgradeCoverUrl('http://p3.music.126.net/abc==/123.jpg', 192),
    'https://p3.music.126.net/abc==/123.jpg?param=192y192'
  );
  assert.equal(
    upgradeCoverUrl('https://p3.music.126.net/abc==/123.jpg?param=96y96', 192),
    'https://p3.music.126.net/abc==/123.jpg?param=96y96'
  );
});

test('lookupNeteaseTrackLocal reads cover URL, artist, and duration from local playingList cache', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-media-'));
  try {
    const sample = {
      list: [
        {
          track: {
            name: '彩色的黑 (Live)',
            duration: 271893,
            artists: [{ name: '吉克隽逸' }],
            album: {
              name: '歌手·当打之年 第8期',
              picUrl: 'http://p3.music.126.net/P11c_X9qdAMT7yXYIMahQw==/109951164840856331.jpg',
            },
          },
        },
      ],
    };
    fs.writeFileSync(path.join(tmpDir, 'playingList'), JSON.stringify(sample), 'utf8');
    const hit = lookupNeteaseTrackLocal('彩色的黑 (Live) - 吉克隽逸', { baseDir: tmpDir });
    assert.ok(hit);
    assert.equal(hit.title, '彩色的黑 (Live)');
    assert.equal(hit.artist, '吉克隽逸');
    assert.equal(hit.durationSec, 272);
    assert.equal(hit.sourceApp, 'cloudmusic.exe');
    assert.equal(
      hit.picUrl,
      'https://p3.music.126.net/P11c_X9qdAMT7yXYIMahQw==/109951164840856331.jpg?param=192y192'
    );

    const miss = lookupNeteaseTrackLocal('未知歌曲 - 未知歌手', { baseDir: tmpDir });
    assert.equal(miss.title, '未知歌曲');
    assert.equal(miss.artist, '未知歌手');
    assert.equal(miss.picUrl, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
