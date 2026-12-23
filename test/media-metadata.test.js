'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parsePlayerTitle,
  upgradeCoverUrl,
  readCoverDataUrl,
  lookupNeteaseTrackLocal,
} = require('../lib/media-metadata');

function coverResponse(chunks, headers = {}, status = 200) {
  const state = { reads: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) {
      state.reads += 1;
      if (chunks.length) controller.enqueue(Uint8Array.from(chunks.shift()));
      else controller.close();
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status, headers }), state };
}

test('cover reader accepts exact-size chunked images and normalizes the image MIME type', async () => {
  const { response, state } = coverResponse([[1, 2], [3, 4]], { 'content-type': 'IMAGE/JPG; charset=binary' });
  assert.equal(await readCoverDataUrl(response, { maxBytes: 4 }), 'data:image/jpeg;base64,AQIDBA==');
  assert.equal(state.cancelled, false);
  assert.equal(response.body.locked, false);
  assert.equal(await readCoverDataUrl(new Response(Uint8Array.of(9)), { maxBytes: 1 }), 'data:image/jpeg;base64,CQ==');
});

test('cover reader rejects declared oversized, failed and non-image responses before reading', async () => {
  for (const [headers, status] of [
    [{ 'content-length': '5', 'content-type': 'image/png' }, 200],
    [{ 'content-type': 'text/html' }, 200],
    [{ 'content-type': 'image/png' }, 404],
  ]) {
    const { response, state } = coverResponse([[1]], headers, status);
    await assert.rejects(readCoverDataUrl(response, { maxBytes: 4 }), /invalid cover response/);
    assert.equal(state.reads, 0);
    assert.equal(state.cancelled, true);
  }
});

test('cover reader enforces actual size with missing or false lengths and cancels remaining data', async () => {
  for (const headers of [{}, { 'content-length': '1' }]) {
    const { response, state } = coverResponse([[1, 2], [3, 4, 5], [6]], headers);
    await assert.rejects(readCoverDataUrl(response, { maxBytes: 4 }), /invalid cover size/);
    assert.equal(state.reads, 2);
    assert.equal(state.cancelled, true);
    assert.equal(response.body.locked, false);
  }
});

test('cover reader rejects empty data and releases the reader after stream failures', async () => {
  await assert.rejects(readCoverDataUrl(new Response(new Uint8Array())), /empty cover/);
  const response = new Response(new ReadableStream({ pull() { throw new Error('connection interrupted'); } }, { highWaterMark: 0 }));
  await assert.rejects(readCoverDataUrl(response), /connection interrupted/);
  assert.equal(response.body.locked, false);
});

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
