'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');

// Use the same source identity for disk, queued work and in-memory invalidation.
function iconPath(dir, src) {
  const key = createHash('sha256').update(path.resolve(src).toLowerCase()).digest('hex');
  return path.join(dir, 'auto', key + '.png');
}

function extract(src, dst) {
  // The Windows package ships unpacked. Always run this build's helper.
  const script = path.join(__dirname, '..', 'tools', 'extract-icon.ps1');
  return new Promise((resolve) => {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script, '-Path', src, '-Out', dst, '-Size', '256'],
    { windowsHide: true, timeout: 20000 }, error => resolve(!error));
  });
}

function createIcons({ dir, app, shell, nativeImage, onReady, run = extract }) {
  const cache = new Map(), pending = new Map(), failed = new Set(), queue = [];
  let active = 0;
  function read(file) {
    try {
      if (!file || !fs.existsSync(file)) return '';
      const img = nativeImage.createFromPath(file);
      return img.isEmpty() ? '' : img.resize({ width: 64, height: 64, quality: 'best' }).toDataURL();
    } catch { return ''; }
  }
  function remember(key, value) {
    if (cache.size >= 160) cache.delete(cache.keys().next().value);
    cache.set(key, value);
  }
  function pump() {
    while (active < 2 && queue.length) {
      const { src, dst } = queue.shift();
      active++;
      Promise.resolve().then(() => run(src, dst)).then(ok => ok && read(dst)).catch(() => '').then(url => {
        active--;
        const keys = pending.get(dst);
        pending.delete(dst);
        if (url) {
          for (const key of keys) remember(key, url);
          onReady();
        } else {
          failed.add(dst);
        }
        pump();
      });
    }
  }
  function request(src, dst, key) {
    if (failed.has(dst)) return;
    if (pending.has(dst)) return pending.get(dst).add(key);
    pending.set(dst, new Set([key]));
    queue.push({ src, dst });
    pump();
  }
  async function iconFor(item) {
    if (!item.path || item.kind === 'folder' || item.kind === 'recyclebin' || /^shell:/i.test(item.path)) return '';
    const key = item.path + '|' + (item.mtime || 0);
    if (cache.has(key)) return cache.get(key);
    const base = path.basename(item.path, path.extname(item.path));
    const candidates = [];
    if (/\.lnk$/i.test(item.path)) {
      try {
        const link = shell.readShortcutLink(item.path);
        if (link.icon && !link.iconIndex && fs.existsSync(link.icon)) candidates.push(link.icon);
        if (link.target && fs.existsSync(link.target)) candidates.push(link.target);
      } catch {}
    }
    candidates.push(item.path);
    const src = candidates.find(file => /\.(exe|ico|lnk)$/i.test(file));
    const dst = src && iconPath(dir, src);
    // Keep manually generated icons from earlier releases. Never interpret a tooltip as a path.
    const legacy = [base, item.name].filter(n => n && !/[\\/:*?"<>|]/.test(n));
    const paths = [dst, ...legacy.map(n => path.join(dir, n + '.png'))];
    for (const file of paths) {
      const url = read(file);
      if (url) { remember(key, url); return url; }
    }
    if (src && fs.existsSync(src)) request(src, dst, key);
    // A slow Shell fallback must not overwrite a finished extraction.
    const result = (async () => {
      for (const file of candidates) {
        try {
          const url = /\.ico$/i.test(file) ? read(file) : (await app.getFileIcon(file, { size: 'large' })).toDataURL();
          if (url) return url;
        } catch {}
      }
      return '';
    })();
    remember(key, result);
    const fallback = await result;
    if (cache.get(key) === result) cache.set(key, fallback);
    return cache.get(key) ?? fallback;
  }
  function iconForExe(file, name = '') {
    return file ? iconFor({ path: file, name }) : '';
  }
  return { iconFor, iconForExe, read };
}

module.exports = { createIcons, iconPath };
