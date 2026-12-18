'use strict';
const cardEl = document.getElementById('card');
const backdropImgEl = document.getElementById('backdropImg');
const tabPerf = document.getElementById('tabPerf');
const tabMedia = document.getElementById('tabMedia');
const panePerf = document.getElementById('panePerf');
const paneMedia = document.getElementById('paneMedia');
const btnTaskMgr = document.getElementById('btnTaskMgr');

const mCpu = document.getElementById('mCpu');
const bCpu = document.getElementById('bCpu');
const mMem = document.getElementById('mMem');
const mMemSub = document.getElementById('mMemSub');
const bMem = document.getElementById('bMem');
const mRx = document.getElementById('mRx');
const mTx = document.getElementById('mTx');
const sortMemBtn = document.getElementById('sortMem');
const sortCpuBtn = document.getElementById('sortCpu');
const procListEl = document.getElementById('procList');

const mediaCoverEl = document.getElementById('mediaCover');
const coverFallbackEl = document.getElementById('coverFallback');
const mediaSourceEl = document.getElementById('mediaSource');
const mediaSongEl = document.getElementById('mediaSong');
const mediaArtistEl = document.getElementById('mediaArtist');
const tlFillEl = document.getElementById('tlFill');
const tlPosEl = document.getElementById('tlPos');
const tlDurEl = document.getElementById('tlDur');
const mPlaySvg = document.getElementById('mPlaySvg');
const mFocusApp = document.getElementById('mFocusApp');

const PLAY_PATH = '<path d="M5 4.2l8.5 4.8L5 13.8V4.2z"/>';
const PAUSE_PATH = '<rect x="4.6" y="4" width="3.2" height="10" rx="1"/><rect x="10.2" y="4" width="3.2" height="10" rx="1"/>';

let sortBy = 'mem';
let lastData = null;

function fmtTime(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

function setTab(tab) {
  const isMedia = tab === 'media';
  tabPerf.classList.toggle('active', !isMedia);
  tabPerf.setAttribute('aria-selected', String(!isMedia));
  tabMedia.classList.toggle('active', isMedia);
  tabMedia.setAttribute('aria-selected', String(isMedia));
  panePerf.classList.toggle('hidden', isMedia);
  paneMedia.classList.toggle('hidden', !isMedia);
}

tabPerf.addEventListener('click', () => {
  setTab('perf');
  if (window.sysinfo) window.sysinfo.action('tab:perf');
});
tabMedia.addEventListener('click', () => {
  setTab('media');
  if (window.sysinfo) window.sysinfo.action('tab:media');
});
btnTaskMgr.addEventListener('click', () => window.sysinfo && window.sysinfo.action('openTaskManager'));

sortMemBtn.addEventListener('click', () => {
  sortBy = 'mem';
  sortMemBtn.classList.add('active');
  sortCpuBtn.classList.remove('active');
  renderProcs(lastData && lastData.details);
});
sortCpuBtn.addEventListener('click', () => {
  sortBy = 'cpu';
  sortCpuBtn.classList.add('active');
  sortMemBtn.classList.remove('active');
  renderProcs(lastData && lastData.details);
});

document.getElementById('mPrev').addEventListener('click', () => window.sysinfo && window.sysinfo.action('mediaPrev'));
document.getElementById('mPlay').addEventListener('click', () => window.sysinfo && window.sysinfo.action('mediaPlayPause'));
document.getElementById('mNext').addEventListener('click', () => window.sysinfo && window.sysinfo.action('mediaNext'));
mFocusApp.addEventListener('click', () => window.sysinfo && window.sysinfo.action('focusMediaApp'));

function renderProcs(details) {
  if (!details) {
    procListEl.innerHTML = '<div class="proc-row"><span class="proc-name">正在采样系统进程…</span></div>';
    return;
  }
  const list = sortBy === 'cpu' ? (details.topByCpu || []) : (details.topByMem || []);
  if (!list.length) {
    procListEl.innerHTML = '<div class="proc-row"><span class="proc-name">暂无进程数据</span></div>';
    return;
  }
  procListEl.replaceChildren(
    ...list.map((p) => {
      const row = document.createElement('div');
      row.className = 'proc-row';
      const name = document.createElement('span');
      name.className = 'proc-name';
      name.textContent = p.name;
      const stat = document.createElement('span');
      stat.className = 'proc-stat';
      stat.textContent = sortBy === 'cpu' ? `${p.cpuPct.toFixed(1)}% · ${p.memMB} MB` : `${p.memMB} MB · ${p.cpuPct.toFixed(1)}%`;
      row.append(name, stat);
      return row;
    })
  );
}

function render(data) {
  if (!data) return;
  lastData = data;
  if (data.switchTab && data.tab) setTab(data.tab);

  const cm = data.cpuMem || {};
  if (typeof cm.cpu === 'number') {
    mCpu.textContent = `${cm.cpu}%`;
    bCpu.style.width = `${Math.min(100, Math.max(0, cm.cpu))}%`;
  }
  if (typeof cm.mem === 'number') {
    mMem.textContent = `${cm.mem}%`;
    bMem.style.width = `${Math.min(100, Math.max(0, cm.mem))}%`;
  }
  if (data.details) {
    mMemSub.textContent = `${data.details.memUsedGB} / ${data.details.memTotalGB} GB`;
    mRx.textContent = data.details.netRxText || '0 B/s';
    mTx.textContent = data.details.netTxText || '0 B/s';
  }
  renderProcs(data.details);

  const media = data.media || {};
  mediaSongEl.textContent = media.title || '暂无正在播放的媒体';
  mediaArtistEl.textContent = media.artist || (media.title ? '正在同步播放信息' : '在音乐或视频软件中开始播放后将同步显示');
  if (media.sourceLabel) {
    mediaSourceEl.textContent = media.sourceLabel;
    mediaSourceEl.classList.remove('hidden');
    mFocusApp.classList.remove('hidden');
  } else {
    mediaSourceEl.classList.add('hidden');
    mFocusApp.classList.add('hidden');
  }
  if (media.cover) {
    mediaCoverEl.src = media.cover;
    mediaCoverEl.classList.remove('hidden');
    coverFallbackEl.classList.add('hidden');
  } else {
    mediaCoverEl.classList.add('hidden');
    coverFallbackEl.classList.remove('hidden');
  }
  const pos = Number(media.positionSec) || 0;
  const dur = Number(media.durationSec) || 0;
  tlPosEl.textContent = fmtTime(pos);
  tlDurEl.textContent = fmtTime(dur);
  tlFillEl.style.width = dur > 0 ? `${Math.min(100, Math.round((pos / dur) * 100))}%` : '0%';
  mPlaySvg.innerHTML = media.playing ? PAUSE_PATH : PLAY_PATH;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && window.sysinfo) window.sysinfo.hide();
});

if (window.sysinfo) {
  window.sysinfo.onData(render);
  window.sysinfo.onVisible((v) => cardEl.classList.toggle('in', Boolean(v)));
  window.sysinfo.onBackdrop((light) => document.body.classList.toggle('on-light', Boolean(light)));
  window.sysinfo.onBackdropImage((url) => {
    if (url && backdropImgEl) {
      backdropImgEl.src = url;
      cardEl.classList.add('has-backdrop');
    } else {
      cardEl.classList.remove('has-backdrop');
      if (backdropImgEl) backdropImgEl.removeAttribute('src');
    }
  });
  window.sysinfo.getData().then((d) => d && render(d));
}
