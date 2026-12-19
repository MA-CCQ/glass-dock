'use strict';
const fs = require('fs');
const path = require('path');

function normalizeTrackKey(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（）()【】[\]·•・\-—_~`'’"“”/\\,，.。!！?？]/g, '');
}

// 解析桌面播放器窗口标题（如 "彩色的黑 (Live) - 吉克隽逸"）
function parsePlayerTitle(rawTitle) {
  const raw = String(rawTitle || '').trim();
  if (!raw) return { title: '', artist: '' };
  const idx = raw.lastIndexOf(' - ');
  if (idx > 0 && idx < raw.length - 3) {
    const title = raw.slice(0, idx).trim();
    const artist = raw.slice(idx + 3).trim();
    if (title && artist) return { title, artist };
  }
  return { title: raw, artist: '' };
}

function upgradeCoverUrl(picUrl, size = 192) {
  const s = String(picUrl || '').trim();
  if (!s) return '';
  let next = s.replace(/^http:\/\//i, 'https://');
  if (/music\.126\.net\//i.test(next) && !/[?&]param=/i.test(next)) {
    const sep = next.includes('?') ? '&' : '?';
    next = `${next}${sep}param=${size}y${size}`;
  }
  return next;
}

function extractTrackRecord(entry) {
  const tr = entry && (entry.track || entry);
  if (!tr || typeof tr !== 'object') return null;
  const title = String(tr.name || '').trim();
  if (!title) return null;
  const artistsArr = Array.isArray(tr.artists) ? tr.artists : (Array.isArray(tr.ar) ? tr.ar : []);
  const artist = artistsArr.map((a) => (a && a.name ? String(a.name).trim() : '')).filter(Boolean).join(' / ');
  const durMs = Number(tr.duration || tr.dt || 0);
  const album = tr.album || tr.al || null;
  const picUrl = album && album.picUrl ? upgradeCoverUrl(album.picUrl, 192) : '';
  return {
    title,
    artist,
    albumName: album && album.name ? String(album.name).trim() : '',
    durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
    picUrl,
    sourceApp: 'cloudmusic.exe',
    _titleKey: normalizeTrackKey(title),
    _artistKey: normalizeTrackKey(artist),
  };
}

function parseNeteaseCacheFile(content) {
  try {
    const data = typeof content === 'string' ? JSON.parse(content) : content;
    const arr = Array.isArray(data && data.list)
      ? data.list
      : Array.isArray(data && data.queue)
        ? data.queue
        : Array.isArray(data)
          ? data
          : [];
    const out = [];
    for (const entry of arr) {
      const rec = extractTrackRecord(entry);
      if (rec) out.push(rec);
    }
    return out;
  } catch {
    return [];
  }
}

const fileCache = new Map(); // filePath -> { mtimeMs, size, tracks }
function readCachedNeteaseTracks(filePath) {
  try {
    const st = fs.statSync(filePath);
    const hit = fileCache.get(filePath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.tracks;
    }
    const tracks = parseNeteaseCacheFile(fs.readFileSync(filePath, 'utf8'));
    fileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, tracks });
    return tracks;
  } catch {
    return [];
  }
}

function lookupNeteaseTrackLocal(rawTitle, opts = {}) {
  const { title, artist } = parsePlayerTitle(rawTitle);
  if (!title) return null;
  const localAppData = opts.localAppData || process.env.LOCALAPPDATA || '';
  if (!localAppData) return null;
  const baseDir = opts.baseDir || path.join(localAppData, 'NetEase', 'CloudMusic', 'webdata', 'file');
  const files = opts.files || ['playingList', 'fmPlay'];
  const titleKey = normalizeTrackKey(title);
  const artistKey = normalizeTrackKey(artist);

  let titleOnlyHit = null;
  for (const name of files) {
    const tracks = readCachedNeteaseTracks(path.join(baseDir, name));
    for (const tr of tracks) {
      if (tr._titleKey !== titleKey) continue;
      if (!artistKey || tr._artistKey === artistKey || (tr._artistKey && (tr._artistKey.includes(artistKey) || artistKey.includes(tr._artistKey)))) {
        return {
          title: tr.title,
          artist: tr.artist || artist,
          albumName: tr.albumName,
          durationSec: tr.durationSec,
          picUrl: tr.picUrl,
          sourceApp: tr.sourceApp,
        };
      }
      if (!titleOnlyHit) titleOnlyHit = tr;
    }
  }
  if (titleOnlyHit) {
    return {
      title: titleOnlyHit.title,
      artist: titleOnlyHit.artist || artist,
      albumName: titleOnlyHit.albumName,
      durationSec: titleOnlyHit.durationSec,
      picUrl: titleOnlyHit.picUrl,
      sourceApp: titleOnlyHit.sourceApp,
    };
  }
  return {
    title,
    artist,
    albumName: '',
    durationSec: 0,
    picUrl: '',
    sourceApp: 'cloudmusic.exe',
  };
}

// 解析标准 LRC 歌词文本为按时间排序的 { timeSec, text } 数组
function parseLrc(lrcText) {
  const lines = [];
  const timeRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const rawLine of String(lrcText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const stamps = [];
    let m;
    timeRe.lastIndex = 0;
    while ((m = timeRe.exec(trimmed)) !== null) {
      const min = Number(m[1]) || 0;
      const sec = Number(m[2]) || 0;
      const fracRaw = m[3] || '0';
      const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
      stamps.push(min * 60 + sec + frac);
    }
    if (!stamps.length) continue;
    const text = trimmed.replace(timeRe, '').trim();
    if (!text) continue;
    for (const t of stamps) lines.push({ timeSec: t, text });
  }
  lines.sort((a, b) => a.timeSec - b.timeSec);
  return lines;
}

function findActiveLyric(lines, positionSec) {
  if (!Array.isArray(lines) || !lines.length) return { current: '', next: '' };
  const pos = Math.max(0, Number(positionSec) || 0);
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].timeSec <= pos) idx = i;
    else break;
  }
  if (idx < 0) return { current: '', next: lines[0].text };
  return {
    current: lines[idx].text,
    next: idx + 1 < lines.length ? lines[idx + 1].text : '',
  };
}

module.exports = {
  normalizeTrackKey,
  parsePlayerTitle,
  upgradeCoverUrl,
  parseNeteaseCacheFile,
  lookupNeteaseTrackLocal,
  parseLrc,
  findActiveLyric,
};
